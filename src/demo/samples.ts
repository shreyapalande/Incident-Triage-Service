export interface SampleAlert {
  id: string;
  source: string;
  title: string;
  description: string;
}

/** Alerts a visitor can send. Fixed presets, so nobody can post their own text publicly. */
export const SAMPLE_ALERTS: SampleAlert[] = [
  {
    id: "checkout-errors",
    source: "datadog",
    title: "Checkout API error rate at 38%",
    description:
      "POST /checkout has returned 500 for 38% of requests over the last 10 minutes, up from 0.2%. Logs show connection pool timeouts to the orders database.",
  },
  {
    id: "public-bucket",
    source: "aws-guardduty",
    title: "Storage bucket with customer exports is publicly readable",
    description:
      "Bucket policy changed 3 hours ago and now allows anonymous reads. The bucket holds weekly customer export files. Access logs have not been reviewed yet.",
  },
  {
    id: "late-pipeline",
    source: "airflow",
    title: "Nightly revenue pipeline is 4 hours late",
    description:
      "The load_revenue task has retried 6 times on a schema mismatch. Finance dashboards are showing yesterday's figures. No customer-facing systems are affected.",
  },
  {
    id: "slow-search",
    source: "grafana",
    title: "Search p95 latency at 2.4s",
    description:
      "Search p95 latency rose from 400ms to 2.4s after the 14:00 deploy. Error rate is normal and other endpoints are unaffected.",
  },
  {
    id: "vague-panic",
    source: "slack-form",
    title: "URGENT everything is broken!!!",
    description: "please fix asap!!! this is really really bad",
  },
];

/** Pre-written incidents that keep the dashboard populated. Not Gemini output. */
export const SEED_INCIDENTS = [
  {
    id: "demo-seed-replica-lag",
    minutesAgo: 12,
    source: "datadog",
    title: "Read replica lag at 45 seconds",
    description: "Replica lag rose from 2s to 45s. The primary is healthy.",
    severity: "MEDIUM",
    category: "infra",
    summary:
      "A read replica is 45 seconds behind the primary, up from a typical 2 seconds. The primary is healthy, but reads served from this replica may be stale.",
    recommendedAction:
      "Check the replica for long-running queries and I/O saturation, and route freshness-sensitive reads to the primary.",
    status: "OPEN",
  },
  {
    id: "demo-seed-login-attempts",
    minutesAgo: 47,
    source: "cloudflare",
    title: "Spike in failed admin logins from one IP range",
    description: "1,200 failed admin logins in 15 minutes from a single /24. No successful logins.",
    severity: "HIGH",
    category: "security",
    summary:
      "Around 1,200 failed admin logins came from a single IP range in 15 minutes, which is consistent with credential stuffing. No successful login has been seen.",
    recommendedAction:
      "Block the IP range at the edge, then confirm that every admin account has MFA enabled.",
    status: "OPEN",
  },
  {
    id: "demo-seed-payments-down",
    minutesAgo: 130,
    source: "pagerduty",
    title: "All card payments failing",
    description: "Every card payment has failed for 8 minutes after a certificate expired.",
    severity: "CRITICAL",
    category: "infra",
    summary:
      "All card payments failed for 8 minutes because the TLS certificate used to reach the payment provider had expired. Every customer at checkout was affected.",
    recommendedAction: "Renew and deploy the certificate, then replay the queued payments.",
    status: "RESOLVED",
  },
  {
    id: "demo-seed-stale-cache",
    minutesAgo: 300,
    source: "grafana",
    title: "Internal admin dashboard showing stale data",
    description: "The internal analytics page is about 10 minutes behind.",
    severity: "LOW",
    category: "data",
    summary:
      "An internal analytics page is about 10 minutes behind live data. No customer-facing systems are affected.",
    recommendedAction: "Check the cache refresh job during working hours.",
    status: "RESOLVED",
  },
];
