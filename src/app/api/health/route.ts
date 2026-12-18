import { NextResponse } from "next/server";
import { connectDb } from "@/server/db/connect";
import { ServiceUnavailableError } from "@/server/http/errors";
import { withApi } from "@/server/http/with-api";

export const dynamic = "force-dynamic";

/** BE-8: healthcheck that pings the database; 503 `problem+json` when it cannot be reached. */
export const GET = withApi(
  async () => {
    try {
      const { connection } = await connectDb();
      await connection.db?.admin().ping();
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "health_check_failed",
          name: error instanceof Error ? error.name : typeof error,
        }),
      );
      throw new ServiceUnavailableError("Database is not reachable");
    }
    return NextResponse.json({ status: "ok", db: "up" }, { headers: { "Cache-Control": "no-store" } });
  },
  { auth: "public" },
);
