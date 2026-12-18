import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { employeeService } from "@/server/services/employee-service";
import { updateEmployeeSchema } from "@/shared/schemas/employee";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "employee:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await employeeService.get(actor, id));
  },
  { auth: "required" },
);

export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "employee:update");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updateEmployeeSchema);
    return NextResponse.json(await employeeService.update(actor, id, input));
  },
  { auth: "required" },
);

/** There is no hard delete: DELETE deactivates the employee (`active: false`). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "employee:delete");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await employeeService.deactivate(actor, id));
  },
  { auth: "required" },
);
