import { Types } from "mongoose";
import { commitAudited, newAuditEntry } from "@/server/audit/outbox";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, type Permission } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { ConflictError, NotFoundError, ValidationError } from "@/server/http/errors";
import { Appointment } from "@/server/models/appointment";
import { Employee } from "@/server/models/employee";
import { Medication } from "@/server/models/medication";
import { Service } from "@/server/models/service";
import { isTerminal, LINE_ITEM_EDITABLE, type AppointmentStatus } from "@/shared/appointment-status";
import type { AddLineItemInput, UpdateLineItemInput } from "@/shared/schemas/line-item";
import { calculateLineTotal, calculateTotal } from "@/shared/total";
import type { AppointmentRecord, AppointmentView, LineItemRecord } from "./appointment-view";
import { flushAfterWrite, getForActor, viewOf } from "./appointment-service";
import { getActiveMedication, getActiveService } from "./catalog-service";

/**
 * Line items (TASK BE-3, § 4.4 rules 7, 9, 14). Every change recomputes `lineTotal` per item and the
 * appointment `total` on the server from the stored snapshots (`quantity × unitPrice`), and commits
 * `lineItems`, `total` and `version` in ONE `findOneAndUpdate` filtered on
 * `{ _id, version, status in LINE_ITEM_EDITABLE, paidAmount: 0 }`. The status and money checks before
 * the write give the 409 message; the filter keeps the guarantee even when the document changed in
 * between, or a future bug skips the checks. A change of `total` carries its audit entry
 * (`total.changed`) in the same write through `commitAudited`; a change that leaves the total as it was
 * (a performer, a zero-price item) is not a "total change" and has no entry. A lost compare-and-set
 * re-reads once, then answers 409.
 *
 * Order (TASK § 5.4): role-level 403 (handler and here) -> body 400 -> scoped fetch 404 (an unassigned
 * Veterinarian, an unknown appointment or item) -> reference checks 400 -> status and money 409.
 * The Veterinarian reaches only assigned appointments through `getForActor`; the Administrator any.
 */

const FROZEN_MESSAGE = "A closed or cancelled appointment cannot be changed";
const RETRY_MESSAGE = "The appointment was changed by someone else; reload and try again";
const MONEY_MESSAGE = "Line items cannot be changed while money is held on the appointment (paidAmount > 0)";

type Items = LineItemRecord[];

function assertEditable(doc: AppointmentRecord): void {
  const status = doc.status as AppointmentStatus;
  if (isTerminal(status)) throw new ConflictError(FROZEN_MESSAGE);
  if (!LINE_ITEM_EDITABLE.includes(status)) {
    throw new ConflictError(`Line items cannot be edited while the appointment is in status ${status}`);
  }
  if (doc.paidAmount !== 0) throw new ConflictError(MONEY_MESSAGE);
}

/** A product or sum outside the safe integer range is a client error on `quantity`, never a 500. */
function lineTotalOf(quantity: number, unitPrice: number): number {
  try {
    return calculateLineTotal(quantity, unitPrice);
  } catch (error) {
    if (error instanceof RangeError) throw new ValidationError({ quantity: ["The line total would be too large"] });
    throw error;
  }
}

/** An active employee may be recorded as the performer; anything else is a 400 on `performerId`. */
async function assertActivePerformer(performerId: string): Promise<void> {
  if (!(await Employee.exists({ _id: performerId, active: true }))) {
    throw new ValidationError({ performerId: ["Performer must be an active employee"] });
  }
}

/**
 * The snapshot of a price-list entry: name, price (`price` of a service, `salePrice` of a medication)
 * and, for a service, its category (derives the pet's vaccinations, TASK § 3.4). An unknown id is a
 * 400 on `refId`; an inactive entry cannot be sold any more (409).
 */
async function snapshotOf(input: AddLineItemInput): Promise<LineItemRecord> {
  const isService = input.type === "service";
  const entry = isService ? await getActiveService(input.refId) : await getActiveMedication(input.refId);
  if (!entry) {
    const exists = isService ? await Service.exists({ _id: input.refId }) : await Medication.exists({ _id: input.refId });
    if (!exists) throw new ValidationError({ refId: [`No ${input.type} with this id exists in the price list`] });
    throw new ConflictError(`This ${input.type} is inactive and cannot be added to an appointment`);
  }
  const unitPrice = "price" in entry ? entry.price : entry.salePrice;

  return {
    _id: new Types.ObjectId(),
    type: input.type,
    refId: new Types.ObjectId(input.refId),
    nameSnapshot: entry.name,
    ...("category" in entry ? { categorySnapshot: entry.category } : {}),
    quantity: input.quantity,
    unitPrice,
    ...(input.performerId !== undefined ? { performerId: new Types.ObjectId(input.performerId) } : {}),
    lineTotal: lineTotalOf(input.quantity, unitPrice),
  };
}

function findItem(items: readonly LineItemRecord[], itemId: string): LineItemRecord {
  const item = items.find((candidate) => String(candidate._id) === itemId);
  if (!item) throw new NotFoundError();
  return item;
}

/** `edit` returns the new list, or `null` when nothing would change (a 200 with no write). */
type Edit = (items: Items) => Items | null;

async function commitChange(actor: Actor, id: string, first: AppointmentRecord, edit: Edit): Promise<AppointmentView> {
  let doc = first;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const next = edit([...(doc.lineItems ?? [])]);
    assertEditable(doc);
    if (next === null) return viewOf(actor, doc);

    let total: number;
    try {
      total = calculateTotal(next);
    } catch (error) {
      if (error instanceof RangeError) throw new ValidationError({ quantity: ["The appointment total would be too large"] });
      throw error;
    }

    const filter = {
      _id: id,
      version: doc.version,
      status: { $in: [...LINE_ITEM_EDITABLE] },
      paidAmount: 0,
    };
    const update = { $set: { lineItems: next, total }, $inc: { version: 1 } };

    if (total !== doc.total) {
      const updated = await commitAudited({
        model: Appointment,
        filter,
        update,
        entries: [
          newAuditEntry({
            entityType: "Appointment",
            entityId: id,
            action: "total.changed",
            field: "total",
            from: doc.total,
            to: total,
            actor,
          }),
        ],
      });
      if (updated) {
        await flushAfterWrite(id);
        return viewOf(actor, updated.toObject() as unknown as AppointmentRecord);
      }
    } else {
      const updated = await Appointment.findOneAndUpdate(filter, update, { returnDocument: "after" }).lean();
      if (updated) return viewOf(actor, updated as unknown as AppointmentRecord);
    }
    doc = await getForActor(actor, id); // lost the compare-and-set: re-read and re-evaluate once
  }
  throw new ConflictError(RETRY_MESSAGE);
}

async function load(actor: Actor, permission: Permission, id: string): Promise<AppointmentRecord> {
  assertRoleCan(actor, permission);
  await connectDb();
  return getForActor(actor, id);
}

/** `POST /api/appointments/:id/line-items`: snapshots the current price, returns the updated appointment. */
export async function add(actor: Actor, id: string, input: AddLineItemInput): Promise<AppointmentView> {
  const doc = await load(actor, "lineItem:create", id);
  if (input.performerId !== undefined) await assertActivePerformer(input.performerId);
  const item = await snapshotOf(input);
  return commitChange(actor, id, doc, (items) => [...items, item]);
}

/** `PATCH .../line-items/:itemId`: quantity and performer only; the price stays the snapshot of adding. */
export async function update(
  actor: Actor,
  id: string,
  itemId: string,
  input: UpdateLineItemInput,
): Promise<AppointmentView> {
  const doc = await load(actor, "lineItem:update", id);
  findItem(doc.lineItems ?? [], itemId);
  if (input.performerId) await assertActivePerformer(input.performerId);

  return commitChange(actor, id, doc, (items) => {
    const current = findItem(items, itemId); // gone after a re-read: 404
    const quantity = input.quantity ?? current.quantity;
    const currentPerformer = current.performerId ? String(current.performerId) : null;
    const performer = input.performerId === undefined ? currentPerformer : input.performerId;
    if (quantity === current.quantity && performer === currentPerformer) return null;

    const changed: LineItemRecord = {
      ...current,
      performerId: performer ? new Types.ObjectId(performer) : undefined,
      quantity,
      lineTotal: lineTotalOf(quantity, current.unitPrice),
    };
    return items.map((item) => (item === current ? changed : item));
  });
}

/** `DELETE .../line-items/:itemId`: removes the item; the total is recomputed from what is left. */
export async function remove(actor: Actor, id: string, itemId: string): Promise<AppointmentView> {
  const doc = await load(actor, "lineItem:delete", id);
  findItem(doc.lineItems ?? [], itemId);
  return commitChange(actor, id, doc, (items) => {
    findItem(items, itemId); // gone after a re-read: 404
    return items.filter((item) => String(item._id) !== itemId);
  });
}

export const lineItemService = { add, update, remove };
