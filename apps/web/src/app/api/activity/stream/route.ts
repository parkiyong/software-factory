import { listActivity } from "@factory/db";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const s = await getServices();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let chain = Promise.resolve();
      const send = () => {
        if (closed) return;
        chain = chain.then(async () => {
          if (closed) return;
          try {
            const items = await listActivity(s.fdb, 100);
            if (closed) return;
            controller.enqueue(
              encoder.encode(`event: activity\ndata: ${JSON.stringify({ items })}\n\n`),
            );
          } catch {
            // ignore
          }
        });
      };

      send();
      const unsubscribe = s.hub.subscribe(() => send());
      const keepalive = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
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
