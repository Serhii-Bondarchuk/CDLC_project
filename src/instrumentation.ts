/**
 * Runs once before the server accepts requests (Next.js `instrumentation`). It creates the indexes
 * of all registered models (DB-2). A database that is down at start-up is logged and does not stop
 * the server: `connectDb()` retries on the first request and `/api/health` reports 503 meanwhile.
 */
export async function register(): Promise<void> {
  // The dynamic import keeps Mongoose out of the Edge bundle.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  try {
    const { bootstrapDb } = await import("@/server/db/models");
    await bootstrapDb();
    console.log(JSON.stringify({ level: "info", event: "db_bootstrap_done" }));
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "db_bootstrap_failed",
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : undefined,
      }),
    );
  }
}
