import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { ownerService } from "@/server/services/owner-service";
import { createOwnerSchema, listOwnersQuerySchema } from "@/shared/schemas/owner";

export const dynamic = "force-dynamic";

/** BE-1 Owner list. Staff see every owner; a Pet Owner receives only their own record. Soft-deleted owners are never listed. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "owner:read");
    const query = await parseSearchParams(req, listOwnersQuerySchema);
    return NextResponse.json(await ownerService.list(actor, query));
  },
  { auth: "required" },
);

export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "owner:create");
    const input = await parseJson(req, createOwnerSchema);
    return NextResponse.json(await ownerService.create(actor, input), { status: 201 });
  },
  { auth: "required" },
);
