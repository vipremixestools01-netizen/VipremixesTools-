// Netlify Function: entrega y gestiona audios alojados en Backblaze B2 (solo los que empiezan por "b2/").
// Las canciones antiguas siguen en Supabase y no pasan por aquí.
// Variables de entorno: credenciales de Backblaze configuradas en Netlify
const crypto = require('crypto');

const SUPABASE_URL = 'https://' + 'hcyuwwwwwdqzxjrfqcyf' + '.supabase' + '.co';
const SUPABASE_KEY = 'sb_publishable_' + 'Y7FUvF1VdDsdbXPQpalQcA_djd2cIpU';

// Límite de descarga por usuario al mes (los administradores no tienen límite)
const LIMITE_BYTES = 5 * 1024 ** 3; // 5 GB

// Vista previa para quien NO es socio: solo se le entrega el inicio del archivo (no el archivo completo).
// ~1 MB equivale a ~60 s de un MP3 a 128 kbps (~25 s a 320 kbps). El reproductor además corta a los 20 s.
// WAV/FLAC pesan mucho más por segundo, por eso se entrega más para que lleguen igualmente a 20 s.
const PREVIEW_BYTES = 1024 * 1024;
const PREVIEW_BYTES_BY_EXT = { wav: 3.5 * 1024 * 1024, flac: 2 * 1024 * 1024 };

// Límite de vistas previas para visitantes SIN cuenta: 50 por IP y por día (0 = sin límite).
// Requiere haber ejecutado preview_limit.sql en Supabase. Los socios con membresía no tienen límite.
// Se cuenta en Supabase (tabla preview_hits + función consume_preview, ver SQL aparte) porque las funciones
// de Netlify no comparten memoria entre ejecuciones. Se guarda un hash de la IP, nunca la IP en claro.
const PREVIEW_IP_LIMIT = 50;

const PATH_RE = /^b2\/[A-Za-z0-9][A-Za-z0-9._-]*\.(mp3|wav|m4a|aac|flac|ogg|mp4)$/i;
const PREVIEW_PATH_RE = /^b2\/pv-/i; // clips de preview de video ya recortados
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', mp4: 'video/mp4' };

const sha256hex = d => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = p => p.split('/').map(enc).join('/');

function signingKey(secret, date, region) {
  return hmac(hmac(hmac(hmac('AWS4' + secret, date), region), 's3'), 'aws4_request');
}

// URL prefirmada (SigV4 en la query) para GET o PUT
function presign({ method, host, path, extraQuery = {}, accessKey, secret, region, expires, now = new Date() }) {
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amz.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const q = {
    ...extraQuery,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey}/${scope}`,
    'X-Amz-Date': amz,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  };
  const qs = Object.keys(q).sort().map(k => `${enc(k)}=${enc(q[k])}`).join('&');
  const canonical = [method, encPath(path), qs, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amz, scope, sha256hex(canonical)].join('\n');
  const sig = crypto.createHmac('sha256', signingKey(secret, date, region)).update(sts).digest('hex');
  return `https://${host}${encPath(path)}?${qs}&X-Amz-Signature=${sig}`;
}

// Petición firmada con cabeceras (para DELETE y HEAD desde el servidor)
async function signedRequest({ method, host, path, accessKey, secret, region }) {
  const amz = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amz.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const payload = sha256hex('');
  const headers = `host:${host}\nx-amz-content-sha256:${payload}\nx-amz-date:${amz}\n`;
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = [method, encPath(path), '', headers, signed, payload].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amz, scope, sha256hex(canonical)].join('\n');
  const sig = crypto.createHmac('sha256', signingKey(secret, date, region)).update(sts).digest('hex');
  return fetch(`https://${host}${encPath(path)}`, {
    method,
    headers: {
      'x-amz-date': amz,
      'x-amz-content-sha256': payload,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${sig}`
    }
  });
}

function b2Config() {
  const accessKey = (process.env.B2_KEY_ID || process.env.B2_APPLICATION_KEY_ID || '').trim();
  const secret = (process.env.B2_APP_KEY || process.env.B2_APPLICATION_KEY || '').trim();
  const bucket = (process.env.B2_BUCKET || '').trim();
  const host = String(process.env.B2_ENDPOINT || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');

  // Solo se muestran NOMBRES de variables, nunca sus valores.
  const missing = [];
  if (!accessKey) missing.push('Backblaze key ID');
  if (!secret) missing.push('B2_APP_KEY');
  if (!bucket) missing.push('B2_BUCKET');
  if (!host) missing.push('B2_ENDPOINT');
  if (missing.length) throw new Error('Faltan variables de Backblaze en Netlify: ' + missing.join(', '));

  const m = host.match(/^s3\.([^.]+)\./);
  return { accessKey, secret, bucket, host, region: m ? m[1] : 'us-east-005' };
}

const reply = (status, obj) => ({ statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });

// Verifica la sesión de Supabase y devuelve { id, isAdmin, member }
async function getUser(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const h = { apikey: SUPABASE_KEY, Authorization: auth };
  const ur = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: h });
  if (!ur.ok) return null;
  const u = await ur.json();
  if (!u || !u.id) return null;
  const pr = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(u.id)}&select=is_admin,membership_expires`, { headers: h });
  const rows = pr.ok ? await pr.json() : [];
  const p = rows[0] || {};
  const isAdmin = !!p.is_admin;
  const member = isAdmin || !!(p.membership_expires && new Date(p.membership_expires) > new Date());
  return { id: u.id, isAdmin, member };
}

function clientIp(event) {
  const h = event.headers || {};
  return String(h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || h['client-ip'] || '').trim();
}

// Cuenta una vista previa de un visitante sin cuenta. Devuelve true (permitida), false (límite alcanzado) o null (no se pudo contar).
async function consumirVistaPrevia(event) {
  const ip = clientIp(event);
  if (!ip) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_preview`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_ip: sha256hex('preview:' + ip), p_limit: PREVIEW_IP_LIMIT })
    });
    if (!r.ok) { console.error('[audio] consume_preview', r.status, (await r.text()).slice(0, 120)); return null; }
    return (await r.json()) === true;
  } catch (e) { console.error('[audio] consume_preview error:', e.message); return null; }
}

// Motivo del último fallo (para diagnóstico)
let lastErr = '';

// Tamaño del archivo en bytes. Primero HEAD firmado; si falla, GET firmado pidiendo solo 1 byte.
// Devuelve 0 si no se pudo saber.
async function tamanoArchivo(base) {
  try {
    const r = await signedRequest({ ...base, method: 'HEAD' });
    if (r.ok) {
      const n = parseInt(r.headers.get('content-length') || '0', 10) || 0;
      if (n) return n;
    } else { lastErr = 'Backblaze HEAD ' + r.status; console.error('[audio]', lastErr, base.path); }
  } catch (e) { lastErr = 'Backblaze HEAD error: ' + e.message; console.error('[audio]', lastErr); }
  try {
    const url = presign({ ...base, method: 'GET', expires: 60 });
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' } });
    const cr = r.headers.get('content-range') || ''; // "bytes 0-0/12345"
    const m = cr.match(/\/(\d+)\s*$/);
    if (m) return parseInt(m[1], 10) || 0;
    const n = parseInt(r.headers.get('content-length') || '0', 10) || 0;
    if (r.ok && r.status === 200 && n) return n;
    lastErr = 'Backblaze GET ' + r.status;
    console.error('[audio]', lastErr, base.path);
  } catch (e) { lastErr = 'Backblaze GET error: ' + e.message; console.error('[audio]', lastErr); }
  return 0;
}

// Descuenta bytes del cupo mensual del usuario usando SU PROPIA sesión (no hace falta la service role key).
// Devuelve true (permitido), false (cupo agotado) o null (error).
async function consumirCupo(authHeader, bytes) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_my_download`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_bytes: bytes, p_limit: LIMITE_BYTES })
    });
    if (!r.ok) { lastErr = 'Supabase ' + r.status + ' ' + (await r.text()).slice(0, 120); console.error('[audio]', lastErr); return null; }
    return (await r.json()) === true;
  } catch (e) { lastErr = 'Supabase error: ' + e.message; console.error('[audio]', lastErr); return null; }
}

// Tamaño total de la etiqueta ID3v2 al inicio de un MP3 (0 si no hay). Algunos MP3 traen etiquetas enormes
// (carátula, marcadores de Serato, etc.): si el recorte de vista previa cae dentro de la etiqueta, no hay audio que reproducir.
function id3Total(h) {
  if (!h || h.length < 10 || h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33) return 0;
  if ((h[6] | h[7] | h[8] | h[9]) & 0x80) return 0; // tamaño inválido
  const size = (h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9];
  return 10 + size + ((h[3] === 4 && (h[5] & 0x10)) ? 10 : 0);
}

// Caché en memoria (solo vive mientras la función está "caliente"): el preview de una canción es igual para todos.
const PREVIEW_CACHE = new Map(); // path -> data URL
const PREVIEW_CACHE_MAX = 20;
function cacheGet(p) { return PREVIEW_CACHE.get(p) || null; }
function cacheSet(p, v) {
  if (PREVIEW_CACHE.size >= PREVIEW_CACHE_MAX) PREVIEW_CACHE.delete(PREVIEW_CACHE.keys().next().value);
  PREVIEW_CACHE.set(p, v);
}

// Lee el inicio del audio con UNA sola petición a B2 (antes eran dos: una de 10 bytes para el ID3 y otra para el trozo).
// En MP3 se pide un margen extra para la etiqueta ID3 habitual; solo si la etiqueta es enorme se hace una segunda petición.
async function leerPreviewAudio(base, ext) {
  const limit = PREVIEW_BYTES_BY_EXT[ext] || PREVIEW_BYTES;
  const margen = ext === 'mp3' ? 256 * 1024 : 0;
  const pedido = limit + margen;
  const pedir = (from, to) => fetch(presign({ ...base, method: 'GET', expires: 60 }), { headers: { Range: `bytes=${from}-${to}` } });

  const r = await pedir(0, pedido - 1);
  if (r.status !== 206 && r.status !== 200) throw new Error('Backblaze ' + r.status);
  if (r.status === 200) {
    // El servidor ignoró el rango: si el archivo es grande, NO se lee entero.
    const len = parseInt(r.headers.get('content-length') || '0', 10) || 0;
    if (!len || len > pedido) { try { await r.body.cancel(); } catch (_) {} throw new Error('Rango no soportado'); }
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (ext !== 'mp3') return buf.subarray(0, limit);

  let start = id3Total(buf);
  if (start >= 64 * 1024 * 1024) start = 0;
  const archivoTerminaAqui = buf.length < pedido; // el archivo entero cabe en lo leído
  if (start + limit <= buf.length || archivoTerminaAqui) return buf.subarray(start, start + limit);

  // Etiqueta ID3 grande (carátula, Serato...): segunda petición desde donde empieza el audio real.
  const r2 = await pedir(start, start + limit - 1);
  if (r2.status !== 206) { try { await r2.body.cancel(); } catch (_) {} throw new Error('Rango no soportado'); }
  return Buffer.from(await r2.arrayBuffer());
}

// Vista previa para quien no es socio. NUNCA devuelve el archivo completo.
//  - Video: clip ya recortado  b2/pv-<id>.mp4  (el mismo que sube "Subir previews").
//  - Audio: solo los primeros PREVIEW_BYTES, leídos aquí en el servidor y entregados como data URL.
async function urlPreview(cfg, base, path) {
  const ext = path.split('.').pop().toLowerCase();

  if (ext === 'mp4') {
    const pv = path.replace(/^b2\//, 'b2/pv-').replace(/\.[^.]+$/, '.mp4');
    const pvBase = { ...base, path: `/${cfg.bucket}/${pv}` };
    const h = await signedRequest({ ...pvBase, method: 'HEAD' });
    if (!h.ok) throw new Error('Este video aún no tiene vista previa (' + h.status + ')');
    return presign({ ...pvBase, method: 'GET', expires: 3600 });
  }

  const hit = cacheGet(path);
  if (hit) return hit;
  const buf = await leerPreviewAudio(base, ext);
  const url = `data:${MIME[ext] || 'audio/mpeg'};base64,${buf.toString('base64')}`;
  cacheSet(path, url);
  return url;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Método no permitido' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Solicitud inválida' }); }
  const { action, path, filename } = body;

  if (!PATH_RE.test(String(path || '')) || String(path).includes('..')) return reply(400, { error: 'Ruta no válida' });

  let cfg;
  try { cfg = b2Config(); } catch (e) { console.error('[audio] ' + e.message); return reply(500, { error: e.message }); }
  const objPath = `/${cfg.bucket}/${path}`;
  const base = { host: cfg.host, path: objPath, accessKey: cfg.accessKey, secret: cfg.secret, region: cfg.region };

  const hasAuth = /^Bearer\s+\S+/.test(event.headers.authorization || event.headers.Authorization || '');

  // Para "play" se lanzan EN PARALELO la verificación de sesión, el contador de vistas previas y la lectura del
  // preview en B2, en vez de una tras otra. La lectura especulativa solo se hace cuando es probable que sea preview
  // (visitante sin sesión, o el cliente avisa con hint:'preview'); si luego resulta ser socio, simplemente se descarta.
  // La decisión final sigue siendo del servidor: nada se entrega sin comprobar sesión y límites.
  const speculative = action === 'play' && !PREVIEW_PATH_RE.test(path) && (!hasAuth || body.hint === 'preview');
  const previewP = speculative ? urlPreview(cfg, base, path).then(v => ({ v }), e => ({ e })) : null;
  const ipP = (action === 'play' && !hasAuth && PREVIEW_IP_LIMIT > 0) ? consumirVistaPrevia(event) : null;

  // La vista previa ("play") está abierta a visitantes sin cuenta: user puede ser null.
  // Todo lo demás (descargar, subir, borrar) exige sesión.
  let user = null;
  try { user = await getUser(event); }
  catch (e) { if (action !== 'play') return reply(502, { error: 'No se pudo verificar la sesión (' + e.message + ')' }); }
  if (!user && action !== 'play') return reply(401, { error: 'Debes iniciar sesión.' });

  if (action === 'play') {
    // Socios y administradores: archivo completo. Los clips pv- ya son preview.
    if ((user && user.member) || PREVIEW_PATH_RE.test(path)) {
      return reply(200, { url: presign({ ...base, method: 'GET', expires: 3600 }) });
    }
    // Visitantes sin cuenta: máximo PREVIEW_IP_LIMIT vistas previas por IP al día (si no se puede contar, se permite).
    if (!user && PREVIEW_IP_LIMIT > 0) {
      const ok = await (ipP || consumirVistaPrevia(event));
      if (ok === false) return reply(429, { code: 'preview_limit', error: 'Ya usaste tus ' + PREVIEW_IP_LIMIT + ' vistas previas gratis de hoy. Crea tu cuenta y hazte socio para escuchar completo.' });
    }
    // Visitantes sin cuenta y usuarios sin membresía: solo vista previa.
    try {
      const res = previewP ? await previewP : { v: await urlPreview(cfg, base, path) };
      if (res.e) throw res.e;
      return reply(200, { url: res.v, preview: true });
    } catch (e) {
      console.error('[audio] preview:', e.message, path);
      return reply(404, { error: 'La vista previa no está disponible para este archivo. Hazte socio para escucharlo completo.' });
    }
  }
  if (action === 'download') {
    if (!user.member) return reply(403, { error: 'Necesitas una membresía activa para descargar.' });

    // Límite mensual por usuario (el administrador no tiene límite)
    let aviso = '';
    if (!user.isAdmin) {
      const bytes = await tamanoArchivo(base);
      if (!bytes) {
        aviso = 'tamano: ' + lastErr;
        console.error('[audio] No se pudo leer el tamaño; se permite la descarga sin contar cupo. ' + lastErr);
      } else {
        const permitido = await consumirCupo(event.headers.authorization || event.headers.Authorization || '', bytes);
        if (permitido === null) { aviso = 'cupo: ' + lastErr; console.error('[audio] Cupo no disponible; se permite la descarga. ' + lastErr); }
        else if (!permitido) return reply(429, { error: 'Llegaste a tu límite de 5 GB de descargas este mes. Se reinicia el día 1.' });
      }
    }

    const safe = String(filename || path.split('/').pop()).replace(/[\r\n"\\\/]/g, '_').slice(0, 180);
    const cd = `attachment; filename="${safe.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${enc(safe)}`;
    return reply(200, { url: presign({ ...base, method: 'GET', expires: 120, extraQuery: { 'response-content-disposition': cd } }), aviso: aviso || undefined });
  }
  if (action === 'upload') {
    if (!user.isAdmin) return reply(403, { error: 'Solo el administrador puede subir.' });
    return reply(200, { url: presign({ ...base, method: 'PUT', expires: 3600 }) });
  }
  if (action === 'delete') {
    if (!user.isAdmin) return reply(403, { error: 'Solo el administrador puede borrar.' });
    try {
      const r = await signedRequest({ ...base, method: 'DELETE' });
      if (!r.ok && r.status !== 404) return reply(502, { error: 'Backblaze respondió ' + r.status });
    } catch (e) { return reply(502, { error: 'No se pudo contactar a Backblaze' }); }
    return reply(200, { ok: true });
  }
  return reply(400, { error: 'Acción no válida' });
};

exports._presign = presign;
exports._id3Total = id3Total;
