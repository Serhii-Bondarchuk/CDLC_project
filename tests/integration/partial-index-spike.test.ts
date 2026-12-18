import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeTestDb, connectTestDb } from "../helpers/db";

/**
 * Spike for F-09 / F-10: the chip-number uniqueness design of Increment 10. Unique index on
 * `chipNumber`, partial over the mirrored boolean `isDeleted: false` and `chipNumber` being a string.
 */
const COLLECTION = "spike_partial_unique_pets";

let pets: mongoose.mongo.Collection;

beforeAll(async () => {
  await connectTestDb();
  pets = mongoose.connection.collection(COLLECTION);
  await pets.drop().catch(() => undefined);
  await pets.createIndex(
    { chipNumber: 1 },
    {
      name: "chipNumber_unique_active",
      unique: true,
      partialFilterExpression: { isDeleted: false, chipNumber: { $type: "string" } },
    },
  );
});

afterAll(async () => {
  await pets.drop().catch(() => undefined);
  await closeTestDb();
});

beforeEach(async () => {
  await pets.deleteMany({});
});

describe("partial unique index on chipNumber", () => {
  it("is accepted by MongoDB with the expected definition", async () => {
    const indexes = await pets.indexes();
    const chip = indexes.find((index) => index.name === "chipNumber_unique_active");
    expect(chip).toMatchObject({
      unique: true,
      partialFilterExpression: { isDeleted: false, chipNumber: { $type: "string" } },
    });
  });

  it("rejects a duplicate chip number among non-deleted documents", async () => {
    await pets.insertOne({ name: "Rex", chipNumber: "985112000111222", isDeleted: false });
    await expect(
      pets.insertOne({ name: "Max", chipNumber: "985112000111222", isDeleted: false }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("lets a soft-deleted document keep its chip number while another one reuses it", async () => {
    await pets.insertOne({ name: "Old", chipNumber: "CHIP-1", isDeleted: true, deletedAt: new Date() });
    await expect(
      pets.insertOne({ name: "New", chipNumber: "CHIP-1", isDeleted: false }),
    ).resolves.toBeDefined();
  });

  it("allows several soft-deleted documents with the same chip number", async () => {
    await pets.insertOne({ name: "A", chipNumber: "CHIP-2", isDeleted: true });
    await expect(pets.insertOne({ name: "B", chipNumber: "CHIP-2", isDeleted: true })).resolves.toBeDefined();
  });

  it("frees the chip number once the holder is marked isDeleted: true", async () => {
    const { insertedId } = await pets.insertOne({ name: "Holder", chipNumber: "CHIP-3", isDeleted: false });
    await expect(
      pets.insertOne({ name: "Blocked", chipNumber: "CHIP-3", isDeleted: false }),
    ).rejects.toMatchObject({ code: 11000 });

    await pets.updateOne({ _id: insertedId }, { $set: { isDeleted: true, deletedAt: new Date() } });

    await expect(
      pets.insertOne({ name: "Reuse", chipNumber: "CHIP-3", isDeleted: false }),
    ).resolves.toBeDefined();
  });

  it("never collides for documents without a chipNumber", async () => {
    await pets.insertOne({ name: "NoChip1", isDeleted: false });
    await pets.insertOne({ name: "NoChip2", isDeleted: false });
    await expect(pets.countDocuments({ chipNumber: { $exists: false } })).resolves.toBe(2);
  });

  it("does not index a null chipNumber, but an empty string is a real value that collides", async () => {
    await pets.insertOne({ name: "Null1", chipNumber: null, isDeleted: false });
    await pets.insertOne({ name: "Null2", chipNumber: null, isDeleted: false });

    await pets.insertOne({ name: "Empty1", chipNumber: "", isDeleted: false });
    await expect(pets.insertOne({ name: "Empty2", chipNumber: "", isDeleted: false })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
