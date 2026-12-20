// Dropbox webhook: starts an incremental cursor-based catalog sync when Dropbox reports changes.
const crypto = require('crypto');

function safeEqualHex(a, b) {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

exports.handler = async event => {
  const method = String(event.httpMethod || '').toUpperCase();
  console.log('[dropbox-catalog-sync-webhook] Received request:', method);

  // Dropbox verifies the callback URL with a GET challenge.
  if (method === 'GET') {
    const challenge = event.queryStringParameters && event.queryStringParameters.challenge;
    if (!challenge) return { statusCode: 400, body: 'Missing challenge' };
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' },
      body: challenge
    };
  }

  if (method !== 'POST') return { statusCode: 405, headers: { Allow: 'GET, POST' }, body: 'Method Not Allowed' };

  try {
    const appSecret = (process.env.DROPBOX_APP_SECRET || '').trim();
    const refreshToken = (process.env.DROPBOX_REFRESH_TOKEN || '').trim();
    if (!appSecret || !refreshToken) {
      console.error('[dropbox-catalog-sync-webhook] Missing Dropbox credentials.');
      return { statusCode: 500, body: 'Webhook is not configured' };
    }

    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64').toString('utf8')
      : (event.body || '');
    const supplied = String(
      (event.headers && (event.headers['x-dropbox-signature'] || event.headers['X-Dropbox-Signature'])) || ''
    ).trim();
    const expected = crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
    console.log('[dropbox-catalog-sync-webhook] POST received; validating Dropbox signature.');
    if (!safeEqualHex(supplied, expected)) {
      console.error('[dropbox-catalog-sync-webhook] Invalid Dropbox signature.');
      return { statusCode: 401, body: 'Invalid signature' };
    }

    // Dropbox sends account identifiers here. The worker consumes changes from its
    // saved Dropbox cursor; it performs a full baseline only when no cursor exists.
    let base = process.env.URL || process.env.DEPLOY_PRIME_URL || 'https://vipremixestools.com';
    while (base.endsWith('/')) base = base.slice(0, -1);
    const target = base + '/.netlify/functions/dropbox-catalog-sync-background';
    console.log('[dropbox-catalog-sync-webhook] Starting background catalog sync:', target);
    const response = await fetch(target, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + refreshToken }
    });

    console.log('[dropbox-catalog-sync-webhook] Background start response:', response.status);
    if (response.status !== 202 && !response.ok) {
      const detail = await response.text().catch(() => '');
      console.error('[dropbox-catalog-sync-webhook] Background start failed:', response.status, detail.slice(0, 180));
      return { statusCode: 503, body: 'Could not start catalog sync' };
    }

    return { statusCode: 200, body: 'OK' };
  } catch (error) {
    console.error('[dropbox-catalog-sync-webhook] Failed:', error && error.message || error);
    return { statusCode: 500, body: 'Webhook processing failed' };
  }
};
