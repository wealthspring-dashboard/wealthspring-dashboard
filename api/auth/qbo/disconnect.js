import { getQboTokens, clearQboTokens } from '../../../lib/kv.js';
import { revokeQboGrant } from '../../../lib/qbo.js';

export const config = { runtime: 'edge' };

/**
 * Disconnects QuickBooks for real: first cancels this app's permission on
 * Intuit's side, then forgets our stored copy of the tokens. Our copy is
 * ALWAYS cleared, even if Intuit does not confirm, so the dashboard stops
 * pulling data and "Connect QuickBooks" can be started fresh; the redirect
 * says whether Intuit confirmed (revoked=1) or not (revoked=0), so the page
 * can tell the person to remove the app from their Intuit account themselves.
 *
 * Only a click inside the dashboard may do this: a link on some other site
 * must not be able to disconnect (and now cancel) your QuickBooks.
 */
export default async function handler(request) {
  const origin = request.headers.get('sec-fetch-site');
  if (origin && origin !== 'same-origin' && origin !== 'none') {
    return new Response('Not allowed', { status: 403 });
  }

  let revoked = null; // null: there was nothing connected to cancel
  try {
    const tokens = await getQboTokens();
    if (tokens) {
      const result = await revokeQboGrant(tokens, process.env.QBO_CLIENT_ID, process.env.QBO_CLIENT_SECRET);
      revoked = Boolean(result.revoked);
    }
  } catch (e) {
    revoked = false;
  }
  await clearQboTokens();

  const dashboardUrl = new URL('/', request.url);
  dashboardUrl.searchParams.set('qbo_disconnected', '1');
  if (revoked !== null) dashboardUrl.searchParams.set('revoked', revoked ? '1' : '0');

  return new Response(null, { status: 302, headers: { Location: dashboardUrl.toString() } });
}
