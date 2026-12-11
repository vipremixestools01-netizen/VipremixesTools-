// Recibe el código OAuth de Dropbox e intercambia por un refresh token.
// El refresh token se muestra una sola vez para guardarlo como variable privada en Netlify.
// Nunca se registra en logs ni se guarda en el repositorio.
const crypto = require('crypto');

const replyHtml = (statusCode, html) => ({
  statusCode,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  },
  body: html
});

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function validState(state, secret) {
  if (!state || !secret || secret.length < 32) return false;
  const parts = String(state).split('.');
  if (parts.length !== 2) return false;
  const expected = crypto.createHmac('sha256', secret).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], 'base64url'); } catch (_) { return false; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const age = Date.now() - Number(payload.iat);
    return !!payload.nonce && age >= 0 && age <= 10 * 60 * 1000;
  } catch (_) { return false; }
}

const page = (title, message, extra = '') => `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><body style="font:16px system-ui;max-width:760px;margin:48px auto;padding:0 20px;color:#222;line-height:1.55"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p>${extra}</body></html>`;

exports.handler = async event => {
  if (event.httpMethod !== 'GET') return replyHtml(405, page('Método no permitido', 'Esta dirección solo acepta la respuesta de autorización de Dropbox.'));
  const q = event.queryStringParameters || {};
  if (q.error) return replyHtml(400, page('Conexión cancelada', 'Dropbox no autorizó la conexión. Puedes volver a intentarlo desde el portal.'));
  const code = String(q.code || '');
  const state = String(q.state || '');
  const appKey = String(process.env.DROPBOX_APP_KEY || '').trim();
  const appSecret = String(process.env.DROPBOX_APP_SECRET || '').trim();
  const redirectUri = String(process.env.DROPBOX_REDIRECT_URI || '').trim();
  const stateSecret = String(process.env.DROPBOX_OAUTH_STATE_SECRET || '').trim();

  if (!code || !validState(state, stateSecret)) {
    return replyHtml(400, page('No se pudo validar la autorización', 'La respuesta de Dropbox está incompleta o venció. Vuelve a iniciar la conexión desde el portal.'));
  }
  if (!appKey || !appSecret || !redirectUri) {
    return replyHtml(503, page('Falta configuración', 'El servidor todavía no tiene configuradas todas las variables privadas de Dropbox en Netlify.'));
  }

  try {
    const form = new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      client_id: appKey,
      client_secret: appSecret,
      redirect_uri: redirectUri
    });
    const response = await fetch('https://api.dropbox.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.refresh_token) {
      console.error('[dropbox-callback] Token exchange failed:', response.status, data.error || data.error_description || 'no refresh token');
      return replyHtml(502, page('Dropbox no completó la conexión', 'No se pudo obtener el acceso permanente. Revisa la configuración OAuth y vuelve a intentarlo.'));
    }

    const token = escapeHtml(data.refresh_token);
    const extra = `<p><strong>Conexión autorizada.</strong> Copia este valor y guárdalo en Netlify como variable privada con el nombre <code>DROPBOX_REFRESH_TOKEN</code>.</p><textarea readonly rows="5" style="box-sizing:border-box;width:100%;padding:12px;font:13px monospace" onclick="this.select()">${token}</textarea><p>Después de guardarlo en Netlify, elimina este valor de tu portapapeles y cierra esta pestaña. No lo compartas ni lo envíes por chat.</p><p>También configura las variables <code>DROPBOX_APP_KEY</code> y <code>DROPBOX_APP_SECRET</code> en Netlify si todavía no están guardadas.</p>`;
    return replyHtml(200, page('VIPREMIXESTOOLS · Dropbox conectado', 'La autorización se completó. Este token se muestra aquí una sola vez; guárdalo de forma privada.', extra));
  } catch (error) {
    console.error('[dropbox-callback] Error:', error.message);
    return replyHtml(502, page('Error de conexión', 'Ocurrió un error al comunicarse con Dropbox. Inténtalo de nuevo.'));
  }
};
