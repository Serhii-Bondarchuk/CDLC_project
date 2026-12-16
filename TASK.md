# Veterinary Clinic — Requirements Specification

> Source: `Domains_Veterinary_Clinic.pdf` (concept document), refined for the Next.js + MongoDB stack.
> Last updated: 2026-12-16 (revision 4 — Main User Flows added, § 2.1; revision 3 — UI component source added: UI-9 and § 6.1; revision 2 fixed the defects found by the independent audit `context/PLAN_REVIEW.md` § 5.4). This file is the **source of truth** for the planner (`.claude/agents/planner.md`).
> Scope note: the concept document explicitly allows adding or removing functionality; deviations from it are listed in § 8.

---

## 1. Purpose & Context

A web application for managing the operational activities of a veterinary clinic: pet owners, pets, appointments, prescriptions, medications and payments.

**Problem.** The clinic runs on paper cards and Excel files. Pet history is scattered, nobody can see at a glance where an appointment stands, and payments are reconciled by hand.

**Goals**

- Replace paper cards and Excel with a single system.
- Keep one complete medical record per pet (visits, diagnoses, prescriptions, weight, vaccinations, photos and documents).
- Provide a transparent, enforced appointment lifecycle (state machine) so that status, amount due and responsibility are always visible and auditable.

**Learning context.** The project exists to practise an AI-assisted SDLC (plan → implement → validate → review). Functionality may be simplified, but the business rules in § 4 are mandatory because they are the core of the exercise.

---

## 2. User Roles & Access Control (RBAC)

| Role | Who | Responsibilities |
|------|-----|------------------|
| **Administrator / Reception** | Clinic front desk | Creates owners and pets, opens appointments, assigns and reassigns the doctor, maintains the schedule and price list, records payments and refunds, closes appointments, performs rollbacks and cancellations, manages employees. |
| **Veterinarian** | Clinic doctor | Sees assigned appointments, records anamnesis, diagnosis, examination notes, prescriptions, services and medications used; moves an appointment through treatment and signs it off as ready (T3). |
| **Pet Owner** | Clinic client | Read-only portal access to their own profile, pets, appointments, prescriptions and balance. |

Every API endpoint and every UI route must be authorised against this matrix. Authorisation is enforced on the **server**; hiding a button in the UI is not sufficient. The HTTP status returned for each kind of denial is defined once, in § 5.4.

**Permission matrix** (C = create, R = read, U = update, D = soft-delete, — = no access)

| Resource | Administrator | Veterinarian | Pet Owner |
|----------|---------------|--------------|-----------|
| Owners | C R U D | R | R (own record only) |
| Pets | C R U D | R, U weight | R (own pets only) |
| Appointments (booking, schedule, assignment) | C R U | R (assigned to them) | R (own pets only) |
| Appointment clinical fields (anamnesis, diagnosis, examination notes, weight at visit) | R | R, U (assigned appointments only) | R diagnosis only |
| Line items | C R U D while status allows editing (§ 4.4) | C R U D on assigned appointments, same status restriction | R |
| Prescriptions | R | C R U (assigned appointments only) | R (own pets only) |
| Payments and refunds | C R | R | R (own appointments only) |
| Attachments | C R D | C R on assigned appointments | R (own appointments only) |
| Services (price list) | C R U D | R | — |
| Medications | C R U D | R | — |
| Employees | C R U D | R (self) | — |
| Audit log | R | — | — |
| Status transitions | per § 4.3 | per § 4.3 | — |

**Notes to the matrix**

- The Administrator **never writes clinical fields** (anamnesis, diagnosis, examination notes, weight at visit). Consequently the Administrator cannot perform the clinical sign-off T3 (§ 4.3). If the assigned veterinarian is unavailable, the Administrator reassigns the doctor (§ 4.4 rule 13).
- A Veterinarian may update only `weightKg` of a pet; any other pet field is Administrator-only.
- "Payments and refunds": both are create/read only. Neither can be edited or deleted (§ 4.4 rule 14).

### 2.1 Main User Flows

The five flows below are the primary scenarios of the system. They connect the roles of § 2 with the lifecycle of § 4 and are the basis of the end-to-end scenarios in § 6.2. "Alternative" lines name the important deviations.

**Flow 1 — Reception books and admits a visit** (Administrator)

1. Search the owner by full name, phone, pet name or chip number (UI-5).
2. If the owner or the pet is not found, create them (UI-1, UI-2).
3. Book an appointment: pet, date and time, complaint, optionally the doctor. The appointment starts in `Appointment`.
4. Assign (or reassign) the doctor; when the pet arrives, check it in (T1 — requires a doctor). Status: `CheckIn`.

*Alternative:* the owner cancels — cancel with a reason (T8/T9). *Alternative:* the booked doctor becomes unavailable — reassign the doctor (rule 13); the former doctor loses access at once.

**Flow 2 — Veterinarian treats the pet** (Veterinarian)

1. Open the list of assigned appointments (only these are visible) and start the appointment (T2). Status: `InProgress`.
2. Record anamnesis, examination notes and the weight at the visit; add services and medications from the price list and follow the running total (UI-4); add prescriptions.
3. If results are pending, pause the appointment (T6) and resume it later (T7).
4. Enter the diagnosis and sign off the appointment as ready (T3 — requires a diagnosis). Status: `Ready`.

*Alternative:* a veterinarian who is not assigned neither sees nor changes the appointment; the Administrator cannot sign off (§ 4.3 notes).

**Flow 3 — Reception takes payment and closes the visit** (Administrator)

1. Open the `Ready` appointment and check the total and the balance due.
2. Record the payments (cash, card or transfer). Marking the appointment `Paid` while a balance remains is blocked and the reason is shown (T4).
3. When the balance is zero, mark the appointment `Paid`, then `Closed` (T4, T5). The record becomes final.

*Alternative (payment mistake):* roll `Paid` back to `Ready` with a reason (R4), refund the amount, roll `Ready` back to `InProgress` (R3 — only when no money is held), correct the line items, then go through `Ready` and payment again (rule 14). Every rollback, refund and total change appears in the audit log (Administrator only).

**Flow 4 — Staff consult the medical record** (Veterinarian, Administrator)

1. Search for the owner or the pet (UI-5) and open the owner card (pets and the timeline of appointments) or the pet card.
2. Review the history with diagnoses, the weight history, the vaccinations and the attachments; open the photo.
3. Attach a document (test result, scan) to an appointment, or open one.

*Alternative:* soft-deleted owners and pets are absent from lists and search, but their historical appointments still show their names (rule 12).

**Flow 5 — Pet Owner checks their pets and balance** (Pet Owner)

1. Log in and open the read-only portal (UI-6).
2. See the own profile, the own pets, their appointments (diagnosis only, no clinical notes), the prescriptions and the balance due.

*Alternative:* a request for another owner's pet or appointment answers `404`; staff-only endpoints answer `403` (§ 5.4).

| Flow | Roles | Main rules and acceptance criteria |
|------|-------|-------------------------------------|
| 1 | Administrator | T1, T8/T9, R1, rule 13 · § 6.2 E2E happy path and cancel path |
| 2 | Veterinarian | T2, T3, T6/T7 · § 6.2 state machine and E2E happy path |
| 3 | Administrator | T4, T5, R3/R4, rule 14 · § 6.2 E2E guard path and rollback path |
| 4 | Veterinarian, Administrator | rule 12 · § 6.2 Frontend |
| 5 | Pet Owner | § 2 matrix, § 5.4 · § 6.2 E2E RBAC path |

---

## 3. Domain Entities & Data Model

### 3.1 Conventions

- Every document has `_id`, `createdAt`, `updatedAt`.
- **Money** is stored as **integer minor units** (e.g. cents) in a single clinic currency. Floating-point money is forbidden.
- **Soft-delete** (`deletedAt: Date | null`) applies to `Owner` and `Pet`. Soft-deleted records are hidden from lists and search by default but remain referenced by historical appointments.
- Prices on line items are **snapshots**: later changes to the price list must not change existing appointments.

### 3.2 Entities

**Owner** — pet owner / clinic client

| Field | Notes |
|-------|-------|
| `fullName` | required |
| `phone` | required, normalised format, indexed |
| `email` | optional, valid format |
| `deletedAt` | soft-delete marker |

Visit history is derived through `Pet → Appointment`, not stored on the owner.

**Pet** — 1 Owner → N Pets

| Field | Notes |
|-------|-------|
| `ownerId` | required, reference to Owner |
| `name` | required, indexed |
| `species` | enum `dog` · `cat` · `other` |
| `breed` | optional |
| `sex` | enum `male` · `female` · `unknown` |
| `dateOfBirth` | optional, not in the future |
| `weightKg` | **current weight**, > 0; changes only as described in § 3.4 *Current weight* |
| `coloring` | optional |
| `chipNumber` | optional, indexed, unique among non-deleted pets |
| `tattooNumber` | optional (the "клеймо / tattoo" identifier) |
| `photo` | reference to an Attachment |
| `deletedAt` | soft-delete marker |

**Appointment** (Visit) — the key object

| Field | Notes |
|-------|-------|
| `scheduledAt` | date and time of the appointment |
| `petId` / `ownerId` | pet and its owner at booking time |
| `complaint` | owner's complaint, filled at booking |
| `anamnesis`, `diagnosis`, `examinationNotes` | clinical text, written by the assigned veterinarian |
| `weightKg` | pet weight measured at this visit (clinical field; builds the weight history) |
| `lineItems[]` | see below |
| `total` | computed: sum of `lineItems[].lineTotal`, stored and kept consistent |
| `paidAmount` | computed: **net** amount held = Σ payments − Σ refunds, stored and kept consistent (§ 4.4 rule 14) |
| `status` | enum from § 4 |
| `cancellationReason` | required when `status = Cancelled` |
| `responsibleAdminId` | Employee (Administrator) who opened it |
| `doctorId` | Employee (Veterinarian) assigned. **Optional at booking**, required for T1, reassignable by the Administrator (§ 4.4 rule 13) |
| `attachments[]` | photos, scans, test results |
| `version` | integer used for optimistic concurrency on every state-changing write |

**LineItem** (embedded in Appointment)

| Field | Notes |
|-------|-------|
| `type` | enum `service` · `medication` |
| `refId` | Service or Medication id |
| `nameSnapshot` | name at the time of adding |
| `quantity` | integer ≥ 1 |
| `unitPrice` | snapshot, minor units |
| `performerId` | Employee who performed it (optional) |
| `lineTotal` | `quantity × unitPrice` |

**Service** (price list) — `code` (unique), `name`, `category` (enum `examination` · `vaccination` · `ultrasound` · `surgery` · `other`), `durationMinutes`, `price`, `active`.

**Medication** — `sku` (unique), `name`, `dosageForm`, `purchasePrice`, `salePrice`, `active`.

**Prescription** — `appointmentId`, `medicationId`, `dosage`, `frequency`, `courseDurationDays`, `prescribedBy` (Employee).

**Payment** (money movement; covers payments and refunds) — `appointmentId`, `kind` (enum `payment` · `refund`), `amount` (> 0, minor units; a refund is stored as a positive amount with `kind = refund`), `paidAt`, `method` (enum `cash` · `card` · `transfer`, recorded manually by reception), `reason` (required for refunds), `recordedBy`. Entries are **immutable**.

**Employee** — `fullName`, `role` (enum `Administrator` · `Veterinarian`), `specialization` (enum `therapist` · `surgeon` · `dentist` · `other`, for veterinarians), `rate`, `active`.

**User** (authentication, supporting entity) — `email` (unique), `passwordHash`, `role` (`Administrator` · `Veterinarian` · `PetOwner`), `employeeId` (staff) or `ownerId` (pet owner), `active`.

**Attachment** (supporting entity) — `filename`, `mimeType`, `sizeBytes`, `storageKey`, `uploadedBy`, `uploadedAt`.

**AuditLog** (supporting entity, append-only) — `entityType`, `entityId`, `action`, `field`, `from`, `to`, `reason`, `actorId`, `actorRole`, `at`.

### 3.3 Relationships

```
Owner 1 ──── N Pet 1 ──── N Appointment 1 ──── N Payment (payment | refund)
                               │  ├── N Prescription ── 1 Medication
                               │  ├── N LineItem ─────── 1 Service | 1 Medication
                               │  ├── 1 doctor (Employee), 1 responsible admin (Employee)
                               │  └── N Attachment
Appointment / Payment / status changes ──► AuditLog
```

### 3.4 Derived views and derived values (no extra entities)

- **Weight history** of a pet = `weightKg` of its appointments ordered by date.
- **Current weight** (`Pet.weightKg`): changes only when
  1. an authorised user (Administrator or Veterinarian) updates it directly on the pet; or
  2. a veterinarian saves `weightKg` on an appointment that is the **latest non-cancelled appointment of that pet by `scheduledAt`**.

  Saving or correcting the weight of an **older** appointment changes only that appointment (and therefore the weight history) and **never** the pet's current weight.
- **Vaccinations** of a pet = line items of type `service` whose service `category` is `vaccination`, on non-cancelled appointments.
- **Balance due** of an appointment = `total − paidAmount`.

---

## 4. Appointment Lifecycle (State Machine)

### 4.1 Statuses

Main chain: `Appointment` → `CheckIn` → `InProgress` → `Ready` → `Paid` → `Closed`

Additional: `Cancelled`, `OnHold` (also called WaitingForResults).

| Status | Meaning |
|--------|---------|
| `Appointment` | Booked, the pet has not arrived yet |
| `CheckIn` | Pet admitted at reception |
| `InProgress` | Examination / treatment under way |
| `OnHold` | Paused while waiting for test results or the owner's decision |
| `Ready` | Treatment finished, ready for discharge, awaiting payment |
| `Paid` | Fully paid |
| `Closed` | Terminal — record is final |
| `Cancelled` | Terminal — cancelled before treatment started |

### 4.2 Diagram

```mermaid
stateDiagram-v2
    [*] --> Appointment
    Appointment --> CheckIn
    CheckIn --> InProgress
    InProgress --> Ready
    Ready --> Paid : balance = 0
    Paid --> Closed
    InProgress --> OnHold
    OnHold --> InProgress
    Appointment --> Cancelled : reason required
    CheckIn --> Cancelled : reason required
    Closed --> [*]
    Cancelled --> [*]
```

Administrator-only rollback edges (one step back along the main chain, each with a mandatory reason and an `AuditLog` entry) are listed in § 4.3 and not drawn above for readability.

### 4.3 Transition table (one row per edge — the only legal transitions)

| # | From | To | Allowed roles | Guards |
|---|------|----|---------------|--------|
| T1 | `Appointment` | `CheckIn` | Administrator | `doctorId` is set |
| T2 | `CheckIn` | `InProgress` | Veterinarian (assigned), Administrator | — |
| T3 | `InProgress` | `Ready` | **Veterinarian (assigned) only** — clinical sign-off | `diagnosis` is not empty |
| T4 | `Ready` | `Paid` | Administrator | **`total == paidAmount`** (balance is zero) |
| T5 | `Paid` | `Closed` | Administrator | — |
| T6 | `InProgress` | `OnHold` | Veterinarian (assigned), Administrator | — |
| T7 | `OnHold` | `InProgress` | Veterinarian (assigned), Administrator | — |
| T8 | `Appointment` | `Cancelled` | Administrator | `reason` is not empty; `paidAmount == 0` |
| T9 | `CheckIn` | `Cancelled` | Administrator | `reason` is not empty; `paidAmount == 0` |
| R1 | `CheckIn` | `Appointment` | Administrator | rollback: `reason` + AuditLog entry |
| R2 | `InProgress` | `CheckIn` | Administrator | rollback: `reason` + AuditLog entry |
| R3 | `Ready` | `InProgress` | Administrator | rollback: `reason` + AuditLog entry; **`paidAmount == 0`** (refund first, § 4.4 rule 14) |
| R4 | `Paid` | `Ready` | Administrator | rollback: `reason` + AuditLog entry; payments are kept, `total` stays frozen |

Notes:

- T3 is deliberately **not** available to the Administrator: the sign-off requires a non-empty `diagnosis`, and the Administrator cannot write one (§ 2). An unavailable doctor is replaced through reassignment (rule 13), after which the new assigned veterinarian performs T3.
- The `paidAmount == 0` guard on T8/T9 is defence in depth: by rule 14 money can only be held in `Ready`, `Paid` and `Closed`, so it can never be non-zero in `Appointment`/`CheckIn`.

### 4.4 Business rules

1. **Forward only** along the main chain; the only backward moves are R1–R4, and only for an Administrator.
2. Every rollback requires a non-empty `reason` and writes an `AuditLog` entry (actor, time, from, to, reason). **The status change and its audit record are committed atomically**: there is no observable state — including under concurrent requests, partial failures or process crashes — in which the status differs from what the audit trail records. If the audit record cannot be persisted, the transition is not applied. The same atomicity applies to every audited change listed in rule 9.
3. **`Paid` is forbidden while `total != paidAmount`.** A zero-total appointment with no payments may be paid.
4. `Closed` and `Cancelled` are **terminal**: no transitions out, no edits to the appointment or its line items, prescriptions, payments and refunds, no new attachments.
5. `Cancelled` is reachable only from `Appointment` and `CheckIn` (before `InProgress`) and requires a reason stored in `cancellationReason` and `paidAmount == 0`.
6. `OnHold` is entered only from `InProgress` and can only return to `InProgress`.
7. **Line items are editable only in** `Appointment`, `CheckIn`, `InProgress` and `OnHold`. From `Ready` onwards the total is frozen. A rollback to `InProgress` is possible only when no money is held (rule 14), so in every editable status `paidAmount == 0` and `total` can never drop below `paidAmount`.
8. **Payments and refunds** may be recorded only in `Ready`. A payment may not push `paidAmount` above `total`; a refund may not exceed `paidAmount`.
9. Any status change and any change of `total`, `doctorId` or `paidAmount` (payment or refund) writes an `AuditLog` entry (who, when, from → to), committed atomically with the change (rule 2).
10. State-changing writes on an appointment are applied atomically with a compare-and-set on the current `status`/`version`, so two concurrent requests cannot both succeed.
11. All transition logic lives in **one State Machine service** as an explicit table of edges with named guard functions. No transition `if`s elsewhere in the codebase (routes, UI, other services).
12. **Soft-delete rules:** deleting an Owner soft-deletes their pets; an Owner or Pet that has an appointment in a non-terminal status cannot be deleted; historical appointments are never removed and keep resolving their pet and owner.
13. **Clinical sign-off and doctor reassignment.** Only the assigned veterinarian may sign off treatment (T3). The Administrator may reassign `doctorId` while the appointment is in `Appointment`, `CheckIn`, `InProgress` or `OnHold`; the new doctor must be an active Veterinarian. A reassignment is audited (field `doctorId`, from → to) and takes effect immediately: the former doctor loses access to the appointment.
14. **Financial invariants** (hold after every operation and are asserted by tests):
    1. `paidAmount` equals Σ payments − Σ refunds of the appointment (net) and `0 ≤ paidAmount ≤ total`.
    2. `paidAmount > 0` is possible only in `Ready`, `Paid` and `Closed`.
    3. Payments and refunds are **immutable**; no endpoint edits or deletes them. Corrections are made only by refund entries.
    4. **Refund:** Administrator only, only in `Ready`, `amount ≤ paidAmount`, mandatory `reason`, audited. Refunds are recorded manually; there is no money transfer (§ 7).
    5. **R3 (`Ready → InProgress`) is rejected with `409` while `paidAmount > 0`.** The Administrator must first refund the full amount. Typical correction path after a payment mistake: `Paid` →(R4)→ `Ready` →(refunds bring `paidAmount` to 0)→ (R3) → `InProgress` → edit line items → `Ready` → pay again.
    6. R4 (`Paid → Ready`) keeps the payments and the frozen total; the balance stays zero, so no invariant can be broken by it.
    7. Together with rule 7 this closes the "financial dead end" in which a total lowered below `paidAmount` would make `Paid` unreachable.

---

## 5. Functional Requirements

### 5.1 Frontend — Next.js App Router, React, TypeScript, TanStack Query

| ID | Requirement |
|----|-------------|
| UI-1 | **Owners list and card:** searchable list; the card shows contacts, the owner's pets and a **timeline of appointments**. |
| UI-2 | **Pet card (medical record):** profile, photo, appointment history with diagnoses, **weight history**, **vaccinations**, attachments. |
| UI-3 | **Appointments table:** columns include date, pet, owner, doctor, status, total; **filters by date range, doctor, pet and status**. |
| UI-4 | **Appointment form:** pick services from the price list, medications, add prescriptions, edit quantities, see the **running total** and balance due; record payments and (Administrator) refunds; status actions are shown only when the transition is allowed for the current user; a blocked action shows the server's reason (e.g. outstanding balance, refund required). |
| UI-5 | **Search:** one search box finds owners and pets by **owner full name, phone, pet name and chip number**. |
| UI-6 | **Login / logout**; navigation and pages depend on role; a Pet Owner sees only a read-only portal. |
| UI-7 | Loading, empty and error states for every list and form; server validation errors are shown next to the field they belong to. |
| UI-8 | Server state (lists, details, mutations) is handled with **TanStack Query**; mutations invalidate the affected queries. |
| UI-9 | **UI components** come from the shadcn.io component set (§ 6.1): Button, Input, Select, Combobox, Date Picker, Dialog, Tabs, Card, Sonner (toasts) and Field/FieldLabel/FieldError are installed once in `src/components/ui/` and reused by every screen; no other component library is added. Forms follow the Field pattern: every control sits in a `Field` with a `FieldLabel` and a `FieldError`, and the same shared Zod schema validates on the client and on the server. A toast is never the only place where a blocking message appears (UI-4, UI-7). |

### 5.2 Backend — Next.js Route Handlers and Server Actions

The REST **Route Handlers are the public contract**. Server Actions may be used by the UI, but they must call the same service layer — business logic is never duplicated.

| ID | Requirement |
|----|-------------|
| BE-1 | **CRUD with Zod validation** for Owner, Pet, Appointment, Service, Medication, Prescription, Payment, Employee — limited to the operations that § 2 permits. In particular: Payment/refund is create + read only and immutable; Prescription has no delete; Appointment is never deleted (it is cancelled); "delete" of Owner/Pet is a soft-delete and of Employee/Service/Medication a deactivation (`active = false`). Invalid input → `400` with per-field errors. |
| BE-2 | **State Machine service** implementing § 4 (`transition(appointmentId, to, actor, reason?)`) with explicit guard checks and the response codes of § 5.4. |
| BE-3 | **Total calculation:** `total = Σ quantity × unitPrice` over line items (services + medications), computed on the server, never trusted from the client. |
| BE-4 | **Authentication** (JWT in an HttpOnly cookie, or an equivalent session mechanism — final choice recorded in `PLAN.md`) and **RBAC** per § 2. Passwords are hashed. A deactivated user **or a user whose linked employee is deactivated** is treated as unauthenticated. |
| BE-5 | **Audit log:** who changed a status, an amount or an assignment, when, from what to what, and why (rollbacks, cancellations, refunds). Append-only; no update or delete endpoint. Readable by Administrator only. Persistence is atomic with the audited change (§ 4.4 rule 2). |
| BE-6 | **Search** endpoint over owners and pets (full name, phone, pet name, chip number), excluding soft-deleted records. |
| BE-7 | **Attachments:** upload and download of pet photos and appointment files with type and size limits (oversized → `413`, disallowed type → `415`); files are stored on the local file system (path from an environment variable), metadata in MongoDB. |
| BE-8 | **Healthcheck** `GET /api/health` → `200 {"status":"ok"}` (already present in the skeleton; later extended with a database connectivity check; `503` when the database is down). |
| BE-9 | Consistent error model: RFC 9457 `application/problem+json` for all Route Handler errors, using the status codes of § 5.4. |
| BE-10 | Seed script (`npm run seed`) loading sample employees, users of each role, owners, pets, services, medications and appointments in several statuses. |

**Indicative REST surface**

```
POST   /api/auth/login | /api/auth/logout        GET /api/auth/me
GET    /api/owners            POST /api/owners
GET    /api/owners/:id        PATCH /api/owners/:id        DELETE /api/owners/:id   (soft)
GET    /api/pets              POST /api/pets
GET    /api/pets/:id          PATCH /api/pets/:id          DELETE /api/pets/:id     (soft)
GET    /api/pets/:id/history                              (appointments, weight, vaccinations)
GET    /api/appointments      POST /api/appointments       (filters: from, to, doctorId, petId, status)
GET    /api/appointments/:id  PATCH /api/appointments/:id  (booking fields incl. doctor reassignment; clinical fields)
POST   /api/appointments/:id/transitions                   body: { to, reason? }
POST   /api/appointments/:id/line-items                    PATCH|DELETE /api/appointments/:id/line-items/:itemId
POST   /api/appointments/:id/prescriptions
GET|POST /api/appointments/:id/payments                    (payments; GET returns payments and refunds)
POST   /api/appointments/:id/refunds                       body: { amount, method, reason }
POST   /api/appointments/:id/attachments
GET|POST|PATCH /api/services, /api/medications, /api/employees
GET    /api/search?q=
GET    /api/audit-log         (filters: entityType, entityId, actorId, from, to)
GET    /api/health
```

### 5.3 Database — MongoDB and Mongoose

| ID | Requirement |
|----|-------------|
| DB-1 | Mongoose schemas and models for every entity in § 3, with schema-level validation that mirrors the Zod rules. |
| DB-2 | **Indexes:** `Owner.phone`, `Owner.fullName`, `Pet.chipNumber` (unique among non-deleted pets, partial index), `Pet.name`, `Pet.ownerId`, `Appointment.scheduledAt`, `Appointment.status`, `Appointment.doctorId`, `Appointment.petId`, `Service.code` (unique), `Medication.sku` (unique), `User.email` (unique), `AuditLog.entityType + entityId + at`. Indexes must exist as soon as the application serves requests (created at start-up), not only after seeding. |
| DB-3 | **Soft-delete** of `Owner` and `Pet` via `deletedAt`; all default queries exclude deleted records; appointments keep working references. |
| DB-4 | A single cached Mongoose connection (no new connection per request in dev hot-reload or serverless). |
| DB-5 | Connection string and secrets come from environment variables (`.env*` is git-ignored). Business flows must not require multi-document transactions, so a standalone MongoDB instance is enough; the atomicity demanded by § 4.4 (rules 2, 9, 10, 14) is achieved with single-document atomic writes and idempotent, recoverable follow-up steps. |

### 5.4 HTTP Status Code Matrix (single source of truth)

All error responses are `application/problem+json` (BE-9). Every request is checked in the order below; **the first failing step decides the response**.

| Step | Check | Result |
|------|-------|--------|
| 1 | Authentication: valid session of an active user (and active linked employee) | `401` |
| 2 | **Role-level permission:** may this role perform this *kind* of action on this *type* of resource at all (§ 2; a `—` or missing letter)? Evaluated **before** the resource is loaded | `403` |
| 3 | Request validation: malformed path parameter / ObjectId, query or body that fails the Zod schema, client-supplied computed fields (`total`, `unitPrice`, `status`, `ownerId`, …) | `400` |
| 4 | **Existence and scope:** the resource does not exist, is soft-deleted (default queries), or lies outside the actor's scope (a Pet Owner's foreign pet/appointment, a Veterinarian's unassigned appointment) | `404` — identical body for "missing" and "out of scope" |
| 5 | **Action-specific permission** on a visible resource (e.g. rollback by a Veterinarian, T3 by an Administrator, Veterinarian editing a pet field other than weight, Administrator writing a clinical field) | `403` |
| 6 | **State-dependent input:** required `reason` missing or blank for an edge/refund that needs one | `400` |
| 7 | **State and business rules:** see below | `409` |

Step 7 / `409` covers: no edge from the current status to the requested one; a failed guard (unpaid balance, empty diagnosis, no doctor, `paidAmount > 0` on R3, …); an edit that the current status forbids (line items in `Ready`, anything in a terminal status); a payment outside `Ready` or above `total`; a refund above `paidAmount`; a duplicate unique value (chip number, code, SKU, e-mail); a delete blocked by a non-terminal appointment; a lost concurrent update (compare-and-set failed).

**Transition endpoint** (`POST /api/appointments/:id/transitions`) refines steps 5–7 into this precedence: (a) no edge `from → to` → `409`; (b) the edge exists but the actor's role is not allowed on it → `403`; (c) the edge requires a `reason` and it is missing/blank → `400`; (d) a data guard fails → `409`; (e) the compare-and-set fails → `409`. A Veterinarian who is not assigned never reaches step (a): they get `404` at step 4.

| Code | Meaning | Typical examples |
|------|---------|------------------|
| `400` | Invalid request | schema/field errors; malformed id; blank `reason` on cancel, rollback or refund; search `q` too short |
| `401` | Not authenticated | no cookie, expired or tampered token, deactivated user or employee |
| `403` | Authenticated, but this role may not do this | Pet Owner on any staff endpoint; Veterinarian creating an owner; **assigned** Veterinarian attempting a rollback; Administrator attempting T3 or writing a diagnosis; Veterinarian posting a payment; non-Administrator reading the audit log |
| `404` | Missing **or** out of scope (never `403` for scope) | Pet Owner reading another owner's pet; **unassigned** Veterinarian reading an appointment; soft-deleted owner; attachment of a foreign appointment |
| `405` | Method not supported | any write method on `/api/audit-log` |
| `409` | Conflicts with current state or data | see step 7 above |
| `413` | Upload larger than the limit | attachment > 5 MB |
| `415` | Upload type not allowed | executable, SVG, anything outside the MIME allow-list |
| `500` | Unexpected server error | no internal details leaked |
| `503` | Dependency down | `GET /api/health` when MongoDB is unreachable |

`422` is **not** used (all validation failures are `400`). A Pet Owner calling a staff-only endpoint always gets `403` (step 2), even for ids that do not exist, so the response never reveals whether a resource exists.

---

## 6. Technology Constraints & Acceptance Criteria

### 6.1 Technology constraints

- **Framework:** Next.js (App Router) with TypeScript in `strict` mode; React.
- **TypeScript version is pinned to `~6.0.x` (`>=6.0 <6.1`).** `typescript-eslint` and `eslint-config-next` declare the peer range `typescript <6.1.0`; the 7.x line must not be installed until those tools support it. Upgrading requires re-verifying lint, type-check and build.
- **Data:** MongoDB through Mongoose.
- **Client state:** TanStack Query (`@tanstack/react-query`).
- **Validation:** Zod, with shared schemas used on both client and server boundaries.
- **UI components:** the component source is **https://www.shadcn.io/ui** (registry namespace `@shadcnio`). Technical basis, as published on the site:
  - **Base UI (`@base-ui/react`)** is the base library (the site's default; its Radix-based variants are not used), styled with **Tailwind CSS** and the shadcn token set as CSS variables (`background`, `foreground`, `primary`, `secondary`, `muted`, `accent`, `destructive`, `border`, …). Icons come from **`lucide-react`**.
  - Components are **copied into the repository** under `src/components/ui/` and committed (owned code). There are two equivalent ways to install one: the CLI (`npx shadcn@latest add @shadcnio/<component>`; the `@shadcnio` entry in `components.json` reads the account token from **`SHADCNIO_TOKEN` in `.env.local`**) or a **manual copy** of the files and packages listed on the component's **Manual** tab.
  - Required primitives: **Button, Input, Select, Combobox, Date Picker, Dialog, Tabs, Card, Sonner (toasts) and Field** (with `FieldLabel`, `FieldDescription`, `FieldError`). Only free (non-Pro) components are used; no other component library is added.
  - **Form validation pattern:** every control is wrapped in a `Field` with a `FieldLabel` and a `FieldError`. The `invalid` prop of `Field` is driven by the shared Zod schema (`safeParse` on the client) and by the per-field errors of the server's `problem+json` response (§ 5.4); an invalid control gets `aria-invalid`. No form library is mandated.
  - `SHADCNIO_TOKEN` is a **developer secret needed only to run the CLI**. It is never committed, never read by application code, and not needed to build, run or test the application (the component code is already in the repository).
  - Accessible names and roles must survive the wrapping (labels via `FieldLabel`) so that Playwright's semantic locators work. Sonner toasts are for transient confirmations only; a blocking message is always shown inline.
- **E2E tests:** Playwright.
  - Tests run against the **real application and a real MongoDB** (a dedicated test database, seeded before the run). **No API mocking** (`page.route` / request interception is not used to fake backend responses).
  - **Only semantic locators:** `getByRole`, `getByLabel`, `getByText`, `getByPlaceholder`, `getByAltText`, `getByTitle`. **No CSS-class, XPath, tag-structure or test-id selectors.** UI therefore needs proper roles, labels and accessible names.
  - E2E infrastructure exists **before** the UI feature increments, and every UI increment ships with its own E2E specification, so each UI slice is verified by a test when it is delivered.
- **Unit tests:** the State Machine service and the total calculation are unit-tested (test runner chosen by the planner and recorded in `PLAN.md`).
- Money in integer minor units; dates stored in UTC.

### 6.2 Acceptance criteria

**State machine**

- [ ] Every edge T1–T9 and R1–R4 has a passing test for the success case and for each guard failure.
- [ ] Every non-listed transition (for example `Appointment → Paid`, `Closed → anything`, `Cancelled → anything`, `OnHold → Ready`, `InProgress → Cancelled`) is rejected with `409`.
- [ ] `Ready → Paid` is rejected while `total != paidAmount` and accepted when equal.
- [ ] T3 performed by an Administrator is rejected with `403`; T3 by the assigned Veterinarian with an empty diagnosis is rejected with `409`; after the Administrator reassigns the doctor, the new assigned Veterinarian can perform T3.
- [ ] A rollback by the **assigned** Veterinarian is rejected with `403`; a rollback by an unassigned Veterinarian with `404`; a rollback without a reason with `400`; a successful rollback creates exactly one `AuditLog` entry.
- [ ] R3 is rejected with `409` while `paidAmount > 0` and accepted after a full refund; T8/T9 reject a non-zero `paidAmount` (unit level).
- [ ] Two simultaneous transitions on the same appointment produce one success and one `409`.
- [ ] **Audit atomicity:** with a fault injected into the audit-persistence step, and with a concurrent write interleaved between the steps of a transition, no committed status change exists without its audit record.
- [ ] A search of the codebase shows transition rules defined only in the State Machine service.

**Backend**

- [ ] All entities have the operations of BE-1 with Zod validation and the response codes of § 5.4, in `problem+json` format.
- [ ] Every row of the § 5.4 matrix is covered by at least one integration test, including: Pet Owner on a foreign pet → `404`; Pet Owner on a staff endpoint → `403`; unassigned Veterinarian on an appointment → `404`; assigned Veterinarian attempting a rollback → `403`.
- [ ] `total` is recalculated on the server after every line-item change and equals the sum of `quantity × unitPrice`.
- [ ] Changing the price list does not change totals of existing appointments.
- [ ] Payments are rejected outside `Ready` and when they would exceed `total`; refunds are rejected outside `Ready`, above `paidAmount`, without a reason, and for non-Administrators.
- [ ] **Financial invariants (§ 4.4 rule 14) hold after every operation**, verified by an operation-sequence test that mixes payments, refunds, rollbacks, line-item edits and transitions: `0 ≤ paidAmount ≤ total`; `paidAmount > 0` only in `Ready`/`Paid`/`Closed`; `paidAmount` equals Σ payments − Σ refunds; `Paid` is always reachable from `Ready` after any sequence.
- [ ] A line-item edit is rejected in every status in which money may be held.
- [ ] Each role can access only what § 2 allows; a Pet Owner cannot read another owner's data (checked by direct API calls, not only via the UI).
- [ ] The audit log records every status change, every change of `total`, every doctor reassignment and every payment/refund, and has no write endpoints.
- [ ] Reassigning the doctor is audited and immediately removes the former doctor's access (`404`).
- [ ] Saving the weight of an older appointment does not change the pet's current weight; saving the weight of the latest non-cancelled appointment does.
- [ ] A deactivated employee can no longer log in or use an existing session.

**Database**

- [ ] All indexes from DB-2 exist after start-up (and after seeding).
- [ ] Soft-deleted owners and pets disappear from lists and search but historical appointments still show their names.
- [ ] A duplicate chip number among active pets is rejected; the number can be reused after the first pet is soft-deleted.

**Frontend**

- [ ] The owner card shows pets and an appointment timeline; the pet card shows history, weight history, vaccinations and photo.
- [ ] The appointments table filters correctly by date, doctor, pet and status.
- [ ] In the appointment form, adding or removing a service or medication updates the total immediately and matches the server value after saving.
- [ ] Search finds records by owner full name, phone, pet name and chip number.
- [ ] Status actions that are not allowed for the current user and status are not offered; a blocked action shows the server's reason.
- [ ] All screens are composed from the primitives in `src/components/ui/` (shadcn.io, § 6.1); every form control has a visible `FieldLabel`, server and Zod validation errors appear in the matching `FieldError`, and no blocking message is shown only as a toast.

**End-to-end (Playwright)**

- [ ] **Happy path:** an administrator creates an owner and a pet, books an appointment, checks the pet in; the veterinarian starts the appointment, adds services and a prescription, and marks it ready; the administrator records full payment, marks it paid and closes it.
- [ ] **Guard path:** attempting to mark an appointment `Paid` with an outstanding balance is blocked and the message is visible.
- [ ] **Cancel path:** an appointment is cancelled with a reason before treatment; the reason is visible afterwards.
- [ ] **Rollback path:** an administrator rolls an appointment back with a reason; a veterinarian cannot. A rollback from `Ready` with recorded payments is blocked with a visible message until the administrator records a refund, after which it succeeds.
- [ ] **RBAC path:** a Pet Owner sees only their own pets and appointments.
- [ ] All Playwright tests use semantic locators and no mocked API calls.
- [ ] Every UI feature increment is accompanied by its own passing E2E specification.

**Project-level**

- [ ] `npm run build` succeeds; the application starts on a clean checkout with a documented list of environment variables in the README, and `GET /api/health` responds.
- [ ] The seed script produces a demo dataset that supports the happy path end to end.
- [ ] The full automated test suite is green.
- [ ] `package.json` keeps TypeScript at `~6.0.x` and `npm run lint` passes with the installed lint toolchain.
- [ ] The application builds, lints and passes its tests without `SHADCNIO_TOKEN`; the token appears in the repository only as a name (`.env.example`, README) and as a reference in `components.json`, never as a value.

---

## 7. Out of Scope

- Online payment through a payment gateway / acquiring. Payments **and refunds** are only recorded manually by reception; no money is actually moved by the system.
- SMS and email notifications and reminders.
- Automatic stock management and automatic ordering from suppliers (medications are a price list only, with no stock levels).
- Multi-clinic / multi-tenant support, multiple currencies, tax and fiscal receipts, invoice documents.
- Calendar conflict detection and advanced scheduling (doctor shift planning, calendar view).
- Cloud file storage (local file system is used for attachments), OAuth / SSO, password reset by email.
- Mobile apps and internationalisation (single UI language).
- shadcn.io Pro blocks, templates and the shadcn.io MCP server (only the free components of § 6.1 are used).

---

## 8. Notes, Assumptions and Deviations from the Concept Document

- **Database:** the concept document says "relational schema"; this project deliberately uses **MongoDB (Mongoose)** as stated in the requirements. Index and soft-delete requirements are kept.
- **Initial status name:** the first status is called `Appointment` (booking), as in the concept document.
- **Return from `OnHold`** to `InProgress` is added (the document only describes entering the pause).
- **`Cancelled` is treated as terminal**, in addition to `Closed`.
- **Rollbacks** are limited to one step back along the main chain and are not possible from `Closed` or `Cancelled`.
- **Added to keep the model consistent:** `User`, `Attachment`, `AuditLog`, `Service.category`, `Appointment.weightKg`, `Payment.method`, `Payment.kind`/`reason`, `LineItem.nameSnapshot`/price snapshots.
- **Revision 2 decisions** (resolving the audit findings):
  - Clinical sign-off T3 is the assigned veterinarian's alone; the Administrator reassigns the doctor if needed (rule 13).
  - Money is protected by invariants and an explicit refund mechanism (rule 14) instead of allowing totals to drift below the amount paid; R3 and T8/T9 require `paidAmount == 0`.
  - A single HTTP status code matrix with the 404-for-out-of-scope convention (§ 5.4).
  - `doctorId` is optional at booking (required for T1).
  - "Current weight" semantics are defined in § 3.4.
  - BE-1 "CRUD" is read together with the § 2 matrix (no delete of payments, prescriptions or appointments).
  - Attachments are stored in their own collection linked by parent, instead of an embedded `attachments[]` array — an implementation choice that satisfies § 3.2.
- **Revision 3 decision (UI components):** the UI is built from the shadcn.io component set (§ 6.1). This adds **Tailwind CSS**, `@base-ui/react` and `lucide-react` to the stack (the skeleton had no CSS framework). The site's landing page states that the components are open source and may be used in personal and commercial projects, but it does not name the licence, the exact registry URL, or how the CLI token is issued; these points are recorded for the implementer (provenance table in the repository, README) instead of being assumed.
- **Narrowing of the concept document (accepted simplifications):** the Administrator's "issues invoices" is reduced to the appointment's `total`, `paidAmount` and balance due (no separate invoice document); "maintains the schedule" is reduced to the appointments table with date filters (no calendar view).

### Repository baseline (at the time of writing)

The project skeleton already exists, with **no business logic**:

- Next.js 16 (App Router, TypeScript strict) with `src/app/layout.tsx`, `src/app/page.tsx`.
- Dependencies installed: `mongoose`, `zod`, `@tanstack/react-query`, `@playwright/test`; **TypeScript is pinned to `~6.0.3`** (see § 6.1).
- Healthcheck: `src/app/api/health/route.ts`.
- Playwright: `playwright.config.ts` and a smoke spec `e2e/health.spec.ts` (runs the dev server automatically).
- `.gitignore` excludes `node_modules`, `.next`, `.env*`.
- Not yet present: unit-test runner, ESLint, Tailwind CSS and the shadcn.io components (`components.json`, `src/components/ui/`), README (with the list of environment variables), Docker / MongoDB setup, any models, services, auth or UI. Note that `.env*` is git-ignored, so a committed `.env.example` needs an explicit `!.env.example` exception.
