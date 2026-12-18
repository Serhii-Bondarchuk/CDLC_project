import { Types } from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setAuditFault } from "@/server/audit/fault";
import {
  commitAudited,
  flushAllOutboxes,
  flushOutbox,
  newAuditEntry,
  projectEntry,
} from "@/server/audit/outbox";
import { bootstrapDb, registerModel } from "@/server/db/models";
import { AuditLog } from "@/server/models/audit-log";
import { ROLES } from "@/shared/roles";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { OutboxHostDoc } from "../helpers/outbox-host";

const actor = { userId: String(new Types.ObjectId()), role: ROLES.ADMINISTRATOR };

beforeAll(async () => {
  await connectTestDb();
  registerModel(OutboxHostDoc);
  await OutboxHostDoc.init();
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

async function createHost(extra: Record<string, unknown> = {}) {
  return OutboxHostDoc.create({ label: "host", ...extra });
}

const entryFor = (hostId: unknown, extra: Record<string, unknown> = {}) =>
  newAuditEntry({
    entityType: "OutboxHostDoc",
    entityId: String(hostId),
    action: "status_change",
    field: "status",
    from: "new",
    to: "done",
    actor,
    ...extra,
  });

/** The raw stored document: bypasses Mongoose casting, so it shows exactly what is in MongoDB. */
const rawHost = (id: unknown) => OutboxHostDoc.collection.findOne({ _id: new Types.ObjectId(String(id)) });
const outboxOf = async (id: unknown) => ((await rawHost(id))?.auditOutbox ?? []) as { entryId: string }[];

describe("spike: aggregation-pipeline findOneAndUpdate (the form Increment 20 relies on)", () => {
  it("sets a field from $field arithmetic and appends to the array with $concatArrays, guarded by $expr", async () => {
    const host = await createHost({ amount: 100 });
    const entry = entryFor(host._id, { field: "amount", from: 100, to: 130, action: "payment", entryId: "pay:1" });

    const updated = await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "new", $expr: { $lte: [{ $add: ["$amount", 30] }, 200] } },
      update: [{ $set: { amount: { $add: ["$amount", 30] }, version: { $add: ["$version", 1] } } }],
      entries: [entry],
    });

    expect(updated).not.toBeNull();
    expect(updated?.amount).toBe(130);
    expect(updated?.version).toBe(1);
    const stored = await rawHost(host._id);
    expect(stored?.amount).toBe(130);
    expect(stored?.auditOutbox).toHaveLength(1);
    expect(stored?.auditOutbox[0]).toMatchObject({ entryId: "pay:1", field: "amount", from: 100, to: 130 });

    // The $expr bound: a second +100 would exceed 200, so nothing is written.
    const miss = await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, $expr: { $lte: [{ $add: ["$amount", 100] }, 200] } },
      update: [{ $set: { amount: { $add: ["$amount", 100] } } }],
      entries: [entryFor(host._id, { entryId: "pay:2" })],
    });
    expect(miss).toBeNull();
    expect((await rawHost(host._id))?.amount).toBe(130);
    expect(await outboxOf(host._id)).toHaveLength(1);
  });

  it("stores a reason that starts with $ literally", async () => {
    const host = await createHost();
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: [{ $set: { status: "done" } }],
      entries: [entryFor(host._id, { reason: "$amount refunded", entryId: "e1" })],
    });
    expect((await outboxOf(host._id))[0]).toMatchObject({ reason: "$amount refunded" });
  });

  it("appends to an outbox that does not exist yet", async () => {
    const created = await OutboxHostDoc.collection.insertOne({ label: "legacy", status: "new", amount: 0, version: 0 });
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: created.insertedId },
      update: [{ $set: { status: "done" } }],
      entries: [entryFor(created.insertedId, { entryId: "e1" })],
    });
    expect(await outboxOf(created.insertedId)).toHaveLength(1);
  });
});

describe("commitAudited", () => {
  it("(a) stores the change and exactly one outbox entry in one write", async () => {
    const host = await createHost();
    const entry = entryFor(host._id);

    const updated = await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "new", version: 0 },
      update: { $set: { status: "done" }, $inc: { version: 1 } },
      entries: [entry],
    });

    expect(updated?.status).toBe("done");
    const stored = await rawHost(host._id);
    expect(stored).toMatchObject({ status: "done", version: 1 });
    expect(stored?.auditOutbox).toHaveLength(1);
    expect(stored?.auditOutbox[0]).toMatchObject({
      entryId: entry.entryId,
      entityType: "OutboxHostDoc",
      action: "status_change",
      field: "status",
      from: "new",
      to: "done",
      actorRole: ROLES.ADMINISTRATOR,
    });
    expect(String(stored?.auditOutbox[0].entityId)).toBe(String(host._id));
    expect(String(stored?.auditOutbox[0].actorId)).toBe(actor.userId);
    expect(stored?.auditOutbox[0].at).toBeInstanceOf(Date);
    // Nothing is in AuditLog until a flush: the outbox entry is the audit record.
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it("stores several entries of one change together", async () => {
    const host = await createHost();
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: { $set: { status: "done", amount: 5 } },
      entries: [entryFor(host._id), entryFor(host._id, { field: "amount", from: 0, to: 5 })],
    });
    expect(await outboxOf(host._id)).toHaveLength(2);
  });

  it("(f) returns null on a compare-and-set miss and writes neither the change nor an entry", async () => {
    const host = await createHost();
    const miss = await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "other", version: 0 },
      update: { $set: { status: "done" } },
      entries: [entryFor(host._id)],
    });
    expect(miss).toBeNull();
    const stored = await rawHost(host._id);
    expect(stored?.status).toBe("new");
    expect(stored?.auditOutbox).toHaveLength(0);
  });

  it("lets exactly one of two parallel compare-and-set writes win", async () => {
    const host = await createHost();
    const attempt = (to: string) =>
      commitAudited({
        model: OutboxHostDoc,
        filter: { _id: host._id, status: "new", version: 0 },
        update: { $set: { status: to }, $inc: { version: 1 } },
        entries: [entryFor(host._id, { to })],
      });
    const results = await Promise.all([attempt("a"), attempt("b")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await outboxOf(host._id)).toHaveLength(1);
  });

  it("rejects a malformed call before writing", async () => {
    const host = await createHost();
    const base = { model: OutboxHostDoc, filter: { _id: host._id } };
    await expect(commitAudited({ ...base, update: { $set: { status: "x" } }, entries: [] })).rejects.toThrow(RangeError);
    const entry = entryFor(host._id, { entryId: "same" });
    await expect(
      commitAudited({ ...base, update: { $set: { status: "x" } }, entries: [entry, entry] }),
    ).rejects.toThrow(/unique/);
    await expect(
      commitAudited({ ...base, update: { status: "x" } as never, entries: [entryFor(host._id)] }),
    ).rejects.toThrow(TypeError);
    await expect(
      commitAudited({
        ...base,
        update: { $set: { status: "x" }, $push: { auditOutbox: {} } } as never,
        entries: [entryFor(host._id)],
      }),
    ).rejects.toThrow(TypeError);
    expect((await rawHost(host._id))?.status).toBe("new");
  });
});

describe("newAuditEntry", () => {
  it("builds a unique id per entry, omits absent optional values and validates ids", () => {
    const id = String(new Types.ObjectId());
    const a = newAuditEntry({ entityType: "X", entityId: id, action: "a", actor });
    const b = newAuditEntry({ entityType: "X", entityId: id, action: "a", actor });
    expect(a.entryId).not.toBe(b.entryId);
    expect(Object.keys(a).sort()).toEqual(["action", "actorId", "actorRole", "at", "entityId", "entityType", "entryId"]);
    expect(newAuditEntry({ entityType: "X", entityId: id, action: "a", actor, entryId: "pay:1", to: null }).to).toBeNull();
    expect(() => newAuditEntry({ entityType: "X", entityId: "nope", action: "a", actor })).toThrow(RangeError);
    expect(() =>
      newAuditEntry({ entityType: "X", entityId: id, action: "a", actor: { userId: "nope", role: ROLES.ADMINISTRATOR } }),
    ).toThrow(RangeError);
  });
});

describe("flushOutbox", () => {
  async function committedHost() {
    const host = await createHost();
    const entry = entryFor(host._id);
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: { $set: { status: "done" } },
      entries: [entry],
    });
    return { host, entry };
  }

  it("(b) projects each entry once and empties the outbox", async () => {
    const { host, entry } = await committedHost();

    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(1);

    expect(await outboxOf(host._id)).toHaveLength(0);
    const rows = await AuditLog.find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sourceEntryId: entry.entryId,
      entityType: "OutboxHostDoc",
      action: "status_change",
      field: "status",
      from: "new",
      to: "done",
      actorRole: ROLES.ADMINISTRATOR,
    });
    expect(String(rows[0].entityId)).toBe(String(host._id));
    expect(rows[0].at.toISOString()).toBe(entry.at.toISOString());
    // The status change and its record stay consistent: the host kept its data.
    expect((await rawHost(host._id))?.status).toBe("done");
  });

  it("does not touch version or the other fields of the host", async () => {
    const { host } = await committedHost();
    const before = await rawHost(host._id);
    await flushOutbox(OutboxHostDoc, host._id);
    const after = await rawHost(host._id);
    expect({ ...after, auditOutbox: [] }).toEqual({ ...before, auditOutbox: [] });
  });

  it("(c) yields one row when flushed twice", async () => {
    const { host } = await committedHost();
    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(1);
    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(1);
  });

  it("(c) yields one row when flushed in parallel", async () => {
    const { host } = await committedHost();
    await Promise.all(Array.from({ length: 8 }, () => flushOutbox(OutboxHostDoc, host._id)));
    expect(await AuditLog.countDocuments()).toBe(1);
    expect(await outboxOf(host._id)).toHaveLength(0);
  });

  it("returns 0 for a document without entries or one that does not exist", async () => {
    const host = await createHost();
    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(0);
    expect(await flushOutbox(OutboxHostDoc, new Types.ObjectId())).toBe(0);
  });

  it("(d) keeps the change and the entry when the projection fails, and a later flush recovers without duplicates", async () => {
    const { host, entry } = await committedHost();
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("projection down");
    });

    await expect(flushOutbox(OutboxHostDoc, host._id)).rejects.toThrow("projection down");

    // The data change is committed and its audit record is still there, in the outbox.
    expect((await rawHost(host._id))?.status).toBe("done");
    expect((await outboxOf(host._id)).map((e) => e.entryId)).toEqual([entry.entryId]);
    expect(await AuditLog.countDocuments()).toBe(0);

    setAuditFault(null);
    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(1);
    expect(await AuditLog.countDocuments()).toBe(1);
    expect(await outboxOf(host._id)).toHaveLength(0);
    expect(await flushOutbox(OutboxHostDoc, host._id)).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(1);
  });

  it("(d) keeps only the failed entries when one of several projections fails", async () => {
    const host = await createHost();
    const good = entryFor(host._id, { entryId: "good" });
    const bad = entryFor(host._id, { entryId: "bad" });
    await commitAudited({ model: OutboxHostDoc, filter: { _id: host._id }, update: { $set: { status: "x" } }, entries: [good, bad] });
    setAuditFault((stage, context) => {
      if (stage === "project" && context.entryId === "bad") throw new Error("boom");
    });

    await expect(flushOutbox(OutboxHostDoc, host._id)).rejects.toThrow("boom");
    expect((await outboxOf(host._id)).map((e) => e.entryId)).toEqual(["bad"]);
    expect((await AuditLog.find().lean()).map((row) => row.sourceEntryId)).toEqual(["good"]);

    setAuditFault(null);
    await flushOutbox(OutboxHostDoc, host._id);
    expect((await AuditLog.find().lean()).map((row) => row.sourceEntryId).sort()).toEqual(["bad", "good"]);
  });

  it("(d) a crash between the commit and the flush leaves the entry in the outbox, and the next flush projects it", async () => {
    const host = await createHost();
    setAuditFault((stage) => {
      if (stage === "afterCommit") throw new Error("crash after commit");
    });

    await expect(
      commitAudited({
        model: OutboxHostDoc,
        filter: { _id: host._id, status: "new" },
        update: { $set: { status: "done" } },
        entries: [entryFor(host._id, { entryId: "e1" })],
      }),
    ).rejects.toThrow("crash after commit");

    expect((await rawHost(host._id))?.status).toBe("done");
    expect((await outboxOf(host._id)).map((e) => e.entryId)).toEqual(["e1"]);

    setAuditFault(null);
    expect(await flushAllOutboxes()).toEqual({ flushed: 1, failed: 0 });
    expect(await AuditLog.countDocuments({ sourceEntryId: "e1" })).toBe(1);
  });

  it("(e) projects both entries exactly once when a concurrent write lands between the commit and the flush", async () => {
    const host = await createHost();
    const first = entryFor(host._id, { entryId: "first", to: "a" });
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "new" },
      update: { $set: { status: "a" }, $inc: { version: 1 } },
      entries: [first],
    });

    // The interleaved write: another request commits before the first one flushes.
    const second = entryFor(host._id, { entryId: "second", from: "a", to: "b" });
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id, status: "a" },
      update: { $set: { status: "b" }, $inc: { version: 1 } },
      entries: [second],
    });
    expect((await outboxOf(host._id)).map((e) => e.entryId)).toEqual(["first", "second"]);

    await Promise.all([flushOutbox(OutboxHostDoc, host._id), flushOutbox(OutboxHostDoc, host._id)]);

    expect((await AuditLog.find().lean()).map((row) => row.sourceEntryId).sort()).toEqual(["first", "second"]);
    expect(await outboxOf(host._id)).toHaveLength(0);
    expect((await rawHost(host._id))?.version).toBe(2);
  });

  it("never removes an entry that was added after the flush read the outbox", async () => {
    const host = await createHost();
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: { $set: { status: "a" } },
      entries: [entryFor(host._id, { entryId: "first" })],
    });
    // A write lands while the first entry is being projected.
    setAuditFault(async (stage) => {
      if (stage !== "project") return;
      setAuditFault(null);
      await commitAudited({
        model: OutboxHostDoc,
        filter: { _id: host._id },
        update: { $set: { status: "b" } },
        entries: [entryFor(host._id, { entryId: "late" })],
      });
    });

    await flushOutbox(OutboxHostDoc, host._id);
    expect((await outboxOf(host._id)).map((e) => e.entryId)).toEqual(["late"]);

    await flushOutbox(OutboxHostDoc, host._id);
    expect(await AuditLog.countDocuments()).toBe(2);
    expect(await outboxOf(host._id)).toHaveLength(0);
  });
});

describe("flushAllOutboxes", () => {
  it("projects the entries of every host document and reports failures without stopping", async () => {
    const hosts = await Promise.all([createHost(), createHost(), createHost()]);
    for (const [index, host] of hosts.entries()) {
      await commitAudited({
        model: OutboxHostDoc,
        filter: { _id: host._id },
        update: { $set: { status: "done" } },
        entries: [entryFor(host._id, { entryId: `e${index}` })],
      });
    }
    setAuditFault((stage, context) => {
      if (stage === "project" && context.entryId === "e1") throw new Error("boom");
    });

    expect(await flushAllOutboxes()).toEqual({ flushed: 2, failed: 1 });
    expect((await AuditLog.find().lean()).map((row) => row.sourceEntryId).sort()).toEqual(["e0", "e2"]);

    setAuditFault(null);
    expect(await flushAllOutboxes()).toEqual({ flushed: 1, failed: 0 });
    expect(await AuditLog.countDocuments()).toBe(3);
    expect(await flushAllOutboxes()).toEqual({ flushed: 0, failed: 0 });
  });

  it("recovers stuck entries at start-up through bootstrapDb()", async () => {
    const host = await createHost();
    await commitAudited({
      model: OutboxHostDoc,
      filter: { _id: host._id },
      update: { $set: { status: "done" } },
      entries: [entryFor(host._id, { entryId: "stuck" })],
    });
    expect(await AuditLog.countDocuments()).toBe(0);

    await bootstrapDb();

    expect(await AuditLog.countDocuments({ sourceEntryId: "stuck" })).toBe(1);
    expect(await outboxOf(host._id)).toHaveLength(0);
  });
});

describe("projectEntry", () => {
  it("never changes an existing row: a second projection of the same entry is a no-op", async () => {
    const id = new Types.ObjectId();
    const entry = entryFor(id, { entryId: "same", to: "first" });
    await projectEntry(entry);
    await projectEntry({ ...entry, to: "changed", reason: "tampered" });
    const rows = await AuditLog.find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].to).toBe("first");
    expect(rows[0].reason).toBeUndefined();
  });
});

describe("fault seam", () => {
  it("is refused outside NODE_ENV=test", () => {
    const original = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      expect(() => setAuditFault(() => undefined)).toThrow(/NODE_ENV/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = original;
    }
  });

  it("is inert when NODE_ENV is not test, even if a hook was installed earlier", async () => {
    const original = process.env.NODE_ENV;
    setAuditFault(() => {
      throw new Error("must not run");
    });
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      await expect(projectEntry(entryFor(new Types.ObjectId(), { entryId: "inert" }))).resolves.toBeUndefined();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = original;
    }
    expect(await AuditLog.countDocuments({ sourceEntryId: "inert" })).toBe(1);
  });
});
