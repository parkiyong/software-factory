import fs from "node:fs";
import path from "node:path";

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readOwnerPid(turnDir: string): number | null {
  const lockPath = path.join(turnDir, "owner.pid");
  if (!fs.existsSync(lockPath)) return null;
  const raw = fs.readFileSync(lockPath, "utf8").trim();
  const pid = Number.parseInt(raw, 10);
  if (!Number.isInteger(pid) || !isPidAlive(pid)) return null;
  return pid;
}

export function claimTurn(turnDir: string, pid = process.pid): { claimed: boolean; ownerPid: number } {
  fs.mkdirSync(turnDir, { recursive: true });
  const existing = readOwnerPid(turnDir);
  if (existing !== null && existing !== pid) {
    return { claimed: false, ownerPid: existing };
  }
  const lockPath = path.join(turnDir, "owner.pid");
  fs.writeFileSync(lockPath, `${pid}\n`, "utf8");
  return { claimed: true, ownerPid: pid };
}

export function releaseTurn(turnDir: string, pid = process.pid): void {
  const lockPath = path.join(turnDir, "owner.pid");
  if (!fs.existsSync(lockPath)) return;
  const raw = fs.readFileSync(lockPath, "utf8").trim();
  if (raw === String(pid)) {
    fs.unlinkSync(lockPath);
  }
}
