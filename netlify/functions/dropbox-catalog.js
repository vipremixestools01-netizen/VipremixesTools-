// Dropbox: catálogo independiente. No escribe en Supabase ni en Backblaze.
const SUPABASE_URL = 'https://' + 'hcyuwwwwwdqzxjrfqcyf' + '.supabase' + '.co';
const SUPABASE_KEY = 'sb_publishable_' + 'Y7FUvF1VdDsdbXPQpalQcA_djd2cIpU';
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

async function member(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  if (!/^Bearer\s+\S+/i.test(auth)) return false;
  const h = { apikey: SUPABASE_KEY, Authorization: auth };
  const ur = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: h });
  if (!ur.ok) return false;
  const user = await ur.json();
  const pr = await fetch(SUPABASE_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(user.id) + '&select=is_admin,membership_expires', { headers: h });
  if (!pr.ok) return false;
  const rows = await pr.json(); const p = rows[0] || {};
  return !!p.is_admin || !!(p.membership_expires && new Date(p.membership_expires) > new Date());
}

let cachedToken = '', tokenExpires = 0;
async function accessToken() {
  if (cachedToken && Date.now() < tokenExpires - 60000) return cachedToken;
  const key = (process.env.DROPBOX_APP_KEY || '').trim();
  const secret = (process.env.DROPBOX_APP_SECRET || '').trim();
  const refresh = (process.env.DROPBOX_REFRESH_TOKEN || '').trim();
  if (!key || !secret || !refresh) throw new Error('Faltan variables privadas de Dropbox en Netlify.');
  const basic = Buffer.from(key + ':' + secret).toString('base64');
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh });
  const r = await fetch('https://api.dropbox.com/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Dropbox rechazó la renovación de acceso (' + r.status + ').');
  cachedToken = j.access_token; tokenExpires = Date.now() + (Number(j.expires_in) || 14400) * 1000;
  return cachedToken;
}
async function dbx(path, token, body) {
  const r = await fetch('https://api.dropboxapi.com/2' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error_summary || 'Dropbox API error').slice(0, 220));
  return j;
}
const extOf = name => (String(name).split('.').pop() || '').toLowerCase();
const VIDEO = new Set(['mp4','mov','m4v','webm','avi','mkv']);
exports.handler = async event => {
  if (!['GET','POST'].includes(event.httpMethod)) return reply(405, { error: 'Método no permitido.' });
  try {
    if (!(await member(event))) return reply(403, { error: 'Necesitas una membresía activa.' });
    const body = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : {};
    const action = event.queryStringParameters?.action || body.action || 'list';
    const token = await accessToken();
    if (action === 'link') {
      const path = String(body.path || '');
      if (!path.startsWith('/') || path.length > 1000) return reply(400, { error: 'Ruta inválida.' });
      const result = await dbx('/files/get_temporary_link', token, { path });
      return reply(200, { url: result.link, expires_in: 14400 });
    }
    if (action !== 'list') return reply(400, { error: 'Acción no válida.' });
    let result = await dbx('/files/list_folder', token, { path: '', recursive: true, include_deleted: false, include_non_downloadable_files: false, limit: 2000 });
    let entries = result.entries || [];
    while (result.has_more) {
      result = await dbx('/files/list_folder/continue', token, { cursor: result.cursor });
      entries = entries.concat(result.entries || []);
      if (entries.length > 50000) break;
    }
    const items = entries.filter(x => x['.tag'] === 'file').map(x => {
      const ext = extOf(x.name);
      return { id: x.id, path: x.path_lower, name: x.name, label: x.name.replace(/\.[^.]+$/, ''), ext, size: x.size || 0, modified: x.server_modified || '', genre: ((x.path_display || '').split('/').filter(Boolean).find(part => !/^(20\d{2}|0?[1-9]|1[0-2]|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i.test(part)) || 'Dropbox'), year: ((x.path_display || '').match(/(?:^|\/)(20\d{2})(?:\/|$)/) || [])[1] || '', video: VIDEO.has(ext) };
    }).filter(x => x.ext && ['mp3','wav','m4a','aac','flac','ogg','mp4','mov','m4v','webm','avi','mkv'].includes(x.ext));
    return reply(200, { total: items.length, items });
  } catch (e) {
    console.error('[dropbox-catalog]', e.message);
    return reply(502, { error: e.message || 'No se pudo consultar Dropbox.' });
  }
};
