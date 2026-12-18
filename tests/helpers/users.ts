import mongoose from "mongoose";
import { hashPassword } from "@/server/auth/password";
import { SESSION_COOKIE, signSession, type SignOptions } from "@/server/auth/session";
import { Employee } from "@/server/models/employee";
import { User } from "@/server/models/user";
import { ROLES, isStaffRole, type Role } from "@/shared/roles";

/** Low bcrypt cost: factories create many users and the work factor adds nothing to what is tested. */
const TEST_BCRYPT_COST = 4;
export const DEFAULT_TEST_PASSWORD = "Correct-Horse-1";

export interface TestUser {
  id: string;
  email: string;
  password: string;
  role: Role;
  /** Staff only. */
  employeeId?: string;
  /** Pet Owner only. */
  ownerId?: string;
}

export interface CreateUserOptions {
  email?: string;
  password?: string;
  /** `User.active`, default true. */
  active?: boolean;
  /** `Employee.active` of the linked employee (staff only), default true. */
  employeeActive?: boolean;
  fullName?: string;
  /** Pet Owner only: link the login to an existing `Owner`. Default: a random id with no `Owner` behind it. */
  ownerId?: string;
}

let counter = 0;

/** Creates a `User` (and, for staff, its `Employee`) in the connected test database. */
export async function createUser(role: Role, options: CreateUserOptions = {}): Promise<TestUser> {
  counter += 1;
  const unique = `${Date.now().toString(36)}-${counter}`;
  const email = options.email ?? `${role.toLowerCase()}-${unique}@clinic.test`;
  const password = options.password ?? DEFAULT_TEST_PASSWORD;
  const passwordHash = await hashPassword(password, TEST_BCRYPT_COST);

  let employeeId: string | undefined;
  let ownerId: string | undefined;
  if (isStaffRole(role)) {
    const employee = await Employee.create({
      fullName: options.fullName ?? `${role} ${unique}`,
      role,
      ...(role === ROLES.VETERINARIAN ? { specialization: "therapist" } : {}),
      active: options.employeeActive ?? true,
    });
    employeeId = String(employee._id);
  } else {
    ownerId = options.ownerId ?? String(new mongoose.Types.ObjectId());
  }

  const user = await User.create({
    email,
    passwordHash,
    role,
    active: options.active ?? true,
    ...(employeeId ? { employeeId } : {}),
    ...(ownerId ? { ownerId } : {}),
  });

  return { id: String(user._id), email, password, role, employeeId, ownerId };
}

/** `Cookie` header value of a valid session for the user, signed with the test `AUTH_SECRET`. */
export async function loginCookie(user: Pick<TestUser, "id" | "role">, options?: SignOptions): Promise<string> {
  const token = await signSession({ userId: user.id, role: user.role }, options);
  return `${SESSION_COOKIE}=${token}`;
}
