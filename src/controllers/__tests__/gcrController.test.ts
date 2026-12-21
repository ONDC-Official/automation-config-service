import { Request, Response } from "express";
import {
    fetchSpec,
    fetchAvailableBuilds,
    fetchFlowCatalog,
} from "../../services/dbService";
import {
    clearGcrDomainStatus,
    rejectionErrorsAt,
    specGaps,
} from "../../services/gcrDomainService";
import {
    getGcrFlows,
    getGcrMeta,
    getGcrPlaygroundFlowConfig,
} from "../gcrController";
import { getScenarioFormData } from "../uiController";

jest.mock("../../services/dbService", () => ({
    fetchSpec: jest.fn(),
    fetchAvailableBuilds: jest.fn(),
    fetchFlowCatalog: jest.fn(),
}));
jest.mock("../mockController", () => ({
    convertPlaygroundFlow: (flow: any) => ({
        id: flow.flowId,
        tags: flow.tags,
        sequence: [],
    }),
}));

const mockFetchSpec = fetchSpec as jest.MockedFunction<typeof fetchSpec>;
const mockFetchBuilds = fetchAvailableBuilds as jest.MockedFunction<
    typeof fetchAvailableBuilds
>;
const mockFetchFlowCatalog = fetchFlowCatalog as jest.MockedFunction<
    typeof fetchFlowCatalog
>;

function mockRes() {
    const res: any = {};
    res.status = jest.fn().mockReturnValue(res);
    res.send = jest.fn().mockReturnValue(res);
    return res as Response & { status: jest.Mock; send: jest.Mock };
}
const req = (query: Record<string, string>) => ({ query }) as unknown as Request;

describe("gcrController", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        clearGcrDomainStatus();
        delete process.env.GCR_RETAIL_DOMAINS;
    });

    it("returns the flows of the role's usecase from the GCR build, with meta", async () => {
        mockFetchSpec.mockResolvedValue({
            flows: [
                {
                    flowId: "GCR_S01",
                    tags: ["GCR", "MANDATORY"],
                    meta: { order: 1, case: "S1" },
                    config: {},
                },
            ],
        });
        const res = mockRes();
        await getGcrFlows(req({ role: "seller" }), res);

        expect(mockFetchSpec).toHaveBeenCalledWith("ONDC:GCR", "1.0.0", {
            include: "flows",
            usecase: "GCR_SELLER",
        });
        expect(res.send).toHaveBeenCalledWith({
            data: {
                flows: [
                    {
                        id: "GCR_S01",
                        tags: ["GCR", "MANDATORY"],
                        sequence: [],
                        meta: { order: 1, case: "S1" },
                    },
                ],
            },
        });
    });

    it("rejects an unknown role", async () => {
        const res = mockRes();
        await getGcrFlows(req({ role: "gateway" }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockFetchSpec).not.toHaveBeenCalled();
    });

    it("returns the raw mock config of one flow", async () => {
        mockFetchSpec.mockResolvedValue({
            flows: [{ flowId: "GCR_B01", config: { steps: [] } }],
        });
        const res = mockRes();
        await getGcrPlaygroundFlowConfig(
            req({ role: "buyer", flowId: "GCR_B01" }),
            res,
        );
        expect(mockFetchSpec).toHaveBeenCalledWith("ONDC:GCR", "1.0.0", {
            include: "flows",
            usecase: "GCR_BUYER",
            flowId: "GCR_B01",
        });
        expect(res.send).toHaveBeenCalledWith({ steps: [] });
    });

    it("answers 404 when the flow or the build is missing", async () => {
        mockFetchSpec.mockResolvedValueOnce({ flows: [] });
        const res = mockRes();
        await getGcrPlaygroundFlowConfig(
            req({ role: "buyer", flowId: "nope" }),
            res,
        );
        expect(res.status).toHaveBeenCalledWith(404);

        mockFetchSpec.mockRejectedValueOnce({ response: { status: 404 } });
        const res2 = mockRes();
        await getGcrMeta(req({}), res2);
        expect(res2.status).toHaveBeenCalledWith(404);
    });

    describe("retail domains", () => {
        // a retail build as the db stores it: API paths, supported actions, L1
        const spec = (actions: string[], l1 = actions, paths = actions) => ({
            meta: {
                paths: Object.fromEntries(paths.map((a) => [`/${a}`, {}])),
                supportedActions: { "": ["search"], search: actions },
            },
            validations: {
                validations: {
                    _TESTS_: Object.fromEntries(l1.map((a) => [a, [{}]])),
                },
            },
        });
        const ALL = ["search", "on_search", "catalog_rejection"];
        let SPECS: Record<string, any>;

        beforeEach(() => {
            SPECS = {
                "ONDC:RET10@1.2.5": spec(ALL),
                "ONDC:RET12@1.2.5": spec(["search", "on_search"]),
                "ONDC:RET13@1.2.0": spec(ALL, ["search", "on_search"]),
                "ONDC:RET13@1.2.5": spec(ALL),
            };
            mockFetchFlowCatalog.mockResolvedValue({
                flows: [
                    { flowId: "GCR_S01", config: { steps: [{ api: "search" }, { api: "on_search" }] } },
                    { flowId: "GCR_S08", config: { steps: [{ api: "catalog_rejection" }] } },
                ],
            });
            mockFetchBuilds.mockResolvedValue([
                { key: "ONDC:GCR", version: [{ key: "1.0.0" }] },
                { key: "ONDC:RET10", version: [{ key: "1.2.5" }] },
                { key: "ONDC:RET12", version: [{ key: "1.2.5" }] },
                { key: "ONDC:RET13", version: [{ key: "1.2.0" }, { key: "1.2.5" }] },
                { key: "ONDC:RETINVL", version: [{ key: "1.0.0" }] },
                { key: "ONDC:TRV11", version: [{ key: "2.0.1" }] },
            ]);
            mockFetchSpec.mockImplementation(async (domain, version, params: any) => {
                if (domain === "ONDC:GCR") {
                    return params.include === "flows"
                        ? {
                              flows: [
                                  {
                                      meta: {
                                          catalogues: [
                                              "ONDC:RET10@1.2.5",
                                              "ONDC:RET12@1.2.5",
                                              "ONDC:RET13@1.2.0",
                                              "ONDC:RET13@1.2.5",
                                              "ONDC:RET14@1.2.5",
                                          ],
                                      },
                                  },
                              ],
                          }
                        : { meta: { domain } };
                }
                return SPECS[`${domain}@${version}`];
            });
        });

        it("offers what the deployed specs support and greys out the rest, with why", async () => {
            const res = mockRes();
            await getGcrMeta(req({}), res);

            const { data } = res.send.mock.calls[0][0];
            expect(data.retailDomains).toEqual([
                { key: "ONDC:RET10", version: ["1.2.5"] },
                { key: "ONDC:RET13", version: ["1.2.5"] },
            ]);
            // RET14 has a catalogue but is not deployed; TRV11 is not retail
            expect(data.unavailableDomains).toEqual([
                {
                    key: "ONDC:RET12",
                    version: "1.2.5",
                    reason: "its spec has no catalog_rejection yet",
                },
                {
                    key: "ONDC:RET13",
                    version: "1.2.0",
                    reason: "its spec has no L1 validations for catalog_rejection yet",
                },
                {
                    key: "ONDC:RETINVL",
                    version: "1.0.0",
                    reason: "GCR has no catalogue for it yet",
                },
            ]);
            expect(mockFetchSpec).toHaveBeenCalledWith("ONDC:RET12", "1.2.5", {
                include: "meta,validations",
            });
            expect(data.catalogRejectionErrors).toEqual({
                "ONDC:RET10@1.2.5": "message.errors",
                "ONDC:RET13@1.2.5": "message.errors",
            });
        });

        it("makes a domain available once a redeploy adds what it lacked", async () => {
            const res = mockRes();
            await getGcrMeta(req({}), res);
            expect(res.send.mock.calls[0][0].data.retailDomains).toHaveLength(2);

            SPECS["ONDC:RET12@1.2.5"] = spec(ALL);
            clearGcrDomainStatus(); // the cache would hold the old answer for a minute
            const res2 = mockRes();
            await getGcrMeta(req({}), res2);
            expect(res2.send.mock.calls[0][0].data.retailDomains).toContainEqual({
                key: "ONDC:RET12",
                version: ["1.2.5"],
            });
        });

        it("does not reuse a check in which a spec could not be read", async () => {
            const ret12 = SPECS["ONDC:RET12@1.2.5"];
            let failures = 1;
            mockFetchSpec.mockImplementation(async (domain, version, params: any) => {
                if (domain === "ONDC:GCR") {
                    return params.include === "flows"
                        ? { flows: [{ meta: { catalogues: ["ONDC:RET12@1.2.5"] } }] }
                        : { meta: { domain } };
                }
                if (failures-- > 0) throw new Error("db timeout");
                return ret12;
            });
            const first = mockRes();
            await getGcrMeta(req({}), first);
            expect(first.send.mock.calls[0][0].data.unavailableDomains).toContainEqual({
                key: "ONDC:RET12",
                version: "1.2.5",
                reason: "its spec could not be read",
            });

            const second = mockRes();
            await getGcrMeta(req({}), second);
            expect(mockFetchBuilds).toHaveBeenCalledTimes(2);
            expect(second.send.mock.calls[0][0].data.unavailableDomains).toContainEqual({
                key: "ONDC:RET12",
                version: "1.2.5",
                reason: "its spec has no catalog_rejection yet",
            });
        });

        it("reads the specs once a minute, not on every request", async () => {
            await getGcrMeta(req({}), mockRes());
            await getGcrMeta(req({}), mockRes());
            expect(mockFetchBuilds).toHaveBeenCalledTimes(1);
        });

        it("considers only GCR_RETAIL_DOMAINS when it is set", async () => {
            process.env.GCR_RETAIL_DOMAINS = "ONDC:RET12@1.2.5";
            const res = mockRes();
            await getGcrMeta(req({}), res);
            const { data } = res.send.mock.calls[0][0];
            expect(data.retailDomains).toEqual([]);
            expect(data.unavailableDomains.map((d: any) => d.key)).toEqual(["ONDC:RET12"]);
        });
    });

    it("finds where a domain's catalog_rejection carries its errors", () => {
        const l1 = (attr: string) => ({
            validations: {
                validations: {
                    _TESTS_: {
                        catalog_rejection: [
                            { _RETURN_: [{ _RETURN_: [{ attr, _RETURN_: "attr are present" }] }] },
                        ],
                    },
                },
            },
        });
        // RET10 checks them under message, RET13 1.2.5 at the top
        expect(rejectionErrorsAt(l1("$.message.errors[*].type"))).toBe("message.errors");
        expect(rejectionErrorsAt(l1("$.errors[*].type"))).toBe("errors");
        // no L1 paths to go by: the API schema
        const schema = (properties: any) => ({
            meta: {
                paths: {
                    "/catalog_rejection": {
                        post: {
                            requestBody: {
                                content: { "application/json": { schema: { properties } } },
                            },
                        },
                    },
                },
            },
        });
        expect(rejectionErrorsAt(schema({ context: {}, errors: {} }))).toBe("errors");
        expect(
            rejectionErrorsAt(schema({ message: { properties: { errors: {} } } })),
        ).toBe("message.errors");
    });

    it("names what a spec lacks for each action", () => {
        const spec = {
            meta: { paths: { "/search": {} }, supportedActions: { "": ["search", "init"] } },
            validations: { validations: { _TESTS_: { search: [{}] } } },
        };
        expect(specGaps(spec, ["search"])).toBeNull();
        expect(specGaps(spec, ["search", "catalog_rejection"])).toBe(
            "its spec has no catalog_rejection yet",
        );
        expect(specGaps(spec, ["init"])).toBe(
            "its spec has no API path or L1 validations for init yet",
        );
    });

    it("keeps the GCR build out of the scenario-testing domain list", async () => {
        mockFetchBuilds.mockResolvedValue([
            { key: "ONDC:RET10", version: [] },
            { key: "ONDC:GCR", version: [] },
        ]);
        const res = mockRes();
        await getScenarioFormData(req({}), res);
        expect(res.send).toHaveBeenCalledWith({
            domain: [{ key: "ONDC:RET10", version: [] }],
        });
    });
});
