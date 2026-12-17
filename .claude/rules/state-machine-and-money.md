---
paths:
  - "src/server/state-machine/**/*.ts"
  - "src/server/audit/**/*.ts"
  - "src/server/services/payment*.ts"
  - "src/server/services/line-item*.ts"
  - "src/server/services/appointment*.ts"
  - "src/shared/appointment-status.ts"
  - "src/shared/total.ts"
  - "src/shared/money.ts"
---

# State machine, money and atomic writes

- **One place for transitions.** A single edge table (T1–T9, R1–R4) with named, pure guard functions; `evaluate()` and `listAllowed()` do not import Mongoose. No transition `if` and no appointment-status string literal outside `src/server/state-machine/` and the constants file `src/shared/appointment-status.ts` (`TERMINAL`, `LINE_ITEM_EDITABLE`, `CLINICAL_EDITABLE`, `PAYABLE`, `MAIN_CHAIN`). An architecture test enforces this.
- **Edge facts** (TASK § 4.3): T3 is the assigned Veterinarian's alone; `noMoneyHeld` (`paidAmount == 0`) guards R3, T8 and T9; every rollback and cancellation needs a non-blank `reason`; `Closed` and `Cancelled` are terminal.
- **Financial invariants** (TASK § 4.4 rule 14) hold after every operation: `0 ≤ paidAmount ≤ total`; `paidAmount > 0` only in `Ready`, `Paid`, `Closed`; `paidAmount` = Σ payments − Σ refunds; payments and refunds are immutable; refunds are Administrator-only, `Ready`-only, `≤ paidAmount`, with a reason. Line items change only while `paidAmount == 0`.
- **Money** is an integer in minor units end to end; parse decimals with `parseMoney`, never floats. `total` is computed on the server by one pure `calculateTotal()`.
- **Atomicity without transactions.** Every audited change (status, `total`, `doctorId`, payment, refund) is ONE `findOneAndUpdate` filtered on `{ _id, status, version }` (payments: status `PAYABLE` plus an `$expr` bound) that also `$push`es an audit entry into the embedded outbox. Project it idempotently into `AuditLog` (unique `sourceEntryId`) and `$pull` it; flush after the write, on audit reads and at start-up. Never write the status first and compensate later. Payments: insert the `Payment` document first, then the atomic apply, then mark it applied.
- **Current weight** (TASK § 3.4) is updated only by the latest non-cancelled appointment of the pet by `scheduledAt`.
- **Tests:** every edge has a success case and a failing case per guard and role; an exhaustive `status × status` loop proves that every pair outside the table is rejected; an operation-sequence test mixes payments, refunds, rollbacks, line-item edits and transitions and asserts the invariants; fault-injection and interleaved-write tests prove that no status change exists without its audit record.
