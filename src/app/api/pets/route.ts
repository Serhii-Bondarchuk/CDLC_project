import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { petService } from "@/server/services/pet-service";
import { createPetSchema, listPetsQuerySchema } from "@/shared/schemas/pet";

export const dynamic = "force-dynamic";

/** BE-1 Pet list. Staff see every pet; a Pet Owner receives only their own pets. Soft-deleted pets are never listed. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "pet:read");
    const query = await parseSearchParams(req, listPetsQuerySchema);
    return NextResponse.json(await petService.list(actor, query));
  },
  { auth: "required" },
);

export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "pet:create");
    const input = await parseJson(req, createPetSchema);
    return NextResponse.json(await petService.create(actor, input), { status: 201 });
  },
  { auth: "required" },
);
