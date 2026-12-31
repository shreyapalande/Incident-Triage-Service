import { Router } from "express";
import type { Incident } from "@prisma/client";
import { prisma } from "../db.js";
import { isDemoMode } from "../demo/demoMode.js";
import { asyncHandler } from "../middleware/errors.js";

export const incidentsRouter = Router();

/** On a public demo, only demo rows may be read or changed - never a real alert. */
function visibleOnly(): { isDemo?: true } {
  return isDemoMode() ? { isDemo: true } : {};
}

/** Hides raw provider errors from demo visitors. The full error is still logged and stored. */
export function toPublicIncident(incident: Incident): Incident {
  if (!isDemoMode() || !incident.triageError) return incident;
  return { ...incident, triageError: "The AI service was unavailable. Please try again shortly." };
}

incidentsRouter.get("/", asyncHandler(async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const incidents = await prisma.incident.findMany({
    where: { ...(status ? { status } : {}), ...visibleOnly() },
    orderBy: { createdAt: "desc" },
  });
  res.json(incidents.map(toPublicIncident));
}));

incidentsRouter.get("/:id", asyncHandler(async (req, res) => {
  const incident = await prisma.incident.findUnique({
    where: { id: req.params.id, ...visibleOnly() },
  });
  if (!incident) return res.status(404).json({ error: "Incident not found" });
  res.json(toPublicIncident(incident));
}));

incidentsRouter.patch("/:id/resolve", asyncHandler(async (req, res) => {
  const incident = await prisma.incident.findUnique({
    where: { id: req.params.id, ...visibleOnly() },
  });
  if (!incident) return res.status(404).json({ error: "Incident not found" });

  const updated = await prisma.incident.update({
    where: { id: req.params.id },
    data: { status: "RESOLVED", resolvedAt: new Date() },
  });
  res.json(toPublicIncident(updated));
}));
