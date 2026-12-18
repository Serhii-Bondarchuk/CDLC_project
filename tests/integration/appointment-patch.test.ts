import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as collectionModule from "@/app/api/appointments/route";
import * as itemModule from "@/app/api/appointments/[id]/route";
import { setAuditFault } from "@/server/audit/fault";
import { commitAudited, flushAllOutboxes, newAuditEntry } from "@/server/audit/outbox";
import { bootstrapDb } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { appointmentService } from "@/server/services/appointment-service";
import {
  CLINICAL_EDITABLE,
  DOCTOR_REASSIGNABLE,
  STATUS,
  STATUSES,
  TERMINAL,
  type AppointmentStatus,
} from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

const { GET: getOne, PATCH } = itemModule;
const { POST } = collectionModule;

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  setAuditFault(null);
});

afterAll(async () => {
  await closeTestDb();
});

const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(PATCH, { method: "PATCH", path: `/api/appointments/${id}`, cookie, body, params: { id } });
const read = (cookie: string | undefined, id: string) =>
  invoke(getOne, { path: `/api/appointments/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());
const body = (res: InvokeResult) => res.json as Record<string, unknown>;
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface World {
  admin: TestUser;
  adminCookie: string;
  vet: TestUser;
  vetCookie: string;
  otherVet: TestUser;
  otherVetCookie: string;
  ownerCookie: string;
  ownerId: string;
  petId: string;
}

async function world(): Promise<World> {
  const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Admin Reception" });
  const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Assigned" });
  const otherVet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Other" });
  const owner = await Owner.create({ fullName: "Ann Owner", phone: "5550100001" });
  const ownerId = String(owner._id);
  const ownerUser = await createUser(ROLES.PET_OWNER, { ownerId });
  const pet = await Pet.create({ ownerId, name: "Rex", species: "dog", weightKg: 10 });
  return {
    admin,
    adminCookie: await loginCookie(admin),
    vet,
    vetCookie: await loginCookie(vet),
    otherVet,
    otherVetCookie: await loginCookie(otherVet),
    ownerCookie: await loginCookie(ownerUser),
    ownerId,
    petId: String(pet._id),
  };
}

interface Seed {
  status?: AppointmentStatus;
  doctor?: TestUser | null;
  extra?: Record<string, unknown>;
}

/** Direct insert: arranges data, including statuses the API cannot reach yet. */
async function seed(w: World, input: Seed = {}): Promise<string> {
  const doctor = input.doctor === undefined ? w.vet : input.doctor;
  const doc = await Appointment.create({
    scheduledAt: new Date("2026-06-01T09:00:00Z"),
    petId: w.petId,
    ownerId: w.ownerId,
    responsibleAdminId: w.admin.employeeId,
    ...(doctor ? { doctorId: doctor.employeeId } : {}),
    status: input.status ?? STATUS.IN_PROGRESS,
    complaint: "limping",
    ...input.extra,
  });
  return String(doc._id);
}

const raw = (id: string) =>
  Appointment.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }) as Promise<Record<string, unknown> | null>;

const auditRows = (id: string) => AuditLog.find({ entityType: "Appointment", entityId: id }).sort({ at: 1 }).lean();

describe("PATCH /api/appointments/:id - order of checks (TASK 5.4)", () => {
  it("answers 401 without a session", async () => {
    const w = await world();
    expectProblem(await patch(undefined, await seed(w), { complaint: "x" }), 401);
  });

  it("answers 403 to a Pet Owner before anything else: any body, a missing id, malformed JSON", async () => {
    const w = await world();
    const id = await seed(w);
    expectProblem(await patch(w.ownerCookie, id, { complaint: "x" }), 403);
    expectProblem(await patch(w.ownerCookie, id, { total: 5, nonsense: true }), 403);
    expectProblem(await patch(w.ownerCookie, missingId(), { complaint: "x" }), 403);
    const malformed = await invoke(PATCH, {
      method: "PATCH",
      path: `/api/appointments/${id}`,
      cookie: w.ownerCookie,
      rawBody: "{not json",
      params: { id },
    });
    expectProblem(malformed, 403);
    expect((await raw(id))?.complaint).toBe("limping");
  });

  it("answers 400 before 404: an invalid body on a missing id, an invalid id", async () => {
    const w = await world();
    expectProblem(await patch(w.adminCookie, missingId(), { total: 1 }), 400);
    expectProblem(await patch(w.vetCookie, "not-an-id", { diagnosis: "x" }), 400);
  });

  it("answers 404 to an UNASSIGNED Veterinarian and for a missing id, with the same body, before any 403/409", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CLOSED });
    const unassigned = await patch(w.otherVetCookie, id, { diagnosis: "x" });
    const unassignedBooking = await patch(w.otherVetCookie, id, { complaint: "x" });
    const missing = await patch(w.otherVetCookie, missingId(), { diagnosis: "x" });
    expectProblem(unassigned, 404);
    expect(unassigned.text).toBe(missing.text);
    expect(unassignedBooking.text).toBe(missing.text);
    expectProblem(await patch(w.adminCookie, missingId(), { complaint: "x" }), 404);
  });

  it("answers 403 to the Administrator writing any clinical field (also mixed with booking fields)", async () => {
    const w = await world();
    const id = await seed(w);
    for (const payload of [
      { diagnosis: "x" },
      { anamnesis: "x" },
      { examinationNotes: "x" },
      { weightKg: 5 },
      { complaint: "ok", diagnosis: "x" },
    ]) {
      expectProblem(await patch(w.adminCookie, id, payload), 403);
    }
    expect(await raw(id)).toMatchObject({ version: 0, complaint: "limping" });
    expect((await raw(id))?.diagnosis).toBeUndefined();
  });

  it("answers 403 to the assigned Veterinarian writing any booking field, doctorId included", async () => {
    const w = await world();
    const id = await seed(w);
    for (const payload of [
      { complaint: "x" },
      { scheduledAt: "2026-07-01T10:00:00Z" },
      { doctorId: String(w.otherVet.employeeId) },
      { diagnosis: "ok", complaint: "x" },
    ]) {
      expectProblem(await patch(w.vetCookie, id, payload), 403);
    }
    expect(await raw(id)).toMatchObject({ version: 0, complaint: "limping" });
  });

  it("answers 403 before 409: an Administrator clinical write on a terminal appointment", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CLOSED });
    expectProblem(await patch(w.adminCookie, id, { diagnosis: "x" }), 403);
  });

  it("answers 400 for client-supplied computed fields, an empty body, a cleared or malformed doctorId, malformed JSON", async () => {
    const w = await world();
    const id = await seed(w);
    for (const key of ["ownerId", "petId", "status", "total", "paidAmount", "version", "lineItems", "responsibleAdminId", "auditOutbox"]) {
      const res = await patch(w.adminCookie, id, { complaint: "x", [key]: key === "status" ? STATUS.PAID : 1 });
      expectProblem(res, 400);
      expect(fieldErrors(res)).toHaveProperty(key);
    }
    expectProblem(await patch(w.adminCookie, id, {}), 400);
    expectProblem(await patch(w.adminCookie, id, { doctorId: null }), 400);
    expectProblem(await patch(w.adminCookie, id, { doctorId: "nope" }), 400);
    expectProblem(await patch(w.vetCookie, id, { weightKg: 0 }), 400);
    expectProblem(await patch(w.vetCookie, id, { weightKg: "5" }), 400);
    expectProblem(await patch(w.adminCookie, id, { scheduledAt: "2026-07-01" }), 400);
    const malformed = await invoke(PATCH, {
      method: "PATCH",
      path: `/api/appointments/${id}`,
      cookie: w.adminCookie,
      rawBody: "{not json",
      params: { id },
    });
    expectProblem(malformed, 400);
    expect(await raw(id)).toMatchObject({ version: 0, status: STATUS.IN_PROGRESS, total: 0, paidAmount: 0 });
  });
});

describe("booking fields (Administrator)", () => {
  it("updates scheduledAt (stored in UTC) and complaint and bumps version", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const res = await patch(w.adminCookie, id, { scheduledAt: "2026-07-01T10:00:00+02:00", complaint: "  itching " });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({ id, scheduledAt: "2026-07-01T08:00:00.000Z", complaint: "itching", version: 1 });
    expect(await raw(id)).toMatchObject({ scheduledAt: new Date("2026-07-01T08:00:00Z"), version: 1 });
    expect(await auditRows(id)).toHaveLength(0); // not an audited field (rule 9)
  });

  it("clears the complaint with null or blank text (the field is unset, never an empty string)", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    for (const value of [null, "   "]) {
      await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { complaint: "again" } });
      const res = await patch(w.adminCookie, id, { complaint: value });
      expect(res.status).toBe(200);
      expect(body(res)).not.toHaveProperty("complaint");
      expect(await raw(id)).not.toHaveProperty("complaint");
    }
  });

  it("allows scheduledAt and complaint in every non-terminal status, and rejects them in Closed and Cancelled (409)", async () => {
    const w = await world();
    for (const status of STATUSES) {
      const id = await seed(w, { status });
      const res = await patch(w.adminCookie, id, { complaint: `in ${status}` });
      if ((TERMINAL as readonly string[]).includes(status)) {
        expectProblem(res, 409);
        expect((await raw(id))?.complaint).toBe("limping");
      } else {
        expect(res.status, status).toBe(200);
        expect(body(res).complaint).toBe(`in ${status}`);
      }
    }
  });

  it("does not return or store anything the client must not see (auditOutbox absent)", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const res = await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) });
    expect(res.text).not.toContain("auditOutbox");
    expect(res.text).not.toContain("entryId");
  });
});

describe("clinical fields (assigned Veterinarian)", () => {
  it("writes anamnesis, diagnosis, examinationNotes and weightKg, trims text and bumps version", async () => {
    const w = await world();
    const id = await seed(w);
    const res = await patch(w.vetCookie, id, {
      anamnesis: "  since Monday ",
      diagnosis: "sprain",
      examinationNotes: "swollen paw",
      weightKg: 11.4,
    });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({
      anamnesis: "since Monday",
      diagnosis: "sprain",
      examinationNotes: "swollen paw",
      weightKg: 11.4,
      version: 1,
      status: STATUS.IN_PROGRESS,
    });
    expect(await auditRows(id)).toHaveLength(0); // rule 9 lists no clinical write
    expect(((await raw(id)) as { auditOutbox: unknown[] }).auditOutbox).toEqual([]);
    expect((await read(w.vetCookie, id)).json).toMatchObject({ diagnosis: "sprain", version: 1 });
  });

  it("clears a clinical text with null or blank text (unset, never an empty string)", async () => {
    const w = await world();
    const id = await seed(w, { extra: { diagnosis: "sprain", anamnesis: "x" } });
    const res = await patch(w.vetCookie, id, { diagnosis: null, anamnesis: "  " });
    expect(res.status).toBe(200);
    expect(body(res)).not.toHaveProperty("diagnosis");
    expect(body(res)).not.toHaveProperty("anamnesis");
    const stored = await raw(id);
    expect(stored).not.toHaveProperty("diagnosis");
    expect(stored).not.toHaveProperty("anamnesis");
  });

  it("is allowed exactly in CLINICAL_EDITABLE and 409 in every other status (also Closed and Cancelled)", async () => {
    const w = await world();
    for (const status of STATUSES) {
      const id = await seed(w, { status });
      const res = await patch(w.vetCookie, id, { diagnosis: `in ${status}` });
      if ((CLINICAL_EDITABLE as readonly string[]).includes(status)) {
        expect(res.status, status).toBe(200);
        expect(body(res).diagnosis).toBe(`in ${status}`);
      } else {
        expectProblem(res, 409);
        expect(await raw(id), status).toMatchObject({ version: 0 });
        expect((await raw(id))?.diagnosis, status).toBeUndefined();
      }
    }
  });

  it("allows editing again after the document is back in InProgress (the state an R3 rollback leaves)", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.READY, extra: { diagnosis: "sprain" } });
    expectProblem(await patch(w.vetCookie, id, { diagnosis: "fracture" }), 409);
    await Appointment.updateOne({ _id: id }, { $set: { status: STATUS.IN_PROGRESS } });
    const res = await patch(w.vetCookie, id, { diagnosis: "fracture" });
    expect(res.status).toBe(200);
    expect(body(res).diagnosis).toBe("fracture");
  });

  it("bumps version, so a compare-and-set taken before the write (a concurrent T3) fails", async () => {
    const w = await world();
    const id = await seed(w, { extra: { diagnosis: "sprain" } });
    const before = (await raw(id))?.version as number;
    expect((await patch(w.vetCookie, id, { diagnosis: null })).status).toBe(200);

    const stale = await commitAudited({
      model: Appointment,
      filter: { _id: id, version: before, status: STATUS.IN_PROGRESS },
      update: { $set: { status: STATUS.READY }, $inc: { version: 1 } },
      entries: [
        newAuditEntry({
          entityType: "Appointment",
          entityId: id,
          action: "status.changed",
          field: "status",
          from: STATUS.IN_PROGRESS,
          to: STATUS.READY,
          actor: { userId: w.vet.id, role: ROLES.VETERINARIAN },
        }),
      ],
    });
    expect(stale).toBeNull();
    expect((await raw(id))?.status).toBe(STATUS.IN_PROGRESS);
  });

  it("answers 404 and writes nothing once the doctor was reassigned away from the Veterinarian", async () => {
    const w = await world();
    const id = await seed(w);
    expect((await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) })).status).toBe(200);
    expectProblem(await patch(w.vetCookie, id, { diagnosis: "late" }), 404);
    expect((await raw(id))?.diagnosis).toBeUndefined();
  });
});

describe("doctor reassignment (rule 13)", () => {
  it("is audited exactly once and removes the former doctor's access at once", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CHECK_IN });
    expect((await read(w.vetCookie, id)).status).toBe(200);

    const res = await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({ doctorId: w.otherVet.employeeId, doctorName: "Dr. Other", version: 1 });

    expectProblem(await read(w.vetCookie, id), 404);
    expect((await read(w.otherVetCookie, id)).status).toBe(200);

    // The flush after the write projected the entry and emptied the outbox.
    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityType: "Appointment",
      action: "doctor.reassigned",
      field: "doctorId",
      from: w.vet.employeeId,
      to: w.otherVet.employeeId,
      actorRole: ROLES.ADMINISTRATOR,
    });
    expect(String(rows[0].actorId)).toBe(w.admin.id);
    expect(((await raw(id)) as { auditOutbox: unknown[] }).auditOutbox).toEqual([]);
    await flushAllOutboxes();
    expect(await auditRows(id)).toHaveLength(1); // a repeated flush never duplicates
  });

  it("audits a first assignment with from: null", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT, doctor: null });
    const res = await patch(w.adminCookie, id, { doctorId: String(w.vet.employeeId) });
    expect(res.status).toBe(200);
    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "doctorId", from: null, to: w.vet.employeeId });
  });

  it("is allowed in every DOCTOR_REASSIGNABLE status and 409 elsewhere, writing nothing", async () => {
    const w = await world();
    for (const status of STATUSES) {
      const id = await seed(w, { status });
      const res = await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) });
      if ((DOCTOR_REASSIGNABLE as readonly string[]).includes(status)) {
        expect(res.status, status).toBe(200);
        expect(await auditRows(id), status).toHaveLength(1);
      } else {
        expectProblem(res, 409);
        expect(await raw(id), status).toMatchObject({ version: 0 });
        expect(String((await raw(id))?.doctorId), status).toBe(w.vet.employeeId);
        expect(await auditRows(id), status).toHaveLength(0);
        expect(((await raw(id)) as { auditOutbox: unknown[] }).auditOutbox, status).toEqual([]);
      }
    }
  });

  it("answers 409 for the doctor in a status where other booking fields are still editable (Ready) without writing the other fields", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.READY });
    expectProblem(await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId), complaint: "changed" }), 409);
    expect((await raw(id))?.complaint).toBe("limping");
  });

  it("answers 400 with field error doctorId for an absent, inactive, non-Veterinarian or malformed target", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const inactive = await createUser(ROLES.VETERINARIAN, { employeeActive: false });
    const reception = await createUser(ROLES.ADMINISTRATOR);
    const targets = [missingId(), String(inactive.employeeId), String(reception.employeeId)];
    for (const doctorId of targets) {
      const res = await patch(w.adminCookie, id, { doctorId });
      expectProblem(res, 400);
      expect(fieldErrors(res).doctorId).toEqual(["Doctor must be an active Veterinarian"]);
    }
    expect(await raw(id)).toMatchObject({ version: 0 });
    expect(await auditRows(id)).toHaveLength(0);
  });

  it("gives create and patch the same 400 body for an invalid doctor", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const inactive = await createUser(ROLES.VETERINARIAN, { employeeActive: false });
    const viaPatch = await patch(w.adminCookie, id, { doctorId: String(inactive.employeeId) });
    const created = await invoke(POST, {
      method: "POST",
      path: "/api/appointments",
      cookie: w.adminCookie,
      body: { scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId, doctorId: String(inactive.employeeId) },
    });
    expect(created.status).toBe(400);
    expect(fieldErrors(created).doctorId).toEqual(fieldErrors(viaPatch).doctorId);
  });

  it("is a no-op, with no audit entry and no version change, when the doctor is already assigned", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CHECK_IN });
    const res = await patch(w.adminCookie, id, { doctorId: String(w.vet.employeeId) });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({ doctorId: w.vet.employeeId, version: 0 });
    expect(await auditRows(id)).toHaveLength(0);
    expect(((await raw(id)) as { auditOutbox: unknown[] }).auditOutbox).toEqual([]);
  });

  it("changes booking fields and the doctor in one atomic write with one audit entry", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const res = await patch(w.adminCookie, id, {
      doctorId: String(w.otherVet.employeeId),
      scheduledAt: "2026-08-01T09:00:00Z",
      complaint: null,
    });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({ doctorId: w.otherVet.employeeId, scheduledAt: "2026-08-01T09:00:00.000Z", version: 1 });
    expect(body(res)).not.toHaveProperty("complaint");
    expect(await auditRows(id)).toHaveLength(1);
  });

  it("keeps ownerId and responsibleAdminId when the doctor changes", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.APPOINTMENT });
    const res = await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) });
    expect(body(res)).toMatchObject({ ownerId: w.ownerId, responsibleAdminId: w.admin.employeeId });
  });

  it("covers the unavailable-doctor path: the Administrator reassigns, the new doctor edits the diagnosis", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.IN_PROGRESS });
    expectProblem(await patch(w.otherVetCookie, id, { diagnosis: "x" }), 404);
    expect((await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) })).status).toBe(200);
    const res = await patch(w.otherVetCookie, id, { diagnosis: "sprain" });
    expect(res.status).toBe(200);
    expect(body(res)).toMatchObject({ diagnosis: "sprain", version: 2 });
    expectProblem(await patch(w.vetCookie, id, { diagnosis: "old doctor" }), 404);
  });

  it("never loses the audit record when the process dies right after the commit (outbox recovery)", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CHECK_IN });
    setAuditFault((stage) => {
      if (stage === "afterCommit") throw new Error("crash after commit");
    });
    const res = await patch(w.adminCookie, id, { doctorId: String(w.otherVet.employeeId) });
    expect(res.status).toBe(500);
    setAuditFault(null);

    // The change is committed together with its outbox entry ...
    const stored = (await raw(id)) as { doctorId: unknown; auditOutbox: { field: string; from: unknown }[] };
    expect(String(stored.doctorId)).toBe(w.otherVet.employeeId);
    expect(stored.auditOutbox).toHaveLength(1);
    expect(stored.auditOutbox[0]).toMatchObject({ field: "doctorId" });
    // ... and the recovery projects it once.
    expect(await flushAllOutboxes()).toEqual({ flushed: 1, failed: 0 });
    expect(await auditRows(id)).toHaveLength(1);
  });

  it("keeps the audit trail consistent under concurrent reassignments (compare-and-set, retried once)", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CHECK_IN });
    const targets = await Promise.all(
      Array.from({ length: 5 }, () => createUser(ROLES.VETERINARIAN)),
    );
    const results = await Promise.all(
      targets.map((vet) => patch(w.adminCookie, id, { doctorId: String(vet.employeeId) })),
    );
    for (const result of results) expect([200, 409]).toContain(result.status);
    const ok = results.filter((result) => result.status === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);

    const rows = await auditRows(id);
    expect(rows).toHaveLength(ok);
    // The entries form one unbroken chain from the original doctor to the stored one.
    const next = new Map(rows.map((row) => [String(row.from), String(row.to)]));
    let cursor = String(w.vet.employeeId);
    for (let step = 0; step < rows.length; step += 1) cursor = next.get(cursor) as string;
    expect(cursor).toBe(String((await raw(id))?.doctorId));
    expect(await raw(id)).toMatchObject({ version: ok });
  });
});

describe("service level", () => {
  it("appointmentService.patch enforces the role-level check itself", async () => {
    const w = await world();
    const id = await seed(w);
    const ownerActor = { userId: String(new mongoose.Types.ObjectId()), role: ROLES.PET_OWNER, ownerId: w.ownerId };
    await expect(appointmentService.patch(ownerActor as never, id, { complaint: "x" })).rejects.toMatchObject({ status: 403 });
  });
});
