import type { PoolClient } from "pg";
import { pool } from "@/db";

// The platform's health check (`.railway/railway.ts` -> healthcheck) calls this.
// It asks Postgres as well, so a bad or unreachable DATABASE_URL fails the
// deploy rather than going live and then 500ing on every request.
export const dynamic = "force-dynamic";

const DEADLINE_MS = 5_000;

// statement_timeout bounds server-side execution, but the client can still
// wait forever for response packets. Bound each await independently.
function withDeadline<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), DEADLINE_MS);
  });
  // If the deadline wins, the original promise may still reject later; observe
  // it so that rejection does not become unhandled.
  void promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function GET() {
  let client: PoolClient | undefined;
  let timedOut = false;
  let lateClient: PoolClient | undefined;
  try {
    const connectPromise = pool.connect();
    void connectPromise.then((connected) => {
      lateClient = connected;
      if (timedOut) connected.release(true);
    }, () => {});
    try {
      client = await withDeadline(connectPromise);
    } catch (err) {
      timedOut = true;
      // Close the race where connect() resolved before this timeout handler ran.
      if (lateClient && lateClient !== client) lateClient.release(true);
      throw err;
    }
    // connectionTimeoutMillis covers connection setup; the statement timeout
    // covers execution on this checked-out session. Neither leaks because the
    // client is discarded in finally.
    await withDeadline(client.query("SET statement_timeout = 5000"));
    await withDeadline(client.query("select 1"));
    return Response.json({ ok: true });
  } catch (err) {
    // Log the cause but keep the response minimal: the platform only needs to
    // know whether the database answered.
    console.error("Health check failed: the database didn't answer", err);
    return Response.json({ ok: false }, { status: 503 });
  } finally {
    // A timed-out query may still be in flight on the server. Discard this
    // client rather than returning a possibly-stalled session to the pool.
    client?.release(true);
  }
}
