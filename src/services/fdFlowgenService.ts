// FLOWGEN (new file): config-service's adapter around flowgen.generateFlows.
//   Review order: fdSpecText (where the spec comes from) → generateFdFlows (guards, then the call,
//   then the filter for runnable / testing mode, then each runner config converted to a UI flow).
//   Data out goes to ui-backend, which writes FDGEN::<sessionId>::<flowId> and FDGEN::fixtures::<sha>
//   to Redis; the playground's config-cache reads them back when a flow runs.
/**
 * FD flows from a capability declaration (flowgen, in @ondc/fd-contract).
 *
 * FD sessions have no fixed flows: the participant declares what it supports, and this turns the
 * declaration into the session's flows. Each runnable flow comes back twice: as a flow (the shape
 * `/ui/flow` serves, for `session.flowConfigs`) and as the playground runner config it was
 * converted from, which the caller stores per session (`FDGEN::<sessionId>::<flowId>`).
 *
 * The engine's fixtures for the session (its schemes, priced, built from the declaration) come back
 * too, with their sha256: the caller stores them once under `FDGEN::fixtures::<sha256>` and the
 * playground's engine uses them for the session.
 *
 * The spec is read from env `FD_SPEC` (a path to the FD OpenAPI YAML), as the playground reads it.
 */
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { convertToFlowConfig } from "@ondc/automation-mock-runner";
import type { flowgen } from "@ondc/fd-contract";

// The FD engine is loaded on the first FD request, never at start-up: config-service serves every
// domain, and a Beckn request must not load (or fail on) @ondc/fd-contract.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fdContract = (): typeof import("@ondc/fd-contract") => require("@ondc/fd-contract");
const FD_DOMAIN = "ONDC:FIS14:FD";

export class FdFlowgenError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "FdFlowgenError";
  }
}

export const isFdDomain = (domain: string | undefined): boolean => domain?.trim() === FD_DOMAIN;

/** The NP under test's own FD role: an investor app is a BAP, an issuer a BPP. */
export const fdRoleOfNp = (npType: "BAP" | "BPP"): "INVESTOR_APP" | "DEPOSIT_ISSUER" => (npType === "BAP" ? "INVESTOR_APP" : "DEPOSIT_ISSUER");

let specCache: { path: string; text: string } | undefined;

function fdSpecText(): string {
  const path = process.env.FD_SPEC;
  if (!path) throw new FdFlowgenError("FD_SPEC is not set: point it at the FD OpenAPI YAML", 500, "FD_SPEC_MISSING");
  if (specCache?.path !== path) {
    try {
      specCache = { path, text: readFileSync(path, "utf8") };
    } catch (e: any) {
      throw new FdFlowgenError(`cannot read the FD spec FD_SPEC=${path}: ${e?.message ?? e}`, 500, "FD_SPEC_UNREADABLE");
    }
  }
  return specCache.text;
}

export interface FdFlowsRequest {
  domain: string;
  version: string;
  npType: "BAP" | "BPP";
  declaration: unknown;
  /** Testing mode: the workbench plays both sides; only self-playable flows are returned. */
  testing?: boolean;
}

export interface FdPlanEntry {
  flowId: string;
  id: string;
  name: string;
  why: string;
  type: string;
  rule: string;
  group: string;
  runnable: boolean;
  waitsOn: string[];
  selfPlayable: boolean;
}

export interface FdFlowsResult {
  release: string;
  role: "INVESTOR_APP" | "DEPOSIT_ISSUER";
  /** Runnable flows, as `/ui/flow` serves them. */
  flows: any[];
  /** Playground runner config per runnable flow id. */
  runnerConfigs: Record<string, unknown>;
  /** Every generated flow, runnable or not, with what it waits on. */
  plan: FdPlanEntry[];
  findings: flowgen.DeclarationFinding[];
  checks: flowgen.DeclarationCheck[];
  notes: flowgen.CompileNote[];
  skipped: string[];
  packSha256: string;
  declarationSha256: string;
  /** The engine's fixtures for the session, built from the declaration. */
  fixtures: unknown;
  /** sha256 of the fixtures' JSON: the caller stores them under `FDGEN::fixtures::<sha256>`. */
  fixturesSha256: string;
  /** The rules' scheme id → the scheme id in the fixtures (`M-1` → `SCH-WBMOCK-M1`). */
  schemeIds: Record<string, string>;
}

/** Rejected declarations carry the findings so the UI can show them. */
export class FdDeclarationInvalid extends FdFlowgenError {
  constructor(readonly result: flowgen.GenerateResult) {
    super("the capability declaration has errors; no flows were generated", 422, "FD_DECLARATION_INVALID");
  }
}

export function generateFdFlows(req: FdFlowsRequest): FdFlowsResult {
  if (!isFdDomain(req.domain)) throw new FdFlowgenError(`${req.domain} is not ${FD_DOMAIN}`, 400, "FD_DOMAIN_REQUIRED");
  if (req.npType !== "BAP" && req.npType !== "BPP") throw new FdFlowgenError("npType must be BAP or BPP", 400, "FD_NP_TYPE_REQUIRED");
  if (req.declaration === undefined || req.declaration === null) throw new FdFlowgenError("an FD session needs a capability declaration", 400, "FD_DECLARATION_REQUIRED");

  // FLOWGEN: the whole generator runs in this one call (fd-contract src/flowgen/generate.ts):
  // validate the declaration → scheme facts → build flows from rules → fixtures → compile to runner configs.
  const role = fdRoleOfNp(req.npType);
  const r = fdContract().flowgen.generateFlows({ spec: fdSpecText(), role, declaration: req.declaration });
  if (r.release !== req.version) throw new FdFlowgenError(`the FD spec is release ${r.release}, the session asks for ${req.version}`, 400, "FD_VERSION_MISMATCH");
  if (!r.ok) throw new FdDeclarationInvalid(r);

  // Testing mode (the workbench against itself): only flows with no deliberate deviation.
  const runnable = r.flows.filter((f) => f.runnable && (!req.testing || f.selfPlayable));
  const runnerConfigs: Record<string, unknown> = {};
  const flows = runnable.map((f) => {
    const config = r.runnerConfigs[f.flowId];
    runnerConfigs[f.flowId] = config;
    // FLOWGEN: the runner config is what the playground executes; convertToFlowConfig (mock-runner)
    // derives the step list the UI draws from it, so the two can't disagree.
    const converted = convertToFlowConfig(config as any);
    converted.id = f.flowId;
    // The UI heads a flow with its title; the fdg_ id stays internal.
    converted.title = f.name;
    converted.description = f.why;
    // REPORTABLE: the UI's Generate Report lists only completed flows with this tag.
    converted.tags = ["FDGEN", "REPORTABLE", f.type, f.rule];
    return converted;
  });
  const fixtures = r.fixtures?.fixtures ?? null;
  return {
    release: r.release,
    role,
    flows,
    runnerConfigs,
    plan: r.flows.map((f) => ({ flowId: f.flowId, id: f.id, name: f.name, why: f.why, type: f.type, rule: f.rule, group: f.group, runnable: f.runnable, waitsOn: f.waitsOn, selfPlayable: f.selfPlayable })),
    findings: r.findings,
    checks: r.checks,
    notes: r.notes,
    skipped: r.skipped,
    packSha256: r.packSha256,
    declarationSha256: r.declarationSha256,
    fixtures,
    fixturesSha256: createHash("sha256").update(JSON.stringify(fixtures), "utf8").digest("hex"),
    schemeIds: r.fixtures?.schemeIds ?? {},
  };
}

/** The sample declarations a participant can start from, by name. */
export const fdSampleDeclarations = (): Record<string, unknown> => fdContract().flowgen.SAMPLE_DECLARATIONS;
