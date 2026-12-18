import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as route from "@/app/api/audit-log/route";
import { commitAudited, newAuditEntry } from "@/server/audit/outbox";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { AuditLog } from "@/server/models/audit-log";
import { ROLES, type Role } from "@/shared/roles";
import { assertSafeDatabaseName, closeTestDb, connectTestDb, DEFAULT_TEST_URI, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { OutboxHostDoc } from "../helpers/outbox-host";
import { createUser, loginCookie } from "../helpers/users";

beforeAll(async () => {
  // A never-seeded, empty database: dropped over a separate connection before the app connects.
  const uri = process.env.TEST_MONGODB_URI ?? DEFAULT_TEST_URI;
  assertSafeDatabaseName(uri);
  const cleaner = await mongoose.createConnection(uri).asPromise();
  await cleaner.dropDatabase();
  await cleaner.close();

  await connectTestDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

const cookieFor = async (role: Role) => loginCookie(await createUser(role));
const adminCookie = () => cookieFor(ROLES.ADMINISTRATOR);

const get = (cookie: string | undefined, query = "") => invoke(route.GET, { path: `/api/audit-log${query}`, cookie });

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface Row {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  field?: string;
  from?: unknown;
  to?: unknown;
  reason?: string;
  actorId: string;
  actorRole: string;
  at: string;
}
const rowsOf = (res: InvokeResult) => (res.json as { items: Row[] }).items;
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;

async function insertRow(overrides: Record<string, unknown> = {}) {
  const row = {
    entityType: "Appointment",
    entityId: new Types.ObjectId(),
    action: "status_change",
    field: "status",
    from: "Appointment",
    to: "CheckIn",
    actorId: new Types.ObjectId(),
    actorRole: ROLES.ADMINISTRATOR,
    at: new Date("2026-03-10T12:00:00.000Z"),
    ...overrides,
  };
  await AuditLog.create({ ...row, sourceEntryId: String(new Types.ObjectId()) });
  return row;
}

describe("registration and indexes", () => {
  it("registers AuditLog; bootstrapDb() on a never-seeded database creates the entity/at and unique sourceEntryId indexes", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("AuditLog");

    await bootstrapDb();
    const indexes = await AuditLog.collection.indexes();
    const byName = Object.fromEntries(indexes.map((index) => [index.name, index]));
    expect(byName.entity_at.key).toEqual({ entityType: 1, entityId: 1, at: 1 });
    expect(byName.sourceEntryId_unique).toMatchObject({ key: { sourceEntryId: 1 }, unique: true });
    // Default autoIndex is kept on the model.
    expect(AuditLog.schema.get("autoIndex")).not.toBe(false);
  });
});

describe("AuditLog is append-only", () => {
  it("rejects every Mongoose update and delete path", async () => {
    await insertRow();
    const doc = await AuditLog.findOne();
    const message = /append-only/;

    await expect(AuditLog.updateOne({}, { $set: { action: "x" } })).rejects.toThrow(message);
    await expect(AuditLog.updateMany({}, { $set: { action: "x" } })).rejects.toThrow(message);
    await expect(AuditLog.replaceOne({}, { action: "x" })).rejects.toThrow(message);
    await expect(AuditLog.findOneAndUpdate({}, { $set: { action: "x" } })).rejects.toThrow(message);
    await expect(AuditLog.findOneAndReplace({}, { action: "x" })).rejects.toThrow(message);
    await expect(AuditLog.findOneAndDelete({})).rejects.toThrow(message);
    await expect(AuditLog.deleteOne({})).rejects.toThrow(message);
    await expect(AuditLog.deleteMany({})).rejects.toThrow(message);
    await expect(AuditLog.bulkWrite([{ deleteOne: { filter: {} } }])).rejects.toThrow(message);
    if (!doc) throw new Error("row missing");
    doc.action = "changed";
    await expect(doc.save()).rejects.toThrow(message);
    await expect(doc.deleteOne()).rejects.toThrow(message);

    expect(await AuditLog.countDocuments()).toBe(1);
    expect((await AuditLog.findOne().lean())?.action).toBe("status_change");
  });

  it("answers 405 problem+json with Allow: GET to every write method, before authentication and validation", async () => {
    for (const [name, handler] of [
      ["POST", route.POST],
      ["PUT", route.PUT],
      ["PATCH", route.PATCH],
      ["DELETE", route.DELETE],
    ] as const) {
      for (const cookie of [undefined, await cookieFor(ROLES.PET_OWNER), await cookieFor(ROLES.VETERINARIAN), await adminCookie()]) {
        const res = await invoke(handler, { method: name, path: "/api/audit-log", cookie, rawBody: "{not json" });
        expectProblem(res, 405);
        expect(res.headers.get("allow")).toBe("GET");
      }
    }
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("exports no handler other than GET and the four 405 handlers", () => {
    const methods = Object.keys(route).filter((key) => /^[A-Z]+$/.test(key));
    expect(methods.sort()).toEqual(["DELETE", "GET", "PATCH", "POST", "PUT"]);
  });
});

describe("GET /api/audit-log", () => {
  it("lets only the Administrator read; Veterinarian and Pet Owner get 403 before any query, even for an invalid query", async () => {
    await insertRow();
    for (const role of [ROLES.VETERINARIAN, ROLES.PET_OWNER]) {
      const cookie = await cookieFor(role);
      expectProblem(await get(cookie), 403);
      expectProblem(await get(cookie, "?entityId=not-an-id&page=0&bogus=1"), 403);
    }
    const ok = await get(await adminCookie());
    expect(ok.status).toBe(200);
    expect(rowsOf(ok)).toHaveLength(1);
  });

  it("answers 401 without a session or with a bad one", async () => {
    expectProblem(await get(undefined), 401);
    expectProblem(await get("vc_session=garbage"), 401);
  });

  it("returns the allow-listed row, newest first, in the list envelope", async () => {
    const entityId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    await insertRow({ entityId, actorId, at: new Date("2026-03-10T10:00:00.000Z"), reason: undefined });
    await insertRow({
      entityId,
      actorId,
      at: new Date("2026-03-11T10:00:00.000Z"),
      action: "payment",
      field: "paidAmount",
      from: 0,
      to: 5000,
      reason: "cash",
    });

    const res = await get(await adminCookie());

    expect(res.status).toBe(200);
    const body = res.json as { items: Row[]; total: number; page: number; pageSize: number };
    expect(body).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    expect(body.items.map((row) => row.action)).toEqual(["payment", "status_change"]);
    expect(body.items[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
      entityType: "Appointment",
      entityId: String(entityId),
      action: "payment",
      field: "paidAmount",
      from: 0,
      to: 5000,
      reason: "cash",
      actorId: String(actorId),
      actorRole: ROLES.ADMINISTRATOR,
      at: "2026-03-11T10:00:00.000Z",
    });
    expect(Object.keys(body.items[1]).sort()).toEqual(
      ["action", "actorId", "actorRole", "at", "entityId", "entityType", "field", "from", "id", "to"].sort(),
    );
    expect(res.text).not.toContain("sourceEntryId");
  });

  it("filters by entityType, entityId, actorId and the date range", async () => {
    const appointmentA = new Types.ObjectId();
    const appointmentB = new Types.ObjectId();
    const admin = new Types.ObjectId();
    const vet = new Types.ObjectId();
    await insertRow({ entityId: appointmentA, actorId: admin, at: new Date("2026-03-01T09:00:00.000Z") });
    await insertRow({ entityId: appointmentA, actorId: vet, at: new Date("2026-03-05T09:00:00.000Z") });
    await insertRow({ entityId: appointmentB, actorId: admin, at: new Date("2026-03-10T09:00:00.000Z") });
    await insertRow({ entityType: "Payment", entityId: appointmentB, actorId: admin, at: new Date("2026-03-20T09:00:00.000Z") });
    const cookie = await adminCookie();
    const ids = async (query: string) => rowsOf(await get(cookie, query)).map((row) => row.at.slice(0, 10)).sort();

    expect(await ids(`?entityId=${appointmentA}`)).toEqual(["2026-03-01", "2026-03-05"]);
    expect(await ids(`?entityType=Payment`)).toEqual(["2026-03-20"]);
    expect(await ids(`?entityType=Appointment&entityId=${appointmentB}`)).toEqual(["2026-03-10"]);
    expect(await ids(`?actorId=${vet}`)).toEqual(["2026-03-05"]);
    expect(await ids(`?actorId=${admin}`)).toEqual(["2026-03-01", "2026-03-10", "2026-03-20"]);
    // Date-only bounds cover the whole UTC day.
    expect(await ids("?from=2026-03-05&to=2026-03-10")).toEqual(["2026-03-05", "2026-03-10"]);
    expect(await ids("?from=2026-03-06")).toEqual(["2026-03-10", "2026-03-20"]);
    expect(await ids("?to=2026-03-01")).toEqual(["2026-03-01"]);
    // A date-time is exact.
    expect(await ids("?from=2026-03-05T09:00:01Z&to=2026-03-10T08:59:59Z")).toEqual([]);
    expect(await ids("?from=2026-03-05T09:00:00Z&to=2026-03-10T09:00:00Z")).toEqual(["2026-03-05", "2026-03-10"]);
    expect(await ids(`?entityId=${new Types.ObjectId()}`)).toEqual([]);
  });

  it("paginates with page and pageSize", async () => {
    for (let day = 1; day <= 5; day += 1) {
      await insertRow({ at: new Date(`2026-04-0${day}T09:00:00.000Z`) });
    }
    const cookie = await adminCookie();

    const first = await get(cookie, "?page=1&pageSize=2");
    expect(first.json).toMatchObject({ total: 5, page: 1, pageSize: 2 });
    expect(rowsOf(first).map((row) => row.at.slice(0, 10))).toEqual(["2026-04-05", "2026-04-04"]);
    const third = await get(cookie, "?page=3&pageSize=2");
    expect(rowsOf(third).map((row) => row.at.slice(0, 10))).toEqual(["2026-04-01"]);
    expect(rowsOf(await get(cookie, "?page=4&pageSize=2"))).toEqual([]);
  });

  it("answers 400 with per-field errors for an invalid query", async () => {
    const cookie = await adminCookie();
    expect(fieldErrors(await get(cookie, "?entityId=nope")).entityId).toBeDefined();
    expect(fieldErrors(await get(cookie, "?actorId=nope")).actorId).toBeDefined();
    expect(fieldErrors(await get(cookie, "?from=yesterday")).from).toBeDefined();
    expect(fieldErrors(await get(cookie, "?to=2026-13-40")).to).toBeDefined();
    expect(fieldErrors(await get(cookie, "?from=2026-03-10&to=2026-03-01")).from).toBeDefined();
    expect(fieldErrors(await get(cookie, "?pageSize=1000")).pageSize).toBeDefined();
    expect(fieldErrors(await get(cookie, "?page=0")).page).toBeDefined();
    const unknown = await get(cookie, "?bogus=1");
    expectProblem(unknown, 400);
    expect(Object.keys(fieldErrors(unknown))).toContain("bogus");
  });

  it("flushes entries stuck in an outbox before answering (lazy flush)", async () => {
    const host = await OutboxHostDoc.create({ label: "host" });
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "new" },
      update: { $set: { status: "done" }, $inc: { version: 1 } },
      entries: [
        newAuditEntry({
          entityType: "OutboxHostDoc",
          entityId: host._id,
          action: "status_change",
          field: "status",
          from: "new",
          to: "done",
          reason: "stuck after a crash",
          actor: { userId: String(new Types.ObjectId()), role: ROLES.ADMINISTRATOR },
        }),
      ],
    });
    expect(await AuditLog.countDocuments()).toBe(0);

    const first = await get(await adminCookie(), `?entityId=${host._id}`);
    expect(rowsOf(first)).toHaveLength(1);
    expect(rowsOf(first)[0]).toMatchObject({ field: "status", from: "new", to: "done", reason: "stuck after a crash" });

    // A second read flushes nothing new and shows no duplicate.
    expect(rowsOf(await get(await adminCookie(), `?entityId=${host._id}`))).toHaveLength(1);
    expect(await AuditLog.countDocuments()).toBe(1);
  });

  it("does not let a Veterinarian or Pet Owner trigger the flush (403 first)", async () => {
    const host = await OutboxHostDoc.create({ label: "host" });
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: { $set: { status: "done" } },
      entries: [
        newAuditEntry({
          entityType: "OutboxHostDoc",
          entityId: host._id,
          action: "status_change",
          actor: { userId: String(new Types.ObjectId()), role: ROLES.ADMINISTRATOR },
        }),
      ],
    });
    expectProblem(await get(await cookieFor(ROLES.VETERINARIAN)), 403);
    expect(await AuditLog.countDocuments()).toBe(0);
  });
});
