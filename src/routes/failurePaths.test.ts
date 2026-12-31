import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { prisma } from "../db.js";
import { errorHandler } from "../middleware/errors.js";
import { incidentsRouter } from "./incidents.js";
import { computeSignature, webhookRouter } from "./webhook.js";

// Runs the real routers over HTTP with a fake DB and a local stand-in for
// Slack. No Gemini keys are configured, so triage fails without a network call.

const SECRET = "test-secret-value";

let api: http.Server;
let slack: http.Server;
let slackMessages: Array<{ blocks: any[] }> = [];
let slackStatus = 200;
let updateFails = false;

const DB_ERROR = new Error("Can't reach database server at secret-host");

const fakeIncidentTable = {
  findMany: async () => {
    throw DB_ERROR;
  },
  create: async ({ data }: any) => ({
    id: "incident-1",
    severity: "UNKNOWN",
    category: "UNKNOWN",
    summary: "",
    recommendedAction: null,
    triageError: null,
    ...data,
  }),
  update: async ({ where, data }: any) => {
    if (updateFails) throw DB_ERROR;
    return { id: where.id, ...data };
  },
};

function listen(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function urlOf(server: http.Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  Object.defineProperty(prisma, "incident", { value: fakeIncidentTable });

  slack = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      slackMessages.push(JSON.parse(body));
      res.writeHead(slackStatus).end("ok");
    });
  });
  await listen(slack);

  // Set after importing Prisma, which loads .env, so real credentials are never used.
  process.env.WEBHOOK_SECRET = SECRET;
  process.env.GEMINI_API_KEYS = "";
  process.env.SLACK_WEBHOOK_URL = urlOf(slack);
  process.env.PUBLIC_BASE_URL = "https://dashboard.example";

  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => void (req.rawBody = Buffer.from(buf)) }));
  app.use("/api/webhook", webhookRouter);
  app.use("/api/incidents", incidentsRouter);
  app.use(errorHandler);
  api = http.createServer(app);
  await listen(api);
});

after(() => {
  for (const server of [api, slack]) {
    server?.close();
    server?.closeAllConnections();
  }
});

beforeEach(() => {
  slackMessages = [];
  slackStatus = 200;
  updateFails = false;
});

function sendAlert(alert: Record<string, unknown>): Promise<Response> {
  const body = JSON.stringify(alert);
  return fetch(`${urlOf(api)}/api/webhook/incident`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature": computeSignature(Buffer.from(body), SECRET).toString("hex"),
    },
    body,
  });
}

test("a database error returns a generic 500 and the server keeps serving", async () => {
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${urlOf(api)}/api/incidents`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "Internal server error" });
  }
});

test("malformed JSON is still reported as a 400", async () => {
  const res = await fetch(`${urlOf(api)}/api/webhook/incident`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not json",
  });
  assert.equal(res.status, 400);
});

test("failed triage still posts an untriaged alert to Slack", async () => {
  const res = await sendAlert({ source: "datadog", title: "DB down", description: "<!channel> no connections" });

  assert.equal(res.status, 201);
  assert.match((await res.json()).triageError, /GEMINI_API_KEYS/);

  assert.equal(slackMessages.length, 1);
  const { blocks } = slackMessages[0];
  assert.equal(blocks[0].text.text, "⚠️ UNTRIAGED — DB down");
  const text = JSON.stringify(blocks);
  assert.match(text, /needs manual review/);
  assert.match(text, /&lt;!channel&gt; no connections/);
  assert.match(text, /https:\/\/dashboard\.example\/incidents\/incident-1/);
});

test("a long title is cut to Slack's 150-character header limit", async () => {
  await sendAlert({ title: "x".repeat(400) });
  assert.equal(slackMessages[0].blocks[0].text.text.length, 150);
});

test("Slack is still notified when saving the triage error fails", async () => {
  updateFails = true;
  const res = await sendAlert({ title: "DB down" });
  assert.equal(res.status, 500);
  assert.equal(slackMessages.length, 1);
});

test("a Slack failure does not fail the webhook", async () => {
  slackStatus = 500;
  const res = await sendAlert({ title: "DB down" });
  assert.equal(res.status, 201);
  assert.equal(slackMessages.length, 1);
});
