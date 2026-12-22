import { Router } from "express";
import {
  getFlows,
  getScenarioFormData,
  getReportingStatus,
} from "../controllers/uiController";
import validateRequiredParams from "../middleware/index";
import { getFdSampleDeclarations, postFdFlows } from "../controllers/fdController";

const router = Router();

router.get(
  "/flow",
  validateRequiredParams(["domain", "version", "usecase"]),
  getFlows
);
router.get(
  "/reporting",
  validateRequiredParams(["domain", "version"]),
  getReportingStatus
);
router.get("/senario", getScenarioFormData);
// FLOWGEN: the two routes added on top of the PR. Handlers in controllers/fdController.ts.
// FD: flows generated from the participant's capability declaration, not stored fixed flows.
router.post("/fd/flows", postFdFlows);
router.get("/fd/declarations/samples", getFdSampleDeclarations);

export default router;
