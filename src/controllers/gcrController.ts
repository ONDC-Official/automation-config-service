import { Request, Response } from "express";
import { fetchSpec } from "../services/dbService";
import { getGcrDomainStatus } from "../services/gcrDomainService";
import { convertPlaygroundFlow } from "./mockController";

// GCR compliance flows are one build of their own, pushed to the db like any
// other build.yaml. They are not tied to a retail domain: a GCR session runs
// them against whichever retail domain the participant picked.
export const GCR_USECASES: Record<string, string> = {
    seller: "GCR_SELLER",
    buyer: "GCR_BUYER",
};

export function getGcrBuildKey() {
    return {
        domain: process.env.GCR_BUILD_DOMAIN || "ONDC:GCR",
        version: process.env.GCR_BUILD_VERSION || "1.0.0",
    };
}

function resolveUsecase(req: Request, res: Response): string | undefined {
    const role = String(req.query.role ?? "").toLowerCase();
    const usecase = GCR_USECASES[role];
    if (!usecase) {
        res.status(400).send({
            error: true,
            message: "role must be seller or buyer",
        });
    }
    return usecase;
}

function handleGcrError(e: any, label: string, res: Response) {
    if (e.response?.status === 404) {
        return res
            .status(404)
            .send({ error: true, message: "GCR flows are not published" });
    }
    if (e.message === "AUTOMATION_DB_BASE_URL is not configured") {
        return res.status(500).send({ error: true, message: e.message });
    }
    console.error(label, e);
    return res.status(500).send({ error: true, message: label });
}

export const getGcrFlows = async (req: Request, res: Response) => {
    const usecase = resolveUsecase(req, res);
    if (!usecase) return;
    try {
        const { domain, version } = getGcrBuildKey();
        const data = await fetchSpec(domain, version, {
            include: "flows",
            usecase,
        });
        const flows = (data.flows ?? []).map((raw: any) => ({
            ...convertPlaygroundFlow(raw),
            meta: raw.meta ?? {},
        }));
        return res.send({ data: { flows } });
    } catch (e: any) {
        return handleGcrError(e, "Error while fetching GCR flows", res);
    }
};

export const getGcrPlaygroundFlowConfig = async (
    req: Request,
    res: Response,
) => {
    const usecase = resolveUsecase(req, res);
    if (!usecase) return;
    try {
        const { domain, version } = getGcrBuildKey();
        const data = await fetchSpec(domain, version, {
            include: "flows",
            usecase,
            flowId: req.query.flowId as string,
        });
        const raw = data.flows?.[0];
        if (!raw) {
            return res.status(404).send({
                data: null,
                message: "No GCR flow found with the given flowId",
            });
        }
        return res.send(raw.config);
    } catch (e: any) {
        return handleGcrError(e, "Error while fetching GCR flow config", res);
    }
};

// retailDomains: what GCR can run now; unavailableDomains: deployed ones it cannot yet, and
// why; catalogRejectionErrors: where each available domain's catalog_rejection has its errors.
export const getGcrMeta = async (_req: Request, res: Response) => {
    try {
        const { domain, version } = getGcrBuildKey();
        const [data, status] = await Promise.all([
            fetchSpec(domain, version, { include: "meta" }),
            getGcrDomainStatus({ domain, version }),
        ]);
        return res.send({
            data: {
                build: { domain, version, meta: data.meta ?? null },
                roles: GCR_USECASES,
                retailDomains: status.available,
                unavailableDomains: status.unavailable,
                catalogRejectionErrors: status.catalogRejectionErrors,
            },
        });
    } catch (e: any) {
        return handleGcrError(e, "Error while fetching GCR meta", res);
    }
};
