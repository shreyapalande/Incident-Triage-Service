import type { Incident } from "@prisma/client";
import type { Logger } from "pino";
import { prisma } from "../db.js";
import { postToSlack } from "../slack/postToSlack.js";
import { triageIncident, TriageError } from "../triage/triageIncident.js";
import type { NewIncidentData } from "./idempotency.js";

/** Posts to Slack and logs the outcome. Never throws - a Slack failure must not fail the webhook. */
async function notifySlack(incident: Incident, log: Logger): Promise<void> {
  log.info({ event: "slack_post_attempted", incidentId: incident.id }, "Posting incident to Slack");
  try {
    await postToSlack(incident, log);
    log.info(
      { event: "slack_post_result", incidentId: incident.id, result: "success" },
      "Slack post succeeded",
    );
  } catch (err) {
    log.error(
      {
        event: "slack_post_result",
        incidentId: incident.id,
        result: "failure",
        err: err instanceof Error ? err.message : String(err),
      },
      "Slack post failed",
    );
  }
}

/**
 * Triages an already-persisted incident, saves the outcome and notifies Slack.
 * Shared by the signed webhook and the public demo. A triage failure is
 * recorded on the incident rather than thrown.
 */
export async function processIncident(
  incident: Incident,
  alert: NewIncidentData,
  log: Logger,
): Promise<Incident> {
  try {
    log.info(
      { event: "triage_call_started", incidentId: incident.id },
      "Triage call started",
    );
    const triageStart = Date.now();
    const { result: triage, attempts, retryTimeMs } = await triageIncident({ ...alert, log });
    const triageLatencyMs = Date.now() - triageStart;
    log.info(
      {
        event: "triage_call_completed",
        incidentId: incident.id,
        latencyMs: triageLatencyMs,
        severity: triage.severity,
        category: triage.category,
        attempts,
        retryTimeMs,
      },
      "Triage call completed",
    );

    const updated = await prisma.incident.update({
      where: { id: incident.id },
      data: {
        severity: triage.severity,
        category: triage.category,
        summary: triage.summary,
        recommendedAction: triage.recommendedAction,
      },
    });
    log.info(
      { event: "db_write_result", operation: "update", incidentId: incident.id },
      "Incident updated with triage result",
    );

    await notifySlack(updated, log);

    return updated;
  } catch (err) {
    log.error(
      {
        event: "triage_call_failed",
        incidentId: incident.id,
        err: err instanceof Error ? err.message : String(err),
        ...(err instanceof TriageError
          ? { attempts: err.attempts, retryTimeMs: err.retryTimeMs }
          : {}),
      },
      "Triage call failed",
    );
    const triageError = err instanceof Error ? err.message : "Unknown triage error";

    // Notify before the DB write, so the alert still reaches a human if the
    // database is what failed.
    await notifySlack({ ...incident, triageError }, log);

    const failed = await prisma.incident.update({
      where: { id: incident.id },
      data: { triageError },
    });
    log.info(
      { event: "db_write_result", operation: "update", incidentId: incident.id },
      "Incident updated with triage error",
    );
    return failed;
  }
}
