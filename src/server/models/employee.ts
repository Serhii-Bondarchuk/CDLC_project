import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { EMPLOYEE_ROLES, ROLES, SPECIALIZATIONS } from "@/shared/roles";

const employeeSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    role: { type: String, required: true, enum: EMPLOYEE_ROLES },
    specialization: { type: String, enum: SPECIALIZATIONS },
    // Minor units, an integer (mirrors the Zod rule of Increment 7).
    rate: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: { validator: Number.isInteger, message: "rate must be an integer in minor units" },
    },
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

// Specialization describes veterinarians only (TASK § 3).
employeeSchema.pre("validate", function () {
  if (this.role !== ROLES.VETERINARIAN && this.specialization != null) {
    this.invalidate("specialization", "specialization is only for Veterinarians");
  }
});

employeeSchema.index({ role: 1, active: 1 }, { name: "role_active" });

export type EmployeeAttrs = InferSchemaType<typeof employeeSchema>;

// `models.Employee` survives hot reloads, so the model is not compiled twice.
export const Employee: Model<EmployeeAttrs> =
  (models.Employee as Model<EmployeeAttrs> | undefined) ?? model<EmployeeAttrs>("Employee", employeeSchema);
