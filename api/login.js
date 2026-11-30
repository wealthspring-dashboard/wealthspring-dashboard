import { createSessionToken, buildSessionCookie } from '../lib/session.js';
import { loginAttemptsExhausted, recordLoginFailure, clearLoginFailures, LOGIN_LOCK_SECONDS } from '../lib/kv.js';

export const config = { runtime: 'edge' };

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Compares two strings in the same time whatever they contain, including how long they are. */
function constantTimeEqual(a, b) {
  const x = String(a), y = String(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

/** Who is knocking: the address the host saw, never anything the visitor can type into the request. */
function visitorOf(request) {
  const real = request.headers.get('x-real-ip');
  const forwarded = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  return (real || forwarded || 'unknown').trim();
}

export default async function handler(request) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const sessionSecret = process.env.SESSION_SECRET;
  const dashboardPassword = process.env.DASHBOARD_PASSWORD;

  if (!sessionSecret || !dashboardPassword) {
    return json({ error: 'Server is not configured. Missing SESSION_SECRET or DASHBOARD_PASSWORD.' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: 'Invalid request body' }, 400);
  }

  // Wrong-guess limiting. If storage is unavailable the limiter simply steps aside:
  // a real person must never be locked out of their own dashboard because of a storage problem.
  const visitor = visitorOf(request);
  try {
    if (await loginAttemptsExhausted(visitor)) {
      // Refused even for the CORRECT password, so nobody can tell when a guess was right.
      return json(
        { error: `Too many wrong passwords from this connection. Please wait ${Math.round(LOGIN_LOCK_SECONDS / 60)} minutes, then try again.` },
        429,
        { 'Retry-After': String(LOGIN_LOCK_SECONDS) }
      );
    }
  } catch (e) { /* limiter unavailable: carry on without it */ }

  const { password } = body || {};
  const match = typeof password === 'string' && constantTimeEqual(password, dashboardPassword);

  if (!match) {
    await sleep(Number(process.env.LOGIN_FAIL_DELAY_MS ?? 800)); // slows down guessing
    try { await recordLoginFailure(visitor); } catch (e) { /* limiter unavailable */ }
    return json({ error: 'Incorrect password' }, 401);
  }

  try { await clearLoginFailures(visitor); } catch (e) { /* limiter unavailable */ }
  const token = await createSessionToken(sessionSecret);
  return json({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie(token) });
}
