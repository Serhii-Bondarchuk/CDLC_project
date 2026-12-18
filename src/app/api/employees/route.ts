import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { employeeService } from "@/server/services/employee-service";
import { createEmployeeSchema, listEmployeesQuerySchema } from "@/shared/schemas/employee";

export const dynamic = "force-dynamic";

/** BE-1 Employee list. An Administrator sees all (`?role=Veterinarian&active=true` for doctor pickers); a Veterinarian only themself. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "employee:read");
    const query = await parseSearchParams(req, listEmployeesQuerySchema);
    return NextResponse.json(await employeeService.list(actor, query));
  },
  { auth: "required" },
);

export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "employee:create");
    const input = await parseJson(req, createEmployeeSchema);
    return NextResponse.json(await employeeService.create(actor, input), { status: 201 });
  },
  { auth: "required" },
);
