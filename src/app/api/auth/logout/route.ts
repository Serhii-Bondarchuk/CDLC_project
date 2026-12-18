import { logout } from "@/server/services/auth-service";
import { withApi } from "@/server/http/with-api";

export const dynamic = "force-dynamic";

/** Ends the session by expiring the cookie. Public on purpose: logging out must always work. */
export const POST = withApi(
  () => {
    const { setCookie } = logout();
    return new Response(null, { status: 204, headers: { "Set-Cookie": setCookie, "Cache-Control": "no-store" } });
  },
  { auth: "public" },
);
