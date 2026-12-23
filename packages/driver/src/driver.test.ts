import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SandboxId } from "@factory/core";
import { parseLine } from "@factory/events";
import { LocalSandboxProvider, writeFakeAcpAgent } from "@factory/testing";
import { describe, expect, it } from "vitest";
import { DriverHost } from "./host.js";

describe("@factory/driver integration", () => {
  it("runs a detached turn, invokes report-mcp, supports reattach without duplicates, lens, and exec-command", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-driver-it-"));
    const provider = new LocalSandboxProvider(path.join(tmp, "sb"));
    const sandboxId = SandboxId.parse("sb-it-1");
    await provider.create({
      id: sandboxId,
      name: "it",
      role: "job",
      source: { kind: "base-image", image: "local" },
    });
    const paths = provider.pathsFor(sandboxId);
    // Initialize a real git repo inside workspace/repo so lens diff/tree/file work.
    execFileSync("git", ["init", "-b", "main"], { cwd: paths.repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: paths.repoDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: paths.repoDir });
    fs.writeFileSync(path.join(paths.repoDir, "README.md"), "# Demo\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: paths.repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: paths.repoDir });
    fs.writeFileSync(path.join(paths.repoDir, "README.md"), "# Demo\nUpdated\n", "utf8");

    const host = new DriverHost(provider, sandboxId, {
      paths,
      nodeBin: process.execPath,
    });

    try {
      await host.install();
      const fakeAgent = writeFakeAcpAgent(path.join(tmp, "agent"), "pr");
      await host.putInput({
        turnId: "turn-1",
        jobId: "job-1",
        jobKey: "DASH-1",
        harness: "claude",
        model: "claude-sonnet-4-6",
        prompt: "Update README",
        sessionId: null,
        secretsToScrub: ["supersecretvalue123"],
        commandOverride: { command: process.execPath, args: [fakeAgent] },
      });

      const started = await host.start("turn-1");
      expect(started.pid).toBeGreaterThan(0);

      const firstPass: string[] = [];
      await host.follow("turn-1", 0, (line) => firstPass.push(line), { maxDurationMs: 10_000 });
      const events = firstPass.map((l) => parseLine(l));
      expect(events.some((e) => e.type === "turn.started")).toBe(true);
      expect(events.some((e) => e.type === "stage.reported")).toBe(true);
      expect(events.some((e) => e.type === "assessment.reported")).toBe(true);
      expect(events.some((e) => e.type === "pr.requested")).toBe(true);
      expect(events.some((e) => e.type === "usage.reported")).toBe(true);
      const ended = events.find((e) => e.type === "turn.ended");
      expect(ended && "outcome" in ended.p ? ended.p.outcome : null).toBe("pr_requested");

      // Reattaching after the latest seq produces zero duplicate lines.
      const lastSeq = events.at(-1)!.seq;
      const secondPass: string[] = [];
      await host.follow("turn-1", lastSeq, (line) => secondPass.push(line), { maxDurationMs: 2_000 });
      expect(secondPass).toEqual([]);

      // Lens diff/tree/file
      const diff = await host.lens("diff");
      expect(diff.files).toHaveLength(1);
      expect(diff.files[0]?.path).toBe("README.md");
      const tree = await host.lens("tree");
      expect(tree.entries.some((e) => e.path === "README.md")).toBe(true);
      const file = await host.lens("file", { path: "README.md" });
      expect(file.content).toContain("Updated");

      // Command box secret scrubbing
      const cmdRes = await host.execCommand("echo sk-1234567890abcdefghijklmnop");
      expect(cmdRes.exitCode).toBe(0);
      expect(cmdRes.output).toContain("[REDACTED]");
      expect(cmdRes.output).not.toContain("sk-1234567890abcdefghijklmnop");
    } finally {
      provider.cleanupAll();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles steering control during an active turn", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-driver-steer-"));
    const provider = new LocalSandboxProvider(path.join(tmp, "sb"));
    const sandboxId = SandboxId.parse("sb-steer-1");
    await provider.create({
      id: sandboxId,
      name: "steer",
      role: "job",
      source: { kind: "base-image", image: "local" },
    });
    const paths = provider.pathsFor(sandboxId);
    const host = new DriverHost(provider, sandboxId, { paths, nodeBin: process.execPath });

    try {
      await host.install();
      const fakeAgent = writeFakeAcpAgent(path.join(tmp, "agent"), "slow_stream");
      await host.putInput({
        turnId: "turn-s1",
        jobId: "job-s1",
        jobKey: "DASH-2",
        harness: "opencode",
        model: null,
        prompt: "Slow task",
        sessionId: null,
        commandOverride: { command: process.execPath, args: [fakeAgent] },
      });
      await host.start("turn-s1");
      await new Promise((r) => setTimeout(r, 250));
      await host.sendControl("turn-s1", {
        id: "ctrl-1",
        kind: "steer",
        text: "Change approach",
        createdAt: new Date().toISOString(),
      });
      const lines: string[] = [];
      await host.follow("turn-s1", 0, (l) => lines.push(l), { maxDurationMs: 10_000 });
      const events = lines.map((l) => parseLine(l));
      const ended = events.find((e) => e.type === "turn.ended");
      expect(ended && "outcome" in ended.p ? ended.p.outcome : null).toBe("steered");
    } finally {
      provider.cleanupAll();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
