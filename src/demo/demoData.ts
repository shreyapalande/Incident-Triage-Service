import { prisma } from "../db.js";
import { logger } from "../logger.js";
import { SEED_INCIDENTS } from "./samples.js";

export const DEMO_RETENTION_MS = 24 * 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Deletes demo incidents older than a day and restores any missing seeds.
 * Only ever touches rows with isDemo set, so real incidents are never deleted.
 */
export async function refreshDemoData(now = Date.now()): Promise<void> {
  const { count: deleted } = await prisma.incident.deleteMany({
    where: { isDemo: true, createdAt: { lt: new Date(now - DEMO_RETENTION_MS) } },
  });

  const { count: seeded } = await prisma.incident.createMany({
    data: SEED_INCIDENTS.map(({ minutesAgo, ...seed }) => {
      const createdAt = new Date(now - minutesAgo * 60_000);
      return {
        ...seed,
        rawPayload: { source: seed.source, title: seed.title, description: seed.description },
        isDemo: true,
        createdAt,
        resolvedAt: seed.status === "RESOLVED" ? createdAt : null,
      };
    }),
    skipDuplicates: true,
  });

  logger.info({ event: "demo_data_refreshed", deleted, seeded }, "Demo data refreshed");
}

/**
 * Refreshes now and then hourly. Expiring rows by age, rather than on a daily
 * timer, still works on hosts that put idle services to sleep.
 */
export function startDemoDataRefresh(): void {
  const run = () =>
    refreshDemoData().catch((err) =>
      logger.error(
        { event: "demo_data_refresh_failed", err: err instanceof Error ? err.message : String(err) },
        "Demo data refresh failed",
      ),
    );
  void run();
  setInterval(run, REFRESH_INTERVAL_MS).unref();
}
