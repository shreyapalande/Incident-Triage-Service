import { test } from "node:test";
import assert from "node:assert/strict";
import { DemoRateLimiter } from "./rateLimiter.js";

test("limits each visitor separately and frees up as the window slides", () => {
  let now = 0;
  const limiter = new DemoRateLimiter({ perVisitorLimit: 2, perVisitorWindowMs: 1000, now: () => now });

  assert.equal(limiter.take("a").allowed, true);
  now = 400;
  assert.equal(limiter.take("a").allowed, true);
  assert.deepEqual(limiter.take("a"), { allowed: false, scope: "visitor", retryAfterSeconds: 1 });
  assert.equal(limiter.take("b").allowed, true);

  now = 1000; // only the first request has expired
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("a").allowed, false);
});

test("caps total requests across visitors until the global window passes", () => {
  let now = 0;
  const limiter = new DemoRateLimiter({ globalLimit: 2, globalWindowMs: 10_000, now: () => now });

  limiter.take("a");
  limiter.take("b");
  assert.deepEqual(limiter.take("c"), { allowed: false, scope: "global", retryAfterSeconds: 10 });

  now = 10_000;
  assert.equal(limiter.take("c").allowed, true);
});
