import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as appointmentItem from "@/app/api/appointments/[id]/route";
import * as appointmentCollection from "@/app/api/appointments/route";
import * as ownerItem from "@/app/api/owners/[id]/route";
import * as ownerCollection from "@/app/api/owners/route";
import * as petItem from "@/app/api/pets/[id]/route";
import * as petCollection from "@/app/api/pets/route";
import { bootstrapDb } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { STATUS, STATUSES, TERMINAL, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeTestDb();
});

const listOwners = (cookie?: string) => invoke(ownerCollection.GET, { path: "/api/owners", cookie });
const deleteOwner = (cookie: string | undefined, id: string) =>
  invoke(ownerItem.DELETE, { method: "DELETE", path: `/api/owners/${id}`, cookie, params: { id } });
const listPets = (cookie?: string, query = "") => invoke(petCollection.GET, { path: `/api/pets${query}`, cookie });
const readPet = (cookie: string | undefined, id: string) =>
  invoke(petItem.GET, { path: `/api/pets/${id}`, cookie, params: { id } });
const deletePet = (cookie: string | undefined, id: string) =>
  invoke(petItem.DELETE, { method: "DELETE", path: `/api/pets/${id}`, cookie, params: { id } });
const createPet = (cookie: string | undefined, body: unknown) =>
  invoke(petCollection.POST, { method: "POST", path: "/api/pets", cookie, body });
const listAppointments = (cookie?: string) => invoke(appointmentCollection.GET, { path: "/api/appointments", cookie });
const readAppointment = (cookie: string | undefined, id: string) =>
  invoke(appointmentItem.GET, { path: `/api/appointments/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const ids = (res: InvokeResult) => (res.json as { items: { id: string }[] }).items.map((item) => item.id);

let phoneCounter = 0;
async function seedOwner(fullName: string): Promise<string> {
  phoneCounter += 1;
  const owner = await Owner.create({ fullName, phone: `555020${String(phoneCounter).padStart(4, "0")}` });
  return String(owner._id);
}

async function seedPet(ownerId: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const pet = await Pet.create({ ownerId, name, species: "dog", weightKg: 10, ...extra });
  return String(pet._id);
}

interface World {
  admin: TestUser;
  adminCookie: string;
  vetCookie: string;
  ownerId: string;
  ownerCookie: string;
  petId: string;
  otherPetId: string;
}

async function world(): Promise<World> {
  const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Admin Reception" });
  const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Assigned" });
  const ownerId = await seedOwner("Ann Owner");
  const owner = await createUser(ROLES.PET_OWNER, { ownerId });
  return {
    admin,
    adminCookie: await loginCookie(admin),
    vetCookie: await loginCookie(vet),
    ownerId,
    ownerCookie: await loginCookie(owner),
    petId: await seedPet(ownerId, "Rex"),
    otherPetId: await seedPet(ownerId, "Tom"),
  };
}

async function seedAppointment(w: World, petId: string, status: AppointmentStatus): Promise<string> {
  const doc = await Appointment.create({
    scheduledAt: new Date("2026-06-01T09:00:00Z"),
    petId,
    ownerId: w.ownerId,
    responsibleAdminId: w.admin.employeeId,
    status,
    complaint: "limping",
  });
  return String(doc._id);
}

const OPEN = STATUSES.filter((status) => !TERMINAL.includes(status));

describe("open-appointment guard (rule 12, § 5.4 step 7)", () => {
  it.each(OPEN)("blocks the delete of a pet and of its owner while an appointment is %s (409)", async (status) => {
    const w = await world();
    await seedAppointment(w, w.petId, status);

    const pet = await deletePet(w.adminCookie, w.petId);
    expectProblem(pet, 409);
    expect(pet.text).toContain("not closed or cancelled");
    const owner = await deleteOwner(w.adminCookie, w.ownerId);
    expectProblem(owner, 409);
    expect(owner.text).toContain("not closed or cancelled");

    // Nothing was written: not the owner, not either pet.
    expect(await Owner.findById(w.ownerId).lean()).toMatchObject({ isDeleted: false, deletedAt: null });
    expect(await Pet.countDocuments({ ownerId: w.ownerId, isDeleted: true })).toBe(0);
  });

  it.each(TERMINAL)("allows the delete once the only appointment is %s, and the appointment survives", async (status) => {
    const w = await world();
    const id = await seedAppointment(w, w.petId, status);

    expect((await deletePet(w.adminCookie, w.petId)).status).toBe(204);
    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);
    expect(await Appointment.countDocuments({ _id: id })).toBe(1);
  });

  it("lets a pet without an open appointment go while its sibling is blocked", async () => {
    const w = await world();
    await seedAppointment(w, w.petId, STATUS.IN_PROGRESS);
    await seedAppointment(w, w.otherPetId, STATUS.CLOSED);

    expect((await deletePet(w.adminCookie, w.otherPetId)).status).toBe(204);
    expectProblem(await deletePet(w.adminCookie, w.petId), 409);
  });

  it("blocks an owner whose only open appointment belongs to one of several pets", async () => {
    const w = await world();
    await seedAppointment(w, w.petId, STATUS.CANCELLED);
    await seedAppointment(w, w.otherPetId, STATUS.PAID);

    expectProblem(await deleteOwner(w.adminCookie, w.ownerId), 409);
    expect(ids(await listPets(w.adminCookie))).toHaveLength(2);
  });

  it("allows the delete after the open appointment becomes terminal", async () => {
    const w = await world();
    const id = await seedAppointment(w, w.petId, STATUS.READY);
    expectProblem(await deleteOwner(w.adminCookie, w.ownerId), 409);

    await Appointment.updateOne({ _id: id }, { $set: { status: STATUS.CLOSED } });
    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);
  });

  it("is not triggered by an open appointment of another owner", async () => {
    const w = await world();
    const otherOwnerId = await seedOwner("Bob Other");
    const foreignPet = await seedPet(otherOwnerId, "Fido");
    const foreign = await Appointment.create({
      scheduledAt: new Date("2026-06-01T09:00:00Z"),
      petId: foreignPet,
      ownerId: otherOwnerId,
      responsibleAdminId: w.admin.employeeId,
      complaint: "cough",
    });

    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);
    expect(await Owner.findById(otherOwnerId).lean()).toMatchObject({ isDeleted: false });
    expect(await Appointment.countDocuments({ _id: foreign._id })).toBe(1);
  });
});

describe("cascade (rule 12)", () => {
  it("deleting an owner soft-deletes every active pet and hides them from lists and GET", async () => {
    const w = await world();
    const otherOwnerId = await seedOwner("Bob Other");
    const keepPet = await seedPet(otherOwnerId, "Fido");
    // A pet deleted earlier keeps its original deletedAt.
    const earlier = await seedPet(w.ownerId, "Old");
    await deletePet(w.adminCookie, earlier);
    const earlierDeletedAt = (await Pet.findById(earlier).lean())?.deletedAt;

    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);

    expect(ids(await listOwners(w.adminCookie))).toEqual([otherOwnerId]);
    expect(ids(await listPets(w.adminCookie))).toEqual([keepPet]);
    expect(ids(await listPets(w.adminCookie, `?ownerId=${w.ownerId}`))).toEqual([]);
    for (const id of [w.petId, w.otherPetId]) {
      expectProblem(await readPet(w.adminCookie, id), 404);
      expect(await Pet.findById(id).lean()).toMatchObject({ isDeleted: true, deletedAt: expect.any(Date) });
    }
    expect((await Pet.findById(earlier).lean())?.deletedAt).toEqual(earlierDeletedAt);
    expect(await Pet.findById(keepPet).lean()).toMatchObject({ isDeleted: false, deletedAt: null });
  });

  it("an owner and its pets share one deletion timestamp", async () => {
    const w = await world();
    await deleteOwner(w.adminCookie, w.ownerId);
    const owner = await Owner.findById(w.ownerId).lean();
    const pet = await Pet.findById(w.petId).lean();
    expect(owner?.deletedAt).toEqual(pet?.deletedAt);
  });

  it("a retried owner delete after a partial failure (pets deleted, owner not) succeeds and leaves no active pet", async () => {
    const w = await world();
    const spy = vi.spyOn(Owner, "updateOne").mockImplementationOnce(() => {
      throw new Error("injected: owner write failed");
    });

    const first = await deleteOwner(w.adminCookie, w.ownerId);
    expect(first.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);
    // The failure left exactly the partial state the plan describes.
    expect(await Owner.findById(w.ownerId).lean()).toMatchObject({ isDeleted: false });
    expect(await Pet.countDocuments({ ownerId: w.ownerId, isDeleted: { $ne: true } })).toBe(0);

    const retry = await deleteOwner(w.adminCookie, w.ownerId);
    expect(retry.status).toBe(204);
    expect(await Owner.findById(w.ownerId).lean()).toMatchObject({ isDeleted: true, deletedAt: expect.any(Date) });
    expect(await Pet.countDocuments({ ownerId: w.ownerId, isDeleted: { $ne: true } })).toBe(0);
    expectProblem(await deleteOwner(w.adminCookie, w.ownerId), 404);
  });
});

describe("historical resolution after the real delete flow (rule 12, § 6.2 Database 2)", () => {
  it("appointments keep showing pet and owner names once both are deleted", async () => {
    const w = await world();
    const closed = await seedAppointment(w, w.petId, STATUS.CLOSED);
    await seedAppointment(w, w.otherPetId, STATUS.CANCELLED);

    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);
    expect(ids(await listOwners(w.adminCookie))).toEqual([]);
    expect(ids(await listPets(w.adminCookie))).toEqual([]);

    const one = await readAppointment(w.adminCookie, closed);
    expect(one.status).toBe(200);
    expect(one.json).toMatchObject({ id: closed, petName: "Rex", ownerName: "Ann Owner" });

    const all = await listAppointments(w.adminCookie);
    expect(all.status).toBe(200);
    const rows = (all.json as { items: Record<string, unknown>[] }).items;
    expect(rows.map((row) => [row.petName, row.ownerName]).sort()).toEqual([
      ["Rex", "Ann Owner"],
      ["Tom", "Ann Owner"],
    ]);
  });

  it("a single deleted pet keeps resolving in the appointment views", async () => {
    const w = await world();
    const id = await seedAppointment(w, w.petId, STATUS.CLOSED);
    expect((await deletePet(w.adminCookie, w.petId)).status).toBe(204);

    expect((await readAppointment(w.adminCookie, id)).json).toMatchObject({ petName: "Rex", ownerName: "Ann Owner" });
    expect((await readAppointment(w.ownerCookie, id)).json).toMatchObject({ petName: "Rex" });
  });
});

describe("status order and chip reuse", () => {
  it("a repeated delete of a pet or an owner answers 404, and an unknown id 404", async () => {
    const w = await world();
    expect((await deletePet(w.adminCookie, w.petId)).status).toBe(204);
    expectProblem(await deletePet(w.adminCookie, w.petId), 404);
    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);
    expectProblem(await deleteOwner(w.adminCookie, w.ownerId), 404);
    expectProblem(await deletePet(w.adminCookie, missingId()), 404);
    expectProblem(await deleteOwner(w.adminCookie, missingId()), 404);
  });

  it("answers 404 before 409 for a soft-deleted pet that still has an open appointment", async () => {
    const w = await world();
    await seedAppointment(w, w.petId, STATUS.IN_PROGRESS);
    await Pet.updateOne({ _id: w.petId }, { $set: { isDeleted: true, deletedAt: new Date() } });
    expectProblem(await deletePet(w.adminCookie, w.petId), 404);
  });

  it("Pet Owner and Veterinarian deletes are 403 (role-level), even with an open appointment or an unknown id", async () => {
    const w = await world();
    await seedAppointment(w, w.petId, STATUS.IN_PROGRESS);
    for (const cookie of [w.ownerCookie, w.vetCookie]) {
      for (const id of [w.petId, missingId()]) expectProblem(await deletePet(cookie, id), 403);
      for (const id of [w.ownerId, missingId()]) expectProblem(await deleteOwner(cookie, id), 403);
    }
    expect(await Owner.findById(w.ownerId).lean()).toMatchObject({ isDeleted: false });
  });

  it("without a session the deletes are 401", async () => {
    const w = await world();
    expectProblem(await deletePet(undefined, w.petId), 401);
    expectProblem(await deleteOwner(undefined, w.ownerId), 401);
  });

  it("frees the chip number of a pet deleted by the owner cascade", async () => {
    const w = await world();
    await Pet.updateOne({ _id: w.petId }, { $set: { chipNumber: "CHIP-15" } });
    expect((await deleteOwner(w.adminCookie, w.ownerId)).status).toBe(204);

    const otherOwnerId = await seedOwner("Bob Other");
    const reused = await createPet(w.adminCookie, {
      ownerId: otherOwnerId,
      name: "Newcomer",
      species: "dog",
      sex: "male",
      weightKg: 5,
      chipNumber: "CHIP-15",
    });
    expect(reused.status).toBe(201);
  });
});
