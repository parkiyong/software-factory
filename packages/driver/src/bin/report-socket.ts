import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PrRequest, QuestionAsked, StageReport } from "@factory/events";
import { MergeAssessment } from "@factory/core";
import type { ReportReply, ReportRequest } from "../protocol.js";
import type { LogWriter } from "./log.js";

export interface ReportHooks {
  onQuestion?: () => void;
  onPrRequested?: () => void;
}

export async function startReportSocket(
  turnDir: string,
  log: LogWriter,
  hooks: ReportHooks = {},
): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const defaultPath = path.join(turnDir, "report.sock");
  const socketPath =
    Buffer.byteLength(defaultPath, "utf8") > 96
      ? path.join(
          os.tmpdir(),
          `f-rep-${crypto.createHash("sha256").update(turnDir).digest("hex").slice(0, 16)}.sock`,
        )
      : defaultPath;

  if (fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }

  const server = net.createServer((socket) => {
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const raw = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!raw) continue;
        let reply: ReportReply;
        try {
          const req = JSON.parse(raw) as ReportRequest;
          reply = handleReport(req, log, hooks);
        } catch (err) {
          reply = { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
        socket.write(`${JSON.stringify(reply)}\n`);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(socketPath);
  });

  return {
    socketPath,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          if (fs.existsSync(socketPath)) {
            try {
              fs.unlinkSync(socketPath);
            } catch {
              // ignore
            }
          }
          resolve();
        });
      }),
  };
}

function handleReport(req: ReportRequest, log: LogWriter, hooks: ReportHooks): ReportReply {
  switch (req.tool) {
    case "report_stage": {
      const parsed = StageReport.parse(req.args);
      const seq = log.append("stage.reported", parsed);
      return { ok: true, seq, message: `Recorded as event ${seq}.` };
    }
    case "ask_question": {
      const parsed = QuestionAsked.parse(req.args);
      const seq = log.append("question.asked", parsed);
      hooks.onQuestion?.();
      return { ok: true, seq, message: `Question recorded as event ${seq}. Stop and wait for human reply.` };
    }
    case "report_assessment": {
      const parsed = MergeAssessment.parse(req.args);
      const seq = log.append("assessment.reported", parsed);
      return { ok: true, seq, message: `Assessment recorded as event ${seq}.` };
    }
    case "request_pr": {
      const parsed = PrRequest.parse(req.args);
      const seq = log.append("pr.requested", parsed);
      hooks.onPrRequested?.();
      return { ok: true, seq, message: `PR request recorded as event ${seq}. Stop after summarizing.` };
    }
    default:
      return { ok: false, message: `Unknown report tool: ${String((req as { tool?: unknown }).tool)}` };
  }
}
