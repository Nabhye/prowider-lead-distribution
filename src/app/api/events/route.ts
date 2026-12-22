import { getChangeFingerprint } from "@/lib/dashboard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const POLL_MS = 1500;
// Close before serverless time limits; EventSource reconnects automatically.
const STREAM_LIFETIME_MS = 50_000;

/**
 * GET /api/events – Server-Sent Events stream for live dashboards.
 * Emits `event: update` whenever data shown on the dashboard changes.
 * Change detection reads the database, so it works across multiple
 * server instances (no shared memory required).
 */
export async function GET(req: Request) {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      let last = await getChangeFingerprint().catch(() => "");
      send(`retry: 1000\nevent: ready\ndata: ${JSON.stringify({ fp: last })}\n\n`);
      const startedAt = Date.now();
      let busy = false;

      timer = setInterval(async () => {
        if (closed || busy) return;
        if (Date.now() - startedAt > STREAM_LIFETIME_MS) return close();
        busy = true;
        try {
          const fp = await getChangeFingerprint();
          if (fp !== last) {
            last = fp;
            send(`event: update\ndata: ${JSON.stringify({ fp, at: new Date().toISOString() })}\n\n`);
          } else {
            send(`: keep-alive\n\n`);
          }
        } catch {
          send(`: db-error\n\n`);
        } finally {
          busy = false;
        }
      }, POLL_MS);

      req.signal.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
