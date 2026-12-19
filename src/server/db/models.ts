import { flushAllOutboxes } from "@/server/audit/outbox";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Employee } from "@/server/models/employee";
import { Medication } from "@/server/models/medication";
import { Owner } from "@/server/models/owner";
import { Payment } from "@/server/models/payment";
import { Pet } from "@/server/models/pet";
import { Prescription } from "@/server/models/prescription";
import { Service } from "@/server/models/service";
import { User } from "@/server/models/user";
import { openConnection } from "./connect";

/** What the registry needs from a Mongoose model; every `Model` satisfies it. */
export interface IndexedModel {
  readonly modelName: string;
  init(): Promise<unknown>;
}

const REGISTRY_KEY = Symbol.for("vetclinic.modelRegistry");
const globalStore = globalThis as typeof globalThis & {
  [REGISTRY_KEY]?: Map<string, IndexedModel>;
};

// On `globalThis` for the same reason as the connection: start-up code and route bundles must agree.
const registry = (globalStore[REGISTRY_KEY] ??= new Map<string, IndexedModel>());

/** Adds a model to the registry (idempotent by model name) and returns it. */
export function registerModel<M extends IndexedModel>(model: M): M {
  registry.set(model.modelName, model);
  return model;
}

export function getRegisteredModels(): IndexedModel[] {
  return [...registry.values()];
}

/**
 * Opens the connection and creates the indexes of every registered model (`Model.init()`, which
 * creates the collection and runs `createIndexes`), then projects audit entries left in any outbox
 * by a crash into `AuditLog` (start-up recovery, TASK § 4.4 rule 2). Safe to call repeatedly. It
 * never calls `syncIndexes()`, which would drop indexes that are not in the schema.
 */
export async function bootstrapDb(): Promise<void> {
  await openConnection();
  await Promise.all(getRegisteredModels().map((model) => model.init()));
  await flushAllOutboxes();
}

// Model modules are imported and registered here, one line per model, as the increments add them.
// A model that is not registered is invisible to start-up index creation (`instrumentation.ts`).
registerModel(Employee);
registerModel(User);
registerModel(Service);
registerModel(Medication);
registerModel(Owner);
registerModel(Pet);
registerModel(AuditLog);
registerModel(Appointment);
registerModel(Payment);
registerModel(Prescription);
// Models with an `auditOutbox` also call `registerOutboxHost(...)` in their own module (the Appointment does).
