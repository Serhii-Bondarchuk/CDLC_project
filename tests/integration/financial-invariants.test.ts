import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as itemRoute from "@/app/api/appointments/[id]/line-items/[itemId]/route";
import * as itemsRoute from "@/app/api/appointments/[id]/line-items/route";
import * as paymentsRoute from "@/app/api/appointments/[id]/payments/route";
import * as refundsRoute from "@/app/api/appointments/[id]/refunds/route";
import * as appointmentRoute from "@/app/api/appointments/[id]/route";
import * as transitionsRoute from "@/app/api/appointments/[id]/transitions/route";
import { setAuditFault } from "@/server/audit/fault";
import { newAuditEntry } from "@/server/audit/outbox";
import { bootstrapDb } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Medication } from "@/server/models/medication";
import { Payment } from "@/server/models/payment";
import { Service } from "@/server/models/service";
import {
  CLINICAL_EDITABLE,
  DOCTOR_REASSIGNABLE,
  isTerminal,
  LINE_ITEM_EDITABLE,
  PAYABLE,
  STATUS,
  STATUSES,
  type AppointmentStatus,
} from "@/shared/appointment-status";
import { MAX_CLINICAL_TEXT_LENGTH } from "@/shared/schemas/appointment";
import { MAX_LINE_ITEM_QUANTITY } from "@/shared/schemas/line-item";
import { MAX_REASON_LENGTH, requiredReasonSchema } from "@/shared/schemas/transition";
import { auditTrail } from "../helpers/audit-consistency";
import { createAppointmentWorld, rawAppointment, seedAppointment, type AppointmentWorld } from "../helpers/appointment-world";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { assertFinancialInvariants } from "../helpers/invariants";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { ROLES } from "@/shared/roles";
import { createUser } from "../helpers/users";

/**
 * TASK § 4.4 rule 14 as a whole (§ 6.2 Backend "Financial invariants"): long, seeded random sequences of
 * operations through the real route handlers on a real MongoDB, with the invariants asserted after EVERY
 * operation. A model of the appointment (`Sim`) predicts the exact HTTP status of each draw from the
 * TASK § 5.4 order, so a rejection with the wrong code (or a 500) is a failure too.
 *
 * Reproduce a failure: it prints `INVARIANT_SEED=<n> INVARIANT_SEQUENCES=1` and the operation log.
 * Longer local soak: `INVARIANT_SEQUENCES=2000 INVARIANT_OPS=60 npx vitest run --project integration tests/integration/financial-invariants.test.ts`.
 */

const SEQUENCES = Number(process.env.INVARIANT_SEQUENCES ?? 200);
const OPS_PER_SEQUENCE = Number(process.env.INVARIANT_OPS ?? 30);
const BASE_SEED = Number(process.env.INVARIANT_SEED ?? 20261219);
const BATCH_SIZE = 10;

// --------------------------------------------------------------------------------------------------
// Deterministic PRNG (mulberry32)
// --------------------------------------------------------------------------------------------------

interface Rng {
  next(): number;
  int(low: number, high: number): number;
  chance(probability: number): boolean;
  pick<T>(values: readonly T[]): T;
  weighted<T>(entries: readonly (readonly [number, T])[]): T;
}

function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    int: (low, high) => low + Math.floor(next() * (high - low + 1)),
    chance: (probability) => next() < probability,
    pick: (values) => values[Math.floor(next() * values.length)],
    weighted: (entries) => {
      const sum = entries.reduce((total, [weight]) => total + weight, 0);
      let roll = next() * sum;
      for (const [weight, value] of entries) {
        roll -= weight;
        if (roll < 0) return value;
      }
      return entries[entries.length - 1][1];
    },
  };
  return rng;
}

// --------------------------------------------------------------------------------------------------
// Fixture: staff, owner, price list
// --------------------------------------------------------------------------------------------------

type Who = "admin" | "vetA" | "vetB" | "owner";
type Doctor = "A" | "B";

interface CatalogEntry {
  type: "service" | "medication";
  id: string;
  price: number;
  active: boolean;
  label: string;
}

let w: AppointmentWorld;
const cookies = {} as Record<Who, string>;
const catalog: CatalogEntry[] = [];
let inactiveVetEmployeeId = "";
let initialised = false;

async function initFixture(): Promise<void> {
  await resetDb();
  w = await createAppointmentWorld();
  cookies.admin = w.adminCookie;
  cookies.vetA = w.vetCookie;
  cookies.vetB = w.otherVetCookie;
  cookies.owner = w.ownerCookie;
  inactiveVetEmployeeId = (await createUser(ROLES.VETERINARIAN, { employeeActive: false })).employeeId ?? "";

  catalog.length = 0;
  const service = (code: string, price: number, active: boolean, category: "examination" | "vaccination") =>
    Service.create({ code, name: `Service ${code}`, category, durationMinutes: 15, price, active });
  const medication = (sku: string, salePrice: number, active: boolean) =>
    Medication.create({ sku, name: `Medication ${sku}`, dosageForm: "tablet", purchasePrice: 10, salePrice, active });
  const rows: [string, "service" | "medication", { _id: unknown }, number, boolean][] = [
    ["exam", "service", await service("EXAM", 2500, true, "examination"), 2500, true],
    ["vaccine", "service", await service("VAC", 1999, true, "vaccination"), 1999, true],
    ["free", "service", await service("FREE", 0, true, "examination"), 0, true],
    ["retired-service", "service", await service("OLD", 700, false, "examination"), 700, false],
    ["pill", "medication", await medication("PILL", 450, true), 450, true],
    ["retired-medication", "medication", await medication("OLDMED", 300, false), 300, false],
  ];
  for (const [label, type, doc, price, active] of rows) catalog.push({ type, id: String(doc._id), price, active, label });
}

const entryNamed = (label: string): CatalogEntry => {
  const entry = catalog.find((candidate) => candidate.label === label);
  if (!entry) throw new Error(`no catalog entry ${label}`);
  return entry;
};

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  if (!initialised) {
    await initFixture();
    initialised = true;
  }
  vi.spyOn(console, "error").mockImplementation(() => undefined); // injected faults are logged
});

afterEach(() => {
  setAuditFault(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeTestDb();
});

// --------------------------------------------------------------------------------------------------
// The model of one appointment, and the independent edge table (TASK § 4.3)
// --------------------------------------------------------------------------------------------------

interface SimItem {
  id: string;
  quantity: number;
  unitPrice: number;
  performer: boolean;
}

interface Sim {
  status: AppointmentStatus;
  doctor: Doctor;
  diagnosis: boolean;
  total: number;
  paid: number;
  items: SimItem[];
  version: number;
  /** Audited writes committed so far (counted from this log, never from `version`). */
  entries: number;
}

const copy = (sim: Sim): Sim => ({ ...sim, items: sim.items.map((item) => ({ ...item })) });

type Guard = "diagnosis" | "balance" | "noMoney";
interface TableEdge {
  id: string;
  from: AppointmentStatus;
  to: AppointmentStatus;
  admin: boolean;
  vet: boolean;
  reason: boolean;
  guard?: Guard;
}

const S = STATUS;
const EDGE_TABLE: readonly TableEdge[] = [
  { id: "T1", from: S.APPOINTMENT, to: S.CHECK_IN, admin: true, vet: false, reason: false },
  { id: "T2", from: S.CHECK_IN, to: S.IN_PROGRESS, admin: true, vet: true, reason: false },
  { id: "T3", from: S.IN_PROGRESS, to: S.READY, admin: false, vet: true, reason: false, guard: "diagnosis" },
  { id: "T4", from: S.READY, to: S.PAID, admin: true, vet: false, reason: false, guard: "balance" },
  { id: "T5", from: S.PAID, to: S.CLOSED, admin: true, vet: false, reason: false },
  { id: "T6", from: S.IN_PROGRESS, to: S.ON_HOLD, admin: true, vet: true, reason: false },
  { id: "T7", from: S.ON_HOLD, to: S.IN_PROGRESS, admin: true, vet: true, reason: false },
  { id: "T8", from: S.APPOINTMENT, to: S.CANCELLED, admin: true, vet: false, reason: true, guard: "noMoney" },
  { id: "T9", from: S.CHECK_IN, to: S.CANCELLED, admin: true, vet: false, reason: true, guard: "noMoney" },
  { id: "R1", from: S.CHECK_IN, to: S.APPOINTMENT, admin: true, vet: false, reason: true },
  { id: "R2", from: S.IN_PROGRESS, to: S.CHECK_IN, admin: true, vet: false, reason: true },
  { id: "R3", from: S.READY, to: S.IN_PROGRESS, admin: true, vet: false, reason: true, guard: "noMoney" },
  { id: "R4", from: S.PAID, to: S.READY, admin: true, vet: false, reason: true },
];

const edgeOf = (from: AppointmentStatus, to: string) => EDGE_TABLE.find((edge) => edge.from === from && edge.to === to);

// --------------------------------------------------------------------------------------------------
// Operations
// --------------------------------------------------------------------------------------------------

type OpKind = "addItem" | "editItem" | "removeItem" | "payment" | "refund" | "transition" | "reassign" | "clinical" | "booking";
type Fault = "afterInsert" | "afterApply";
type Target = "vetA" | "vetB" | "unknown" | "admin" | "inactive" | "malformed";

interface Op {
  kind: OpKind;
  who: Who;
  /** What is sent. */
  body?: Record<string, unknown>;
  /** The oracle's verdict on the structure of the request (body, ids); false means a 400. */
  bodyOk: boolean;
  itemId?: string;
  performer?: "valid" | "clear" | "unknown";
  target?: Target;
  fault?: Fault;
}

const isVetWho = (who: Who) => who === "vetA" || who === "vetB";
const doctorEmployeeId = (doctor: Doctor) => (doctor === "A" ? w.vet.employeeId : w.otherVet.employeeId) ?? "";
const vetOf = (doctor: Doctor): Who => (doctor === "A" ? "vetA" : "vetB");
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const isMoney = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const METHODS = ["cash", "card", "transfer"];

interface Prediction {
  status: number;
  next: Sim;
  audited: boolean;
  /** The write bumps `version`. */
  writes: boolean;
}

/** The expected outcome of `op` on `sim`, in the TASK § 5.4 order. */
function predict(sim: Sim, op: Op): Prediction {
  const reject = (status: number): Prediction => ({ status, next: sim, audited: false, writes: false });
  const done = (status: number, next: Sim, audited: boolean, writes = true): Prediction => ({ status, next, audited, writes });
  const body = op.body ?? {};

  if (op.who === "owner") return reject(403); // role-level, before anything is read
  const vet = isVetWho(op.who);
  const visible = op.who === "admin" || op.who === vetOf(sim.doctor);

  switch (op.kind) {
    case "payment":
    case "refund": {
      if (vet) return reject(403);
      if (!op.bodyOk) return reject(400);
      const amount = body.amount as number;
      if (sim.status !== PAYABLE) return reject(409);
      if (op.kind === "payment" ? amount > sim.total - sim.paid : amount > sim.paid) return reject(409);
      const next = copy(sim);
      next.paid += op.kind === "payment" ? amount : -amount;
      return done(201, next, true);
    }

    case "transition": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      const edge = edgeOf(sim.status, body.to as string);
      if (!edge) return reject(409);
      if (!(vet ? edge.vet : edge.admin)) return reject(403);
      if (edge.reason && !requiredReasonSchema.safeParse(body.reason).success) return reject(400);
      if (edge.guard === "diagnosis" && !sim.diagnosis) return reject(409);
      if (edge.guard === "balance" && sim.total !== sim.paid) return reject(409);
      if (edge.guard === "noMoney" && sim.paid !== 0) return reject(409);
      const next = copy(sim);
      next.status = edge.to;
      return done(200, next, true);
    }

    case "addItem": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      if (op.performer === "unknown") return reject(400);
      const entry = catalog.find((candidate) => candidate.id === body.refId && candidate.type === body.type);
      if (!entry) return reject(400);
      if (!entry.active) return reject(409);
      if (!LINE_ITEM_EDITABLE.includes(sim.status) || sim.paid !== 0) return reject(409);
      const next = copy(sim);
      const quantity = body.quantity as number;
      next.items.push({ id: "", quantity, unitPrice: entry.price, performer: op.performer === "valid" });
      next.total += quantity * entry.price;
      return done(201, next, next.total !== sim.total);
    }

    case "editItem": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      const index = sim.items.findIndex((item) => item.id === op.itemId);
      if (index < 0) return reject(404);
      if (op.performer === "unknown") return reject(400);
      if (!LINE_ITEM_EDITABLE.includes(sim.status) || sim.paid !== 0) return reject(409);
      const item = sim.items[index];
      const quantity = typeof body.quantity === "number" ? body.quantity : item.quantity;
      const performer = op.performer === undefined ? item.performer : op.performer === "valid";
      if (quantity === item.quantity && performer === item.performer) return done(200, sim, false, false);
      const next = copy(sim);
      next.items[index] = { ...item, quantity, performer };
      next.total += (quantity - item.quantity) * item.unitPrice;
      return done(200, next, next.total !== sim.total);
    }

    case "removeItem": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      const index = sim.items.findIndex((item) => item.id === op.itemId);
      if (index < 0) return reject(404);
      if (!LINE_ITEM_EDITABLE.includes(sim.status) || sim.paid !== 0) return reject(409);
      const next = copy(sim);
      const [removed] = next.items.splice(index, 1);
      next.total -= removed.quantity * removed.unitPrice;
      return done(200, next, next.total !== sim.total);
    }

    case "reassign": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      if (vet) return reject(403); // booking fields are the Administrator's
      const target: Doctor | null = op.target === "vetA" ? "A" : op.target === "vetB" ? "B" : null;
      const same = target === sim.doctor;
      if (!same && target === null) return reject(400); // not an active Veterinarian
      if (isTerminal(sim.status) || !DOCTOR_REASSIGNABLE.includes(sim.status)) return reject(409);
      if (same) return done(200, sim, false, false);
      const next = copy(sim);
      if (target) next.doctor = target;
      return done(200, next, true);
    }

    case "clinical": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      if (!vet) return reject(403); // clinical fields are the assigned Veterinarian's
      if (!CLINICAL_EDITABLE.includes(sim.status)) return reject(409);
      const next = copy(sim);
      next.diagnosis = typeof body.diagnosis === "string" && body.diagnosis.trim() !== "";
      return done(200, next, false);
    }

    case "booking": {
      if (!op.bodyOk) return reject(400);
      if (!visible) return reject(404);
      if (vet) return reject(403);
      if (isTerminal(sim.status)) return reject(409);
      return done(200, copy(sim), false);
    }
  }
}

// --------------------------------------------------------------------------------------------------
// Drawing operations
// --------------------------------------------------------------------------------------------------

const VALID_REASONS = ["Owner changed plans", "  Payment taken twice  ", "$set: { total: 0 }", "Ünïcode reason ✓", "r".repeat(MAX_REASON_LENGTH)];
const BLANK_REASONS = ["", "   ", "\t \n"];
const TOO_LONG_REASON = "r".repeat(MAX_REASON_LENGTH + 1);

/** A reason from the pool: valid (incl. `$`-leading, padded, exactly the limit), blank, whitespace-only, over-long, absent. */
function drawReason(rng: Rng, validShare: number): string | undefined {
  if (rng.chance(validShare)) return rng.pick(VALID_REASONS);
  return rng.pick<string | undefined>([...BLANK_REASONS, TOO_LONG_REASON, undefined, undefined]);
}

function drawMethod(rng: Rng): { method: string; ok: boolean } {
  return rng.chance(0.97) ? { method: rng.pick(METHODS), ok: true } : { method: rng.pick(["bitcoin", "", "CASH"]), ok: false };
}

/** An amount around `limit` (the balance due or `paidAmount`): fitting, exact, over, zero, negative, fractional, unsafe, text. */
function drawAmount(rng: Rng, limit: number): unknown {
  return rng.weighted<() => unknown>([
    [38, () => (limit > 0 ? rng.int(1, limit) : rng.int(1, 300))],
    [30, () => (limit > 0 ? limit : rng.int(1, 300))],
    [10, () => limit + rng.int(1, 500)],
    [3, () => 0],
    [3, () => -rng.int(1, 100)],
    [3, () => rng.int(1, 1000) + 0.5],
    [1, () => 2 ** 60],
    [1, () => "100"],
  ])();
}

function drawPayment(rng: Rng, sim: Sim): Op {
  const body: Record<string, unknown> = { amount: drawAmount(rng, sim.total - sim.paid) };
  const method = drawMethod(rng);
  body.method = method.method;
  let paidAtOk = true;
  const paidAt = rng.weighted<"absent" | "past" | "soon" | "future" | "malformed">([
    [78, "absent"],
    [12, "past"],
    [4, "soon"],
    [3, "future"],
    [3, "malformed"],
  ]);
  if (paidAt === "past") body.paidAt = new Date(Date.now() - rng.int(1, 30) * 86_400_000).toISOString();
  if (paidAt === "soon") body.paidAt = new Date(Date.now() + 60_000).toISOString();
  if (paidAt === "future") {
    body.paidAt = new Date(Date.now() + 10 * 60_000).toISOString();
    paidAtOk = false;
  }
  if (paidAt === "malformed") {
    body.paidAt = "yesterday";
    paidAtOk = false;
  }
  const extra = rng.chance(0.015); // a server-owned field is a 400 (strict)
  if (extra) body.paidAmount = 1;
  const who: Who = rng.chance(0.92) ? "admin" : rng.pick<Who>(["vetA", "vetB", "owner"]);
  return {
    kind: "payment",
    who,
    body,
    bodyOk: isMoney(body.amount) && method.ok && paidAtOk && !extra,
    fault: drawFault(rng),
  };
}

function drawRefund(rng: Rng, sim: Sim): Op {
  const reason = drawReason(rng, 0.8);
  const body: Record<string, unknown> = { amount: drawAmount(rng, sim.paid) };
  const method = drawMethod(rng);
  body.method = method.method;
  if (reason !== undefined) body.reason = reason;
  const withPaidAt = rng.chance(0.03); // refunds are stamped by the server: a 400
  if (withPaidAt) body.paidAt = new Date().toISOString();
  const who: Who = rng.chance(0.92) ? "admin" : rng.pick<Who>(["vetA", "vetB", "owner"]);
  return {
    kind: "refund",
    who,
    body,
    bodyOk: isMoney(body.amount) && method.ok && requiredReasonSchema.safeParse(reason).success && !withPaidAt,
    fault: drawFault(rng),
  };
}

function drawFault(rng: Rng): Fault | undefined {
  return rng.weighted<Fault | undefined>([
    [90, undefined],
    [5, "afterInsert"],
    [5, "afterApply"],
  ]);
}

function drawTransition(rng: Rng, sim: Sim): Op {
  const legal = EDGE_TABLE.filter((edge) => edge.from === sim.status);
  let to: string;
  if (rng.chance(0.03)) to = "Archived";
  else if (legal.length > 0 && rng.chance(sim.status === STATUS.READY ? 0.4 : 0.72)) to = rng.pick(legal).to;
  else to = rng.pick(STATUSES);

  const edge = edgeOf(sim.status, to);
  let who: Who;
  if (edge && rng.chance(0.9)) {
    const allowed: Who[] = [];
    if (edge.admin) allowed.push("admin");
    if (edge.vet) allowed.push(vetOf(sim.doctor), vetOf(sim.doctor));
    who = rng.pick(allowed);
  } else {
    who = rng.weighted<Who>([
      [40, "admin"],
      [30, vetOf(sim.doctor)],
      [20, vetOf(sim.doctor === "A" ? "B" : "A")],
      [10, "owner"],
    ]);
  }
  const reason = drawReason(rng, 0.68);
  const body: Record<string, unknown> = { to };
  if (reason !== undefined) body.reason = reason;
  const bodyOk = STATUSES.includes(to as AppointmentStatus) && (reason === undefined || reason.length <= MAX_REASON_LENGTH);
  return { kind: "transition", who, body, bodyOk };
}

function drawItemActor(rng: Rng, sim: Sim): Who {
  return rng.weighted<Who>([
    [60, "admin"],
    [24, vetOf(sim.doctor)],
    [9, vetOf(sim.doctor === "A" ? "B" : "A")],
    [7, "owner"],
  ]);
}

function drawAddItem(rng: Rng, sim: Sim): Op {
  const pool = rng.weighted<CatalogEntry | "unknown" | "malformed" | "crossed">([
    [70, rng.pick(catalog.filter((entry) => entry.active && entry.price > 0))],
    [6, entryNamed("free")],
    [8, entryNamed(rng.pick(["retired-service", "retired-medication"]))],
    [6, "unknown"],
    [4, "malformed"],
    [6, "crossed"],
  ]);
  let type = "service";
  let refId: string;
  if (pool === "unknown") refId = String(new mongoose.Types.ObjectId());
  else if (pool === "malformed") refId = "not-an-id";
  else if (pool === "crossed") {
    refId = entryNamed("pill").id; // a medication id sent as a service
  } else {
    type = pool.type;
    refId = pool.id;
  }
  if (rng.chance(0.02)) type = "bogus";
  const quantity = rng.weighted<number>([
    [70, rng.int(1, 5)],
    [8, rng.int(6, 200)],
    [3, MAX_LINE_ITEM_QUANTITY],
    [2, MAX_LINE_ITEM_QUANTITY + 1],
    [2, 0],
    [2, -3],
    [2, 1.5],
  ]);
  const performer = rng.weighted<Op["performer"]>([
    [88, undefined],
    [8, "valid"],
    [4, "unknown"],
  ]);
  const body: Record<string, unknown> = { type, refId, quantity };
  if (performer === "valid") body.performerId = w.admin.employeeId;
  if (performer === "unknown") body.performerId = String(new mongoose.Types.ObjectId());
  const bodyOk =
    (type === "service" || type === "medication") &&
    OBJECT_ID.test(refId) &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= MAX_LINE_ITEM_QUANTITY;
  return { kind: "addItem", who: drawItemActor(rng, sim), body, bodyOk, performer };
}

function drawItemId(rng: Rng, sim: Sim): { itemId: string; wellFormed: boolean } {
  if (sim.items.length > 0 && rng.chance(0.85)) return { itemId: rng.pick(sim.items).id, wellFormed: true };
  if (rng.chance(0.7)) return { itemId: String(new mongoose.Types.ObjectId()), wellFormed: true };
  return { itemId: "not-an-id", wellFormed: false };
}

function drawEditItem(rng: Rng, sim: Sim): Op {
  const { itemId, wellFormed } = drawItemId(rng, sim);
  const current = sim.items.find((item) => item.id === itemId);
  const body: Record<string, unknown> = {};
  let bodyOk = wellFormed;
  const shape = rng.weighted<"quantity" | "same" | "performer" | "both" | "bad">([
    [48, "quantity"],
    [12, "same"],
    [16, "performer"],
    [8, "both"],
    [16, "bad"],
  ]);
  let performer: Op["performer"];
  if (shape === "quantity" || shape === "both") body.quantity = rng.int(1, 8);
  if (shape === "same") body.quantity = current?.quantity ?? 1;
  if (shape === "performer" || shape === "both") {
    performer = rng.weighted<NonNullable<Op["performer"]>>([
      [45, "valid"],
      [45, "clear"],
      [10, "unknown"],
    ]);
    body.performerId = performer === "valid" ? w.admin.employeeId : performer === "clear" ? null : String(new mongoose.Types.ObjectId());
  }
  if (shape === "bad") {
    Object.assign(body, rng.pick<Record<string, unknown>>([{}, { quantity: 0 }, { quantity: MAX_LINE_ITEM_QUANTITY + 1 }, { quantity: 2.5 }, { unitPrice: 5 }, { quantity: "3" }]));
    performer = undefined;
    bodyOk = false;
  }
  return { kind: "editItem", who: drawItemActor(rng, sim), itemId, body, bodyOk, performer };
}

function drawRemoveItem(rng: Rng, sim: Sim): Op {
  const { itemId, wellFormed } = drawItemId(rng, sim);
  return { kind: "removeItem", who: drawItemActor(rng, sim), itemId, bodyOk: wellFormed };
}

function drawReassign(rng: Rng, sim: Sim): Op {
  const target = rng.weighted<Target>([
    [34, "vetA"],
    [34, "vetB"],
    [10, "unknown"],
    [8, "admin"],
    [8, "inactive"],
    [6, "malformed"],
  ]);
  const who: Who = rng.chance(0.86) ? "admin" : rng.pick<Who>([vetOf(sim.doctor), vetOf(sim.doctor === "A" ? "B" : "A"), "owner"]);
  return { kind: "reassign", who, target, body: { doctorId: targetId(target) }, bodyOk: target !== "malformed" };
}

function targetId(target: Target): string {
  switch (target) {
    case "vetA":
      return doctorEmployeeId("A");
    case "vetB":
      return doctorEmployeeId("B");
    case "admin":
      return w.admin.employeeId ?? "";
    case "inactive":
      return inactiveVetEmployeeId;
    case "unknown":
      return String(new mongoose.Types.ObjectId());
    case "malformed":
      return "not-an-id";
  }
}

function drawClinical(rng: Rng, sim: Sim): Op {
  const diagnosis = rng.weighted<string | null>([
    [60, "Otitis externa"],
    [12, "  "],
    [12, null],
    [10, ""],
    [3, "d".repeat(MAX_CLINICAL_TEXT_LENGTH + 1)],
  ]);
  const who = rng.weighted<Who>([
    [76, vetOf(sim.doctor)],
    [10, "admin"],
    [9, vetOf(sim.doctor === "A" ? "B" : "A")],
    [5, "owner"],
  ]);
  return { kind: "clinical", who, body: { diagnosis }, bodyOk: diagnosis === null || diagnosis.trim().length <= MAX_CLINICAL_TEXT_LENGTH };
}

function drawBooking(rng: Rng, sim: Sim): Op {
  const complaint = rng.weighted<string | null>([
    [70, "Limping since Monday"],
    [15, null],
    [10, "  "],
    [5, "c".repeat(2001)],
  ]);
  const who = rng.weighted<Who>([
    [80, "admin"],
    [10, vetOf(sim.doctor)],
    [5, vetOf(sim.doctor === "A" ? "B" : "A")],
    [5, "owner"],
  ]);
  return { kind: "booking", who, body: { complaint }, bodyOk: complaint === null || complaint.trim().length <= 2000 };
}

function drawOp(rng: Rng, sim: Sim): Op {
  const money = sim.status === STATUS.READY || sim.status === STATUS.PAID;
  const kind = rng.weighted<OpKind>([
    [10, "addItem"],
    [5, "editItem"],
    [3, "removeItem"],
    [sim.status === STATUS.READY ? 36 : money ? 8 : 8, "payment"],
    [sim.status === STATUS.READY ? (sim.paid > 0 ? 18 : 3) : money ? (sim.paid > 0 ? 14 : 3) : 5, "refund"],
    [sim.status === STATUS.READY ? 16 : money ? 30 : 30, "transition"],
    [4, "reassign"],
    [8, "clinical"],
    [3, "booking"],
  ]);
  switch (kind) {
    case "addItem":
      return drawAddItem(rng, sim);
    case "editItem":
      return drawEditItem(rng, sim);
    case "removeItem":
      return drawRemoveItem(rng, sim);
    case "payment":
      return drawPayment(rng, sim);
    case "refund":
      return drawRefund(rng, sim);
    case "transition":
      return drawTransition(rng, sim);
    case "reassign":
      return drawReassign(rng, sim);
    case "clinical":
      return drawClinical(rng, sim);
    case "booking":
      return drawBooking(rng, sim);
  }
}

// --------------------------------------------------------------------------------------------------
// Sending an operation
// --------------------------------------------------------------------------------------------------

function send(op: Op, id: string): Promise<InvokeResult> {
  const cookie = cookies[op.who];
  const base = `/api/appointments/${id}`;
  switch (op.kind) {
    case "addItem":
      return invoke(itemsRoute.POST, { method: "POST", path: `${base}/line-items`, cookie, body: op.body, params: { id } });
    case "editItem":
      return invoke(itemRoute.PATCH, {
        method: "PATCH",
        path: `${base}/line-items/${op.itemId}`,
        cookie,
        body: op.body,
        params: { id, itemId: op.itemId ?? "" },
      });
    case "removeItem":
      return invoke(itemRoute.DELETE, {
        method: "DELETE",
        path: `${base}/line-items/${op.itemId}`,
        cookie,
        params: { id, itemId: op.itemId ?? "" },
      });
    case "payment":
      return invoke(paymentsRoute.POST, { method: "POST", path: `${base}/payments`, cookie, body: op.body, params: { id } });
    case "refund":
      return invoke(refundsRoute.POST, { method: "POST", path: `${base}/refunds`, cookie, body: op.body, params: { id } });
    case "transition":
      return invoke(transitionsRoute.POST, { method: "POST", path: `${base}/transitions`, cookie, body: op.body, params: { id } });
    case "reassign":
    case "clinical":
    case "booking":
      return invoke(appointmentRoute.PATCH, { method: "PATCH", path: base, cookie, body: op.body, params: { id } });
  }
}

async function execute(op: Op, id: string, fault: Fault | undefined): Promise<InvokeResult> {
  if (fault) {
    const stage = fault === "afterInsert" ? "payment:afterInsert" : "payment:afterApply";
    setAuditFault((current) => {
      if (current === stage) throw new Error(`injected fault ${stage}`);
    });
  }
  try {
    return await send(op, id);
  } finally {
    setAuditFault(null);
  }
}

// --------------------------------------------------------------------------------------------------
// One sequence
// --------------------------------------------------------------------------------------------------

type Stats = Record<string, number>;

interface Context {
  id: string;
  sim: Sim;
  initialStatus: AppointmentStatus;
  log: string[];
  stats: Stats;
}

const bump = (stats: Stats, key: string) => {
  stats[key] = (stats[key] ?? 0) + 1;
};

interface StoredItem {
  _id: mongoose.Types.ObjectId;
  quantity: number;
  unitPrice: number;
  performerId?: mongoose.Types.ObjectId;
}

function describeOp(op: Op): string {
  const parts: string[] = [op.kind, op.who];
  if (op.itemId) parts.push(`item=${op.itemId}`);
  if (op.target) parts.push(`target=${op.target}`);
  if (op.fault) parts.push(`fault=${op.fault}`);
  if (op.body) parts.push(JSON.stringify(op.body, (_key, value: unknown) => (typeof value === "string" && value.length > 40 ? `${value.slice(0, 12)}...(${value.length} chars)` : value)));
  return parts.join(" ");
}

async function startSequence(
  rng: Rng,
  stats: Stats,
  start?: { status: AppointmentStatus; doctor: Doctor; diagnosis: boolean },
): Promise<Context> {
  const status = start?.status ?? rng.weighted<AppointmentStatus>([
      [4, STATUS.APPOINTMENT],
      [3, STATUS.CHECK_IN],
      [3, STATUS.IN_PROGRESS],
      [3, STATUS.READY],
    ]);
  const doctor: Doctor = start?.doctor ?? (rng.chance(0.5) ? "A" : "B");
  const diagnosis = start?.diagnosis ?? rng.chance(0.5);

  const lineItems: Record<string, unknown>[] = [];
  if (!start && (status === STATUS.READY || rng.chance(0.5))) {
    for (let count = rng.int(1, 2); count > 0; count -= 1) {
      const entry = rng.pick(catalog.filter((candidate) => candidate.active && candidate.price > 0));
      const quantity = rng.int(1, 4);
      lineItems.push({
        type: entry.type,
        refId: entry.id,
        nameSnapshot: entry.label,
        quantity,
        unitPrice: entry.price,
        lineTotal: quantity * entry.price,
      });
    }
  }
  const total = lineItems.reduce((sum, item) => sum + (item.lineTotal as number), 0);
  const id = await seedAppointment(w, {
    status,
    doctor: doctor === "A" ? w.vet : w.otherVet,
    extra: { total, paidAmount: 0, lineItems, ...(diagnosis ? { diagnosis: "Seeded diagnosis" } : {}) },
  });
  const stored = await rawAppointment(id);
  const items = ((stored?.lineItems ?? []) as StoredItem[]).map((item) => ({
    id: String(item._id),
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    performer: item.performerId !== undefined,
  }));
  const ctx: Context = {
    id,
    initialStatus: status,
    log: [`start ${status} doctor=${doctor} diagnosis=${diagnosis} items=${items.length} total=${total}`],
    stats,
    sim: { status, doctor, diagnosis, total, paid: 0, items, version: 0, entries: 0 },
  };
  await assertFinancialInvariants(id, { initialStatus: status, expectedEntries: 0 });
  return ctx;
}

const pendingCount = (id: string) => Payment.collection.countDocuments({ appointmentId: new mongoose.Types.ObjectId(id), state: "pending" });

/**
 * Runs one operation and checks everything that can be checked right after it, then the invariants:
 * the exact status code, the stored state against the model, the audit count (from the operation log),
 * the pending document of an injected fault, and the allow-listed response.
 */
async function step(ctx: Context, op: Op, mustBe?: number): Promise<InvokeResult> {
  const { id, sim } = ctx;
  const predicted = predict(sim, op);
  if (mustBe !== undefined) expect(predicted.status, `the model expects ${mustBe} for: ${describeOp(op)}`).toBe(mustBe);
  const fault = op.fault && predicted.status === 201 ? op.fault : undefined;
  const expectedStatus = fault ? 500 : predicted.status;

  const res = await execute(op, id, fault);
  const label = `#${ctx.log.length} ${describeOp(op)} -> ${res.status} (expected ${expectedStatus})`;
  ctx.log.push(`${label}; before: status=${sim.status} total=${sim.total} paid=${sim.paid} items=${sim.items.length}`);
  bump(ctx.stats, `${op.kind}:${res.status}`);
  if (fault) bump(ctx.stats, `fault:${fault}`);
  if (op.kind === "transition" && res.status === 200) bump(ctx.stats, `edge:${edgeOf(sim.status, op.body?.to as string)?.id}`);
  expect(res.status, label).toBe(expectedStatus);
  if (res.status >= 400 && !fault) {
    expect([400, 403, 404, 409], `a rejected operation is 400/403/404/409, never ${res.status}: ${label}`).toContain(res.status);
    expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
  }

  // What the operation changed, in the model.
  let next = predicted.next;
  let audited = predicted.audited;
  let writes = predicted.writes;
  if (fault === "afterInsert") {
    next = sim; // nothing committed
    audited = false;
    writes = false;
  }

  const stored = await rawAppointment(id);
  expect(stored, "the appointment exists").not.toBeNull();
  if (!stored) return res;
  expect(stored.version, `${label}: version`).toBe(sim.version + (writes ? 1 : 0));
  expect(stored.status, `${label}: status`).toBe(next.status);
  expect(stored.total, `${label}: total`).toBe(next.total);
  expect(stored.paidAmount, `${label}: paidAmount`).toBe(next.paid);
  expect(String(stored.doctorId), `${label}: doctor`).toBe(doctorEmployeeId(next.doctor));
  const diagnosis = stored.diagnosis;
  expect(typeof diagnosis === "string" && diagnosis.trim() !== "", `${label}: diagnosis present`).toBe(next.diagnosis);

  const storedItems = (stored.lineItems ?? []) as StoredItem[];
  expect(storedItems.length, `${label}: line item count`).toBe(next.items.length);
  const items = next.items.map((item, index) => {
    const row = storedItems[index];
    if (item.id !== "") expect(String(row._id), `${label}: line item order`).toBe(item.id);
    expect(row.quantity, `${label}: quantity`).toBe(item.quantity);
    expect(row.unitPrice, `${label}: unitPrice`).toBe(item.unitPrice);
    expect(row.performerId !== undefined, `${label}: performer`).toBe(item.performer);
    return { ...item, id: String(row._id) };
  });

  // The audit trail: exactly the audited writes of this log, the newest entry describes this operation.
  const trail = await auditTrail(id);
  const entries = sim.entries + (audited ? 1 : 0);
  expect(trail.length, `${label}: audit entries`).toBe(entries);
  if (audited) checkNewestEntry(label, trail[trail.length - 1], op, sim, next);

  // An injected fault leaves exactly one pending document; any other operation leaves none.
  expect(await pendingCount(id), `${label}: pending payments`).toBe(fault ? 1 : 0);
  if (fault === "afterApply") expect(stored.auditOutbox.length, "the committed entry waits in the outbox").toBeGreaterThanOrEqual(1);

  checkResponse(label, res, stored);

  ctx.sim = { ...next, items, version: stored.version, entries };
  await assertFinancialInvariants(id, { initialStatus: ctx.initialStatus, expectedEntries: entries });
  return res;
}

function checkNewestEntry(label: string, entry: Awaited<ReturnType<typeof auditTrail>>[number], op: Op, before: Sim, after: Sim): void {
  switch (op.kind) {
    case "payment":
    case "refund":
      expect(entry, label).toMatchObject({
        action: op.kind === "payment" ? "payment.recorded" : "refund.recorded",
        field: "paidAmount",
        from: before.paid,
        to: after.paid,
      });
      if (op.kind === "refund") expect(entry.reason, `${label}: the reason is stored trimmed`).toBe((op.body?.reason as string).trim());
      break;
    case "transition": {
      expect(entry, label).toMatchObject({ action: "status.changed", field: "status", from: before.status, to: after.status });
      const edge = edgeOf(before.status, op.body?.to as string);
      if (edge?.reason) expect(entry.reason, `${label}: the reason is stored trimmed`).toBe((op.body?.reason as string).trim());
      break;
    }
    case "reassign":
      expect(entry, label).toMatchObject({
        action: "doctor.reassigned",
        field: "doctorId",
        from: doctorEmployeeId(before.doctor),
        to: doctorEmployeeId(after.doctor),
      });
      break;
    default:
      expect(entry, label).toMatchObject({ action: "total.changed", field: "total", from: before.total, to: after.total });
  }
}

/** A 2xx body is the caller's view of the appointment (a payment wraps it); it must agree with the stored money. */
function checkResponse(label: string, res: InvokeResult, row: Record<string, unknown>): void {
  const stored = row as { total: number; paidAmount: number; status: string };
  if (res.status >= 300 || res.status === 204) return;
  const json = res.json as Record<string, unknown> | undefined;
  const view = (json && "appointment" in json ? json.appointment : json) as Record<string, unknown> | undefined;
  if (!view) return;
  expect(view.total, `${label}: response total`).toBe(stored.total);
  expect(view.paidAmount, `${label}: response paidAmount`).toBe(stored.paidAmount);
  expect(view.status, `${label}: response status`).toBe(stored.status);
  if (json && "appointment" in json) {
    expect(json.paidAmount, `${label}: response paidAmount`).toBe(stored.paidAmount);
    expect(json.balanceDue, `${label}: response balanceDue`).toBe(stored.total - stored.paidAmount);
  }
}

// The "settle" probe: a Ready appointment always reaches Paid (and a Paid one, through R4).
const adminTransition = (to: AppointmentStatus, reason?: string): Op => ({
  kind: "transition",
  who: "admin",
  body: { to, ...(reason !== undefined ? { reason } : {}) },
  bodyOk: true,
});
const adminPayment = (amount: number): Op => ({ kind: "payment", who: "admin", body: { amount, method: "cash" }, bodyOk: true });

async function settle(ctx: Context): Promise<void> {
  if (ctx.sim.status === STATUS.PAID) {
    bump(ctx.stats, "settle:fromPaid");
    await step(ctx, adminTransition(STATUS.READY, "Reopened to settle"), 200);
  }
  if (ctx.sim.status !== STATUS.READY) return;
  bump(ctx.stats, "settle:ready");
  const balance = ctx.sim.total - ctx.sim.paid;
  if (balance > 0) await step(ctx, adminPayment(balance), 201);
  await step(ctx, adminTransition(STATUS.PAID), 200);
  expect(ctx.sim.status, "Paid is reachable from Ready").toBe(STATUS.PAID);
  expect(ctx.sim.paid).toBe(ctx.sim.total);
}

async function runSequence(seed: number, stats: Stats): Promise<void> {
  const rng = makeRng(seed);
  let log: string[] = [];
  try {
    const ctx = await startSequence(rng, stats);
    log = ctx.log;
    for (let index = 0; index < OPS_PER_SEQUENCE; index += 1) await step(ctx, drawOp(rng, ctx.sim));
    await settle(ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Financial invariants violated. Reproduce with INVARIANT_SEED=${seed} INVARIANT_SEQUENCES=1\n${message}\n--- operation log ---\n${log.join("\n")}`,
      { cause: error },
    );
  }
}

// --------------------------------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------------------------------

describe("random operation sequences", { timeout: 600_000 }, () => {
  const totals: Stats = {};
  const batches = Array.from({ length: Math.ceil(SEQUENCES / BATCH_SIZE) }, (_unused, index) => index);

  it.each(batches)(
    `batch %i: invariants hold after every operation (sequences of ${OPS_PER_SEQUENCE} operations)`,
    async (batch) => {
      const first = batch * BATCH_SIZE;
      const last = Math.min(SEQUENCES, first + BATCH_SIZE);
      for (let index = first; index < last; index += 1) await runSequence(BASE_SEED + index, totals);
    },
  );

  it("exercised every kind of operation and outcome (the sequences are not vacuous)", () => {
    if (SEQUENCES < 100) return; // a short local run proves reproducibility, not coverage
    const count = (key: string) => totals[key] ?? 0;
    for (const edge of EDGE_TABLE) expect(count(`edge:${edge.id}`), `edge ${edge.id} succeeded at least once`).toBeGreaterThan(0);
    for (const key of ["payment:201", "refund:201", "addItem:201", "editItem:200", "removeItem:200", "reassign:200", "clinical:200", "booking:200"]) {
      expect(count(key), `${key} occurred`).toBeGreaterThan(0);
    }
    // Every rejection code occurs for the operations that can produce it (an Administrator always sees the appointment,
    // so a payment is never a 404; a Veterinarian or Pet Owner is stopped by the role-level 403 first).
    for (const status of [400, 403, 409]) {
      for (const kind of ["payment", "refund", "transition", "addItem", "editItem", "removeItem", "reassign", "clinical", "booking"]) {
        if (kind === "booking" && status === 400) continue;
        if ((kind === "clinical" || kind === "removeItem") && status === 400) continue;
        expect(count(`${kind}:${status}`), `${kind}:${status} occurred`).toBeGreaterThan(0);
      }
    }
    for (const kind of ["transition", "addItem", "editItem", "removeItem", "reassign", "clinical", "booking"]) {
      expect(count(`${kind}:404`), `${kind}:404 occurred`).toBeGreaterThan(0);
    }
    if (process.env.INVARIANT_STATS) process.stdout.write(`${JSON.stringify(Object.fromEntries(Object.entries(totals).sort()))}
`);
    expect(count("fault:afterInsert"), "afterInsert fault drawn").toBeGreaterThan(0);
    expect(count("fault:afterApply"), "afterApply fault drawn").toBeGreaterThan(0);
    expect(count("payment:500") + count("refund:500"), "the injected faults are the only 500s").toBe(count("fault:afterInsert") + count("fault:afterApply"));
    expect(count("settle:ready"), "settle probe ran on Ready appointments").toBeGreaterThan(0);
    expect(count("settle:fromPaid"), "settle probe ran on Paid appointments").toBeGreaterThan(0);
  });
});

describe("the TASK correction path", () => {
  it("Paid -> R4 -> refunds -> R3 -> edit items -> Ready -> pay again, with the invariants after every step", async () => {
    const stats: Stats = {};
    const ctx = await startSequence(makeRng(1), stats, { status: STATUS.IN_PROGRESS, doctor: "A", diagnosis: true });
    const exam = entryNamed("exam");
    const addExam = (quantity: number): Op => ({
      kind: "addItem",
      who: "admin",
      body: { type: "service", refId: exam.id, quantity },
      bodyOk: true,
    });
    const vetSignOff: Op = { kind: "transition", who: "vetA", body: { to: STATUS.READY }, bodyOk: true };

    await step(ctx, addExam(2), 201); // total 5000
    await step(ctx, vetSignOff, 200); // T3
    await step(ctx, adminPayment(5000), 201);
    await step(ctx, adminTransition(STATUS.PAID), 200); // T4
    await step(ctx, adminTransition(STATUS.READY, "Wrong services billed"), 200); // R4: payments kept, total frozen
    expect(ctx.sim.paid).toBe(5000);
    await step(ctx, adminTransition(STATUS.IN_PROGRESS, "Reopen to edit"), 409); // R3: money is held
    await step(ctx, addExam(1), 409); // line items are frozen outside LINE_ITEM_EDITABLE
    await step(ctx, { kind: "refund", who: "admin", body: { amount: 2000, method: "cash", reason: "  Partial refund  " }, bodyOk: true }, 201);
    await step(ctx, adminTransition(STATUS.IN_PROGRESS, "Reopen to edit"), 409); // still 3000 held
    await step(ctx, { kind: "refund", who: "admin", body: { amount: 3000, method: "cash", reason: "Rest of the money" }, bodyOk: true }, 201);
    expect(ctx.sim.paid).toBe(0);
    await step(ctx, adminTransition(STATUS.IN_PROGRESS, "Reopen to edit"), 200); // R3
    const itemId = ctx.sim.items[0].id;
    await step(ctx, { kind: "editItem", who: "admin", itemId, body: { quantity: 3 }, bodyOk: true }, 200); // 7500
    await step(ctx, addExam(1), 201); // 10000
    expect(ctx.sim.total).toBe(10000);
    await step(ctx, vetSignOff, 200); // back in Ready
    await step(ctx, adminPayment(10000), 201); // pay again
    await step(ctx, adminTransition(STATUS.PAID), 200);
    await step(ctx, adminTransition(STATUS.CLOSED), 200); // T5

    expect(ctx.sim).toMatchObject({ status: STATUS.CLOSED, total: 10000, paid: 10000 });
    const kinds = (await Payment.find({ appointmentId: ctx.id, state: "applied" }).sort({ _id: 1 }).lean()).map((row) => `${row.kind}:${row.amount}`);
    expect(kinds).toEqual(["payment:5000", "refund:2000", "refund:3000", "payment:10000"]);
  });

  it("an injected afterApply fault leaves the money committed and audited, and the retry is a new operation", async () => {
    const ctx = await startSequence(makeRng(2), {}, { status: STATUS.IN_PROGRESS, doctor: "B", diagnosis: true });
    await step(ctx, { kind: "addItem", who: "admin", body: { type: "service", refId: entryNamed("exam").id, quantity: 2 }, bodyOk: true }, 201);
    await step(ctx, { kind: "transition", who: "vetB", body: { to: STATUS.READY }, bodyOk: true }, 200);

    const crashed = adminPayment(1000);
    crashed.fault = "afterApply";
    expect((await step(ctx, crashed, 201)).status).toBe(500);
    expect(ctx.sim.paid).toBe(1000); // committed although the request answered 500

    const insertCrash = adminPayment(500);
    insertCrash.fault = "afterInsert";
    expect((await step(ctx, insertCrash, 201)).status).toBe(500);
    expect(ctx.sim.paid).toBe(1000); // nothing committed

    await step(ctx, adminPayment(4000), 201); // the balance is 4000: the client's retry of 1000 would have doubled it
    await step(ctx, adminTransition(STATUS.PAID), 200);
  });
});

describe("the sequence machinery", () => {
  it("is deterministic: one seed draws the same operations", () => {
    const draw = (seed: number) => {
      const rng = makeRng(seed);
      return Array.from({ length: 20 }, () => rng.int(0, 1_000_000));
    };
    expect(draw(7)).toEqual(draw(7));
    expect(draw(7)).not.toEqual(draw(8));
  });

  it("orders audit entries that share one millisecond: projected rows by insertion, then the outbox by position", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 100, paidAmount: 0 } });
    const at = new Date("2026-06-01T10:00:00.000Z");
    const actor = { userId: w.admin.id, role: ROLES.ADMINISTRATOR };
    const entry = (entryId: string, from: number) =>
      newAuditEntry({ entryId, entityType: "Appointment", entityId: id, action: "payment.recorded", field: "paidAmount", from, to: from + 1, actor, at });

    // Two rows were projected (AuditLog._id grows with insertion); two entries still wait in the outbox.
    for (const projected of [entry("pay:a", 0), entry("pay:b", 1)]) {
      await AuditLog.collection.insertOne({ ...projected, sourceEntryId: projected.entryId, entityId: new mongoose.Types.ObjectId(id) });
    }
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $push: { auditOutbox: { $each: [entry("pay:c", 2), entry("pay:d", 3)] } } } as never);

    expect((await auditTrail(id)).map((trail) => trail.id)).toEqual(["pay:a", "pay:b", "pay:c", "pay:d"]);
  });

  describe("assertFinancialInvariants detects a violation", () => {
    const line = (quantity: number, unitPrice: number) => ({
      type: "service",
      refId: new mongoose.Types.ObjectId(),
      nameSnapshot: "Tampered",
      quantity,
      unitPrice,
      lineTotal: quantity * unitPrice,
    });
    const check = (id: string, status: AppointmentStatus) => assertFinancialInvariants(id, { initialStatus: status, expectedEntries: 0 });

    it("passes on a consistent appointment", async () => {
      const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 100, paidAmount: 0, lineItems: [line(1, 100)] } });
      await check(id, STATUS.READY);
    });

    it("paidAmount above total", async () => {
      const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 0, paidAmount: 100 } });
      await expect(check(id, STATUS.READY)).rejects.toThrow(/paidAmount <= total/);
    });

    it("money held outside Ready, Paid and Closed", async () => {
      const id = await seedAppointment(w, { status: STATUS.CHECK_IN, extra: { total: 100, paidAmount: 50, lineItems: [line(1, 100)] } });
      await expect(check(id, STATUS.CHECK_IN)).rejects.toThrow(/held only in Ready/);
    });

    it("total different from the sum of the line items", async () => {
      const id = await seedAppointment(w, { status: STATUS.CHECK_IN, extra: { total: 100, paidAmount: 0 } });
      await expect(check(id, STATUS.CHECK_IN)).rejects.toThrow(/total = sum/);
    });

    it("paidAmount that no applied payment backs", async () => {
      const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 100, paidAmount: 50, lineItems: [line(1, 100)] } });
      await expect(check(id, STATUS.READY)).rejects.toThrow(/sum of applied payments/);
    });

    it("an applied payment without its paidAmount audit entry", async () => {
      const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 100, paidAmount: 50, lineItems: [line(1, 100)] } });
      await Payment.create({
        appointmentId: id,
        kind: "payment",
        amount: 50,
        paidAt: new Date(),
        method: "cash",
        recordedBy: w.admin.employeeId,
        state: "applied",
      });
      await expect(assertFinancialInvariants(id, { initialStatus: STATUS.READY })).rejects.toThrow(/one paidAmount entry per applied payment/);
    });
  });
});
