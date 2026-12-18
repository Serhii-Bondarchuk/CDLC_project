import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { parseJson, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { appointmentService } from "@/server/services/appointment-service";
import { createAppointmentSchema, listAppointmentsQuerySchema } from "@/shared/schemas/appointment";

export const dynamic = "force-dynamic";

/**
 * Appointment list with filters `from`, `to`, `doctorId`, `petId`, `status` (UI-3). The result is
 * limited to the actor's scope: a Veterinarian sees assigned appointments, a Pet Owner their own.
 */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "appointment:read");
    const query = await parseSearchParams(req, listAppointmentsQuerySchema);
    return NextResponse.json(await appointmentService.list(actor, query));
  },
  { auth: "required" },
);

/** Booking: Administrator only (403 before the body is read). `doctorId` is optional. */
export const POST = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "appointment:create");
    const input = await parseJson(req, createAppointmentSchema);
    return NextResponse.json(await appointmentService.create(actor, input), { status: 201 });
  },
  { auth: "required" },
);
