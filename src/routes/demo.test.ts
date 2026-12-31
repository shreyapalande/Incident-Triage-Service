import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { prisma } from "../db.js";
import { refreshDemoData } from "../demo/demoData.js";
import { DemoRateLimiter } from "../demo/rateLimiter.js";
import { errorHandler } from "../middleware/errors.js";
import { createDemoRouter } from "./demo.js";
import { incidentsRouter } from "./incidents.js";

// Real routers over HTTP with an in-memory table. No Gemini keys or Slack URL
// are configured, so nothing leaves the machine.

let rows: any[] = [];
const matches = (row: any, where: any = {}) =>
  Object.entries(where).every(([key, want]: [string, any]) =>
    want?.lt ? row[key] < want.lt : row[key] === want,
  );

const fakeIncidentTable = {
  findMany: async ({ where }: any) => rows.filter((r) => matches(r, where)),
  findUnique: async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null,
  create: async ({ data }: any) => {
    const row = { id: `new-${rows.length}`, status: "OPEN", triageError: null, createdAt: new Date(), ...data };
    rows.push(row);
    return row;
  },
  update: async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data),
  deleteMany: async ({ where }: any) => {
    const before = rows.length;
    rows = rows.filter((r) => !matches(r, where));
    return { count: before - rows.length };
  },
  createMany: async ({ data }: any) => {
    const fresh = data.filter((d: any) => !rows.some((r) => r.id === d.id));
    rows.push(...fresh);
    return { count: fresh.length };
  },
};

let server: http.Server;
let base: string;

before(async () => {
  Object.defineProperty(prisma, "incident", { value: fakeIncidentTable });
  process.env.GEMINI_API_KEYS = "";
  process.env.SLACK_WEBHOOK_URL = "";

  const app = express();
  app.use(express.json());
  app.use("/api/demo", createDemoRouter(new DemoRateLimiter({ perVisitorLimit: 2 })));
  app.use("/api/incidents", incidentsRouter);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => {
  server?.close();
  server?.closeAllConnections();
});

beforeEach(() => {
  process.env.DEMO_MODE = "true";
  rows = [
    { id: "real", isDemo: false, status: "OPEN", triageError: null, createdAt: new Date(0) },
    { id: "demo", isDemo: true, status: "OPEN", triageError: null, createdAt: new Date() },
  ];
});

const send = (body: unknown) =>
  fetch(`${base}/demo/alerts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("with demo mode off, no samples are offered and alerts can't be sent", async () => {
  process.env.DEMO_MODE = "false";
  assert.deepEqual(await (await fetch(`${base}/demo`)).json(), { enabled: false, samples: [] });
  assert.equal((await send({ sampleId: "slow-search" })).status, 404);
  assert.equal(rows.length, 2);
});

test("demo mode hides real incidents and won't resolve them", async () => {
  const list = await (await fetch(`${base}/incidents`)).json();
  assert.deepEqual(list.map((i: any) => i.id), ["demo"]);
  assert.equal((await fetch(`${base}/incidents/real`)).status, 404);
  assert.equal((await fetch(`${base}/incidents/real/resolve`, { method: "PATCH" })).status, 404);
  assert.equal(rows[0].status, "OPEN");
  assert.equal((await fetch(`${base}/incidents/demo/resolve`, { method: "PATCH" })).status, 200);
});

test("unknown samples are rejected without using up the limit; then the limit applies", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await send({ sampleId: "nope" })).status, 400);

  // Visitor text is ignored, and the raw triage error isn't exposed.
  const first = await send({ sampleId: "slow-search", title: "visitor text" });
  assert.equal(first.status, 201);
  const incident = await first.json();
  assert.equal(incident.isDemo, true);
  assert.equal(incident.title, "Search p95 latency at 2.4s");
  assert.doesNotMatch(incident.triageError, /GEMINI/);

  assert.equal((await send({ sampleId: "slow-search" })).status, 201);
  const limited = await send({ sampleId: "slow-search" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.match((await limited.json()).error, /Try again in/);
});

test("refresh deletes only expired demo rows and restores the seeds once", async () => {
  rows.push({ id: "expired", isDemo: true, createdAt: new Date(0) });
  await refreshDemoData();
  await refreshDemoData();

  const ids = rows.map((r) => r.id);
  assert.ok(ids.includes("real") && ids.includes("demo"));
  assert.ok(!ids.includes("expired"));
  assert.equal(ids.filter((id) => id.startsWith("demo-seed-")).length, 4);
});
