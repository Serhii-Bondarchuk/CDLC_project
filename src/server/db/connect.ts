import mongoose, { type Mongoose } from "mongoose";
import { getEnv } from "@/server/env";

/** How long the driver looks for a reachable server before an operation fails (health check, start-up). */
const SERVER_SELECTION_TIMEOUT_MS = 5_000;
const MAX_POOL_SIZE = 10;

interface DbCache {
  /** The one connection attempt; every caller awaits the same promise (DB-4). */
  connecting?: Promise<Mongoose>;
  /** Fallback for a missed `register()` run: indexes are created once on first use. */
  indexesReady?: Promise<void>;
  /** Number of `mongoose.connect` calls made, exposed for the "created once" test. */
  connectCalls: number;
}

const CACHE_KEY = Symbol.for("vetclinic.db");
const globalStore = globalThis as typeof globalThis & { [CACHE_KEY]?: DbCache };

// On `globalThis`, so Next.js hot reloads and separately bundled entry points share one connection.
const cache: DbCache = (globalStore[CACHE_KEY] ??= { connectCalls: 0 });

/**
 * Opens the shared Mongoose connection without touching indexes. Concurrent and repeated calls
 * share one attempt; a failed attempt is forgotten so the next call can retry.
 */
export async function openConnection(): Promise<Mongoose> {
  if (!cache.connecting) {
    cache.connectCalls += 1;
    const attempt = mongoose.connect(getEnv().MONGODB_URI, {
      serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
      maxPoolSize: MAX_POOL_SIZE,
    });
    cache.connecting = attempt;
    attempt.catch(() => {
      if (cache.connecting === attempt) cache.connecting = undefined;
    });
  }
  return cache.connecting;
}

/**
 * The connection every request uses: opens it once and, on first use, makes sure the indexes of all
 * registered models exist. Start-up normally does this earlier through `src/instrumentation.ts`.
 */
export async function connectDb(): Promise<Mongoose> {
  const connected = await openConnection();
  if (!cache.indexesReady) {
    // Dynamic import: `models.ts` imports this file, so a static import would be circular.
    const attempt = import("./models").then(({ bootstrapDb }) => bootstrapDb());
    cache.indexesReady = attempt;
    attempt.catch(() => {
      if (cache.indexesReady === attempt) cache.indexesReady = undefined;
    });
  }
  await cache.indexesReady;
  return connected;
}

/** Closes the connection and forgets all cached state (tests, graceful shutdown). */
export async function disconnectDb(): Promise<void> {
  cache.connecting = undefined;
  cache.indexesReady = undefined;
  await mongoose.disconnect();
}

/** Diagnostics for tests: how many connection attempts were made and how many connections exist. */
export function getConnectionStats(): { connectCalls: number; connections: number } {
  return { connectCalls: cache.connectCalls, connections: mongoose.connections.length };
}
