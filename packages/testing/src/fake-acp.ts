import fs from "node:fs";
import path from "node:path";

export type FakeAcpMode = "pr" | "question" | "slow_stream" | "crash";

/**
 * Writes an executable Node.js script that speaks ACP JSON-RPC over stdio
 * and invokes the real factory-report MCP server for stages, questions, assessments, and PR requests.
 */
export function writeFakeAcpAgent(dir: string, mode: FakeAcpMode = "pr"): string {
  fs.mkdirSync(dir, { recursive: true });
  const scriptPath = path.join(dir, `fake-acp-${mode}.mjs`);
  const source = `
import { spawn } from "node:child_process";

const mode = ${JSON.stringify(mode)};
let mcpConfig = null;
let cancelled = false;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

function callMcp(tool, args) {
  if (!mcpConfig) return Promise.resolve();
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const entry of mcpConfig.env ?? []) {
      env[entry.name] = entry.value;
    }
    const child = spawn(mcpConfig.command, mcpConfig.args, { env, stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.includes('"id":2')) {
        child.kill("SIGTERM");
        resolve();
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } }) + "\\n");
    setTimeout(() => { child.kill("SIGTERM"); resolve(); }, 3000);
  });
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  input += chunk;
  let nl;
  while ((nl = input.indexOf("\\n")) !== -1) {
    const raw = input.slice(0, nl).trim();
    input = input.slice(nl + 1);
    if (!raw) continue;
    const msg = JSON.parse(raw);

    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    } else if (msg.method === "session/new" || msg.method === "session/load") {
      mcpConfig = (msg.params?.mcpServers ?? [])[0] ?? null;
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId ?? "sess-fake-1" } });
    } else if (msg.method === "session/cancel") {
      cancelled = true;
    } else if (msg.method === "session/prompt") {
      if (mode === "crash") {
        process.exit(137);
      }
      await callMcp("report_stage", { stage: "implementing", summary: "Working on task" });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "Inspecting repository." } } },
      });
      if (mode === "question") {
        await callMcp("ask_question", { prompt: "Which format should we use?", options: ["JSON", "YAML"] });
      } else if (mode === "slow_stream") {
        for (let i = 0; i < 6 && !cancelled; i++) {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "step " + i } } },
          });
          await new Promise((r) => setTimeout(r, 150));
        }
      } else {
        await callMcp("report_assessment", { confident: true, riskLevel: "low", summary: "Tests passed", testsRan: ["npm test"] });
        await callMcp("request_pr", { title: "Implement requested change", body: "Summary of changes." });
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: cancelled ? "cancelled" : "end_turn", usage: { inputTokens: 120, outputTokens: 80, costUsd: 0.01 } },
      });
    }
  }
});
`;
  fs.writeFileSync(scriptPath, source, { mode: 0o755 });
  return scriptPath;
}
