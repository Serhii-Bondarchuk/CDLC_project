import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { auditEntrySchema, registerOutboxHost } from "@/server/audit/outbox";

/**
 * A minimal document that hosts an audit outbox, standing in for the Appointment (Increment 12)
 * in tests of the outbox contract. Like the Appointment it has its own `version` and no `__v`.
 * Importing this module registers it as an outbox host; it is deliberately NOT in `db/models.ts`.
 */
const outboxHostSchema = new Schema(
  {
    label: { type: String, required: true },
    status: { type: String, required: true, default: "new" },
    amount: { type: Number, required: true, default: 0 },
    version: { type: Number, required: true, default: 0 },
    auditOutbox: { type: [auditEntrySchema], default: [] },
  },
  { versionKey: false },
);

export type OutboxHostAttrs = InferSchemaType<typeof outboxHostSchema>;

export const OutboxHostDoc: Model<OutboxHostAttrs> =
  (models.OutboxHostDoc as Model<OutboxHostAttrs> | undefined) ??
  model<OutboxHostAttrs>("OutboxHostDoc", outboxHostSchema);

registerOutboxHost(OutboxHostDoc);
