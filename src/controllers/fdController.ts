// FLOWGEN (new file): HTTP edge of flow generation in config-service.
//   Called by ui-backend (sessionService → fdSessionFlows, and the "Check declaration" preview).
//   POST /ui/fd/flows → generateFdFlows (services/fdFlowgenService.ts) → @ondc/fd-contract flowgen.
//   A bad declaration is not a 500: FdDeclarationInvalid carries the findings back so the UI can show them.
import { Request, Response } from "express";
import { fetchSpec } from "../services/dbService";
import { FdDeclarationInvalid, FdFlowgenError, fdSampleDeclarations, generateFdFlows } from "../services/fdFlowgenService";

/** POST /ui/fd/flows {domain, version, npType, declaration} → the session's flows. */
export const postFdFlows = (req: Request, res: Response) => {
  try {
    const { domain, version, npType, declaration, testing } = req.body ?? {};
    return res.send({ data: generateFdFlows({ domain, version, npType, declaration, testing: testing === true }) });
  } catch (e: any) {
    if (e instanceof FdDeclarationInvalid) {
      const r = e.result;
      return res.status(e.status).send({ error: true, code: e.code, message: e.message, data: { findings: r.findings, checks: r.checks, skipped: r.skipped, missing: r.missing } });
    }
    if (e instanceof FdFlowgenError) return res.status(e.status).send({ error: true, code: e.code, message: e.message });
    console.error("Error while generating FD flows", e);
    return res.status(500).send({ error: true, message: "Error while generating FD flows" });
  }
};

/** GET /ui/fd/declarations/samples → the sample declarations, by name. */
export const getFdSampleDeclarations = (_req: Request, res: Response) => res.send({ data: fdSampleDeclarations() });

// FD (ONDC:FIS14:FD) builds carry a route table (FD-ROUTE-TABLE.md): each operation's method,
// path template, action, mode and parties. The mock playground and the UI read it here; a
// Beckn domain has none.
export const getFdRoutes = async (req: Request, res: Response) => {
    try {
        const { domain, version } = req.query as {
            domain: string;
            version: string;
        };
        const data = await fetchSpec(domain, version, { include: "meta" });
        const fdRoutes = data?.meta?.fdRoutes;
        if (!fdRoutes) {
            return res.status(404).send({
                error: true,
                message: `No FD route table for ${domain} ${version}`,
            });
        }
        res.send({ data: fdRoutes });
    } catch (e: any) {
        if (e.response?.status === 404) {
            return res
                .status(404)
                .send({ error: true, message: "Spec not found" });
        }
        if (e.message === "AUTOMATION_DB_BASE_URL is not configured") {
            return res.status(500).send({ error: true, message: e.message });
        }
        console.error("Error while fetching the FD route table", e);
        res.status(500).send({
            error: true,
            message: "Error while fetching the FD route table",
        });
    }
};
