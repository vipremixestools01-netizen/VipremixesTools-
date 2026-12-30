// Inicia OAuth de Dropbox únicamente para el administrador del portal.
// No modifica el catálogo ni los archivos de Dropbox.
const crypto = require('crypto');

const SUPABASE_URL = String(process.env.SUPABASE_URL || ('https://' + 'hcyuwwwwwdqzxjrfqcyf' + '.supabase' + '.co')).replace(/\\/+$/, '');
const SUPABASE_KEY = String(process.env.SUPABASE_ANON_KEY || ('sb_publishable_' + 'Y7FUvF1VdDsdbXPQpalQcA_djd2cIpU')).trim();

const reply = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  body: JSON.stringify(body)
});

async function getAdmin(event) {
  const headers = event.headers || {};
  const auth = headers.authorization || headers.Authorization || '';
  if (!/^Bearer\s+\S+/i.test(auth)) return false;
  const h = { apikey: SUPABASE_KEY, Authorization: auth };
  const ur = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: h });
  if (!ur.ok) return false;
  const user = await ur.json();
  if (!user || !user.id) return false;
  const serviceKey = String(process.env.SUPABASE_SERVICE_KEY || '').trim();
  const profileHeaders = serviceKey ? { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey } : h;
  const pr = await fetch(SUPABASE_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(user.id) + '&select=is_admin', { headers: profileHeaders });
  if (!pr.ok) return false;
  const rows = await pr.json();
  return !!(rows[0] && rows[0].is_admin);
}

function makeState(secret) {
  const payload = Buffer.from(JSON.stringify({
    iat: Date.now(),
    nonce: crypto.randomBytes(24).toString('hex')
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return payload + '.' + signature;
}

exports.handler = async event => {
  if (event.httpMethod !== 'GET') return reply(405, { error: 'Método no permitido.' });
  try {
    if (!(await getAdmin(event))) return reply(403, { error: 'Solo el administrador puede conectar Dropbox.' });

    const appKey = String(process.env.DROPBOX_APP_KEY || '').trim();
    const redirectUri = String(process.env.DROPBOX_REDIRECT_URI || '').trim();
    const stateSecret = String(process.env.DROPBOX_OAUTH_STATE_SECRET || '').trim();
    const missing = [];
    if (!appKey) missing.push('DROPBOX_APP_KEY');
    if (!redirectUri) missing.push('DROPBOX_REDIRECT_URI');
    if (!stateSecret || stateSecret.length < 32) missing.push('DROPBOX_OAUTH_STATE_SECRET (mínimo 32 caracteres)');
    if (missing.length) return reply(503, { error: 'Faltan variables privadas en Netlify: ' + missing.join(', ') });

    const state = makeState(stateSecret);
    const params = new URLSearchParams({
      client_id: appKey,
      response_type: 'code',
      token_access_type: 'offline',
      redirect_uri: redirectUri,
      state,
      scope: 'files.metadata.read files.content.read'
    });
    const authorizeUrl = 'https://www.dropbox.com/oauth2/authorize?' + params.toString();
    return reply(200, { authorize_url: authorizeUrl });
  } catch (error) {
    console.error('[dropbox-connect]', error.message);
    return reply(500, { error: 'No se pudo iniciar la conexión con Dropbox.' });
  }
};
