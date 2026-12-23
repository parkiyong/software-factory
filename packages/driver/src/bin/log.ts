import fs from "node:fs";
import path from "node:path";
import { encodeLine, type AgentEventType, type PayloadOf } from "@factory/events";

export function scrubSecrets(input: string, secrets: readonly string[]): string {
  let out = input;
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  // Redact common token shapes defensively.
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/g, "[REDACTED]");
  return out;
}

export class LogWriter {
  private seq = 0;
  private readonly logPath: string;

  constructor(
    turnDir: string,
    private readonly secrets: readonly string[] = [],
  ) {
    fs.mkdirSync(turnDir, { recursive: true });
    this.logPath = path.join(turnDir, "events.jsonl");
    if (fs.existsSync(this.logPath)) {
      const existing = fs.readFileSync(this.logPath, "utf8").trim();
      if (existing) {
        const last = existing.split("\n").at(-1);
        if (last) {
          try {
            const parsed = JSON.parse(last) as { seq?: number };
            if (typeof parsed.seq === "number") this.seq = parsed.seq;
          } catch {
            // Start after counted lines if trailing line was partial.
            this.seq = existing.split("\n").length;
          }
        }
      }
    }
  }

  append<T extends AgentEventType>(type: T, payload: PayloadOf<T>): number {
    this.seq += 1;
    const raw = encodeLine(this.seq, new Date().toISOString(), type, payload);
    const scrubbed = scrubSecrets(raw, this.secrets);
    fs.appendFileSync(this.logPath, `${scrubbed}\n`, "utf8");
    return this.seq;
  }

  currentSeq(): number {
    return this.seq;
  }
}
