export interface LeaseBuildResult<T> {
  value: T;
  adopted: boolean;
}

/**
 * Coordinates snapshot builds under a lease with periodic heartbeats so concurrent
 * triggers never build the same image twice and abandoned leases recover automatically.
 */
export async function buildUnderLease<T>(params: {
  ownerId: string;
  tryClaim: () => Promise<{ claimed: boolean; adopted: boolean }>;
  heartbeat: () => Promise<void>;
  build: () => Promise<T>;
  finish: (result: { ok: true; value: T } | { ok: false; error: string }) => Promise<void>;
  heartbeatMs?: number;
}): Promise<LeaseBuildResult<T> | null> {
  const claim = await params.tryClaim();
  if (!claim.claimed) return null;

  const timer = setInterval(() => {
    void params.heartbeat().catch(() => {});
  }, params.heartbeatMs ?? 30_000);

  try {
    const value = await params.build();
    await params.finish({ ok: true, value });
    return { value, adopted: claim.adopted };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await params.finish({ ok: false, error: message });
    throw err;
  } finally {
    clearInterval(timer);
  }
}
