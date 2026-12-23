import fs from "node:fs";
import path from "node:path";
import { readOwnerPid } from "./claim.js";

export async function followLog(
  turnDir: string,
  afterSeq: number,
  opts: { maxDurationMs?: number; pollMs?: number; write?: (line: string) => void } = {},
): Promise<number> {
  const logPath = path.join(turnDir, "events.jsonl");
  const maxDurationMs = opts.maxDurationMs ?? 10 * 60_000;
  const pollMs = opts.pollMs ?? 100;
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const deadline = Date.now() + maxDurationMs;
  let cursor = afterSeq;
  let idleAfterExit = 0;
  let startupWait = 0;

  const drain = (): void => {
    if (!fs.existsSync(logPath)) return;
    const content = fs.readFileSync(logPath, "utf8");
    const lines = content.split("\n");
    // Ignore incomplete trailing line when file doesn't end with newline.
    const complete = lines.slice(0, -1);
    for (const line of complete) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as { seq?: number };
        if (typeof parsed.seq === "number" && parsed.seq > cursor) {
          write(line);
          cursor = parsed.seq;
        }
      } catch {
        // Skip corrupt line defensively.
      }
    }
  };

  while (Date.now() < deadline) {
    drain();

    const doneMarker = path.join(turnDir, "done");
    const hasDone = fs.existsSync(doneMarker);
    const hasLog = fs.existsSync(logPath);
    const ownerAlive = readOwnerPid(turnDir) !== null;

    if (hasDone) {
      drain();
      idleAfterExit++;
      if (idleAfterExit >= 2) break;
    } else if (!ownerAlive && !hasLog) {
      startupWait++;
      if (startupWait >= 15) break;
    } else if (!ownerAlive) {
      idleAfterExit++;
      if (idleAfterExit >= 3) break;
    } else {
      idleAfterExit = 0;
      startupWait = 0;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }

  drain();
  return cursor;
}
