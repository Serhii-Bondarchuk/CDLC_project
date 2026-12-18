import bcrypt from "bcryptjs";

/** bcrypt work factor; tests pass a lower one through `hashPassword(plain, cost)`. */
export const BCRYPT_COST = 10;

export function hashPassword(plain: string, cost: number = BCRYPT_COST): Promise<string> {
  return bcrypt.hash(plain, cost);
}

/** `true` only for a matching password; a malformed or empty hash is a mismatch, not an error. */
export async function verifyPassword(plain: string, hash: string | undefined | null): Promise<boolean> {
  if (!hash) return false;
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Spends the same time as a real check when the account does not exist, so response time does not
 * reveal whether an e-mail is registered (no user enumeration).
 */
export async function burnPasswordCheck(plain: string): Promise<void> {
  dummyHash ??= hashPassword("not-a-real-password");
  await verifyPassword(plain, await dummyHash);
}
