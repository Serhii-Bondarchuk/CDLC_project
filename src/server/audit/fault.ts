/**
 * Test-only fault seam for the audit steps (TASK § 6.2 "audit atomicity"). Tests install a hook that
 * throws at a named stage to simulate a crash between the atomic write and its projection.
 * Everything here is inert unless `NODE_ENV === 'test'`: `setAuditFault` refuses to install a hook
 * anywhere else and `auditFault` never calls one.
 */

/**
 * - `afterCommit`: after the audited write succeeded, before the caller can flush (crash between the steps).
 * - `project`: inside `projectEntry`, before the `AuditLog` row is written.
 */
export type AuditFaultStage = "afterCommit" | "project";

export interface AuditFaultContext {
  entryId?: string;
}

export type AuditFaultHook = (stage: AuditFaultStage, context: AuditFaultContext) => void | Promise<void>;

let hook: AuditFaultHook | null = null;

function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === "test";
}

/** Installs (or, with `null`, removes) the fault hook. Throws outside tests. */
export function setAuditFault(next: AuditFaultHook | null): void {
  if (next !== null && !isTestEnvironment()) {
    throw new Error("The audit fault seam can only be enabled when NODE_ENV is 'test'");
  }
  hook = next;
}

/** Called by the audit code at each stage; a no-op in production and whenever no hook is installed. */
export async function auditFault(stage: AuditFaultStage, context: AuditFaultContext = {}): Promise<void> {
  if (!hook || !isTestEnvironment()) return;
  await hook(stage, context);
}
