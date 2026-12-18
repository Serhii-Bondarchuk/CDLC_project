import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { isStaffRole, USER_ROLES } from "@/shared/roles";

const userSchema = new Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 320 },
    // Never selected by default: only the login path asks for it with `.select("+passwordHash")`.
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, required: true, enum: USER_ROLES },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee" },
    ownerId: { type: Schema.Types.ObjectId, ref: "Owner" },
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

// A staff login is linked to an employee, a Pet Owner login to an owner, never both (TASK § 3).
userSchema.pre("validate", function () {
  if (isStaffRole(this.role)) {
    if (!this.employeeId) this.invalidate("employeeId", "employeeId is required for staff");
    if (this.ownerId) this.invalidate("ownerId", "ownerId must not be set for staff");
  } else {
    if (!this.ownerId) this.invalidate("ownerId", "ownerId is required for a Pet Owner");
    if (this.employeeId) this.invalidate("employeeId", "employeeId must not be set for a Pet Owner");
  }
});

userSchema.index({ email: 1 }, { unique: true, name: "email_unique" });

export type UserAttrs = InferSchemaType<typeof userSchema>;

export const User: Model<UserAttrs> =
  (models.User as Model<UserAttrs> | undefined) ?? model<UserAttrs>("User", userSchema);
