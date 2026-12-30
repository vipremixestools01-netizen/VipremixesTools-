// Shared, server-side Dropbox catalog cache. Visitors only read this manifest;
// only the verified site administrator may publish completed year snapshots.
const SUPABASE_URL = String(process.env.SUPABASE_URL || ('https://' + 'hcyuwwwwwdqzxjrfqcyf' + '.supabase' + '.co')).replace(/\\/+$/, '');
const SUPABASE_KEY = String(process.env.SUPABASE_ANON_KEY || ('sb_publishable_' + 'Y7FUvF1VdDsdbXPQpalQcA_djd2cIpU')).trim();
const CHUNK_SIZE = 4000;
const maxYear = () => Math.max(2027, new Date().getFullYear() + 1);
const reply = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30, stale-while-revalidate=300' },
  body: JSON.stringify(body)
});

async function isAdmin(event) {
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

async function getJsonWithRetry(store, key, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await store.get(key, { type: 'json', consistency: 'eventual' });
    if (value !== null && value !== undefined) return value;
    if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
  }
  return null;
}

async function catalogStore(event) {
  // This function uses Netlify's Lambda-compatible handler format.
  // Blobs must be connected to the current Lambda invocation before getStore().
  const { connectLambda, getStore } = await import('@netlify/blobs');
  connectLambda(event);
  return getStore({ name: 'vipremixestools-dropbox-catalog', consistency: 'eventual' });
}

exports.handler = async event => {
  try {
    if (event.httpMethod === 'GET') {
      const q = event.queryStringParameters || {};
      const media = String(q.media || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
      const store = await catalogStore(event);
      if (String(q.action || '').toLowerCase() === 'years') {
        const years = [];
        for (let y = maxYear(); y >= 2012; y--) {
          const meta = await store.get(media + ':' + y + ':meta', { type: 'json', consistency: 'eventual' });
          const legacy = meta ? null : await store.get(media + ':' + y, { type: 'json', consistency: 'eventual' });
          const count = Math.max(0, Number(meta && meta.count) || (legacy && Array.isArray(legacy.items) ? legacy.items.length : 0));
          if (count > 0) years.push({ year: String(y), count });
        }
        const readyData = await store.get(media + ':ready', { type: 'json', consistency: 'eventual' });
        return reply(200, { media, years, ready: !!(readyData && readyData.ready) });
      }
      const year = Number(q.year);
      if (!Number.isInteger(year) || year < 2012 || year > maxYear()) return reply(400, { error: 'Año inválido.' });
      // No bloquees años ya publicados si la sincronización global aún no terminó.
      // Así los usuarios pueden ver el catálogo disponible mientras se completan otros años.
      const ready = await store.get(media + ':ready', { type: 'json', consistency: 'eventual' });
      const meta = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'eventual' });
      // Nunca devolver un año completo: Netlify limita las respuestas Lambda a unos 6 MB.
      const offset = Math.max(0, Number.parseInt(q.offset || '0', 10) || 0);
      const limit = Math.min(1000, Math.max(1, Number.parseInt(q.limit || '1000', 10) || 1000));
      if (meta && Number.isInteger(meta.chunks)) {
        const total = Math.max(0, Number(meta.count) || 0);
        if (offset >= total) return reply(200, { media, year, items: [], total, nextOffset: null, hasMore: false, ready: !!(ready && ready.ready), updatedAt: meta.updatedAt || null });
        const firstChunk = Math.floor(offset / CHUNK_SIZE);
        const lastChunk = Math.floor(Math.min(total - 1, offset + limit - 1) / CHUNK_SIZE);
        const parts = await Promise.all(Array.from({ length: lastChunk - firstChunk + 1 }, (_, i) =>
          getJsonWithRetry(store, media + ':' + year + ':chunk:' + (firstChunk + i))
        ));
        if (parts.some(part => !part || !Array.isArray(part.items))) {
          return reply(200, { media, year, items: null, total, nextOffset: null, hasMore: false, ready: false });
        }
        const pageItems = parts.flatMap(part => part.items).slice(offset - firstChunk * CHUNK_SIZE, offset - firstChunk * CHUNK_SIZE + limit);
        const nextOffset = offset + pageItems.length;
        return reply(200, { media, year, items: pageItems, total, nextOffset: nextOffset < total ? nextOffset : null, hasMore: nextOffset < total, ready: !!(ready && ready.ready), updatedAt: meta.updatedAt || null });
      }
      const saved = await store.get(media + ':' + year, { type: 'json', consistency: 'eventual' });
      const legacyItems = saved && Array.isArray(saved.items) ? saved.items : null;
      const total = legacyItems ? legacyItems.length : 0;
      const pageItems = legacyItems ? legacyItems.slice(offset, offset + limit) : null;
      const nextOffset = pageItems && offset + pageItems.length;
      return reply(200, { media, year, items: pageItems, total, nextOffset: nextOffset !== null && nextOffset < total ? nextOffset : null, hasMore: nextOffset !== null && nextOffset < total, ready: !!(ready && ready.ready) || !!legacyItems, updatedAt: saved && saved.updatedAt || null });
    }
    if (event.httpMethod === 'POST') {
      if (!(await isAdmin(event))) return reply(403, { error: 'Solo el administrador puede actualizar el catálogo compartido.' });
      const body = JSON.parse(event.body || '{}');
      const media = String(body.media || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
      const store = await catalogStore(event);
      if (body.action === 'publish-chunk') {
        const year = Number(body.year), uploadId = String(body.uploadId || ''), index = Number(body.index), items = body.items;
        if (!Number.isInteger(year) || year < 2012 || year > maxYear() || !/^[a-zA-Z0-9_-]{8,80}$/.test(uploadId) || !Number.isInteger(index) || index < 0 || !Array.isArray(items) || items.length > 2000) return reply(400, { error: 'Bloque de publicación inválido.' });
        const roots = media === 'audio' ? ['/vipremixestools.com/audio/' + year + '/', '/vipremixestools.com/tienda/'] : ['/vipremixestools.com/video/' + year + '/'];
        for (const item of items) if (!item || typeof item.path !== 'string' || !roots.some(root => item.path.toLowerCase().startsWith(root.toLowerCase()))) return reply(400, { error: 'Ruta fuera de las carpetas autorizadas.' });
        await store.setJSON(media + ':' + year + ':stage:' + uploadId + ':' + index, { items });
        return reply(200, { ok: true, index, count: items.length });
      }
      if (body.action === 'publish-finalize') {
        const year = Number(body.year), uploadId = String(body.uploadId || ''), count = Number(body.count), chunks = Number(body.chunks);
        if (!Number.isInteger(year) || year < 2012 || year > maxYear() || !/^[a-zA-Z0-9_-]{8,80}$/.test(uploadId) || !Number.isInteger(count) || count < 0 || !Number.isInteger(chunks) || chunks < 0 || chunks > 300) return reply(400, { error: 'Finalización inválida.' });
        const staged = await Promise.all(Array.from({ length: chunks }, (_, i) => getJsonWithRetry(store, media + ':' + year + ':stage:' + uploadId + ':' + i)));
        if (staged.some(x => !x || !Array.isArray(x.items)) || staged.reduce((n, x) => n + x.items.length, 0) !== count) return reply(409, { error: 'Faltan bloques; no se publicó el año.' });
        const updatedAt = new Date().toISOString(), canonicalChunks = Math.ceil(count / CHUNK_SIZE);
        const all = staged.flatMap(x => x.items);
        for (let i = 0; i < canonicalChunks; i++) await store.setJSON(media + ':' + year + ':chunk:' + i, { items: all.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE), updatedAt });
        const previous = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'eventual' });
        for (let i = canonicalChunks; i < (previous && Number(previous.chunks) || 0); i++) await store.delete(media + ':' + year + ':chunk:' + i);
        await store.setJSON(media + ':' + year + ':meta', { chunks: canonicalChunks, count, updatedAt });
        for (let i = 0; i < chunks; i++) await store.delete(media + ':' + year + ':stage:' + uploadId + ':' + i);
        return reply(200, { ok: true, media, year, count, chunks: canonicalChunks });
      }
      if (body.action === 'publish-ready') {
        await store.setJSON(media + ':ready', { ready: true, updatedAt: new Date().toISOString() });
        return reply(200, { ok: true, media, ready: true });
      }
      const year = Number(body.year);
      const items = body.items;
      if (!Number.isInteger(year) || year < 2012 || year > maxYear()) return reply(400, { error: 'Año inválido.' });
      if (!Array.isArray(items) || items.length > 100000) return reply(400, { error: 'Contenido de catálogo inválido.' });
      const roots = media === 'audio' ? ['/vipremixestools.com/audio/' + year + '/', '/vipremixestools.com/tienda/'] : ['/vipremixestools.com/video/' + year + '/' ];
      for (const item of items) {
        if (!item || typeof item.path !== 'string' || !roots.some(root => item.path.toLowerCase().startsWith(root.toLowerCase()))) {
          return reply(400, { error: 'El catálogo contiene una ruta fuera del año autorizado.' });
        }
      }
      const updatedAt = new Date().toISOString();
      const chunks = Math.ceil(items.length / CHUNK_SIZE);
      for (let i = 0; i < chunks; i++) {
        await store.setJSON(media + ':' + year + ':chunk:' + i, {
          items: items.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE), updatedAt
        });
      }
      const previous = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'eventual' });
      for (let i = chunks; i < (previous && Number(previous.chunks) || 0); i++) {
        await store.delete(media + ':' + year + ':chunk:' + i);
      }
      await store.setJSON(media + ':' + year + ':meta', { chunks, count: items.length, updatedAt });
      return reply(200, { ok: true, media, year, count: items.length, chunks });
    }
    return reply(405, { error: 'Método no permitido.' });
  } catch (error) {
    console.error('[dropbox-shared-catalog]', error && error.message || error);
    return reply(500, { error: 'No se pudo consultar o guardar el catálogo compartido.' });
  }
};
