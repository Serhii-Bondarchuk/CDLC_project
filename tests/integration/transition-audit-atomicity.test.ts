import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as appointmentRoute from "@/app/api/appointments/[id]/route";
import * as auditRoute from "@/app/api/audit-log/route";
import * as transitionsRoute from "@/app/api/appointments/[id]/transitions/route";
import { setAuditFault, type AuditFaultStage } from "@/server/audit/fault";
import { bootstrapDb } from "@/server/db/models";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { STATUS } from "@/shared/appointment-status";
import { assertAuditConsistent, auditTrail } from "../helpers/audit-consistency";
import {
  createAppointmentWorld,
  rawAppointment,
  seedAppointment,
  type AppointmentWorld,
} from "../helpers/appointment-world";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke } from "../helpers/invoke";

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

let w: AppointmentWorld;

beforeEach(async () => {
  await resetDb();
  w = await createAppointmentWorld();
  vi.spyOn(console, "error").mockImplementation(() => undefined); // failed flushes and the injected 500 are logged
});

afterEach(() => {
  setAuditFault(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeTestDb();
});

const transition = (cookie: string, id: string, body: unknown) =>
  invoke(transitionsRoute.POST, { method: "POST", path: `/api/appointments/${id}/transitions`, cookie, body, params: { id } });
const patch = (cookie: string, id: string, body: unknown) =>
  invoke(appointmentRoute.PATCH, { method: "PATCH", path: `/api/appointments/${id}`, cookie, body, params: { id } });
const readAuditLog = (query = "") => invoke(auditRoute.GET, { path: `/api/audit-log${query}`, cookie: w.adminCookie });

interface AuditItem {
  entityId: string;
  action: string;
  field?: string;
  from?: unknown;
  to?: unknown;
}
const itemsOf = (res: { json: unknown }) => (res.json as { items: AuditItem[]; total: number }).items;
const rowCount = (id: string) => AuditLog.countDocuments({ entityType: "Appointment", entityId: id });

describe("status change and audit record are atomic (rule 2, TASK 6.2 audit atomicity)", () => {
  it("(a) a failing projection does not fail the request: 200, status changed, entry kept in the outbox, later read shows it once", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("audit projection is down");
    });

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: STATUS.IN_PROGRESS });

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.IN_PROGRESS);
    expect(stored?.auditOutbox).toHaveLength(1);
    expect(stored?.auditOutbox[0]).toMatchObject({ field: "status", from: STATUS.CHECK_IN, to: STATUS.IN_PROGRESS });
    expect(await rowCount(id)).toBe(0);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });

    setAuditFault(null); // the projection works again
    const read = await readAuditLog(`?entityId=${id}`);
    expect(read.status).toBe(200);
    expect(itemsOf(read)).toHaveLength(1);
    expect(itemsOf(read)[0]).toMatchObject({ entityId: id, action: "status.changed", from: STATUS.CHECK_IN, to: STATUS.IN_PROGRESS });

    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(0);
    expect(await rowCount(id)).toBe(1);
    expect(itemsOf(await readAuditLog(`?entityId=${id}`))).toHaveLength(1); // reading again never duplicates
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("(a) a crash right after the commit (before any flush) still leaves the record: status and entry exist together", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    setAuditFault((stage) => {
      if (stage === "afterCommit") throw new Error("process died after the commit");
    });

    const res = await transition(w.adminCookie, id, { to: STATUS.ON_HOLD });
    expect(res.status).toBe(500); // the caller sees the crash, the data stays consistent

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.ON_HOLD);
    expect(stored?.auditOutbox).toHaveLength(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.IN_PROGRESS, expectedEntries: 1 });

    setAuditFault(null);
    const read = await readAuditLog(`?entityId=${id}`);
    expect(itemsOf(read)).toHaveLength(1);
    expect(itemsOf(read)[0]).toMatchObject({ field: "status", from: STATUS.IN_PROGRESS, to: STATUS.ON_HOLD });
    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(0);
  });

  it("(a) a recorded rollback keeps its reason through a failed projection", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("down");
    });
    expect((await transition(w.adminCookie, id, { to: STATUS.CHECK_IN, reason: "Started too early" })).status).toBe(200);
    setAuditFault(null);
    expect(itemsOf(await readAuditLog(`?entityId=${id}`))).toHaveLength(1);
    expect((await AuditLog.findOne({ entityId: id }).lean())?.reason).toBe("Started too early");
  });

  it("(b) a second audited write between commit and flush (doctor reassignment): both entries survive and are projected once", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    let interleaved: number | undefined;
    let fired = false;
    setAuditFault(async (stage) => {
      if (stage !== "afterCommit" || fired) return;
      fired = true;
      interleaved = (await patch(w.adminCookie, id, { doctorId: w.otherVet.employeeId })).status;
    });

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);
    expect(interleaved).toBe(200);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.IN_PROGRESS);
    expect(String(stored?.doctorId)).toBe(w.otherVet.employeeId);
    expect(stored?.version).toBe(2); // transition + reassignment
    expect(stored?.auditOutbox).toHaveLength(0);

    const rows = await AuditLog.find({ entityType: "Appointment", entityId: id }).sort({ at: 1 }).lean();
    expect(rows.map((row) => [row.action, row.field, row.from, row.to])).toEqual([
      ["status.changed", "status", STATUS.CHECK_IN, STATUS.IN_PROGRESS],
      ["doctor.reassigned", "doctorId", w.vet.employeeId, w.otherVet.employeeId],
    ]);
    expect(new Set(rows.map((row) => row.sourceEntryId)).size).toBe(2);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 2 });
  });

  it("(b) a second transition between commit and flush: the status chain is unbroken and ends at the current status", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    let interleaved: number | undefined;
    let fired = false;
    setAuditFault(async (stage) => {
      if (stage !== "afterCommit" || fired) return;
      fired = true;
      interleaved = (await transition(w.vetCookie, id, { to: STATUS.ON_HOLD })).status;
    });

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);
    expect(interleaved).toBe(200);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.ON_HOLD);
    expect(stored?.version).toBe(2);
    const rows = await AuditLog.find({ entityType: "Appointment", entityId: id }).sort({ at: 1 }).lean();
    expect(rows.map((row) => [row.from, row.to])).toEqual([
      [STATUS.CHECK_IN, STATUS.IN_PROGRESS],
      [STATUS.IN_PROGRESS, STATUS.ON_HOLD],
    ]);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 2 });
  });

  it("(b) interleaved write plus a failing projection: both entries stay in the outbox, a later read projects each exactly once", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    let fired = false;
    setAuditFault(async (stage: AuditFaultStage) => {
      if (stage === "project") throw new Error("audit projection is down");
      if (fired) return;
      fired = true;
      expect((await patch(w.adminCookie, id, { doctorId: w.otherVet.employeeId })).status).toBe(200);
    });

    expect((await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS })).status).toBe(200);
    const stored = await rawAppointment(id);
    expect(stored?.auditOutbox).toHaveLength(2);
    expect(await rowCount(id)).toBe(0);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 2 });

    setAuditFault(null);
    expect(itemsOf(await readAuditLog(`?entityId=${id}`))).toHaveLength(2);
    expect(itemsOf(await readAuditLog(`?entityId=${id}`))).toHaveLength(2);
    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(0);
    expect(await rowCount(id)).toBe(2);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 2 });
  });

  it("(b) parallel transitions on different appointments and a failing projection: every status keeps its record", async () => {
    const ids = await Promise.all(Array.from({ length: 4 }, () => seedAppointment(w, { status: STATUS.CHECK_IN })));
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("down");
    });
    const results = await Promise.all(ids.map((id) => transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS })));
    expect(results.every((res) => res.status === 200)).toBe(true);

    setAuditFault(null);
    expect(itemsOf(await readAuditLog()).length).toBe(4);
    for (const id of ids) await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("(c) issues exactly one write on the appointment before the flush, and no revert write at all", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const calls: { method: string; args: unknown[] }[] = [];
    for (const method of [
      "insertOne",
      "insertMany",
      "updateOne",
      "updateMany",
      "replaceOne",
      "findOneAndUpdate",
      "findOneAndReplace",
      "findOneAndDelete",
      "deleteOne",
      "deleteMany",
      "bulkWrite",
    ] as const) {
      const original = Appointment.collection[method].bind(Appointment.collection) as (...args: unknown[]) => unknown;
      vi.spyOn(Appointment.collection, method).mockImplementation(((...args: unknown[]) => {
        calls.push({ method, args });
        return original(...args);
      }) as never);
    }

    let writesBeforeFlush = -1;
    setAuditFault((stage) => {
      if (stage === "project" && writesBeforeFlush < 0) writesBeforeFlush = calls.length; // the flush starts here
    });

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);

    expect(writesBeforeFlush).toBe(1);
    const [write] = calls;
    expect(write.method).toBe("findOneAndUpdate");
    const [filter, update] = write.args as [Record<string, unknown>, Record<string, Record<string, unknown>>];
    expect(filter).toMatchObject({ status: STATUS.CHECK_IN, version: 0 });
    expect(String(filter._id)).toBe(id);
    expect(update.$set).toMatchObject({ status: STATUS.IN_PROGRESS });
    expect(Object.keys(update.$set).filter((key) => key !== "updatedAt")).toEqual(["status"]); // Mongoose adds updatedAt
    expect(update.$inc).toEqual({ version: 1 });
    expect((update.$push.auditOutbox as { $each: unknown[] }).$each).toHaveLength(1);

    // After the flush the only other write is the outbox `$pull`; nothing writes a status again.
    expect(calls).toHaveLength(2);
    expect(calls[1].method).toBe("updateOne");
    expect(Object.keys(calls[1].args[1] as object)).toEqual(["$pull"]);
    expect(calls.some((call, index) => index > 0 && JSON.stringify(call.args).includes('"status"'))).toBe(false);
  });

  it("(c) a rejected transition issues no write at all", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const write = vi.spyOn(Appointment.collection, "findOneAndUpdate");
    const update = vi.spyOn(Appointment.collection, "updateOne");

    expect((await transition(w.adminCookie, id, { to: STATUS.PAID })).status).toBe(409);
    expect((await transition(w.adminCookie, id, { to: STATUS.APPOINTMENT })).status).toBe(400);
    expect((await transition(w.otherVetCookie, id, { to: STATUS.IN_PROGRESS })).status).toBe(404);
    expect(write).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("(d) a compare-and-set miss writes neither the status nor an audit entry", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const original = Appointment.findOneAndUpdate.bind(Appointment) as (...args: unknown[]) => unknown;
    vi.spyOn(Appointment, "findOneAndUpdate").mockImplementation(((...args: unknown[]) =>
      // Another writer commits first on every attempt, so the filter on `version` never matches.
      Appointment.collection
        .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $inc: { version: 1 } })
        .then(() => original(...args))) as never);

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(409);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.CHECK_IN);
    expect(stored?.auditOutbox).toHaveLength(0);
    expect(await rowCount(id)).toBe(0);
    expect(await auditTrail(id)).toHaveLength(0);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 0 });
  });

  it("(d) a guard failure or a missing reason writes neither the status nor an audit entry", async () => {
    const held = await seedAppointment(w, { status: STATUS.READY, extra: { total: 1000, paidAmount: 1000 } });
    expect((await transition(w.adminCookie, held, { to: STATUS.IN_PROGRESS, reason: "fix" })).status).toBe(409);
    expect((await transition(w.adminCookie, held, { to: STATUS.IN_PROGRESS })).status).toBe(400);
    expect((await rawAppointment(held))?.version).toBe(0);
    await assertAuditConsistent(held, { initialStatus: STATUS.READY, expectedEntries: 0 });
  });
});

describe("assertAuditConsistent (the helper reused by Increments 20-21)", () => {
  it("passes for an untouched appointment and counts entries from the test's own log, not from version", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 0 });

    // A booking edit bumps `version` and writes no entry.
    expect((await patch(w.adminCookie, id, { complaint: "Limping" })).status).toBe(200);
    expect((await rawAppointment(id))?.version).toBe(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 0 });

    expect((await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS })).status).toBe(200);
    expect((await rawAppointment(id))?.version).toBe(2);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("rejects a status that was committed without its audit record", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { status: STATUS.IN_PROGRESS } });
    await expect(assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN })).rejects.toThrow();
  });

  it("rejects an entry that does not end at the current status, a broken chain and a wrong count", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    expect((await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS })).status).toBe(200);

    await expect(assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 2 })).rejects.toThrow();
    await expect(assertAuditConsistent(id, { initialStatus: STATUS.APPOINTMENT })).rejects.toThrow(); // chain starts elsewhere
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { status: STATUS.ON_HOLD } });
    await expect(assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN })).rejects.toThrow();
  });

  it("does not count an entry twice while it sits in both the outbox and AuditLog", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("down");
    });
    await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    setAuditFault(null);

    // Projected, but not yet pulled from the outbox (a crash between the two flush steps).
    const entry = (await rawAppointment(id))?.auditOutbox[0] as { entryId: string } & Record<string, unknown>;
    const { entryId, ...row } = entry;
    await AuditLog.collection.insertOne({ ...row, sourceEntryId: entryId });
    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(1);
    expect(await auditTrail(id)).toHaveLength(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });
});
