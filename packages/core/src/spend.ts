export type SpendChoice = "24h" | "7d" | "30d" | "90d" | "custom";
export type SpendBucket = "hour" | "day";

export interface SpendPeriod {
  choice: SpendChoice;
  fromMs: number;
  toMs: number;
  bucket: SpendBucket;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const SPEND_SERIES_MAX = 90;

export function computeUsd(computeSeconds: number, usdPerHour: number): number {
  if (computeSeconds <= 0 || usdPerHour <= 0) return 0;
  return (computeSeconds / 3600) * usdPerHour;
}

export function resolveSpendPeriod(
  params: { period?: string; from?: string; to?: string },
  nowMs: number,
): SpendPeriod {
  const raw = params.period;
  if (raw === "24h") {
    return { choice: "24h", fromMs: nowMs - DAY_MS, toMs: nowMs, bucket: "hour" };
  }
  if (raw === "30d") {
    return { choice: "30d", fromMs: nowMs - 30 * DAY_MS, toMs: nowMs, bucket: "day" };
  }
  if (raw === "90d") {
    return { choice: "90d", fromMs: nowMs - 90 * DAY_MS, toMs: nowMs, bucket: "day" };
  }
  if (raw === "custom" && params.from && params.to) {
    const fromParsed = Date.parse(`${params.from}T00:00:00.000Z`);
    const toParsed = Date.parse(`${params.to}T23:59:59.999Z`);
    if (Number.isFinite(fromParsed) && Number.isFinite(toParsed) && toParsed >= fromParsed) {
      const span = toParsed - fromParsed;
      return {
        choice: "custom",
        fromMs: fromParsed,
        toMs: Math.min(toParsed + 1, fromParsed + SPEND_SERIES_MAX * DAY_MS),
        bucket: span <= 2 * DAY_MS ? "hour" : "day",
      };
    }
  }
  return { choice: "7d", fromMs: nowMs - 7 * DAY_MS, toMs: nowMs, bucket: "day" };
}
