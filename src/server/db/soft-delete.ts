/**
 * Soft delete keeps `deletedAt` (when) and a mirrored boolean `isDeleted` (what the partial unique
 * indexes filter on). The mirror is only ever written through `softDeletePatch`.
 */

/** Update document that soft-deletes: `Model.updateOne(filter, softDeletePatch(new Date()))`. */
export function softDeletePatch(now: Date): { $set: { deletedAt: Date; isDeleted: true } } {
  return { $set: { deletedAt: now, isDeleted: true } };
}

/** Query filter that excludes soft-deleted documents; spread it into every default query. */
export const notDeleted = { isDeleted: { $ne: true } } as const;
