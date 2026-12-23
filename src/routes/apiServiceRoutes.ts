import { Router } from "express";
import { getSupportedActions } from "../controllers/apiServiceController";
import { getFdRoutes } from "../controllers/fdController";
import validateRequiredParams from "../middleware/index";

const router = Router();

router.get(
  "/supportedActions",
  validateRequiredParams(["domain", "version"]),
  getSupportedActions
);

router.get(
  "/fdRoutes",
  validateRequiredParams(["domain", "version"]),
  getFdRoutes
);

export default router;
