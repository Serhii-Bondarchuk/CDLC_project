import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { catalogService } from "@/server/services/catalog-service";
import { createMedicationSchema, listMedicationsQuerySchema } from "@/shared/schemas/medication";

export const dynamic = "force-dynamic";

/** BE-1 medication price list (`?active=true&q=...`). Administrator and Veterinarian read. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "medication:read");
    const query = await parseSearchParams(req, listMedicationsQuerySchema);
    return NextResponse.json(await catalogService.listMedications(actor, query));
  },
  { auth: "required" },
);

export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "medication:create");
    const input = await parseJson(req, createMedicationSchema);
    return NextResponse.json(await catalogService.createMedication(actor, input), { status: 201 });
  },
  { auth: "required" },
);
