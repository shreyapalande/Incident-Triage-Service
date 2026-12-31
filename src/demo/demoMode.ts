/** Read at request time so tests can toggle it. */
export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === "true";
}
