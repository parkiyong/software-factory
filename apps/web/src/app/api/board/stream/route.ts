import { latestEventSeq, listBoard, loadSettings } from "@factory/db";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const s = getServices();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const sendSnapshot = (seq?: number) => {
        if (closed) return;
        try {
          const cards = listBoard(s.fdb, Date.now());
          const settings = loadSettings(s.fdb);
          const payload = {
            seq: seq ?? latestEventSeq(s.fdb),
            cards,
            computeUsdPerHour: settings.computeUsdPerHour,
          };
          controller.enqueue(encoder.encode(`event: board\ndata: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // ignore transient serialization errors
        }
      };

      sendSnapshot();
      const unsubscribe = s.hub.subscribe((seq) => sendSnapshot(seq));
      const keepalive = setInterval(() => {
        if (!closed) {
          controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
        }
      }, 20_000);

      request.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(keepalive);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
