import { Router } from "express";
import validateRequiredParams from "../middleware/index";
import {
    getGcrFlows,
    getGcrMeta,
    getGcrPlaygroundFlowConfig,
} from "../controllers/gcrController";

const router = Router();

router.get("/meta", getGcrMeta);
router.get("/ui/flow", validateRequiredParams(["role"]), getGcrFlows);
router.get(
    "/mock/playground",
    validateRequiredParams(["role", "flowId"]),
    getGcrPlaygroundFlowConfig,
);

export default router;
