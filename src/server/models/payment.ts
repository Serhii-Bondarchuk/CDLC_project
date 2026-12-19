import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { PAYMENT_KINDS, PAYMENT_METHODS, PAYMENT_STATES } from "@/shared/schemas/payment";

/**
 * One money movement of an appointment: a payment or a refund (TASK § 3 Payment). Entries are
 * immutable (rule 14.3): amounts, kind, method and reason are never changed after the insert.
 *
 * `state` is the only field with a lifecycle. The service inserts the document as `pending`, applies the
 * atomic `paidAmount` change on the appointment, then flips it to `applied`; `paidAmount` is therefore
 * never larger than what existing documents back (rule 14.1). A `pending` document is invisible in lists.
 * The flip and the deletion of a stale `pending` document go through the native collection in
 * `payment-service.ts` (like `projectEntry` does for `AuditLog`), because the model itself refuses every
 * Mongoose update and delete.
 */

/** Minor units: a positive safe integer (mirrors the Zod rule; never a float). */
const amount = {
  type: Number,
  required: true,
  min: 1,
  validate: { validator: Number.isSafeInteger, message: "must be an integer in minor units" },
};

const paymentSchema = new Schema(
  {
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", required: true },
    // A refund is stored with a positive amount and `kind: "refund"` (TASK § 3).
    kind: { type: String, enum: PAYMENT_KINDS, required: true },
    amount,
    paidAt: { type: Date, required: true },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    // Required for refunds (BE-5: "why"); absent on payments.
    reason: {
      type: String,
      maxlength: 2000,
      validate: { validator: (value: string) => value.trim().length > 0, message: "reason must not be blank" },
      required: [
        function requiredForRefund(this: { kind?: string }) {
          return this.kind === "refund";
        },
        "A refund needs a reason",
      ],
    },
    recordedBy: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    state: { type: String, enum: PAYMENT_STATES, required: true, default: "pending" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

// DB-2 lists no Payment index; the appointment's payments are read by `appointmentId`. Created at
// start-up through `registerModel` (db/models.ts); keep the default `autoIndex`.
paymentSchema.index({ appointmentId: 1 }, { name: "appointmentId_idx" });

const IMMUTABLE_MESSAGE = "Payments and refunds are immutable: update and delete are not allowed";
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
  paymentSchema.pre(operation, function rejectWrite() {
    throw new Error(IMMUTABLE_MESSAGE);
  });
}
paymentSchema.pre("bulkWrite", function rejectBulkWrite() {
  throw new Error(IMMUTABLE_MESSAGE);
});
paymentSchema.pre("save", function rejectResave() {
  if (!this.isNew) throw new Error(IMMUTABLE_MESSAGE);
});
paymentSchema.pre("deleteOne", { document: true, query: false }, function rejectDocumentDelete() {
  throw new Error(IMMUTABLE_MESSAGE);
});

export type PaymentAttrs = InferSchemaType<typeof paymentSchema>;

// `models.Payment` survives hot reloads, so the model is not compiled twice.
export const Payment: Model<PaymentAttrs> =
  (models.Payment as Model<PaymentAttrs> | undefined) ?? model<PaymentAttrs>("Payment", paymentSchema);
