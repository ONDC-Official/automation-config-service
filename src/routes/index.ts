import { Router } from "express";
import uiRoutes from "./uiRoutes";
import apiServiceRoutes from "./apiServiceRoutes";
import mockRoutes from "./mockRoutes";
import protocolRoutes from "./protocolRoutes";
import gcrRoutes from "./gcrRoutes";

const router = Router();

router.get("/health", (_req, res) => res.json({ status: "ok" }));

router.use("/ui", uiRoutes);
router.use("/api-service", apiServiceRoutes);
router.use("/mock", mockRoutes);
router.use("/protocol", protocolRoutes);
router.use("/gcr", gcrRoutes);

export default router;
