import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as appointmentRoute from "@/app/api/appointments/[id]/route";
import * as petRoute from "@/app/api/pets/[id]/route";
import { bootstrapDb } from "@/server/db/models";
import { softDeletePatch } from "@/server/db/soft-delete";
import { Appointment } from "@/server/models/appointment";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { currentWeightService } from "@/server/services/current-weight-service";
import { petService } from "@/server/services/pet-service";
import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

const patchAppointment = (cookie: string, id: string, body: unknown) =>
  invoke(appointmentRoute.PATCH, { method: "PATCH", path: `/api/appointments/${id}`, cookie, body, params: { id } });
const patchPet = (cookie: string, id: string, body: unknown) =>
  invoke(petRoute.PATCH, { method: "PATCH", path: `/api/pets/${id}`, cookie, body, params: { id } });

interface World {
  admin: TestUser;
  vet: TestUser;
  vetCookie: string;
  adminCookie: string;
  ownerId: string;
  petId: string;
}

async function world(): Promise<World> {
  const admin = await createUser(ROLES.ADMINISTRATOR);
  const vet = await createUser(ROLES.VETERINARIAN);
  const owner = await Owner.create({ fullName: "Ann Owner", phone: "5550100002" });
  const pet = await Pet.create({ ownerId: owner._id, name: "Rex", species: "dog", weightKg: 10 });
  return {
    admin,
    vet,
    vetCookie: await loginCookie(vet),
    adminCookie: await loginCookie(admin),
    ownerId: String(owner._id),
    petId: String(pet._id),
  };
}

async function book(w: World, scheduledAt: string, status: AppointmentStatus = STATUS.IN_PROGRESS, petId = w.petId) {
  const doc = await Appointment.create({
    scheduledAt: new Date(scheduledAt),
    petId,
    ownerId: w.ownerId,
    responsibleAdminId: w.admin.employeeId,
    doctorId: w.vet.employeeId,
    status,
  });
  return String(doc._id);
}

const petWeight = async (petId: string) => (await Pet.findById(petId).lean())?.weightKg;
const apptWeight = async (id: string) => (await Appointment.findById(id).lean())?.weightKg;

describe("current weight rule (TASK 3.4)", () => {
  it("(a) weight saved on the latest appointment updates the pet", async () => {
    const w = await world();
    await book(w, "2026-05-01T09:00:00Z");
    const latest = await book(w, "2026-06-01T09:00:00Z");
    const res = await patchAppointment(w.vetCookie, latest, { weightKg: 12.5 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ weightKg: 12.5 });
    expect(await petWeight(w.petId)).toBe(12.5);
  });

  it("(a) the only appointment of a pet is its latest one", async () => {
    const w = await world();
    const only = await book(w, "2026-06-01T09:00:00Z", STATUS.CHECK_IN);
    await patchAppointment(w.vetCookie, only, { weightKg: 11 });
    expect(await petWeight(w.petId)).toBe(11);
  });

  it("(b) weight saved on an older appointment changes only that appointment", async () => {
    const w = await world();
    const older = await book(w, "2026-05-01T09:00:00Z");
    await book(w, "2026-06-01T09:00:00Z");
    const res = await patchAppointment(w.vetCookie, older, { weightKg: 8 });
    expect(res.status).toBe(200);
    expect(await apptWeight(older)).toBe(8);
    expect(await petWeight(w.petId)).toBe(10);
  });

  it("(c) a newer cancelled appointment is ignored: the older non-cancelled one counts as latest", async () => {
    const w = await world();
    const older = await book(w, "2026-05-01T09:00:00Z");
    await book(w, "2026-07-01T09:00:00Z", STATUS.CANCELLED);
    expect(await currentWeightService.latestNonCancelledAppointmentId(w.petId)).toBe(older);
    await patchAppointment(w.vetCookie, older, { weightKg: 9.25 });
    expect(await petWeight(w.petId)).toBe(9.25);
  });

  it("(d) correcting an older appointment's weight afterwards never changes the pet", async () => {
    const w = await world();
    const older = await book(w, "2026-05-01T09:00:00Z");
    const latest = await book(w, "2026-06-01T09:00:00Z");
    await patchAppointment(w.vetCookie, latest, { weightKg: 12 });
    expect(await petWeight(w.petId)).toBe(12);
    expect((await patchAppointment(w.vetCookie, older, { weightKg: 7 })).status).toBe(200);
    expect((await patchAppointment(w.vetCookie, older, { weightKg: 7.5 })).status).toBe(200);
    expect(await apptWeight(older)).toBe(7.5);
    expect(await petWeight(w.petId)).toBe(12);
  });

  it("(e) the direct pet-weight update still works for a Veterinarian and an Administrator", async () => {
    const w = await world();
    expect((await patchPet(w.vetCookie, w.petId, { weightKg: 14 })).status).toBe(200);
    expect(await petWeight(w.petId)).toBe(14);
    expect((await patchPet(w.adminCookie, w.petId, { weightKg: 15 })).status).toBe(200);
    expect(await petWeight(w.petId)).toBe(15);
  });

  it("(f) saving other clinical fields without weightKg never touches the pet, even when a weight is stored", async () => {
    const w = await world();
    const latest = await book(w, "2026-06-01T09:00:00Z");
    await Appointment.updateOne({ _id: latest }, { $set: { weightKg: 20 } });
    const res = await patchAppointment(w.vetCookie, latest, { anamnesis: "itchy", diagnosis: "allergy", examinationNotes: "n" });
    expect(res.status).toBe(200);
    expect(await petWeight(w.petId)).toBe(10);
  });

  it("breaks a scheduledAt tie with the newest _id", async () => {
    const w = await world();
    const first = await book(w, "2026-06-01T09:00:00Z");
    const second = await book(w, "2026-06-01T09:00:00Z");
    expect(await currentWeightService.latestNonCancelledAppointmentId(w.petId)).toBe(second);
    await patchAppointment(w.vetCookie, first, { weightKg: 5 });
    expect(await petWeight(w.petId)).toBe(10);
    await patchAppointment(w.vetCookie, second, { weightKg: 6 });
    expect(await petWeight(w.petId)).toBe(6);
  });

  it("only looks at the same pet's appointments", async () => {
    const w = await world();
    const other = await Pet.create({ ownerId: w.ownerId, name: "Tom", species: "cat", weightKg: 4 });
    const mine = await book(w, "2026-05-01T09:00:00Z");
    await book(w, "2026-09-01T09:00:00Z", STATUS.IN_PROGRESS, String(other._id));
    await patchAppointment(w.vetCookie, mine, { weightKg: 11 });
    expect(await petWeight(w.petId)).toBe(11);
    expect(await petWeight(String(other._id))).toBe(4);
  });

  it("answers null when the pet has no non-cancelled appointment", async () => {
    const w = await world();
    expect(await currentWeightService.latestNonCancelledAppointmentId(w.petId)).toBeNull();
    await book(w, "2026-05-01T09:00:00Z", STATUS.CANCELLED);
    expect(await currentWeightService.latestNonCancelledAppointmentId(w.petId)).toBeNull();
  });

  it("is a no-op, not an error, for a soft-deleted pet: the clinical save still succeeds", async () => {
    const w = await world();
    const id = await book(w, "2026-06-01T09:00:00Z");
    await Pet.updateOne({ _id: w.petId }, softDeletePatch(new Date()));
    const res = await patchAppointment(w.vetCookie, id, { weightKg: 13 });
    expect(res.status).toBe(200);
    expect(await apptWeight(id)).toBe(13);
    expect(await petWeight(w.petId)).toBe(10);
    const doc = await Appointment.findById(id).lean();
    if (!doc) throw new Error("appointment missing");
    expect(await currentWeightService.syncAfterAppointmentWeight(doc)).toBe(false);
  });

  it("is a no-op for an unknown pet", async () => {
    const applied = await currentWeightService.syncAfterAppointmentWeight({
      _id: new mongoose.Types.ObjectId(),
      petId: new mongoose.Types.ObjectId(),
      weightKg: 5,
    });
    expect(applied).toBe(false);
  });

  it("does not fail the clinical save when the pet write throws; the appointment keeps its weight", async () => {
    const w = await world();
    const id = await book(w, "2026-06-01T09:00:00Z");
    const spy = vi.spyOn(petService, "setCurrentWeight").mockRejectedValueOnce(new Error("pet write down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const res = await patchAppointment(w.vetCookie, id, { weightKg: 13 });
      expect(res.status).toBe(200);
      expect(await apptWeight(id)).toBe(13);
      expect(await petWeight(w.petId)).toBe(10);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("current_weight_sync_failed"));
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
    // Self-healing: the next weight save on the latest appointment repairs the pet.
    await patchAppointment(w.vetCookie, id, { weightKg: 13.5 });
    expect(await petWeight(w.petId)).toBe(13.5);
  });

  it("does not recompute the pet weight when an appointment is rescheduled (documented limitation)", async () => {
    const w = await world();
    const older = await book(w, "2026-05-01T09:00:00Z");
    const latest = await book(w, "2026-06-01T09:00:00Z");
    await patchAppointment(w.vetCookie, latest, { weightKg: 12 });
    await patchAppointment(w.adminCookie, latest, { scheduledAt: "2026-04-01T09:00:00Z" });
    expect(await petWeight(w.petId)).toBe(12);
    // The rule is evaluated at the next weight save: the former older one is now the latest.
    await patchAppointment(w.vetCookie, older, { weightKg: 9 });
    expect(await petWeight(w.petId)).toBe(9);
  });

  it("creates the compound lookup index petId_scheduledAt_idx", async () => {
    const indexes = await Appointment.collection.indexes();
    const index = indexes.find((entry) => entry.name === "petId_scheduledAt_idx");
    expect(index?.key).toEqual({ petId: 1, scheduledAt: -1 });
    expect(indexes.map((entry) => entry.name)).toContain("petId_idx");
  });
});

describe("Pet.weightKg writers", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }

  it("no production code outside the pet service and the current-weight service writes the pet weight", () => {
    const root = join(process.cwd(), "src");
    const allowed = new Set(["pet-service.ts", "current-weight-service.ts"]);
    const offenders = sourceFiles(root).filter((file) => {
      const text = readFileSync(file, "utf8");
      const writesPet = /Pet\.(updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|bulkWrite|replaceOne)\b/.test(text);
      return writesPet && /weightKg/.test(text) && !allowed.has(file.split(/[\\/]/).pop() as string);
    });
    expect(offenders).toEqual([]);
    // The appointment service reaches the pet only through the current-weight service.
    const appointmentService = readFileSync(join(root, "server/services/appointment-service.ts"), "utf8");
    expect(appointmentService).not.toMatch(/setCurrentWeight|Pet\.(update|findOneAndUpdate)/);
  });
});
