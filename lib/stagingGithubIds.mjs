const numeric = value => /^[1-9][0-9]{0,19}$/.test(value) && Number.isSafeInteger(Number(value));
export const MAX_STAGING_REVIEWERS = 20;

// Owner remains the only app administrator. The optional reviewer list
// controls the outer staging gate and uses GitHub's stable numeric subjects.
// Empty means revoke all reviewers; malformed configuration fails closed.
/**
 * @param {unknown} owner
 * @param {unknown} [reviewers]
 */
export function stagingGithubSubjects(owner, reviewers = "") {
  if (typeof owner !== "string" || !owner.startsWith("github:") || !numeric(owner.slice(7))
    || typeof reviewers !== "string" || reviewers.length > 500) return null;
  const ownerSubject = owner.slice(7);
  const values = reviewers.trim() ? reviewers.split(",").map(value => value.trim()) : [];
  if (values.length > MAX_STAGING_REVIEWERS || values.some(value => !numeric(value))) return null;
  return [...new Set([ownerSubject, ...values])];
}
