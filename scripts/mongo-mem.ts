/**
 * No-Docker MongoDB: starts a real `mongod` through mongodb-memory-server on a fixed port
 * and keeps it running until Ctrl+C. Use the printed URI as MONGODB_URI (see .env.example).
 *
 * The first run downloads the mongod binary (needs network access) and caches it on disk;
 * later runs start offline. Data lives in memory and is lost when the process stops.
 *
 * Usage: `npm run db:mem` (port 27017; override with MONGO_MEM_PORT).
 */
import { MongoMemoryServer } from "mongodb-memory-server";

const port = Number(process.env.MONGO_MEM_PORT ?? 27017);

async function main(): Promise<void> {
  const server = await MongoMemoryServer.create({ instance: { port, ip: "127.0.0.1" } });
  const base = server.getUri();

  console.log(`mongod is ready at ${base}`);
  console.log(`  dev          ${base}vetclinic_dev`);
  console.log(`  integration  ${base}vetclinic_test`);
  console.log(`  E2E          ${base}vetclinic_e2e`);
  console.log("Press Ctrl+C to stop.");

  const stop = async (): Promise<void> => {
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error: unknown) => {
  console.error("Could not start mongod:", error);
  process.exit(1);
});
