import { connectDb } from "@/server/db/connect";
import { UnauthorizedError } from "@/server/http/errors";
import { Employee } from "@/server/models/employee";
import { User } from "@/server/models/user";
import { isStaffRole, type Role } from "@/shared/roles";
import { readSessionToken, verifySession } from "./session";

/**
 * Who is calling. Every scope filter and permission check is derived from this object, never from
 * client input (TASK § 5.4): `employeeId` for staff, `ownerId` for a Pet Owner.
 */
export interface Actor {
  userId: string;
  role: Role;
  employeeId?: string;
  ownerId?: string;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** Loads the actor of a user id, or `null` when the user, or the linked employee of staff, is inactive or gone. */
export async function loadActor(userId: string): Promise<Actor | null> {
  if (!OBJECT_ID.test(userId)) return null;
  await connectDb();

  const user = await User.findOne({ _id: userId, active: true }).lean();
  if (!user) return null;

  const role = user.role as Role;
  if (isStaffRole(role)) {
    if (!user.employeeId) return null;
    const employee = await Employee.findOne({ _id: user.employeeId, active: true }, { _id: 1 }).lean();
    if (!employee) return null;
    return { userId: String(user._id), role, employeeId: String(user.employeeId) };
  }

  if (!user.ownerId) return null;
  return { userId: String(user._id), role, ownerId: String(user.ownerId) };
}

/**
 * TASK § 5.4 step 1. Verifies the session cookie, then re-reads the `User` (and, for staff, the
 * linked `Employee`) on every request, so deactivating either one ends existing sessions at once.
 * Every failure is the same `401`: no cookie, bad signature, expired, unknown or inactive user.
 */
export async function requireActor(req: Request): Promise<Actor> {
  const token = readSessionToken(req);
  if (!token) throw new UnauthorizedError();

  const claims = await verifySession(token);
  if (!claims) throw new UnauthorizedError();

  const actor = await loadActor(claims.userId);
  if (!actor) throw new UnauthorizedError();
  return actor;
}
