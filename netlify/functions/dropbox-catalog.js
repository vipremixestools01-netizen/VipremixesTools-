// Dropbox: catálogo independiente. No escribe en Supabase ni en Backblaze.
const SUPABASE_URL = String(process.env.SUPABASE_URL || ('https://' + 'hcyuwwwwwdqzxjrfqcyf' + '.supabase' + '.co')).replace(/\/+$/, '');
const SUPABASE_KEY = String(process.env.SUPABASE_ANON_KEY || ('sb_publishable_' + 'Y7FUvF1VdDsdbXPQpalQcA_djd2cIpU')).trim();
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

async function member(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  if (!/^Bearer\s+\S+/i.test(auth)) return false;
  // Primero valida el JWT del usuario con Supabase Auth.
  let ur;
  try { ur = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: auth } }); }
  catch (e) { throw new Error('No se pudo conectar con Supabase Auth: ' + (e.message || 'fetch failed')); }
  if (!ur.ok) return false;
  const user = await ur.json();
  if (!user || !user.id) return false;

  // Lee el perfil con la clave de servicio del servidor, igual que la función segura
  // de audio/R2. Así la política RLS de lectura del propio perfil no bloquea al admin.
  const serviceKey = (process.env.SUPABASE_SERVICE_KEY || '').trim();
  const profileHeaders = serviceKey
    ? { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey }
    : { apikey: SUPABASE_KEY, Authorization: auth };
  let pr;
  try { pr = await fetch(SUPABASE_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(user.id) + '&select=is_admin,membership_expires', { headers: profileHeaders }); }
  catch (e) { throw new Error('No se pudo consultar el perfil en Supabase: ' + (e.message || 'fetch failed')); }
  if (!pr.ok) {
    console.error('[dropbox-catalog] No se pudo leer el perfil:', pr.status);
    return false;
  }
  const rows = await pr.json();
  const p = rows[0] || {};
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
  let r;
  try { r = await fetch('https://api.dropbox.com/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() }); }
  catch (e) { throw new Error('No se pudo renovar el acceso OAuth de Dropbox: ' + (e.message || 'fetch failed')); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { const reason = [j.error, j.error_description].filter(Boolean).join(': '); throw new Error('Dropbox OAuth (' + r.status + ')' + (reason ? ': ' + reason : ': respuesta sin detalle') + '. Revisa que DROPBOX_APP_KEY, DROPBOX_APP_SECRET y DROPBOX_REFRESH_TOKEN pertenezcan a la misma app de Dropbox.'); }
  cachedToken = j.access_token; tokenExpires = Date.now() + (Number(j.expires_in) || 14400) * 1000;
  return cachedToken;
}
async function dbx(path, token, body) {
  let r;
  try { r = await fetch('https://api.dropboxapi.com/2' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch (e) { throw new Error('No se pudo conectar con la API de Dropbox (' + path + '): ' + (e.message || 'fetch failed')); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error((j.error_summary || j.error || 'Dropbox API error').slice(0, 220));
    err.dropboxStatus = r.status;
    err.retryAfter = r.headers.get('retry-after') || '';
    throw err;
  }
  return j;
}
const extOf = name => (String(name).split('.').pop() || '').toLowerCase();
const VIDEO = new Set(['mp4','mov','m4v','webm','avi','mkv','mpeg','mpg','m2v','3gp','ts','mts','m2ts','vob','wmv','flv','ogv']);
const AUDIO_ROOT = '/vipremixestools.com/AUDIO';
const VIDEO_ROOT = '/vipremixestools.com/VIDEO';
const STORE_ROOT = '/vipremixestools.com/tienda';
exports.handler = async event => {
  if (!['GET','POST'].includes(event.httpMethod)) return reply(405, { error: 'Método no permitido.' });
  try {
    const body = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : {};
    const action = event.queryStringParameters?.action || body.action || 'list';
    if ((action === 'link' || action === 'list') && !(await member(event))) return reply(403, { error: 'Necesitas una membresía activa para consultar Dropbox.' });
    if (action === 'preview-link' && event.httpMethod !== 'POST') return reply(405, { error: 'Método no permitido.' });
    const token = await accessToken();
    if (action === 'link' || action === 'preview-link') {
      const path = String(body.path || '').trim().replace(/\\/g, '/');
      const dropboxId = String(body.dropbox_id || '').trim();
      const validPath = path.startsWith('/') && path.length <= 1000 && !path.includes('..');
      const validId = /^id:[A-Za-z0-9!_-]+$/.test(dropboxId);
      if (action === 'preview-link' && !validPath) return reply(400, { error: 'Ruta inválida.' });
      if (action === 'link' && !validPath && !validId) return reply(400, { error: 'Ruta o identificador de Dropbox inválido.' });
      if (action === 'preview-link') {
        const ext = extOf(path);
        if (!(path.toLowerCase().startsWith(AUDIO_ROOT.toLowerCase() + '/') || path.toLowerCase().startsWith(STORE_ROOT.toLowerCase() + '/')) || !['mp3','wav','m4a','aac','flac','ogg'].includes(ext)) return reply(403, { error: 'La vista previa solo permite archivos de audio del catálogo.' });
      }
      // Dropbox file IDs siguen siendo válidos aunque el archivo se mueva o cambie su ruta.
      // Si el ID no resuelve, se intenta la ruta publicada en el índice como compatibilidad.
      let result;
      if (action === 'link' && validId) {
        try { result = await dbx('/files/get_temporary_link', token, { path: dropboxId }); }
        catch (error) {
          if (!validPath) throw error;
          result = await dbx('/files/get_temporary_link', token, { path });
        }
      } else {
        result = await dbx('/files/get_temporary_link', token, { path });
      }
      return reply(200, { url: result.link, expires_in: 14400 });
    }
    if (action !== 'list') return reply(400, { error: 'Acción no válida.' });
    // Una llamada por carpeta/página: evita que Dropbox escanee recursivamente todo el árbol en una sola petición.
    const cursor = String(event.queryStringParameters?.cursor || body.cursor || '');
    const media = String(event.queryStringParameters?.media || body.media || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
    const root = media === 'video' ? VIDEO_ROOT : AUDIO_ROOT;
    const folderPath = String(event.queryStringParameters?.path || body.path || root);
    const allowedRoots = media === 'audio' ? [AUDIO_ROOT, STORE_ROOT] : [VIDEO_ROOT];
    if (!allowedRoots.some(allowed => folderPath.toLowerCase() === allowed.toLowerCase() || folderPath.toLowerCase().startsWith(allowed.toLowerCase() + '/'))) return reply(400, { error: 'Ruta fuera de las carpetas autorizadas.' });
    let result;
    if (cursor) {
      result = await dbx('/files/list_folder/continue', token, { cursor });
    } else {
      result = await dbx('/files/list_folder', token, { path: folderPath, recursive: false, include_deleted: false, include_non_downloadable_files: false, limit: 100 });
    }
    const entries = result.entries || [];
    const folderPaths = entries.filter(x => x['.tag'] === 'folder').map(x => x.path_lower || x.path_display).filter(Boolean);
    const monthNames = { enero:1, ene:1, january:1, jan:1, febrero:2, february:2, feb:2, marzo:3, march:3, mar:3, abril:4, abr:4, april:4, apr:4, mayo:5, may:5, junio:6, jun:6, june:6, julio:7, jul:7, july:7, agosto:8, ago:8, august:8, aug:8, septiembre:9, setiembre:9, sept:9, sep:9, september:9, octubre:10, oct:10, october:10, noviembre:11, nov:11, november:11, diciembre:12, dic:12, dec:12, december:12 };
    const monthFromFolder = value => {
      const raw = String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const numeric = raw.match(/(?:^|[^0-9])(0?[1-9]|1[0-2])(?:[^0-9]|$)/);
      if (numeric) return Number(numeric[1]);
      for (const [name, number] of Object.entries(monthNames)) {
        if (new RegExp('(?:^|[^a-z])' + name + '(?:$|[^a-z])', 'i').test(raw)) return number;
      }
      return 0;
    };
    const items = entries.filter(x => x['.tag'] === 'file').map(x => {
      const ext = extOf(x.name), parts = String(x.path_display || x.path_lower || '').split('/').filter(Boolean);
      const yi = parts.findIndex(p => /^20\d{2}$/.test(p));
      const inStore = String(x.path_lower || x.path_display || '').toLowerCase().startsWith(STORE_ROOT.toLowerCase() + '/');
      const modified = String(x.server_modified || x.client_modified || '');
      let modifiedDate = '';
      if (modified) {
        const date = new Date(modified);
        if (!Number.isNaN(date.getTime())) {
          const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
          const dateValue = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
          modifiedDate = dateValue.year + '-' + dateValue.month + '-' + dateValue.day;
        }
      }
      // Tienda puede estar organizada por año/mes/update y, dentro, por género;
      // también admite archivos sueltos directamente en cualquiera de esas carpetas.
      const folderParts = parts.slice(inStore ? 2 : (yi >= 0 ? yi + 1 : 0), -1);
      const storeYear = inStore ? folderParts.find(p => /^20\d{2}$/.test(p)) : '';
      const year = inStore ? (storeYear || modifiedDate.slice(0, 4)) : (yi >= 0 ? parts[yi] : '');
      const folderMonth = folderParts.map(monthFromFolder).find(Boolean) || 0;
      const month = inStore ? (folderMonth || Number(modifiedDate.slice(5, 7)) || 0) : folderMonth;
      const knownGenres = /^(latino|bachata|cubat[oó]n|cumbia|dancehall|dembow|regga?eton|electro|guaracha|merengue|t[ií]pico|moombahton|hip[ -]?hop|reggae|techno|transici[oó]n|segway|trap|rock|salsa|afro[ -]?house|tech[ -]?house|amapiano|mashup|house|latin[ -]?house|open[ -]?show|old[ -]?school)$/i;
      const genrePart = inStore
        ? (folderParts.find(p => knownGenres.test(String(p).trim())) || 'Tienda')
        : (folderParts.find(p => !monthFromFolder(p)) || (media === 'video' ? 'Video' : 'Audio'));
      return { id: x.id, path: x.path_lower, name: x.name, label: x.name.replace(/\.[^.]+$/, ''), ext, size: x.size || 0, modified: modified, added: inStore ? modifiedDate : '', modified_date: modifiedDate, genre: genrePart || 'Dropbox', year, month, video: VIDEO.has(ext) };
    }).filter(x => x.ext && Number(x.year) >= 2012 && Number(x.year) <= Math.max(2027, new Date().getFullYear() + 1) && (media === 'video' ? VIDEO.has(x.ext) : ['mp3','wav','m4a','aac','flac','ogg'].includes(x.ext)));
    return reply(200, { media, root, total: items.length, items, folders: folderPaths, has_more: !!result.has_more, cursor: result.has_more ? result.cursor : null });
  } catch (e) {
    console.error('[dropbox-catalog]', e.message, e.dropboxStatus || '');
    const status = Number(e.dropboxStatus) || 502;
    return reply(status >= 400 && status < 600 ? status : 502, {
      error: e.message || 'No se pudo consultar Dropbox.',
      dropbox_status: e.dropboxStatus || null,
      retry_after: e.retryAfter || null
    });
  }
};
