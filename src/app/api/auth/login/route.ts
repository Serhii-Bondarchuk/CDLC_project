import { NextResponse } from "next/server";
import { parseJson } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { login } from "@/server/services/auth-service";
import { loginSchema } from "@/shared/schemas/auth";

export const dynamic = "force-dynamic";

/** BE-4: verifies the credentials and starts the session (HttpOnly cookie). */
export const POST = withApi(
  async (req) => {
    const input = await parseJson(req, loginSchema);
    const { user, setCookie } = await login(input);
    return NextResponse.json(user, { headers: { "Set-Cookie": setCookie, "Cache-Control": "no-store" } });
  },
  { auth: "public" },
);
