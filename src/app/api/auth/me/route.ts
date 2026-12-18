import { NextResponse } from "next/server";
import { withApi } from "@/server/http/with-api";
import { me } from "@/server/services/auth-service";

export const dynamic = "force-dynamic";

/** The signed-in user; 401 for no, tampered, expired or deactivated session. */
export const GET = withApi(
  async (_req, { actor }) => NextResponse.json(await me(actor), { headers: { "Cache-Control": "no-store" } }),
  { auth: "required" },
);
