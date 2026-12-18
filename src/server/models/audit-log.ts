import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";

const auditLogSchema = new Schema(
  {
    // What was changed: a model-level name such as "Appointment" and the document id.
    entityType: { type: String, required: true, trim: true, minlength: 1, maxlength: 50 },
    entityId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    field: { type: String, trim: true, maxlength: 100 },
    // Status names, amounts in minor units, ids as strings or null: `string | number | null`.
    from: { type: Schema.Types.Mixed },
    to: { type: Schema.Types.Mixed },
    reason: { type: String, trim: true, maxlength: 2000 },
    actorId: { type: Schema.Types.ObjectId, required: true },
    actorRole: { type: String, required: true },
    at: { type: Date, required: true },
    // Id of the outbox entry this row was projected from; the unique index makes projection idempotent.
    sourceEntryId: { type: String, required: true, maxlength: 200 },
  },
  { versionKey: false },
);

// DB-2: `AuditLog.entityType + entityId + at`. Created at start-up through `registerModel` (db/models.ts);
// keep the default `autoIndex`.
auditLogSchema.index({ entityType: 1, entityId: 1, at: 1 }, { name: "entity_at" });
auditLogSchema.index({ sourceEntryId: 1 }, { name: "sourceEntryId_unique", unique: true });

// Append-only (BE-5): the model rejects every Mongoose update and delete. Rows are written by
// `projectEntry` (audit/outbox.ts), a native `$setOnInsert` upsert that cannot change an existing row.
const IMMUTABLE_MESSAGE = "AuditLog is append-only: update and delete are not allowed";
const BLOCKED_QUERY_OPERATIONS = [
  "updateOne",
  "updateMany",
  "replaceOne",
  "findOneAndUpdate",
  "findOneAndReplace",
  "findOneAndDelete",
  "deleteOne",
  "deleteMany",
] as const;

for (const operation of BLOCKED_QUERY_OPERATIONS) {
  auditLogSchema.pre(operation, function rejectWrite() {
    throw new Error(IMMUTABLE_MESSAGE);
  });
}
auditLogSchema.pre("bulkWrite", function rejectBulkWrite() {
  throw new Error(IMMUTABLE_MESSAGE);
});
auditLogSchema.pre("save", function rejectResave() {
  if (!this.isNew) throw new Error(IMMUTABLE_MESSAGE);
});
auditLogSchema.pre("deleteOne", { document: true, query: false }, function rejectDocumentDelete() {
  throw new Error(IMMUTABLE_MESSAGE);
});

export type AuditLogAttrs = InferSchemaType<typeof auditLogSchema>;

// `models.AuditLog` survives hot reloads, so the model is not compiled twice.
export const AuditLog: Model<AuditLogAttrs> =
  (models.AuditLog as Model<AuditLogAttrs> | undefined) ?? model<AuditLogAttrs>("AuditLog", auditLogSchema);
