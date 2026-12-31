import type { Incident } from "@prisma/client";
import type { Logger } from "pino";
import { logger as baseLogger } from "../logger.js";

const SEVERITY_EMOJI: Record<string, string> = {
  CRITICAL: "🔴",
  HIGH: "🟠",
  MEDIUM: "🟡",
  LOW: "🟢",
  UNKNOWN: "⚪",
};

/** Slack rejects the whole message if header text exceeds this. */
const SLACK_HEADER_MAX = 150;
const SLACK_TIMEOUT_MS = 5_000;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Keeps raw alert text from being read as Slack markup, e.g. `<!channel>`. */
function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function postToSlack(incident: Incident, log: Logger = baseLogger): Promise<void> {
  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) {
    log.warn(
      { event: "slack_post_result", incidentId: incident.id, result: "skipped" },
      "SLACK_WEBHOOK_URL not set - skipping Slack notification",
    );
    return;
  }

  const baseUrl = process.env.PUBLIC_BASE_URL;
  const dashboardLink = baseUrl ? `${baseUrl}/incidents/${incident.id}` : undefined;
  const untriaged = incident.triageError !== null;
  const emoji = SEVERITY_EMOJI[incident.severity] ?? SEVERITY_EMOJI.UNKNOWN;
  const heading = untriaged ? "⚠️ UNTRIAGED" : `${emoji} ${incident.severity}`;
  const body = untriaged
    ? `*Automatic triage failed - needs manual review.*\n${escapeMrkdwn(truncate(incident.description ?? "No description provided.", 500))}`
    : `*Summary:*\n${incident.summary}`;

  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: truncate(`${heading} — ${incident.title}`, SLACK_HEADER_MAX) },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Source:*\n${incident.source}` },
        { type: "mrkdwn", text: `*Category:*\n${incident.category}` },
      ],
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: body },
    },
    ...(incident.recommendedAction
      ? [
          {
            type: "section",
            text: { type: "mrkdwn", text: `*Recommended action:*\n${incident.recommendedAction}` },
          },
        ]
      : []),
    ...(dashboardLink
      ? [
          {
            type: "context",
            elements: [{ type: "mrkdwn", text: `<${dashboardLink}|View in dashboard>` }],
          },
        ]
      : []),
  ];

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ blocks }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Slack webhook failed: ${res.status} ${await res.text()}`);
  }
}
