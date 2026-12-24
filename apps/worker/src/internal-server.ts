import http from "node:http";
import { SandboxId } from "@factory/core";
import { z } from "zod";
import type { WorkerDeps } from "./services.js";

const LensRequest = z.strictObject({
  jobId: z.string().min(1),
  kind: z.enum(["diff", "tree", "file"]),
  path: z.string().optional(),
  base: z.string().optional(),
});

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload)),
  });
  res.end(payload);
}

export function startInternalServer(
  deps: WorkerDeps,
  workerId: string,
  opts: { port?: number; secret?: string } = {},
): http.Server {
  const port = opts.port ?? (Number(process.env.WORKER_INTERNAL_PORT ?? 4000) || 4000);
  const secret = opts.secret ?? process.env.INTERNAL_RPC_SECRET ?? "";

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && urlPath === "/internal/health") {
      try {
        await deps.fdb.queryOne("SELECT 1 AS ok");
        sendJson(res, 200, { ok: true, workerId });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err) });
      }
      return;
    }

    if (secret && req.headers.authorization !== `Bearer ${secret}`) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }

    try {
      if (req.method === "POST" && urlPath === "/internal/lens") {
        const body = LensRequest.parse(await readJson(req));
        const attempt = await deps.fdb.queryOne<{ sandbox_id: string | null; sandbox_state: string }>(
          "SELECT sandbox_id, sandbox_state FROM attempts WHERE job_id = $1 ORDER BY attempt DESC LIMIT 1",
          [body.jobId],
        );

        if (!attempt?.sandbox_id) {
          sendJson(res, 404, { ok: false, refusal: "no_sandbox", detail: "No sandbox exists for this job yet." });
          return;
        }
        const sandboxId = SandboxId.parse(attempt.sandbox_id);
        const info = await deps.sandboxes.get(sandboxId);
        if (!info || info.status === "terminated") {
          sendJson(res, 410, { ok: false, refusal: "sandbox_gone", detail: "The job sandbox has been deleted." });
          return;
        }
        if (info.status === "suspended") {
          await deps.sandboxes.resume(sandboxId);
        }
        const host = deps.driverHostFor(sandboxId);
        if (body.kind === "diff") {
          const value = await host.lens("diff", { base: body.base });
          sendJson(res, 200, { ok: true, value, readAtMs: Date.now() });
        } else if (body.kind === "tree") {
          const value = await host.lens("tree");
          sendJson(res, 200, { ok: true, value, readAtMs: Date.now() });
        } else {
          if (!body.path) {
            sendJson(res, 400, { ok: false, refusal: "missing_path", detail: "File path is required." });
            return;
          }
          const value = await host.lens("file", { path: body.path });
          sendJson(res, 200, { ok: true, value, readAtMs: Date.now() });
        }
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        refusal: "lens_error",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.listen(port, "0.0.0.0");
  return server;
}
