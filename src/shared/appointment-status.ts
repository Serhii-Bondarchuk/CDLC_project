/**
 * Facts about appointment statuses (TASK § 4.1, § 4.4), as constants. These are NOT transition rules:
 * which status may follow which, by whom and under which guard lives only in `src/server/state-machine/`.
 * Code outside the state machine names statuses through these constants, never as string literals.
 */

export const STATUS = {
  APPOINTMENT: "Appointment",
  CHECK_IN: "CheckIn",
  IN_PROGRESS: "InProgress",
  ON_HOLD: "OnHold",
  READY: "Ready",
  PAID: "Paid",
  CLOSED: "Closed",
  CANCELLED: "Cancelled",
} as const;

export type AppointmentStatus = (typeof STATUS)[keyof typeof STATUS];

/** Every status, the main chain first, then the two additional ones. */
export const STATUSES = [
  STATUS.APPOINTMENT,
  STATUS.CHECK_IN,
  STATUS.IN_PROGRESS,
  STATUS.READY,
  STATUS.PAID,
  STATUS.CLOSED,
  STATUS.ON_HOLD,
  STATUS.CANCELLED,
] as const satisfies readonly AppointmentStatus[];

/** The main chain, in order (TASK § 4.1). */
export const MAIN_CHAIN: readonly AppointmentStatus[] = [
  STATUS.APPOINTMENT,
  STATUS.CHECK_IN,
  STATUS.IN_PROGRESS,
  STATUS.READY,
  STATUS.PAID,
  STATUS.CLOSED,
];

/** No transitions out, no edits to the appointment or anything attached to it (rule 4). */
export const TERMINAL: readonly AppointmentStatus[] = [STATUS.CLOSED, STATUS.CANCELLED];

/** Line items may change only here, and only while `paidAmount == 0` (rules 7, 14). */
export const LINE_ITEM_EDITABLE: readonly AppointmentStatus[] = [
  STATUS.APPOINTMENT,
  STATUS.CHECK_IN,
  STATUS.IN_PROGRESS,
  STATUS.ON_HOLD,
];

/**
 * Clinical fields and prescriptions are written here (assumption: not before check-in, and frozen
 * once the treatment is signed off with T3; an Administrator rollback reopens them).
 */
export const CLINICAL_EDITABLE: readonly AppointmentStatus[] = [
  STATUS.CHECK_IN,
  STATUS.IN_PROGRESS,
  STATUS.ON_HOLD,
];

/** The Administrator may reassign `doctorId` only here (rule 13). */
export const DOCTOR_REASSIGNABLE: readonly AppointmentStatus[] = [
  STATUS.APPOINTMENT,
  STATUS.CHECK_IN,
  STATUS.IN_PROGRESS,
  STATUS.ON_HOLD,
];

/** Payments and refunds are recorded only in this status (rule 8). */
export const PAYABLE: AppointmentStatus = STATUS.READY;

export function isTerminal(status: AppointmentStatus): boolean {
  return TERMINAL.includes(status);
}
