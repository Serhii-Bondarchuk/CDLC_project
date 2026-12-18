import mongoose from "mongoose";
import { connectDb, disconnectDb } from "@/server/db/connect";
import { getRegisteredModels } from "@/server/db/models";
import { resetEnvCache } from "@/server/env";

export const DEFAULT_TEST_URI = "mongodb://127.0.0.1:27017/vetclinic_test";
const SAFE_DB_NAME = /_(dev|test|e2e)$/;
const TEST_AUTH_SECRET = "integration-test-secret-0123456789abcdef";

/** Database name of a MongoDB URI (`mongodb://host:port/<name>?...`). */
export function databaseNameOf(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?]+)/.exec(uri);
  if (!match) throw new Error("MongoDB URI has no database name");
  return decodeURIComponent(match[1]);
}

/** Throws unless the URI points at a database whose name ends in `_dev`, `_test` or `_e2e`. */
export function assertSafeDatabaseName(uri: string): string {
  const name = databaseNameOf(uri);
  if (!SAFE_DB_NAME.test(name)) {
    throw new Error(`Refusing to use database "${name}": the name must end in _dev, _test or _e2e`);
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run test helpers with NODE_ENV=production");
  }
  return name;
}

/**
 * Points the app at the integration database, connects through the production `connectDb()` and
 * returns the Mongoose connection. Integration tests only ever touch a database ending in `_test`.
 */
export async function connectTestDb(): Promise<typeof mongoose.connection> {
  const uri = process.env.TEST_MONGODB_URI ?? DEFAULT_TEST_URI;
  const name = assertSafeDatabaseName(uri);
  if (!name.endsWith("_test")) {
    throw new Error(`Integration tests must use a database ending in _test, got "${name}"`);
  }
  applyTestEnv(uri);
  await connectDb();
  return mongoose.connection;
}

/** Sets the environment variables `getEnv()` needs and drops its cache. */
export function applyTestEnv(mongoUri: string): void {
  process.env.MONGODB_URI = mongoUri;
  process.env.AUTH_SECRET ??= TEST_AUTH_SECRET;
  resetEnvCache();
}

/** Removes every document from every collection; indexes are kept. */
export async function resetDb(): Promise<void> {
  assertConnectedToSafeDb();
  const collections = await connectedDb().collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

/** Drops the whole test database, including its indexes. */
export async function dropTestDb(): Promise<void> {
  assertConnectedToSafeDb();
  await mongoose.connection.dropDatabase();
}

/**
 * Re-creates and aligns the indexes of every registered model. `syncIndexes()` drops indexes that
 * are not in the schema, which is why it lives here and in the seed only, never in the app.
 */
export async function syncAllIndexes(): Promise<void> {
  assertConnectedToSafeDb();
  for (const model of getRegisteredModels()) {
    const mongooseModel = mongoose.models[model.modelName];
    await mongooseModel.createCollection();
    await mongooseModel.syncIndexes();
  }
}

export async function closeTestDb(): Promise<void> {
  await disconnectDb();
}

function connectedDb(): NonNullable<typeof mongoose.connection.db> {
  const { db } = mongoose.connection;
  if (!db) throw new Error("Not connected: call connectTestDb() first");
  return db;
}

function assertConnectedToSafeDb(): void {
  const name = mongoose.connection.name;
  if (!name || !SAFE_DB_NAME.test(name)) {
    throw new Error(`Refusing to modify database "${name}": the name must end in _dev, _test or _e2e`);
  }
}
