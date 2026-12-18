import { loadActor, type Actor } from "@/server/auth/actor";
import { burnPasswordCheck, verifyPassword } from "@/server/auth/password";
import { clearedSessionCookie, sessionCookie, signSession } from "@/server/auth/session";
import { connectDb } from "@/server/db/connect";
import { UnauthorizedError } from "@/server/http/errors";
import { Employee } from "@/server/models/employee";
import { User } from "@/server/models/user";
import type { LoginInput } from "@/shared/schemas/auth";
import type { Role } from "@/shared/roles";

/** One message for an unknown e-mail, a wrong password and a deactivated account: no enumeration. */
const INVALID_CREDENTIALS = "Invalid e-mail or password";

/** The signed-in user as the client may see it: an allow-list, never the stored document. */
export interface SessionUserView {
  id: string;
  email: string;
  role: Role;
  fullName?: string;
  employeeId?: string;
  ownerId?: string;
}

export interface LoginResult {
  user: SessionUserView;
  /** `Set-Cookie` header value that starts the session. */
  setCookie: string;
}

export async function login(input: LoginInput): Promise<LoginResult> {
  await connectDb();

  const user = await User.findOne({ email: input.email }).select("+passwordHash").lean();
  if (!user) {
    await burnPasswordCheck(input.password);
    throw new UnauthorizedError(INVALID_CREDENTIALS);
  }

  const passwordMatches = await verifyPassword(input.password, user.passwordHash);
  const actor = passwordMatches && user.active ? await loadActor(String(user._id)) : null;
  if (!actor) throw new UnauthorizedError(INVALID_CREDENTIALS);

  const token = await signSession({ userId: actor.userId, role: actor.role });
  return { user: await toSessionUser(actor), setCookie: sessionCookie(token) };
}

/** Sessions are stateless JWTs: logging out means telling the browser to drop the cookie. */
export function logout(): { setCookie: string } {
  return { setCookie: clearedSessionCookie() };
}

export async function me(actor: Actor): Promise<SessionUserView> {
  return toSessionUser(actor);
}

async function toSessionUser(actor: Actor): Promise<SessionUserView> {
  await connectDb();
  const user = await User.findById(actor.userId, { email: 1 }).lean();
  if (!user) throw new UnauthorizedError();

  const view: SessionUserView = { id: actor.userId, email: user.email, role: actor.role };
  if (actor.employeeId) {
    view.employeeId = actor.employeeId;
    const employee = await Employee.findById(actor.employeeId, { fullName: 1 }).lean();
    if (employee) view.fullName = employee.fullName;
  }
  if (actor.ownerId) view.ownerId = actor.ownerId;
  return view;
}
