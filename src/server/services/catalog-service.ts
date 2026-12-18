import type { QueryFilter } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { ConflictError, NotFoundError } from "@/server/http/errors";
import { Medication, type MedicationAttrs } from "@/server/models/medication";
import { Service, type ServiceAttrs } from "@/server/models/service";
import { paginated, type Paginated } from "@/shared/pagination";
import type {
  CreateMedicationInput,
  ListMedicationsQuery,
  UpdateMedicationInput,
} from "@/shared/schemas/medication";
import type {
  CreateServiceInput,
  ListServicesQuery,
  ServiceCategory,
  UpdateServiceInput,
} from "@/shared/schemas/service";

/** The price-list service as the API returns it: an allow-list, never the stored document. Prices are minor units. */
export interface ServiceView {
  id: string;
  code: string;
  name: string;
  category: ServiceCategory;
  durationMinutes: number;
  price: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * `purchasePrice` is returned to Veterinarians too: § 2 grants them read access to Medications
 * without field limits. Prices are minor units.
 */
export interface MedicationView {
  id: string;
  sku: string;
  name: string;
  dosageForm: string;
  purchasePrice: number;
  salePrice: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

type Stamped<T> = T & { _id: unknown; createdAt?: Date; updatedAt?: Date };

const timestamps = (record: { createdAt?: Date; updatedAt?: Date }) => ({
  createdAt: (record.createdAt ?? new Date(0)).toISOString(),
  updatedAt: (record.updatedAt ?? new Date(0)).toISOString(),
});

function toServiceView(service: Stamped<ServiceAttrs>): ServiceView {
  return {
    id: String(service._id),
    code: service.code,
    name: service.name,
    category: service.category as ServiceCategory,
    durationMinutes: service.durationMinutes,
    price: service.price,
    active: service.active,
    ...timestamps(service),
  };
}

function toMedicationView(medication: Stamped<MedicationAttrs>): MedicationView {
  return {
    id: String(medication._id),
    sku: medication.sku,
    name: medication.name,
    dosageForm: medication.dosageForm,
    purchasePrice: medication.purchasePrice,
    salePrice: medication.salePrice,
    active: medication.active,
    ...timestamps(medication),
  };
}

/** A user-typed search text is matched literally, never as a regular expression. */
function containsText(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

/** Turns the unique-index violation of a repeated or concurrent create/update into a 409 that names the value. */
async function uniqueOr409<T>(label: string, value: string | undefined, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { code?: unknown }).code === 11000) {
      throw new ConflictError(value === undefined ? `${label} already exists` : `${label} "${value}" already exists`);
    }
    throw error;
  }
}

// ---------------------------------------------------------------- services

export async function listServices(actor: Actor, query: ListServicesQuery): Promise<Paginated<ServiceView>> {
  assertRoleCan(actor, "service:read");
  await connectDb();

  const filter: QueryFilter<ServiceAttrs> = {};
  if (query.active !== undefined) filter.active = query.active;
  if (query.category !== undefined) filter.category = query.category;
  if (query.q !== undefined) {
    const text = containsText(query.q);
    filter.$or = [{ name: text }, { code: text }];
  }

  const [items, total] = await Promise.all([
    Service.find(filter)
      .sort({ code: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Service.countDocuments(filter),
  ]);
  return paginated(items.map(toServiceView), total, query);
}

export async function getService(actor: Actor, id: string): Promise<ServiceView> {
  assertRoleCan(actor, "service:read");
  await connectDb();
  const service = await Service.findById(id).lean();
  if (!service) throw new NotFoundError();
  return toServiceView(service);
}

export async function createService(actor: Actor, input: CreateServiceInput): Promise<ServiceView> {
  assertRoleCan(actor, "service:create");
  await connectDb();
  const service = await uniqueOr409("Service code", input.code, () => Service.create(input));
  return toServiceView(service.toObject());
}

export async function updateService(actor: Actor, id: string, input: UpdateServiceInput): Promise<ServiceView> {
  assertRoleCan(actor, "service:update");
  await connectDb();
  const service = await Service.findById(id);
  if (!service) throw new NotFoundError();
  service.set(input);
  await uniqueOr409("Service code", input.code, () => service.save());
  return toServiceView(service.toObject());
}

/** "Delete" of a Service is deactivation: the record stays, line items keep their snapshots (BE-1, § 2). */
export async function deactivateService(actor: Actor, id: string): Promise<ServiceView> {
  assertRoleCan(actor, "service:delete");
  await connectDb();
  const service = await Service.findByIdAndUpdate(id, { $set: { active: false } }, { returnDocument: "after" }).lean();
  if (!service) throw new NotFoundError();
  return toServiceView(service);
}

/**
 * For the line-item service (Increment 16): the active price-list entry to snapshot, or `null` when
 * the id is unknown or the entry is inactive. No actor: the caller has done its own authorisation.
 */
export async function getActiveService(id: string): Promise<ServiceView | null> {
  await connectDb();
  const service = await Service.findOne({ _id: id, active: true }).lean();
  return service ? toServiceView(service) : null;
}

// ------------------------------------------------------------- medications

export async function listMedications(
  actor: Actor,
  query: ListMedicationsQuery,
): Promise<Paginated<MedicationView>> {
  assertRoleCan(actor, "medication:read");
  await connectDb();

  const filter: QueryFilter<MedicationAttrs> = {};
  if (query.active !== undefined) filter.active = query.active;
  if (query.q !== undefined) {
    const text = containsText(query.q);
    filter.$or = [{ name: text }, { sku: text }];
  }

  const [items, total] = await Promise.all([
    Medication.find(filter)
      .sort({ sku: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Medication.countDocuments(filter),
  ]);
  return paginated(items.map(toMedicationView), total, query);
}

export async function getMedication(actor: Actor, id: string): Promise<MedicationView> {
  assertRoleCan(actor, "medication:read");
  await connectDb();
  const medication = await Medication.findById(id).lean();
  if (!medication) throw new NotFoundError();
  return toMedicationView(medication);
}

export async function createMedication(actor: Actor, input: CreateMedicationInput): Promise<MedicationView> {
  assertRoleCan(actor, "medication:create");
  await connectDb();
  const medication = await uniqueOr409("Medication SKU", input.sku, () => Medication.create(input));
  return toMedicationView(medication.toObject());
}

export async function updateMedication(
  actor: Actor,
  id: string,
  input: UpdateMedicationInput,
): Promise<MedicationView> {
  assertRoleCan(actor, "medication:update");
  await connectDb();
  const medication = await Medication.findById(id);
  if (!medication) throw new NotFoundError();
  medication.set(input);
  await uniqueOr409("Medication SKU", input.sku, () => medication.save());
  return toMedicationView(medication.toObject());
}

/** "Delete" of a Medication is deactivation: the record stays, line items keep their snapshots. */
export async function deactivateMedication(actor: Actor, id: string): Promise<MedicationView> {
  assertRoleCan(actor, "medication:delete");
  await connectDb();
  const medication = await Medication.findByIdAndUpdate(
    id,
    { $set: { active: false } },
    { returnDocument: "after" },
  ).lean();
  if (!medication) throw new NotFoundError();
  return toMedicationView(medication);
}

/** For the line-item and prescription services: the active medication to snapshot, or `null`. */
export async function getActiveMedication(id: string): Promise<MedicationView | null> {
  await connectDb();
  const medication = await Medication.findOne({ _id: id, active: true }).lean();
  return medication ? toMedicationView(medication) : null;
}

export const catalogService = {
  listServices,
  getService,
  createService,
  updateService,
  deactivateService,
  getActiveService,
  listMedications,
  getMedication,
  createMedication,
  updateMedication,
  deactivateMedication,
  getActiveMedication,
};
