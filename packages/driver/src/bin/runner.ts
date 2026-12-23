import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TurnOutcome } from "@factory/core";
import { clip, PREVIEW_MAX, TEXT_MAX } from "@factory/events";
import type { ControlMessage, TurnInput } from "../protocol.js";
import { claimTurn, releaseTurn } from "./claim.js";
import { HARNESS_PROFILES } from "./harness.js";
import { LogWriter } from "./log.js";
import { startReportSocket } from "./report-socket.js";

function readPendingControls(controlDir: string): ControlMessage[] {
  if (!fs.existsSync(controlDir)) return [];
  const files = fs.readdirSync(controlDir).filter((f) => f.endsWith(".json")).sort();
  const messages: ControlMessage[] = [];
  for (const file of files) {
    const full = path.join(controlDir, file);
    try {
      const msg = JSON.parse(fs.readFileSync(full, "utf8")) as ControlMessage;
      messages.push(msg);
      fs.unlinkSync(full);
    } catch {
      // Ignore malformed/in-flight file until complete.
    }
  }
  return messages;
}

/**
 * Minimal stdio JSON-RPC ACP runner driving the child harness process with
 * factory-report MCP injected on session/new or session/load.
 */
export async function runDriverTurn(
  turnDir: string,
  repoDir: string,
  reportMcpBin: string,
): Promise<TurnOutcome> {
  const claim = claimTurn(turnDir);
  if (!claim.claimed) {
    return "failed";
  }

  const inputPath = path.join(turnDir, "input.json");
  if (!fs.existsSync(inputPath)) {
    releaseTurn(turnDir);
    return "failed";
  }

  const input = JSON.parse(fs.readFileSync(inputPath, "utf8")) as TurnInput;
  // Spend input.json immediately so credentials do not linger on disk inside the sandbox.
  fs.unlinkSync(inputPath);

  const log = new LogWriter(turnDir, input.secretsToScrub ?? []);
  const controlDir = path.join(turnDir, "control");
  fs.mkdirSync(controlDir, { recursive: true });

  let requestedQuestion = false;
  let requestedPr = false;
  let outcome: TurnOutcome = "completed";
  let activeSessionId: string | null = input.sessionId;
  let errorMsg: string | undefined;

  const socket = await startReportSocket(turnDir, log, {
    onQuestion: () => {
      requestedQuestion = true;
    },
    onPrRequested: () => {
      requestedPr = true;
    },
  });

  const profile = HARNESS_PROFILES[input.harness];
  const command = input.commandOverride?.command ?? profile.command;
  const args = input.commandOverride?.args ?? [...profile.args];
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? "/home/runner",
    ...profile.buildEnv(input.env ?? {}, input.model),
    FACTORY_REPORT_SOCKET: socket.socketPath,
  };

  log.append("turn.started", {
    harness: input.harness,
    model: input.model,
    sessionId: activeSessionId,
  });

  const child = spawn(command, args, {
    cwd: repoDir,
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextRpcId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const failPending = (err: Error): void => {
    for (const waiter of pending.values()) {
      waiter.reject(err);
    }
    pending.clear();
  };
  child.on("error", (err) => {
    failPending(new Error(`agent process error: ${err.message}`));
  });
  child.on("exit", (code, signal) => {
    if (pending.size > 0) {
      failPending(new Error(`agent exited unexpectedly (code=${String(code)}, signal=${String(signal)})`));
    }
  });

  const sendRpc = (method: string, params: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextRpcId++;
      pending.set(id, { resolve, reject });
      const line = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
      if (!child.stdin.writable) {
        reject(new Error("agent stdin closed"));
        return;
      }
      child.stdin.write(line);
    });

  const sendNotify = (method: string, params: unknown): void => {
    if (!child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  };

  let stdoutBuf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBuf += chunk.toString("utf8");
    let nl: number;
    while ((nl = stdoutBuf.indexOf("\n")) !== -1) {
      const raw = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!raw) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(JSON.stringify(msg.error)));
        } else {
          waiter.resolve(msg.result);
        }
        continue;
      }
      if (msg.method === "session/update") {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const update = (params.update ?? params) as Record<string, unknown>;
        handleSessionUpdate(update, log);
      } else if (typeof msg.id === "number" && msg.method === "session/request_permission") {
        // Headless sandbox policy: approve allow-once/allow-always automatically.
        const params = (msg.params ?? {}) as { options?: Array<{ optionId: string }> };
        const chosen = params.options?.[0]?.optionId ?? "allow";
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "selected", optionId: chosen } } })}\n`,
        );
      }
    }
  });

  const controlTimer = setInterval(() => {
    const controls = readPendingControls(controlDir);
    for (const c of controls) {
      if (c.kind === "stop") {
        outcome = "stopped";
        if (activeSessionId) sendNotify("session/cancel", { sessionId: activeSessionId });
        child.kill("SIGTERM");
      } else if (c.kind === "interrupt") {
        outcome = "interrupted";
        if (activeSessionId) sendNotify("session/cancel", { sessionId: activeSessionId });
      } else if (c.kind === "steer") {
        outcome = "steered";
        if (activeSessionId) sendNotify("session/cancel", { sessionId: activeSessionId });
      }
    }
  }, 200);

  try {
    await sendRpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "software-factory-driver", version: "0.1.0" },
    });

    const mcpServers = [
      {
        name: "factory-report",
        command: process.execPath,
        args: [reportMcpBin],
        env: [{ name: "FACTORY_REPORT_SOCKET", value: socket.socketPath }],
      },
    ];

    let sessionRes: Record<string, unknown>;
    if (activeSessionId && profile.supportsSessionLoad) {
      try {
        sessionRes = (await sendRpc("session/load", {
          sessionId: activeSessionId,
          cwd: repoDir,
          mcpServers,
        })) as Record<string, unknown>;
      } catch {
        sessionRes = (await sendRpc("session/new", { cwd: repoDir, mcpServers })) as Record<string, unknown>;
      }
    } else {
      sessionRes = (await sendRpc("session/new", { cwd: repoDir, mcpServers })) as Record<string, unknown>;
    }
    if (typeof sessionRes?.sessionId === "string") {
      activeSessionId = sessionRes.sessionId;
    }

    const promptRes = (await sendRpc("session/prompt", {
      sessionId: activeSessionId,
      prompt: [{ type: "text", text: input.prompt }],
    })) as Record<string, unknown> | undefined;

    if (promptRes?.usage && typeof promptRes.usage === "object") {
      const u = promptRes.usage as Record<string, unknown>;
      log.append("usage.reported", {
        inputTokens: Number(u.inputTokens ?? 0),
        outputTokens: Number(u.outputTokens ?? 0),
        cacheReadTokens: Number(u.cacheReadTokens ?? 0),
        cacheWriteTokens: Number(u.cacheWriteTokens ?? 0),
        costUsd: typeof u.costUsd === "number" ? u.costUsd : null,
      });
    }

    if (outcome === "completed") {
      if (requestedQuestion) outcome = "waiting";
      else if (requestedPr) outcome = "pr_requested";
    }
  } catch (err) {
    if (outcome === "completed") {
      outcome = "failed";
      errorMsg = err instanceof Error ? err.message : String(err);
    }
  } finally {
    clearInterval(controlTimer);
    if (child.exitCode === null) {
      child.kill("SIGTERM");
    }
    await socket.close();
    log.append("turn.ended", {
      outcome,
      sessionId: activeSessionId,
      ...(errorMsg ? { error: clip(errorMsg, 2000) } : {}),
    });
    fs.writeFileSync(path.join(turnDir, "done"), `${outcome}\n`, "utf8");
    releaseTurn(turnDir);
  }

  return outcome;
}

function handleSessionUpdate(update: Record<string, unknown>, log: LogWriter): void {
  const kind = String(update.sessionUpdate ?? update.type ?? "");
  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const content = update.content as { text?: string } | undefined;
    const text = typeof content?.text === "string" ? content.text : typeof update.text === "string" ? update.text : "";
    if (text) {
      log.append("agent.text", {
        text: clip(text, TEXT_MAX),
        role: kind === "agent_thought_chunk" ? "thought" : "assistant",
      });
    }
    return;
  }
  if (kind === "tool_call") {
    const rawKind = String(update.kind ?? "other");
    const mapped =
      rawKind === "execute" || rawKind === "edit" || rawKind === "read" || rawKind === "search" || rawKind === "mcp"
        ? rawKind
        : "other";
    log.append("tool.started", {
      callId: String(update.toolCallId ?? "call"),
      name: String(update.name ?? mapped),
      kind: mapped,
      title: clip(String(update.title ?? mapped), PREVIEW_MAX),
    });
    return;
  }
  if (kind === "tool_call_update" && (update.status === "completed" || update.status === "failed")) {
    log.append("tool.finished", {
      callId: String(update.toolCallId ?? "call"),
      status: update.status === "completed" ? "ok" : "error",
      output: typeof update.output === "string" ? clip(update.output, TEXT_MAX) : undefined,
    });
    return;
  }
  if (kind === "plan" && Array.isArray(update.entries)) {
    const steps = update.entries.slice(0, 30).map((e) => {
      const entry = e as { content?: string; status?: string };
      const status =
        entry.status === "completed"
          ? "done"
          : entry.status === "in_progress"
            ? "in_progress"
            : "pending";
      return { title: clip(String(entry.content ?? ""), PREVIEW_MAX), status: status as "pending" | "in_progress" | "done" | "skipped" };
    });
    log.append("agent.plan", { steps });
  }
}
