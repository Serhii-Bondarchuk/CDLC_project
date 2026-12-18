import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as medicationItemModule from "@/app/api/medications/[id]/route";
import * as medicationCollectionModule from "@/app/api/medications/route";
import * as serviceItemModule from "@/app/api/services/[id]/route";
import * as serviceCollectionModule from "@/app/api/services/route";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Medication } from "@/server/models/medication";
import { Service } from "@/server/models/service";
import { catalogService } from "@/server/services/catalog-service";
import { ROLES, type Role } from "@/shared/roles";
import { assertSafeDatabaseName, closeTestDb, connectTestDb, DEFAULT_TEST_URI, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie } from "../helpers/users";

const { DELETE: deleteService, GET: getService, PATCH: patchService } = serviceItemModule;
const { GET: listServicesRoute, POST: postService } = serviceCollectionModule;
const { DELETE: deleteMedication, GET: getMedication, PATCH: patchMedication } = medicationItemModule;
const { GET: listMedicationsRoute, POST: postMedication } = medicationCollectionModule;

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

async function cookieFor(role: Role): Promise<string> {
  return loginCookie(await createUser(role));
}

const listServices = (cookie?: string, query = "") =>
  invoke(listServicesRoute, { path: `/api/services${query}`, cookie });
const createService = (cookie: string | undefined, body: unknown) =>
  invoke(postService, { method: "POST", path: "/api/services", cookie, body });
const readService = (cookie: string | undefined, id: string) =>
  invoke(getService, { path: `/api/services/${id}`, cookie, params: { id } });
const updateService = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(patchService, { method: "PATCH", path: `/api/services/${id}`, cookie, params: { id }, body });
const removeService = (cookie: string | undefined, id: string) =>
  invoke(deleteService, { method: "DELETE", path: `/api/services/${id}`, cookie, params: { id } });

const listMedications = (cookie?: string, query = "") =>
  invoke(listMedicationsRoute, { path: `/api/medications${query}`, cookie });
const createMedication = (cookie: string | undefined, body: unknown) =>
  invoke(postMedication, { method: "POST", path: "/api/medications", cookie, body });
const readMedication = (cookie: string | undefined, id: string) =>
  invoke(getMedication, { path: `/api/medications/${id}`, cookie, params: { id } });
const updateMedication = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(patchMedication, { method: "PATCH", path: `/api/medications/${id}`, cookie, params: { id }, body });
const removeMedication = (cookie: string | undefined, id: string) =>
  invoke(deleteMedication, { method: "DELETE", path: `/api/medications/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const idsOf = (res: InvokeResult, key: "code" | "sku") =>
  (res.json as { items: Record<string, string>[] }).items.map((item) => item[key]);

const newService = { code: "EXAM-1", name: "General exam", category: "examination" as const, durationMinutes: 30, price: 4500 };
const newMedication = {
  sku: "AMX-250",
  name: "Amoxicillin 250 mg",
  dosageForm: "tablet",
  purchasePrice: 300,
  salePrice: 550,
};

describe("start-up indexes on a never-seeded database", () => {
  it("registers Service and Medication, and bootstrapDb leaves their unique indexes in place", async () => {
    const registered = getRegisteredModels().map((model) => model.modelName);
    expect(registered).toEqual(expect.arrayContaining(["Service", "Medication"]));

    await bootstrapDb();

    const serviceIndexes = await Service.collection.indexes();
    const medicationIndexes = await Medication.collection.indexes();
    expect(serviceIndexes.find((index) => index.name === "code_unique")).toMatchObject({
      key: { code: 1 },
      unique: true,
    });
    expect(medicationIndexes.find((index) => index.name === "sku_unique")).toMatchObject({
      key: { sku: 1 },
      unique: true,
    });
  });
});

describe("Services: Administrator", () => {
  it("creates, reads, lists, updates and deactivates a service", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);

    const created = await createService(admin, newService);
    expect(created.status).toBe(201);
    const view = created.json as Record<string, unknown>;
    expect(view).toMatchObject({ ...newService, active: true });
    expect(Object.keys(view).sort()).toEqual(
      ["active", "category", "code", "createdAt", "durationMinutes", "id", "name", "price", "updatedAt"].sort(),
    );
    const id = view.id as string;

    expect((await readService(admin, id)).json).toEqual(view);
    expect((await listServices(admin)).json).toMatchObject({ total: 1, page: 1, pageSize: 20 });

    const updated = await updateService(admin, id, { price: 5000, name: "Extended exam", category: "other" });
    expect(updated.status).toBe(200);
    expect(updated.json).toMatchObject({ id, price: 5000, name: "Extended exam", category: "other", code: "EXAM-1" });

    // Re-saving the unchanged code of the same record is not a duplicate.
    expect((await updateService(admin, id, { code: "EXAM-1" })).status).toBe(200);

    const deactivated = await removeService(admin, id);
    expect(deactivated.status).toBe(200);
    expect(deactivated.json).toMatchObject({ id, active: false });
    expect((await removeService(admin, id)).status).toBe(200);
    expect(await Service.countDocuments({ _id: id })).toBe(1);
    expect((await readService(admin, id)).json).toMatchObject({ active: false });
    expect((await updateService(admin, id, { active: true })).json).toMatchObject({ active: true });
  });

  it("answers 409 problem+json for a duplicate code on create and on update", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);
    expect((await createService(admin, newService)).status).toBe(201);

    const duplicate = await createService(admin, { ...newService, name: "Other" });
    expectProblem(duplicate, 409);
    expect(await Service.countDocuments({})).toBe(1);

    const other = await createService(admin, { ...newService, code: "EXAM-2" });
    const otherId = (other.json as { id: string }).id;
    const clash = await updateService(admin, otherId, { code: "EXAM-1" });
    expectProblem(clash, 409);
    expect(await Service.findById(otherId).lean()).toMatchObject({ code: "EXAM-2" });
  });

  it("answers 409 for exactly one of two concurrent creates with the same code", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);
    const results = await Promise.all([createService(admin, newService), createService(admin, newService)]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await Service.countDocuments({})).toBe(1);
  });

  it("filters by active, category and q, and paginates", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);
    await Service.create([
      { ...newService, code: "VAC-RAB", name: "Rabies vaccination", category: "vaccination" },
      { ...newService, code: "VAC-DHP", name: "DHPP vaccination", category: "vaccination", active: false },
      { ...newService, code: "US-1", name: "Abdominal ultrasound", category: "ultrasound" },
      { ...newService, code: "X.Y(1)", name: "Odd [code]", category: "other" },
    ]);

    expect(idsOf(await listServices(admin), "code")).toEqual(["US-1", "VAC-DHP", "VAC-RAB", "X.Y(1)"]);
    expect(idsOf(await listServices(admin, "?active=true"), "code")).toEqual(["US-1", "VAC-RAB", "X.Y(1)"]);
    expect(idsOf(await listServices(admin, "?active=false"), "code")).toEqual(["VAC-DHP"]);
    expect(idsOf(await listServices(admin, "?category=vaccination&active=true"), "code")).toEqual(["VAC-RAB"]);
    expect(idsOf(await listServices(admin, "?q=ULTRA"), "code")).toEqual(["US-1"]);
    expect(idsOf(await listServices(admin, "?q=vac-"), "code")).toEqual(["VAC-DHP", "VAC-RAB"]);

    // Search text is literal: regex metacharacters match themselves, and `.*` matches nothing.
    expect(idsOf(await listServices(admin, `?q=${encodeURIComponent("X.Y(1)")}`), "code")).toEqual(["X.Y(1)"]);
    expect(idsOf(await listServices(admin, `?q=${encodeURIComponent("[code]")}`), "code")).toEqual(["X.Y(1)"]);
    expect(idsOf(await listServices(admin, `?q=${encodeURIComponent(".*")}`), "code")).toEqual([]);

    const page = await listServices(admin, "?pageSize=2&page=2");
    expect(page.json).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect(idsOf(page, "code")).toEqual(["VAC-RAB", "X.Y(1)"]);
  });

  it("answers 400 with per-field errors for invalid input, 404 for an unknown id", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);

    const decimal = await createService(admin, { ...newService, price: 12.5 });
    expectProblem(decimal, 400);
    expect(fieldErrors(decimal)).toHaveProperty("price");

    expect(fieldErrors(await createService(admin, { ...newService, price: -1 }))).toHaveProperty("price");
    expect(fieldErrors(await createService(admin, { ...newService, category: "dental" }))).toHaveProperty("category");
    expect(fieldErrors(await createService(admin, { name: "x" }))).toHaveProperty("code");
    expectProblem(await createService(admin, { ...newService, total: 1 }), 400);
    expectProblem(
      await invoke(postService, { method: "POST", path: "/api/services", cookie: admin, rawBody: "{" }),
      400,
    );
    expect(await Service.countDocuments({})).toBe(0);

    const id = (await Service.create(newService)).id as string;
    expectProblem(await updateService(admin, id, {}), 400);
    expectProblem(await updateService(admin, id, { price: 1.5 }), 400);
    expectProblem(await updateService(admin, id, { id: missingId() }), 400);
    expectProblem(await readService(admin, "not-an-id"), 400);
    expectProblem(await removeService(admin, "not-an-id"), 400);
    expectProblem(await listServices(admin, "?active=maybe"), 400);
    expectProblem(await listServices(admin, "?category=x"), 400);
    expectProblem(await listServices(admin, "?unknown=1"), 400);

    const target = missingId();
    expectProblem(await readService(admin, target), 404);
    expectProblem(await updateService(admin, target, { price: 1 }), 404);
    expectProblem(await removeService(admin, target), 404);
  });
});

describe("Services: Veterinarian and Pet Owner", () => {
  it("lets a Veterinarian read but not write", async () => {
    const vet = await cookieFor(ROLES.VETERINARIAN);
    const id = (await Service.create(newService)).id as string;

    expect((await listServices(vet)).json).toMatchObject({ total: 1 });
    expect((await readService(vet, id)).json).toMatchObject({ id, code: "EXAM-1" });
    expectProblem(await readService(vet, missingId()), 404);

    expectProblem(await createService(vet, newService), 403);
    expectProblem(await createService(vet, { nonsense: true }), 403); // role-level before validation
    expectProblem(await updateService(vet, id, { price: 1 }), 403);
    expectProblem(await updateService(vet, missingId(), { price: 1 }), 403);
    expectProblem(await removeService(vet, id), 403);
    expect(await Service.findById(id).lean()).toMatchObject({ price: 4500, active: true });
  });

  it("answers 403 to a Pet Owner on every endpoint, for existing, missing and malformed ids", async () => {
    const owner = await cookieFor(ROLES.PET_OWNER);
    const existing = (await Service.create(newService)).id as string;

    expectProblem(await listServices(owner), 403);
    expectProblem(await listServices(owner, "?active=maybe"), 403);
    expectProblem(await createService(owner, newService), 403);
    expectProblem(await createService(owner, { nonsense: true }), 403);
    for (const id of [existing, missingId(), "not-an-id"]) {
      expectProblem(await readService(owner, id), 403);
      expectProblem(await updateService(owner, id, { price: 1 }), 403);
      expectProblem(await removeService(owner, id), 403);
    }
    expect(await Service.findById(existing).lean()).toMatchObject({ price: 4500, active: true });
  });

  it("answers 401 without a valid session", async () => {
    const id = missingId();
    const responses = await Promise.all([
      listServices(undefined),
      createService(undefined, newService),
      readService(undefined, id),
      updateService(undefined, id, { price: 1 }),
      removeService(undefined, id),
      listServices("vc_session=garbage"),
    ]);
    for (const res of responses) expectProblem(res, 401);
  });
});

describe("Medications: Administrator", () => {
  it("creates, reads, lists, updates and deactivates a medication", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);

    const created = await createMedication(admin, newMedication);
    expect(created.status).toBe(201);
    const view = created.json as Record<string, unknown>;
    expect(view).toMatchObject({ ...newMedication, active: true });
    expect(Object.keys(view).sort()).toEqual(
      [
        "active",
        "createdAt",
        "dosageForm",
        "id",
        "name",
        "purchasePrice",
        "salePrice",
        "sku",
        "updatedAt",
      ].sort(),
    );
    const id = view.id as string;

    expect((await readMedication(admin, id)).json).toEqual(view);
    expect((await listMedications(admin)).json).toMatchObject({ total: 1, page: 1, pageSize: 20 });

    const updated = await updateMedication(admin, id, { salePrice: 600, dosageForm: "capsule" });
    expect(updated.json).toMatchObject({ id, salePrice: 600, dosageForm: "capsule", purchasePrice: 300 });
    expect((await updateMedication(admin, id, { sku: "AMX-250" })).status).toBe(200);

    expect((await removeMedication(admin, id)).json).toMatchObject({ id, active: false });
    expect((await removeMedication(admin, id)).status).toBe(200);
    expect(await Medication.countDocuments({ _id: id })).toBe(1);
    expect((await updateMedication(admin, id, { active: true })).json).toMatchObject({ active: true });
  });

  it("answers 409 problem+json for a duplicate sku on create and on update", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);
    expect((await createMedication(admin, newMedication)).status).toBe(201);

    expectProblem(await createMedication(admin, { ...newMedication, name: "Other" }), 409);
    expect(await Medication.countDocuments({})).toBe(1);

    const other = await createMedication(admin, { ...newMedication, sku: "AMX-500" });
    const otherId = (other.json as { id: string }).id;
    expectProblem(await updateMedication(admin, otherId, { sku: "AMX-250" }), 409);
    expect(await Medication.findById(otherId).lean()).toMatchObject({ sku: "AMX-500" });
  });

  it("excludes inactive items when active=true is requested, and filters by q", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);
    await Medication.create([
      { ...newMedication, sku: "AMX-250", name: "Amoxicillin" },
      { ...newMedication, sku: "MET-1", name: "Metacam", active: false },
      { ...newMedication, sku: "PRD-5", name: "Prednisolone" },
    ]);

    expect(idsOf(await listMedications(admin), "sku")).toEqual(["AMX-250", "MET-1", "PRD-5"]);
    expect(idsOf(await listMedications(admin, "?active=true"), "sku")).toEqual(["AMX-250", "PRD-5"]);
    expect(idsOf(await listMedications(admin, "?active=false"), "sku")).toEqual(["MET-1"]);
    expect(idsOf(await listMedications(admin, "?q=meta"), "sku")).toEqual(["MET-1"]);
    expect(idsOf(await listMedications(admin, "?q=prd"), "sku")).toEqual(["PRD-5"]);
    expect(idsOf(await listMedications(admin, `?q=${encodeURIComponent(".*")}`), "sku")).toEqual([]);
    expect((await listMedications(admin, "?pageSize=2")).json).toMatchObject({ total: 3, pageSize: 2 });
  });

  it("answers 400 with per-field errors for invalid input, 404 for an unknown id", async () => {
    const admin = await cookieFor(ROLES.ADMINISTRATOR);

    const decimal = await createMedication(admin, { ...newMedication, salePrice: 5.5 });
    expectProblem(decimal, 400);
    expect(fieldErrors(decimal)).toHaveProperty("salePrice");
    expect(fieldErrors(await createMedication(admin, { ...newMedication, purchasePrice: -1 }))).toHaveProperty(
      "purchasePrice",
    );
    expectProblem(await createMedication(admin, { ...newMedication, stock: 3 }), 400);
    expect(await Medication.countDocuments({})).toBe(0);

    const id = (await Medication.create(newMedication)).id as string;
    expectProblem(await updateMedication(admin, id, {}), 400);
    expectProblem(await updateMedication(admin, id, { salePrice: "5" }), 400);
    expectProblem(await readMedication(admin, "not-an-id"), 400);
    expectProblem(await listMedications(admin, "?category=x"), 400);

    const target = missingId();
    expectProblem(await readMedication(admin, target), 404);
    expectProblem(await updateMedication(admin, target, { salePrice: 1 }), 404);
    expectProblem(await removeMedication(admin, target), 404);
  });
});

describe("Medications: Veterinarian and Pet Owner", () => {
  it("lets a Veterinarian read (purchasePrice included) but not write", async () => {
    const vet = await cookieFor(ROLES.VETERINARIAN);
    const id = (await Medication.create(newMedication)).id as string;

    expect((await listMedications(vet)).json).toMatchObject({ total: 1 });
    expect((await readMedication(vet, id)).json).toMatchObject({ id, purchasePrice: 300, salePrice: 550 });

    expectProblem(await createMedication(vet, newMedication), 403);
    expectProblem(await createMedication(vet, { nonsense: true }), 403);
    expectProblem(await updateMedication(vet, id, { salePrice: 1 }), 403);
    expectProblem(await removeMedication(vet, id), 403);
    expect(await Medication.findById(id).lean()).toMatchObject({ salePrice: 550, active: true });
  });

  it("answers 403 to a Pet Owner on every endpoint and 401 without a session", async () => {
    const owner = await cookieFor(ROLES.PET_OWNER);
    const existing = (await Medication.create(newMedication)).id as string;

    expectProblem(await listMedications(owner), 403);
    expectProblem(await createMedication(owner, newMedication), 403);
    for (const id of [existing, missingId(), "not-an-id"]) {
      expectProblem(await readMedication(owner, id), 403);
      expectProblem(await updateMedication(owner, id, { salePrice: 1 }), 403);
      expectProblem(await removeMedication(owner, id), 403);
    }

    const id = missingId();
    for (const res of [
      await listMedications(undefined),
      await createMedication(undefined, newMedication),
      await readMedication(undefined, id),
      await updateMedication(undefined, id, { salePrice: 1 }),
      await removeMedication(undefined, id),
    ]) {
      expectProblem(res, 401);
    }
  });
});

describe("catalogService.getActiveService / getActiveMedication", () => {
  it("returns the active entry and null for inactive or unknown ids", async () => {
    const service = await Service.create(newService);
    const inactiveService = await Service.create({ ...newService, code: "OLD", active: false });
    const medication = await Medication.create(newMedication);
    const inactiveMedication = await Medication.create({ ...newMedication, sku: "OLD", active: false });

    expect(await catalogService.getActiveService(service.id)).toMatchObject({ code: "EXAM-1", price: 4500 });
    expect(await catalogService.getActiveService(inactiveService.id)).toBeNull();
    expect(await catalogService.getActiveService(missingId())).toBeNull();

    expect(await catalogService.getActiveMedication(medication.id)).toMatchObject({ sku: "AMX-250", salePrice: 550 });
    expect(await catalogService.getActiveMedication(inactiveMedication.id)).toBeNull();
    expect(await catalogService.getActiveMedication(missingId())).toBeNull();
  });
});

describe("no hard delete", () => {
  it("exposes only GET/POST on collections and GET/PATCH/DELETE (deactivation) on items", () => {
    const methods = (module: object) =>
      Object.keys(module)
        .filter((key) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(key))
        .sort();
    expect(methods(serviceCollectionModule)).toEqual(["GET", "POST"]);
    expect(methods(medicationCollectionModule)).toEqual(["GET", "POST"]);
    expect(methods(serviceItemModule)).toEqual(["DELETE", "GET", "PATCH"]);
    expect(methods(medicationItemModule)).toEqual(["DELETE", "GET", "PATCH"]);
  });
});
