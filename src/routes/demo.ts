import { Router } from "express";
import { prisma } from "../db.js";
import { isDemoMode } from "../demo/demoMode.js";
import { DemoRateLimiter } from "../demo/rateLimiter.js";
import { SAMPLE_ALERTS } from "../demo/samples.js";
import { correlationId } from "../middleware/correlationId.js";
import { asyncHandler } from "../middleware/errors.js";
import { processIncident } from "./processIncident.js";
import { toPublicIncident } from "./incidents.js";

export function createDemoRouter(limiter = new DemoRateLimiter()): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    const enabled = isDemoMode();
    res.json({ enabled, samples: enabled ? SAMPLE_ALERTS : [] });
  });

  /** Runs a preset alert through the real pipeline. Takes only a preset id, never visitor text. */
  router.post(
    "/alerts",
    correlationId,
    asyncHandler(async (req, res) => {
      if (!isDemoMode()) return res.status(404).json({ error: "Not found" });

      const sample = SAMPLE_ALERTS.find((s) => s.id === req.body?.sampleId);
      if (!sample) return res.status(400).json({ error: "Unknown sample alert" });

      const decision = limiter.take(req.ip ?? "unknown");
      if (!decision.allowed) {
        req.log!.warn({ event: "demo_rate_limited", scope: decision.scope }, "Demo alert rate-limited");
        const minutes = Math.ceil(decision.retryAfterSeconds / 60);
        return res
          .status(429)
          .set("Retry-After", String(decision.retryAfterSeconds))
          .json({
            error:
              decision.scope === "visitor"
                ? `You've used all your demo alerts for now. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
                : "The demo has reached its daily limit. You can still browse the existing incidents.",
          });
      }

      const { source, title, description } = sample;
      const alert = { source, title, description, rawPayload: { source, title, description } };
      const incident = await prisma.incident.create({ data: { ...alert, isDemo: true } });
      const processed = await processIncident(incident, alert, req.log!);
      return res.status(201).json(toPublicIncident(processed));
    }),
  );

  return router;
}
