import type { NextRequest } from "next/server";
import type { Pool, PoolClient } from "pg";
import { getDbPool } from "./db";

export const WORKFLOW_CHANNEL = "pyro_workflow";
export const RUN_CHANNEL = "pyro_run";

export type RealtimeChannel = typeof WORKFLOW_CHANNEL | typeof RUN_CHANNEL;

export async function notifyChange(
  pool: Pick<Pool, "query">,
  channel: RealtimeChannel,
  payload: Record<string, unknown>
): Promise<void> {
  await pool.query(`SELECT pg_notify($1, $2)`, [channel, JSON.stringify(payload)]).catch(() => {});
}

/**
 * Streams Postgres LISTEN/NOTIFY events as Server-Sent Events. Each connection
 * holds a dedicated client until the request aborts or the stream is cancelled.
 */
export function createRealtimeStream(
  req: NextRequest,
  channel: RealtimeChannel,
  matches: (payload: Record<string, any>) => boolean
): Response {
  const encoder = new TextEncoder();
  let cleanupStream: (() => Promise<void>) | undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let client: PoolClient | null = null;
      let closed = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          void close();
        }
      };

      const close = async () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {}
        if (client) {
          client.removeAllListeners("notification");
          await client.query(`UNLISTEN ${channel}`).catch(() => {});
          client.release();
        }
      };
      cleanupStream = close;

      const heartbeat = setInterval(() => send("ping", { ts: Date.now() }), 15_000);

      if (req.signal.aborted) {
        await close();
        return;
      }
      req.signal.addEventListener("abort", () => {
        void close();
      });

      try {
        client = await getDbPool().connect();
        client.on("notification", (msg: any) => {
          if (msg.channel !== channel) return;
          try {
            const payload = JSON.parse(msg.payload || "{}");
            if (matches(payload)) send("update", payload);
          } catch {}
        });
        await client.query(`LISTEN ${channel}`);
        send("ready", { channel });
      } catch (err: any) {
        send("error", { message: err?.message || "Realtime stream unavailable" });
        await close();
      }
    },
    cancel() {
      return cleanupStream?.();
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
