import mongoose, { Schema } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDb, disconnectDb, getConnectionStats } from "@/server/db/connect";
import { bootstrapDb, registerModel } from "@/server/db/models";
import { closeTestDb, connectTestDb, dropTestDb } from "../helpers/db";

beforeAll(async () => {
  await connectTestDb();
});

afterAll(async () => {
  await closeTestDb();
});

describe("connectDb", () => {
  it("is connected to the integration database", () => {
    expect(mongoose.connection.name).toBe("vetclinic_test");
    expect(mongoose.connection.readyState).toBe(1);
  });

  it("creates the connection once under repeated and concurrent calls (DB-4)", async () => {
    await disconnectDb();
    const before = getConnectionStats().connectCalls;

    const results = await Promise.all(Array.from({ length: 20 }, () => connectDb()));
    await connectDb();
    await connectDb();

    expect(getConnectionStats().connectCalls - before).toBe(1);
    expect(getConnectionStats().connections).toBe(1);
    expect(new Set(results).size).toBe(1);
    expect(mongoose.connection.readyState).toBe(1);
  });

  it("reuses the connection stored on globalThis", async () => {
    const first = await connectDb();
    const second = await connectDb();
    expect(second).toBe(first);
    expect(Symbol.for("vetclinic.db") in globalThis).toBe(true);
  });
});

describe("bootstrapDb", () => {
  it("creates the indexes of registered models on an empty database, without the seed", async () => {
    await dropTestDb();

    const schema = new Schema({ code: String, owner: String }, { versionKey: false });
    schema.index({ code: 1 }, { unique: true, name: "code_unique" });
    schema.index({ owner: 1, code: 1 }, { name: "owner_code" });
    const model = registerModel(mongoose.model("BootstrapProbe", schema, "bootstrap_probe"));

    await bootstrapDb();

    const names = (await model.collection.indexes()).map((index) => index.name);
    expect(names).toEqual(expect.arrayContaining(["_id_", "code_unique", "owner_code"]));

    await expect(model.create({ code: "A", owner: "x" })).resolves.toBeDefined();
    await expect(model.create({ code: "A", owner: "y" })).rejects.toMatchObject({ code: 11000 });
  });

  it("is safe to call repeatedly", async () => {
    await expect(bootstrapDb()).resolves.toBeUndefined();
    await expect(bootstrapDb()).resolves.toBeUndefined();
  });

  it("does not drop indexes that are absent from the schema (no syncIndexes in the app)", async () => {
    const collection = mongoose.connection.collection("bootstrap_probe");
    await collection.createIndex({ extra: 1 }, { name: "extra_manual" });

    await bootstrapDb();

    const names = (await collection.indexes()).map((index) => index.name);
    expect(names).toContain("extra_manual");
  });
});
