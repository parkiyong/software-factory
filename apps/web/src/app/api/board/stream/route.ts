import { latestEventSeq, listBoard, loadSettings } from "@factory/db";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const s = await getServices();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let chain = Promise.resolve();
      const sendSnapshot = (seq?: number) => {
        if (closed) return;
        chain = chain.then(async () => {
          if (closed) return;
          try {
            const [cards, settings, curSeq] = await Promise.all([
              listBoard(s.fdb, Date.now()),
              loadSettings(s.fdb),
              seq !== undefined ? Promise.resolve(seq) : latestEventSeq(s.fdb),
            ]);
            if (closed) return;
            const payload = {
              seq: curSeq,
              cards,
              computeUsdPerHour: settings.computeUsdPerHour,
            };
            controller.enqueue(
              encoder.encode(`event: board\ndata: ${JSON.stringify(payload)}\n\n`),
            );
          } catch {
            // ignore transient serialization errors
          }
        });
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
