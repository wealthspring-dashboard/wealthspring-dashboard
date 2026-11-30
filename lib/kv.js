// Thin wrapper around Upstash Redis (Vercel's current recommended storage
// integration, replacing the discontinued "Vercel KV" product) for storing
// QuickBooks tokens.
//
// This is a single-tenant tool (one shared team password, one connected
// QuickBooks company), so we store tokens under one fixed key rather than
// per-user -- there's only ever one QuickBooks connection for the whole team.
//
// Redis.fromEnv() auto-detects credentials from either KV_REST_API_URL /
// KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN,
// so this works regardless of which env var names Vercel's Upstash
// Marketplace integration sets.

import { Redis } from '@upstash/redis';

const kv = Redis.fromEnv();

const QBO_TOKENS_KEY = 'wfs:qbo:tokens';

export async function getQboTokens() {
  const data = await kv.get(QBO_TOKENS_KEY);
  return data || null;
}

export async function setQboTokens(tokens) {
  await kv.set(QBO_TOKENS_KEY, tokens);
}

export async function clearQboTokens() {
  await kv.del(QBO_TOKENS_KEY);
}

// Separate key namespace -- QuickBooks Time is a completely different
// product/API from QuickBooks Online Accounting, with its own credentials
// and its own token lifecycle, so its tokens are stored independently and
// never touch the QBO connection above.
const QBTIME_TOKENS_KEY = 'wfs:qbtime:tokens';

export async function getQbTimeTokens() {
  const data = await kv.get(QBTIME_TOKENS_KEY);
  return data || null;
}

export async function setQbTimeTokens(tokens) {
  await kv.set(QBTIME_TOKENS_KEY, tokens);
}

export async function clearQbTimeTokens() {
  await kv.del(QBTIME_TOKENS_KEY);
}

// ---------------------------------------------------------------------------
// Wrong-password limiting for the dashboard sign-in. One counter per visitor
// address under the same "wfs:" label as everything else here. The address is
// stored only as a short one-way hash, never as itself. After
// LOGIN_MAX_FAILURES wrong passwords the address is locked out for
// LOGIN_LOCK_SECONDS, counted from the first wrong one; a correct sign-in
// clears the counter. The expiry is set in the same step that creates the
// counter, so a counter can never be left behind without one.
// ---------------------------------------------------------------------------
export const LOGIN_MAX_FAILURES = 8;
export const LOGIN_LOCK_SECONDS = 15 * 60;

async function loginFailKey(visitor) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`wfs|${String(visitor)}`));
  const hash = Array.from(new Uint8Array(digest)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `wfs:loginfail:${hash}`;
}

/** True once this visitor has used up their wrong guesses (and until the lock runs out). */
export async function loginAttemptsExhausted(visitor) {
  const n = Number(await kv.get(await loginFailKey(visitor)));
  return Number.isFinite(n) && n >= LOGIN_MAX_FAILURES;
}

/** Counts one more wrong password for this visitor; returns how many there are now. */
export async function recordLoginFailure(visitor) {
  const key = await loginFailKey(visitor);
  const created = await kv.set(key, 1, { ex: LOGIN_LOCK_SECONDS, nx: true });
  if (created) return 1;
  return Number(await kv.incr(key));
}

/** A correct sign-in wipes this visitor's wrong guesses. */
export async function clearLoginFailures(visitor) {
  await kv.del(await loginFailKey(visitor));
}

// ---------------------------------------------------------------------------
// The short-lived memory for QuickBooks reads (see lib/readcache.js). Same "wfs:" label as everything else;
// every entry expires on its own, so nothing here is ever permanent.
// ---------------------------------------------------------------------------
export const readCacheStore = {
  async get(key) {
    const data = await kv.get(`wfs:${key}`);
    return data === undefined ? null : data;
  },
  async set(key, value, ttlSeconds) {
    await kv.set(`wfs:${key}`, value, { ex: ttlSeconds });
  },
};
