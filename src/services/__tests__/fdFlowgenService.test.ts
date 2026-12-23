import { existsSync } from "fs";
import { resolve } from "path";
import { validateConfigWithErrors } from "@ondc/automation-mock-runner";
import { flowgen } from "@ondc/fd-contract";
import { FdDeclarationInvalid, FdFlowgenError, generateFdFlows } from "../fdFlowgenService";
import { postFdFlows } from "../../controllers/fdController";

// The package's own test spec: FD_SPEC when set, else in node_modules when the dependency is the
// linked checkout, else in the checkout itself (a packed tarball ships no tests).
const SPEC = [
  process.env.FD_SPEC ?? "",
  resolve(__dirname, "../../../node_modules/@ondc/fd-contract/test/fixtures/ondc-fd-protocol.yaml"),
  resolve(__dirname, "../../../../../fd-workbench/automation-fd-contract/test/fixtures/ondc-fd-protocol.yaml"),
].find((p) => existsSync(p)) as string;
const D = "ONDC:FIS14:FD";
const samples = flowgen.SAMPLE_DECLARATIONS as Record<string, any>;

beforeEach(() => {
  process.env.FD_SPEC = SPEC;
});

const res = () => {
  const r: any = { statusCode: 200 };
  r.status = (c: number) => ((r.statusCode = c), r);
  r.send = (b: unknown) => ((r.body = b), r);
  return r;
};

describe("generateFdFlows", () => {
  it("an investor app (BAP): runnable flows, each with a valid runner config", () => {
    const r = generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking });
    expect(r.role).toBe("INVESTOR_APP");
    expect(r.flows.length).toBeGreaterThan(5);
    expect(r.flows.map((f) => f.id).sort()).toEqual(Object.keys(r.runnerConfigs).sort());
    expect(r.plan.length).toBeGreaterThan(r.flows.length);
    for (const f of r.flows) {
      expect(f.id).toMatch(/^fdg_/);
      expect(f.tags[0]).toBe("FDGEN");
      expect(f.tags).toContain("REPORTABLE"); // Generate Report lists only REPORTABLE flows
      expect(f.sequence.length).toBeGreaterThan(0);
      const v = validateConfigWithErrors(r.runnerConfigs[f.id] as any);
      expect({ id: f.id, ...v }).toMatchObject({ id: f.id, success: true });
    }
    const booking = r.flows.find((f) => f.id === "fdg_m_1_booking_a");
    expect(booking.sequence[0]).toMatchObject({ key: "consent_grant_1", type: "consent_grant", owner: "BAP" });
  });

  it("returns the session's engine fixtures with their hash: the mock schemes, priced", () => {
    const r = generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking });
    expect(r.fixturesSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.schemeIds).toMatchObject({ "M-1": "SCH-WBMOCK-M1", "M-R": "SCH-WBMOCK-MR" });
    expect((r.fixtures as any).schemes.map((s: any) => s.schemeId)).toEqual(expect.arrayContaining(["SCH-WBMOCK-M1", "SCH-WBMOCK-M2", "SCH-WBMOCK-MR"]));
    const again = generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking });
    expect(again.fixturesSha256).toBe(r.fixturesSha256);
  });

  it("an issuer (BPP) gets its own flows", () => {
    const r = generateFdFlows({ domain: D, version: "0.1.4", npType: "BPP", declaration: samples.issuer_full });
    expect(r.role).toBe("DEPOSIT_ISSUER");
    expect(r.flows.some((f) => f.id === "fdg_s_1_booking_a")).toBe(true);
  });

  it("refuses a declaration for the other role, with its findings", () => {
    expect.assertions(2);
    try {
      generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.issuer_full });
    } catch (e) {
      expect(e).toBeInstanceOf(FdDeclarationInvalid);
      expect((e as FdDeclarationInvalid).result.findings.map((f) => f.message).join()).toContain("participant under test is INVESTOR_APP");
    }
  });

  it.each([
    [{ domain: "ONDC:RET10", version: "0.1.4", npType: "BAP", declaration: {} }, "FD_DOMAIN_REQUIRED"],
    [{ domain: D, version: "0.1.4", npType: "BAP", declaration: undefined }, "FD_DECLARATION_REQUIRED"],
    [{ domain: D, version: "0.1.2", npType: "BAP", declaration: samples.investor_booking }, "FD_VERSION_MISMATCH"],
  ])("refuses %#", (req, code) => {
    expect(() => generateFdFlows(req as any)).toThrow(FdFlowgenError);
    try {
      generateFdFlows(req as any);
    } catch (e) {
      expect((e as FdFlowgenError).code).toBe(code);
    }
  });

  it("fails clearly without FD_SPEC", () => {
    delete process.env.FD_SPEC;
    expect(() => generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking })).toThrow("FD_SPEC is not set");
  });
});

describe("POST /ui/fd/flows", () => {
  it("answers 422 with the findings for an invalid declaration", () => {
    const decl = structuredClone(samples.issuer_full);
    decl.participant.actionGroups.push("LENDING");
    const r = res();
    postFdFlows({ body: { domain: D, version: "0.1.4", npType: "BPP", declaration: decl } } as any, r);
    expect(r.statusCode).toBe(422);
    expect(r.body.code).toBe("FD_DECLARATION_INVALID");
    expect(r.body.data.findings.some((f: any) => f.message === "unknown action group LENDING")).toBe(true);
  });

  it("answers 200 with the flows", () => {
    const r = res();
    postFdFlows({ body: { domain: D, version: "0.1.4", npType: "BPP", declaration: samples.issuer_booking } } as any, r);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.flows.length).toBeGreaterThan(0);
  });

  it("testing mode keeps only runnable, self-playable flows", () => {
    const all = generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking });
    const t = generateFdFlows({ domain: D, version: "0.1.4", npType: "BAP", declaration: samples.investor_booking, testing: true });
    const self = all.plan.filter((p: any) => p.runnable && p.selfPlayable).map((p: any) => p.flowId).sort();
    expect(t.flows.map((f: any) => f.id).sort()).toEqual(self);
    expect(t.flows.length).toBeGreaterThan(0);
    expect(t.flows.length).toBeLessThan(all.flows.length);
    expect(Object.keys(t.runnerConfigs).sort()).toEqual(self);
  });
});
