import type { AppointmentStatus } from "@/shared/appointment-status";

/**
 * What the pure state machine needs to know about an appointment. A service builds it from the stored
 * document; nothing here touches the database (no Mongoose import in this folder).
 */
export interface AppointmentSnapshot {
  status: AppointmentStatus;
  /** The assigned doctor's employee id, as a string; empty or absent when unset. */
  doctorId?: string | null;
  diagnosis?: string | null;
  /** Minor units. */
  total: number;
  /** Minor units. */
  paidAmount: number;
}

export const GUARD = {
  DOCTOR_IS_SET: "doctorIsSet",
  DIAGNOSIS_NOT_EMPTY: "diagnosisNotEmpty",
  BALANCE_IS_ZERO: "balanceIsZero",
  NO_MONEY_HELD: "noMoneyHeld",
} as const;

export type GuardName = (typeof GUARD)[keyof typeof GUARD];

export interface Guard {
  name: GuardName;
  /** Pure: true when the edge may be taken. */
  check(snapshot: AppointmentSnapshot): boolean;
  /** Shown to the user as returned by the server (UI-4). */
  message: string;
}

/** Named, pure data guards (TASK § 4.3). Role, assignment and reason checks are not guards: see `evaluate`. */
export const GUARDS: Readonly<Record<GuardName, Guard>> = Object.freeze({
  [GUARD.DOCTOR_IS_SET]: {
    name: GUARD.DOCTOR_IS_SET,
    check: (appointment) => Boolean(appointment.doctorId),
    message: "Assign a doctor before checking the pet in",
  },
  [GUARD.DIAGNOSIS_NOT_EMPTY]: {
    name: GUARD.DIAGNOSIS_NOT_EMPTY,
    check: (appointment) => (appointment.diagnosis ?? "").trim().length > 0,
    message: "Enter a diagnosis before signing off the treatment",
  },
  // Rule 3: a zero total with nothing paid is balanced, so `Paid` stays reachable.
  [GUARD.BALANCE_IS_ZERO]: {
    name: GUARD.BALANCE_IS_ZERO,
    check: (appointment) => appointment.total === appointment.paidAmount,
    message: "The balance must be zero: record the outstanding payment first",
  },
  // Rule 14: money comes back only through refunds, never through a status change.
  [GUARD.NO_MONEY_HELD]: {
    name: GUARD.NO_MONEY_HELD,
    check: (appointment) => appointment.paidAmount === 0,
    message: "Refund the recorded payments first",
  },
});
