import { fetchAvailableBuilds, fetchFlowCatalog, fetchSpec } from "./dbService";

/**
 * Which retail domain/versions GCR compliance can run, worked out from what is deployed.
 *
 * Every deploy of a retail spec pushes its build to the db, so the db holds what each
 * deployed domain/version supports. GCR can run one when
 * - the GCR flows carry a catalogue for it (each flow lists them in meta.catalogues), and
 * - its spec has every action the GCR flows use: the API path, the supported action
 *   and L1 validations.
 * A deployed retail domain/version short of that is listed with the reason, for the
 * setup page to grey out. Nothing here names a domain: one becomes available by itself
 * once a redeploy of its spec adds what it lacks.
 */

export interface GcrRetailDomain {
    key: string;
    version: string[];
}

export interface GcrUnavailableDomain {
    key: string;
    version: string;
    reason: string;
}

export interface GcrDomainStatus {
    available: GcrRetailDomain[];
    unavailable: GcrUnavailableDomain[];
    /** Per available "domain@version": where its catalog_rejection carries the errors. */
    catalogRejectionErrors: Record<string, RejectionErrorsAt>;
}

/** catalog_rejection is the domain's: its errors sit under message or at the top. */
export type RejectionErrorsAt = "message.errors" | "errors";

/** Each check reads every retail spec, so it is reused for a minute. */
const STATUS_TTL_MS = 60 * 1000;
const RETAIL = /^ONDC:RET/;
const READ_FAILED = "its spec could not be read";

let cached: { at: number; status: Promise<GcrDomainStatus> } | null = null;

/** GCR_RETAIL_DOMAINS ("ONDC:RET10@1.2.5,...") limits the domains considered, e.g. to the one ONIX build a local stack runs. */
function restriction(): Set<string> | null {
    const raw = process.env.GCR_RETAIL_DOMAINS?.trim();
    if (!raw) return null;
    return new Set(raw.split(",").map((entry) => entry.trim()).filter(Boolean));
}

/** The actions the GCR flows send, from every step of every flow. */
async function requiredActions(gcr: { domain: string; version: string }) {
    const { flows = [] } = await fetchFlowCatalog(gcr);
    const actions = new Set<string>();
    for (const flow of flows) {
        for (const step of flow.config?.steps ?? []) {
            if (step.api) actions.add(step.api);
        }
    }
    return { actions: [...actions].sort(), firstFlowId: flows[0]?.flowId as string | undefined };
}

/** The domain/versions the GCR flows carry a catalogue for, as "domain@version". */
async function catalogues(gcr: { domain: string; version: string }, flowId?: string) {
    if (!flowId) return new Set<string>();
    const data = await fetchSpec(gcr.domain, gcr.version, { include: "flows", flowId });
    return new Set<string>(data.flows?.[0]?.meta?.catalogues ?? []);
}

const PARTS = ["API path", "supported action", "L1 validations"] as const;

/** What the spec lacks for the actions, as a reason; null when it has them all. */
export function specGaps(spec: any, actions: string[]): string | null {
    const paths = spec?.meta?.paths ?? {};
    const supported = new Set<string>(
        Object.values(spec?.meta?.supportedActions ?? {}).flat() as string[],
    );
    const l1 = spec?.validations?.validations?._TESTS_ ?? {};
    const gaps: string[] = [];
    for (const api of actions) {
        const has = [
            Boolean(paths[`/${api}`]),
            supported.has(api),
            Array.isArray(l1[api]) && l1[api].length > 0,
        ];
        const missing = PARTS.filter((_, i) => !has[i]);
        if (missing.length === PARTS.length) gaps.push(api);
        else if (missing.length) gaps.push(`${missing.join(" or ")} for ${api}`);
    }
    return gaps.length ? `its spec has no ${gaps.join(", no ")} yet` : null;
}

/**
 * Where the domain's spec puts a catalog_rejection's errors, from the paths its L1 checks
 * (what ONIX enforces), else from its API schema. RET10 has them under message; RET13,
 * RET15 and RET16 1.2.5 at the top of the payload.
 */
export function rejectionErrorsAt(spec: any): RejectionErrorsAt {
    const attrs: string[] = [];
    const walk = (node: any) => {
        if (!node || typeof node !== "object") return;
        if (typeof node.attr === "string") attrs.push(node.attr);
        Object.values(node).forEach(walk);
    };
    walk(spec?.validations?.validations?._TESTS_?.catalog_rejection);
    if (attrs.some((a) => /^\$\.message\.errors\b/.test(a))) return "message.errors";
    if (attrs.some((a) => /^\$\.errors\b/.test(a))) return "errors";
    const props =
        spec?.meta?.paths?.["/catalog_rejection"]?.post?.requestBody?.content?.[
            "application/json"
        ]?.schema?.properties ?? {};
    return props.errors && !props.message?.properties?.errors ? "errors" : "message.errors";
}

async function computeStatus(gcr: { domain: string; version: string }): Promise<GcrDomainStatus> {
    const [{ actions, firstFlowId }, builds] = await Promise.all([
        requiredActions(gcr),
        fetchAvailableBuilds(),
    ]);
    const carried = await catalogues(gcr, firstFlowId);
    const only = restriction();
    const deployed = (builds ?? []).flatMap((build: any) =>
        (build.version ?? []).map((v: any) => ({ key: build.key as string, version: v.key as string })),
    ) as { key: string; version: string }[];
    const candidates = deployed.filter(
        ({ key, version }) =>
            (RETAIL.test(key) || carried.has(`${key}@${version}`)) &&
            (!only || only.has(`${key}@${version}`)),
    );

    const checked = await Promise.all(
        candidates.map(async ({ key, version }) => {
            if (!carried.has(`${key}@${version}`)) {
                return { key, version, reason: "GCR has no catalogue for it yet" };
            }
            try {
                const spec = await fetchSpec(key, version, { include: "meta,validations" });
                const reason = specGaps(spec, actions);
                return reason
                    ? { key, version, reason }
                    : { key, version, reason, errorsAt: rejectionErrorsAt(spec) };
            } catch (e: any) {
                console.error(`GCR: could not read the ${key} ${version} spec`, e.message);
                return { key, version, reason: READ_FAILED };
            }
        }),
    );

    const available = new Map<string, string[]>();
    const unavailable: GcrUnavailableDomain[] = [];
    const catalogRejectionErrors: Record<string, RejectionErrorsAt> = {};
    for (const entry of checked) {
        const { key, version, reason } = entry;
        if (reason) {
            unavailable.push({ key, version, reason });
            continue;
        }
        available.set(key, [...(available.get(key) ?? []), version]);
        if ("errorsAt" in entry && entry.errorsAt) {
            catalogRejectionErrors[`${key}@${version}`] = entry.errorsAt;
        }
    }
    return {
        available: [...available]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, version]) => ({ key, version: version.sort() })),
        unavailable: unavailable.sort(
            (a, b) => a.key.localeCompare(b.key) || a.version.localeCompare(b.version),
        ),
        catalogRejectionErrors,
    };
}

export function getGcrDomainStatus(gcr: { domain: string; version: string }) {
    if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.status;
    const status = computeStatus(gcr);
    const entry = { at: Date.now(), status };
    cached = entry;
    // A failed check, or one where a spec could not be read, is not reused: the next
    // request tries again rather than refusing that domain for a minute.
    status.then(
        (result) => {
            const readFailed = result.unavailable.some((d) => d.reason === READ_FAILED);
            if (readFailed && cached === entry) cached = null;
        },
        () => {
            if (cached === entry) cached = null;
        },
    );
    return status;
}

export function clearGcrDomainStatus() {
    cached = null;
}
