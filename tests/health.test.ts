import type { PoolClient } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn() }));

vi.mock("@/db", () => ({
  pool: { connect: connectMock },
}));

import { GET } from "@/app/api/health/route";

function fakeClient(overrides: Partial<PoolClient> = {}): PoolClient {
  return {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    release: vi.fn(),
    ...overrides,
  } as unknown as PoolClient;
}

describe("GET /api/health", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    connectMock.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("returns 200 when the database answers and releases the client", async () => {
    const client = fakeClient();
    connectMock.mockResolvedValue(client);

    const res = await GET();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(client.query).toHaveBeenCalledWith("SET statement_timeout = 5000");
    expect(client.query).toHaveBeenCalledWith("select 1");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("returns 503 when the connection cannot be acquired", async () => {
    connectMock.mockRejectedValue(new Error("connection refused"));

    const res = await GET();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("returns 503 when a query stalls past the deadline", async () => {
    const client = fakeClient({
      query: vi.fn().mockReturnValue(new Promise(() => {})),
    } as Partial<PoolClient>);
    connectMock.mockResolvedValue(client);

    const res = await GET();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
    // A stalled session must not be handed back to the pool.
    expect(client.release).toHaveBeenCalledWith(true);
  }, 10_000);

  it("releases a client that connects after the deadline", async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      let resolveConnect!: (value: PoolClient) => void;
      connectMock.mockReturnValue(
        new Promise<PoolClient>((resolve) => {
          resolveConnect = resolve;
        }),
      );

      const responsePromise = GET();
      await vi.advanceTimersByTimeAsync(5_000);
      const res = await responsePromise;

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({ ok: false });

      // The connection arrived too late to use; it must not leak a pool slot.
      resolveConnect(client);
      await Promise.resolve();
      await Promise.resolve();
      expect(client.release).toHaveBeenCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a client that connects before the timeout handler runs", async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      let resolveConnect!: (value: PoolClient) => void;
      connectMock.mockReturnValue(
        new Promise<PoolClient>((resolve) => {
          resolveConnect = resolve;
        }),
      );

      const responsePromise = GET();
      // Fire the deadline and resolve the connection in the same synchronous
      // turn: the deadline wins, but connect() settles before GET's catch runs.
      vi.advanceTimersByTime(5_000);
      resolveConnect(client);
      const res = await responsePromise;

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({ ok: false });
      expect(client.release).toHaveBeenCalledTimes(1);
      expect(client.release).toHaveBeenCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a late query rejection after the deadline wins", async () => {
    const realSetImmediate = globalThis.setImmediate;
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      let rejectQuery!: (reason: unknown) => void;
      const client = fakeClient({
        query: vi.fn().mockReturnValue(
          new Promise((_, reject) => {
            rejectQuery = reject;
          }),
        ),
      } as Partial<PoolClient>);
      connectMock.mockResolvedValue(client);

      const responsePromise = GET();
      await vi.advanceTimersByTimeAsync(5_000);
      const res = await responsePromise;

      expect(res.status).toBe(503);
      rejectQuery(new Error("db blew up late"));
      await new Promise((resolve) => realSetImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      vi.useRealTimers();
    }
  });
});