import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { catalogService } from "@/server/services/catalog-service";
import { createServiceSchema, listServicesQuerySchema } from "@/shared/schemas/service";

export const dynamic = "force-dynamic";

/** BE-1 price list of services (`?active=true&category=vaccination&q=...`). Administrator and Veterinarian read. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "service:read");
    const query = await parseSearchParams(req, listServicesQuerySchema);
    return NextResponse.json(await catalogService.listServices(actor, query));
  },
  { auth: "required" },
);

export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "service:create");
    const input = await parseJson(req, createServiceSchema);
    return NextResponse.json(await catalogService.createService(actor, input), { status: 201 });
  },
  { auth: "required" },
);
