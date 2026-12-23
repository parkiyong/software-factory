import net from "node:net";
import type { ReportReply, ReportRequest } from "../protocol.js";

const socketPath = process.env.FACTORY_REPORT_SOCKET;

const TOOLS = [
  {
    name: "report_stage",
    description: "Report current pipeline stage transition (triage, investigating, implementing, verifying, pr).",
    inputSchema: {
      type: "object",
      required: ["stage", "summary"],
      properties: {
        stage: { type: "string", enum: ["triage", "investigating", "implementing", "verifying", "pr"] },
        summary: { type: "string" },
      },
    },
  },
  {
    name: "ask_question",
    description: "Pause work and ask the team a decision question with optional choices.",
    inputSchema: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string" },
        options: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "report_assessment",
    description: "Submit merge confidence and risk assessment before opening a pull request.",
    inputSchema: {
      type: "object",
      required: ["confident", "riskLevel", "summary"],
      properties: {
        confident: { type: "boolean" },
        riskLevel: { type: "string", enum: ["low", "medium", "high"] },
        summary: { type: "string" },
        testsRan: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "request_pr",
    description: "Request the factory to push the current changes and open/update the pull request.",
    inputSchema: {
      type: "object",
      required: ["title", "body"],
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        screenshots: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "caption"],
            properties: {
              name: { type: "string" },
              caption: { type: "string" },
            },
          },
        },
      },
    },
  },
];

function sendToDriver(req: ReportRequest): Promise<ReportReply> {
  if (!socketPath) {
    return Promise.resolve({ ok: false, message: "FACTORY_REPORT_SOCKET not configured" });
  }
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buf = "";
    client.on("connect", () => {
      client.write(`${JSON.stringify(req)}\n`);
    });
    client.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl !== -1) {
        const line = buf.slice(0, nl);
        client.end();
        resolve(JSON.parse(line) as ReportReply);
      }
    });
    client.on("error", reject);
  });
}

function respond(id: unknown, result: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

let inputBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  inputBuf += chunk;
  let nl: number;
  while ((nl = inputBuf.indexOf("\n")) !== -1) {
    const line = inputBuf.slice(0, nl).trim();
    inputBuf = inputBuf.slice(nl + 1);
    if (!line) continue;
    void handleMessage(line);
  }
});

async function handleMessage(raw: string): Promise<void> {
  const msg = JSON.parse(raw) as { id?: unknown; method?: string; params?: Record<string, unknown> };
  if (msg.method === "initialize") {
    respond(msg.id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "factory-report", version: "0.1.0" },
    });
    return;
  }
  if (msg.method === "notifications/initialized") {
    return;
  }
  if (msg.method === "tools/list") {
    respond(msg.id, { tools: TOOLS });
    return;
  }
  if (msg.method === "tools/call") {
    const name = String(msg.params?.name ?? "") as ReportRequest["tool"];
    const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
    try {
      const reply = await sendToDriver({ tool: name, args });
      respond(msg.id, {
        content: [{ type: "text", text: reply.message }],
        isError: !reply.ok,
      });
    } catch (err) {
      respond(msg.id, {
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      });
    }
  }
}
