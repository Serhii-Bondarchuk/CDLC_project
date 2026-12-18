import { describe, expect, it } from "vitest";
import { ROLES, type Role } from "@/shared/roles";
import { toAppointmentView, type AppointmentNames, type AppointmentRecord } from "./appointment-view";

const actorOf = (role: Role) => ({ role });

const RECORD: AppointmentRecord = {
  _id: "64b7f0c2a1b2c3d4e5f60001",
  scheduledAt: new Date("2026-05-01T09:30:00Z"),
  petId: "64b7f0c2a1b2c3d4e5f60002",
  ownerId: "64b7f0c2a1b2c3d4e5f60003",
  complaint: "limping",
  anamnesis: "since Monday",
  diagnosis: "sprain",
  examinationNotes: "swelling",
  weightKg: 12.5,
  lineItems: [
    {
      _id: "64b7f0c2a1b2c3d4e5f60010",
      type: "service",
      refId: "64b7f0c2a1b2c3d4e5f60011",
      nameSnapshot: "Vaccination",
      categorySnapshot: "vaccination",
      quantity: 2,
      unitPrice: 1500,
      performerId: "64b7f0c2a1b2c3d4e5f60012",
      lineTotal: 3000,
    },
  ],
  total: 3000,
  paidAmount: 1000,
  status: "InProgress",
  cancellationReason: "none",
  responsibleAdminId: "64b7f0c2a1b2c3d4e5f60004",
  doctorId: "64b7f0c2a1b2c3d4e5f60005",
  version: 7,
  createdAt: new Date("2026-04-01T00:00:00Z"),
  updatedAt: new Date("2026-04-02T00:00:00Z"),
  // Server-only; must never leave through any view.
  ...({ auditOutbox: [{ entryId: "x" }], __secret: 1 } as object),
};

const NAMES: AppointmentNames = {
  petName: "Rex",
  ownerName: "Ann Owner",
  doctorName: "Dr. Vet",
  responsibleAdminName: "Admin",
};

const STAFF_KEYS = [
  "anamnesis",
  "balanceDue",
  "cancellationReason",
  "complaint",
  "createdAt",
  "diagnosis",
  "doctorId",
  "doctorName",
  "examinationNotes",
  "id",
  "lineItems",
  "ownerId",
  "ownerName",
  "paidAmount",
  "petId",
  "petName",
  "responsibleAdminId",
  "responsibleAdminName",
  "scheduledAt",
  "status",
  "total",
  "updatedAt",
  "version",
  "weightKg",
];

const OWNER_KEYS = ["balanceDue", "complaint", "diagnosis", "doctorName", "id", "paidAmount", "petName", "scheduledAt", "status", "total"];

describe("toAppointmentView: exact key sets per role", () => {
  it("gives the Administrator every booking, financial and clinical field", () => {
    const view = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(STAFF_KEYS);
  });

  it("gives the Veterinarian every clinical field (same key set as the Administrator)", () => {
    const view = toAppointmentView(actorOf(ROLES.VETERINARIAN), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(STAFF_KEYS);
  });

  it("gives the Pet Owner the portal fields only: no anamnesis, notes, staff ids, version or weight", () => {
    const view = toAppointmentView(actorOf(ROLES.PET_OWNER), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(OWNER_KEYS);
    for (const hidden of ["anamnesis", "examinationNotes", "doctorId", "responsibleAdminId", "version", "lineItems", "ownerId", "petId", "weightKg", "cancellationReason"]) {
      expect(view).not.toHaveProperty(hidden);
    }
  });

  it("never exposes the audit outbox or any unlisted stored field", () => {
    for (const role of [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN, ROLES.PET_OWNER]) {
      const text = JSON.stringify(toAppointmentView(actorOf(role), RECORD, NAMES));
      expect(text).not.toContain("auditOutbox");
      expect(text).not.toContain("__secret");
      expect(text).not.toContain("entryId");
    }
  });

  it("serialises ids and dates as strings and computes balanceDue", () => {
    const view = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), RECORD, NAMES);
    expect(view).toMatchObject({
      id: "64b7f0c2a1b2c3d4e5f60001",
      scheduledAt: "2026-05-01T09:30:00.000Z",
      createdAt: "2026-04-01T00:00:00.000Z",
      status: "InProgress",
      total: 3000,
      paidAmount: 1000,
      balanceDue: 2000,
      version: 7,
    });
    expect((view as { lineItems: unknown[] }).lineItems).toEqual([
      {
        id: "64b7f0c2a1b2c3d4e5f60010",
        type: "service",
        refId: "64b7f0c2a1b2c3d4e5f60011",
        nameSnapshot: "Vaccination",
        categorySnapshot: "vaccination",
        quantity: 2,
        unitPrice: 1500,
        performerId: "64b7f0c2a1b2c3d4e5f60012",
        lineTotal: 3000,
      },
    ]);
  });

  it("omits optional fields that are not set instead of exposing null", () => {
    const bare: AppointmentRecord = {
      _id: "64b7f0c2a1b2c3d4e5f60001",
      scheduledAt: new Date("2026-05-01T09:30:00Z"),
      petId: "64b7f0c2a1b2c3d4e5f60002",
      ownerId: "64b7f0c2a1b2c3d4e5f60003",
      total: 0,
      paidAmount: 0,
      status: "Appointment",
      version: 0,
      lineItems: [],
    };
    const staff = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), bare, { petName: "Rex" });
    expect(Object.keys(staff).sort()).toEqual(
      ["balanceDue", "createdAt", "id", "lineItems", "ownerId", "paidAmount", "petId", "petName", "scheduledAt", "status", "total", "updatedAt", "version"],
    );
    const owner = toAppointmentView(actorOf(ROLES.PET_OWNER), bare, { petName: "Rex" });
    expect(Object.keys(owner).sort()).toEqual(["balanceDue", "id", "paidAmount", "petName", "scheduledAt", "status", "total"]);
  });

  it("falls back to the narrowest view for an unknown role", () => {
    const view = toAppointmentView({ role: "Stranger" as Role }, RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(OWNER_KEYS);
  });
});
