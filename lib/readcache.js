// A short-lived memory for QuickBooks READS, so the same question is not asked of Intuit again and again.
//
// Why: Intuit's free tier allows 500,000 reads a month for the whole app, shared by every dashboard, and
// blocks (does not bill) reads above that. Opening the Overview alone is about 40 reads. Remembering an
// answer for a few minutes cuts the reads by roughly 90% without the numbers ever being noticeably old.
//
// Rules (all pure and tested):
//   - a date range that ends today or later (a period still in progress) is remembered for 5 minutes;
//   - a range that ended before yesterday (a past period) for 30 minutes;
//   - lists (customers, accounts) for 5 minutes; company info for an hour;
//   - anything unrecognised is never remembered;
//   - a failed request, or an answer that is itself an error, is never remembered;
//   - if the storage is unavailable the cache steps aside and the question goes straight to QuickBooks;
//   - the key includes the QuickBooks company, so two companies can never see each other's answers;
//   - READ_CACHE=off turns it off completely.

export const LIVE_TTL_SECONDS = 300;      // 5 minutes: a period that is still in progress
export const SETTLED_TTL_SECONDS = 1800;  // 30 minutes: a period that is over
export const LIST_TTL_SECONDS = 300;      // 5 minutes: customers, accounts
export const INFO_TTL_SECONDS = 3600;     // 1 hour: company info

const isoDay = (d) => d.toISOString().slice(0, 10);

/** How many seconds an answer to this QuickBooks request may be remembered (0 = never). */
export function cacheTtlSeconds(path, now = new Date()) {
  const p = String(path || '');
  if (/\/companyinfo\//.test(p)) return INFO_TTL_SECONDS;
  if (/\/query\?/.test(p)) return LIST_TTL_SECONDS;
  if (/\/reports\//.test(p)) {
    const q = new URLSearchParams(p.split('?')[1] || '');
    const end = q.get('end_date') || q.get('date') || q.get('report_date');
    if (!end || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return LIVE_TTL_SECONDS;      // no range given: "as of today"
    const yesterday = new Date(now.getTime() - 86400000);
    return end >= isoDay(yesterday) ? LIVE_TTL_SECONDS : SETTLED_TTL_SECONDS;
  }
  return 0;
}

/** A short, stable key for one company and one request. Never contains the company or the request in the clear. */
export async function cacheKeyFor(realmId, path) {
  const data = new TextEncoder().encode(`${realmId}|${path}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `rc:${hex.slice(0, 40)}`;
}

const looksLikeError = (value) => !value || typeof value !== 'object' || value.Fault || value.fault;

/**
 * Returns the remembered answer if there is one, otherwise asks `fetcher`, remembers the answer when that is
 * allowed, and returns it. `store` is { get(key), set(key, value, ttlSeconds) }.
 */
export async function cachedGet(realmId, path, fetcher, { store, now = new Date(), enabled = true } = {}) {
  const ttl = enabled && store ? cacheTtlSeconds(path, now) : 0;
  if (!ttl) return fetcher();
  let key;
  try {
    key = await cacheKeyFor(realmId, path);
    const hit = await store.get(key);
    if (hit !== null && hit !== undefined) return hit;
  } catch (e) {
    return fetcher();   // storage trouble: just ask QuickBooks
  }
  const value = await fetcher();   // a failure here propagates and nothing is remembered
  if (!looksLikeError(value)) {
    try { await store.set(key, value, ttl); } catch (e) { /* not fatal: the answer is still returned */ }
  }
  return value;
}
