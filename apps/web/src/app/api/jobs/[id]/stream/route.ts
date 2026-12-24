import { listJobEvents } from "@factory/db";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const url = new URL(request.url);
  let cursor = Number.parseInt(url.searchParams.get("after") ?? "0", 10) || 0;
  const s = await getServices();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let chain = Promise.resolve();
      const flush = () => {
        if (closed) return;
        chain = chain.then(async () => {
          if (closed) return;
          try {
            const events = await listJobEvents(s.fdb, id, cursor, 200);
            if (closed) return;
            if (events.length > 0) {
              cursor = events.at(-1)?.seq ?? cursor;
              controller.enqueue(
                encoder.encode(
                  `event: events\ndata: ${JSON.stringify({ events, seq: cursor })}\n\n`,
                ),
              );
            }
          } catch {
            // ignore
          }
        });
      };

      flush();
      const unsubscribe = s.hub.subscribe(() => flush());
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
