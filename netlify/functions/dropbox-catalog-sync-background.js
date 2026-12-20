// Dropbox catalog worker.
// First run builds the complete catalog and stores a Dropbox cursor.
// Later runs consume only changes since that cursor (including deletions).

const MAX_YEAR = Math.max(2027, new Date().getFullYear() + 1);
const YEARS = Array.from({ length: MAX_YEAR - 2012 + 1 }, (_, i) => 2012 + i);
const CATALOG_CHUNK_SIZE = 4000;
const CLASSIFICATION_VERSION = 2;
const ROOTS = {
  audio: '/vipremixestools.com/AUDIO',
  video: '/vipremixestools.com/VIDEO',
};
const VIDEO_EXT = new Set(['mp4','mov','m4v','webm','avi','mkv','mpeg','mpg','m2v','3gp','ts','mts','m2ts','vob','wmv','flv','ogv']);
const AUDIO_EXT = new Set(['mp3','wav','m4a','aac','flac','ogg']);
const MONTHS = {
  enero:1, ene:1, january:1, jan:1, febrero:2, february:2, feb:2,
  marzo:3, march:3, mar:3, abril:4, abr:4, april:4, apr:4,
  mayo:5, may:5, junio:6, jun:6, june:6, julio:7, jul:7, july:7,
  agosto:8, ago:8, august:8, aug:8, septiembre:9, setiembre:9,
  sept:9, sep:9, september:9, octubre:10, oct:10, october:10,
  noviembre:11, nov:11, november:11, diciembre:12, dic:12, dec:12, december:12
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getAccessToken() {
  const key = (process.env.DROPBOX_APP_KEY || '').trim();
  const secret = (process.env.DROPBOX_APP_SECRET || '').trim();
  const refresh = (process.env.DROPBOX_REFRESH_TOKEN || '').trim();
  if (!key || !secret || !refresh) throw new Error('Faltan DROPBOX_APP_KEY, DROPBOX_APP_SECRET o DROPBOX_REFRESH_TOKEN en Netlify.');
  const basic = Buffer.from(key + ':' + secret).toString('base64');
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh });
  const response = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error('Dropbox OAuth ' + response.status + ': ' + (data.error_description || data.error || 'No se pudo renovar el token.'));
  }
  return data.access_token;
}

async function dropboxPost(path, token, body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch('https://api.dropboxapi.com/2' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const wait = Math.min(15000, Math.max(1000, Number(response.headers.get('retry-after')) * 1000 || (attempt + 1) * 2000));
      await sleep(wait);
      continue;
    }
    const error = new Error('Dropbox API ' + response.status + ': ' + (data.error_summary || data.error || 'Error desconocido'));
    error.status = response.status;
    error.dropboxError = data.error_summary || '';
    throw error;
  }
}

async function listAllFiles(root, token) {
  console.log('[dropbox-catalog-sync-background] Baseline scan starting:', root);
  let page = await dropboxPost('/files/list_folder', token, {
    path: root, recursive: true, include_deleted: false,
    include_non_downloadable_files: false, limit: 2000
  });
  const files = [];
  let pages = 0;
  while (true) {
    for (const entry of page.entries || []) {
      if (entry['.tag'] === 'file') files.push(entry);
    }
    if (!page.has_more) break;
    if (!page.cursor) throw new Error('Dropbox indicó más resultados, pero no entregó cursor.');
    page = await dropboxPost('/files/list_folder/continue', token, { cursor: page.cursor });
    pages++;
    if (pages % 10 === 0) console.log('[dropbox-catalog-sync-background] Baseline progress:', JSON.stringify({ root, pages, filesSeen: files.length }));
    if (pages > 2000) throw new Error('Se alcanzó el límite de seguridad de páginas de Dropbox.');
  }
  return { files, cursor: page.cursor };
}

function monthFromFolder(value) {
  const raw = String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  // Primero buscar el nombre del mes: "Update 02 de diciembre" es diciembre.
  for (const [name, number] of Object.entries(MONTHS)) {
    if (new RegExp('(?:^|[^a-z])' + name + '(?:$|[^a-z])', 'i').test(raw)) return number;
  }
  // El número de una carpeta Update (p. ej. "Update 02") es un número de lote,
  // no el mes febrero. El mes se toma de la carpeta padre si está disponible.
  if (/^(?:update|updates|actualizacion|actualizaciones)\\b/i.test(raw)) return 0;
  const numeric = raw.match(/(?:^|[^0-9])(0?[1-9]|1[0-2])(?:[^0-9]|$)/);
  return numeric ? Number(numeric[1]) : 0;
}

function santoDomingoDate(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santo_Domingo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const result = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return result.year + '-' + result.month + '-' + result.day;
}

function normalizeFile(file, media) {
  const name = String(file.name || '');
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!(media === 'video' ? VIDEO_EXT : AUDIO_EXT).has(ext)) return null;
  const fullPath = String(file.path_display || file.path_lower || '');
  const parts = fullPath.split('/').filter(Boolean);
  const yearIndex = parts.findIndex(part => /^20\d{2}$/.test(part));
  const year = yearIndex >= 0 ? Number(parts[yearIndex]) : 0;
  if (!YEARS.includes(year)) return null;
  const folderParts = parts.slice(yearIndex >= 0 ? yearIndex + 1 : 0, -1);
  const month = folderParts.map(monthFromFolder).find(Boolean) || 0;
  const isUpdateFolder = folderParts.some(part => /^(?:update|updates|actualizacion|actualización)\b/i.test(String(part).trim()));
  const genre = folderParts.find(part => !monthFromFolder(part) && !/^(?:update|updates|actualizacion|actualización)\b/i.test(String(part).trim())) || (media === 'video' ? 'Video' : 'Audio');
  return {
    id: file.id, path: file.path_lower || file.path_display, name,
    label: name.replace(/\.[^.]+$/, ''), ext, size: file.size || 0,
    modified: file.server_modified || '', added: '', is_update: isUpdateFolder, genre, year: String(year), month,
    video: media === 'video'
  };
}

async function writeYear(store, media, year, items) {
  items.sort((a, b) => String(b.modified || '').localeCompare(String(a.modified || '')));
  const updatedAt = new Date().toISOString();
  const chunks = Math.ceil(items.length / CATALOG_CHUNK_SIZE);
  for (let i = 0; i < chunks; i++) {
    await store.setJSON(media + ':' + year + ':chunk:' + i, {
      items: items.slice(i * CATALOG_CHUNK_SIZE, (i + 1) * CATALOG_CHUNK_SIZE),
      updatedAt
    });
  }
  const previous = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'strong' });
  for (let i = chunks; i < (previous && Number(previous.chunks) || 0); i++) {
    await store.delete(media + ':' + year + ':chunk:' + i);
  }
  await store.setJSON(media + ':' + year + ':meta', { chunks, count: items.length, updatedAt });
}

async function readYear(store, media, year) {
  const meta = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'strong' });
  const items = [];
  for (let i = 0; i < (meta && Number(meta.chunks) || 0); i++) {
    const chunk = await store.get(media + ':' + year + ':chunk:' + i, { type: 'json', consistency: 'strong' });
    if (chunk && Array.isArray(chunk.items)) items.push(...chunk.items);
  }
  return items;
}

async function fullSyncMedia(media, token, store) {
  console.log('[dropbox-catalog-sync-background] Full baseline started:', media, ROOTS[media]);
  const { files, cursor } = await listAllFiles(ROOTS[media], token);
  console.log('[dropbox-catalog-sync-background] Dropbox listing finished:', JSON.stringify({ media, files: files.length }));
  const byYear = new Map(YEARS.map(year => [year, []]));
  for (const file of files) {
    const item = normalizeFile(file, media);
    if (item) byYear.get(Number(item.year)).push(item);
  }
  for (const year of YEARS) {
    const list = byYear.get(year);
    const previous = await readYear(store, media, year).catch(() => []);
    const previousById = new Map(previous.filter(x => x && x.id).map(x => [x.id, x]));
    for (const item of list) {
      const old = previousById.get(item.id);
      if (old && old.added) {
        item.added = old.added;
      } else if (!old && item.is_update) {
        // A file first discovered during a full rebuild is a newly indexed Update item.
        // Use today's Santo Domingo date, never Dropbox server_modified, for its visible date.
        item.added = santoDomingoDate(new Date());
      }
    }
    // TIENDA ya no se usa: lo que no venga de AUDIO/VIDEO se descarta.
    await writeYear(store, media, year, list);
    console.log('[dropbox-catalog-sync-background] Year saved:', JSON.stringify({ media, year, count: list.length }));
  }
  await store.setJSON(media + ':lastFull', { at: new Date().toISOString() });
  await store.setJSON(media + ':classificationVersion', { version: CLASSIFICATION_VERSION });
  await store.setJSON(media + ':ready', {
    ready: true, updatedAt: new Date().toISOString(), totalFiles: files.length
  });
  // Save cursor only after the complete catalog has been written successfully.
  if (cursor) await store.set(media + ':cursor', cursor);
  return { media, mode: 'full-baseline', scanned: files.length, years: YEARS.length };
}

function yearFromPath(path) {
  const parts = String(path || '').split('/').filter(Boolean);
  const part = parts.find(value => /^20\d{2}$/.test(value));
  const year = Number(part || 0);
  return YEARS.includes(year) ? year : 0;
}

async function incrementalSyncMedia(media, token, store) {
  const classification = await store.get(media + ':classificationVersion', { type: 'json', consistency: 'strong' });
  if (!classification || Number(classification.version) !== CLASSIFICATION_VERSION) {
    console.log('[dropbox-catalog-sync-background] Catalog classification changed; rebuilding:', media);
    return fullSyncMedia(media, token, store);
  }
  const cursor = await store.get(media + ':cursor');
  const lastFull = await store.get(media + ':lastFull', { type: 'json', consistency: 'strong' });
  const fullAge = lastFull && lastFull.at ? Date.now() - Date.parse(lastFull.at) : Infinity;
  if (cursor && !(fullAge < 7 * 24 * 3600 * 1000)) {
    console.log('[dropbox-catalog-sync-background] Weekly full rebuild to clear stale entries:', media);
    return fullSyncMedia(media, token, store);
  }
  if (!cursor) {
    console.log('[dropbox-catalog-sync-background] No cursor; full baseline required:', media);
    return fullSyncMedia(media, token, store);
  }
  console.log('[dropbox-catalog-sync-background] Incremental sync started:', media);

  let page;
  try {
    page = await dropboxPost('/files/list_folder/continue', token, { cursor });
  } catch (error) {
    // An expired/invalid cursor requires one safe full baseline rebuild.
    if (/reset|invalid|cursor/i.test(String(error.dropboxError || error.message))) {
      console.warn('[dropbox-catalog] Cursor reset for ' + media + '; rebuilding baseline.');
      await store.delete(media + ':cursor');
      return fullSyncMedia(media, token, store);
    }
    throw error;
  }

  const changes = [];
  let pages = 0;
  while (true) {
    changes.push(...(page.entries || []));
    if (!page.has_more) break;
    if (!page.cursor) throw new Error('Dropbox indicó más cambios, pero no entregó cursor.');
    page = await dropboxPost('/files/list_folder/continue', token, { cursor: page.cursor });
    pages++;
    if (pages > 2000) throw new Error('Se alcanzó el límite de seguridad de páginas de cambios.');
  }

  const touchedYears = new Set();
  const updates = new Map();
  for (const entry of changes) {
    const path = entry.path_lower || entry.path_display || '';
    const year = yearFromPath(path);
    if (year) touchedYears.add(year);
    else if (entry['.tag'] === 'deleted') YEARS.forEach(y => touchedYears.add(y));
    if (entry['.tag'] === 'file') {
      const item = normalizeFile(entry, media);
      if (item) {
        const itemYear = Number(item.year);
        touchedYears.add(itemYear);
        if (!updates.has(itemYear)) updates.set(itemYear, []);
        updates.get(itemYear).push(item);
      }
    }
  }

  let changedFiles = 0;
  for (const year of touchedYears) {
    const current = await readYear(store, media, year);
    const byPath = new Map(current.map(item => [String(item.path || '').toLowerCase(), item]));
    const byId = new Map(current.filter(item => item.id).map(item => [item.id, item]));
    for (const entry of changes) {
      const path = String(entry.path_lower || entry.path_display || '').toLowerCase();
      const entryYear = yearFromPath(path);
      if (entryYear ? entryYear !== year : entry['.tag'] !== 'deleted') continue;
      if (entry['.tag'] === 'deleted') {
        if (byPath.delete(path)) changedFiles++;
        // Si era una carpeta, Dropbox solo avisa de la carpeta: hay que quitar todo lo que tenía dentro.
        const prefix = path + '/';
        for (const key of Array.from(byPath.keys())) {
          if (key.startsWith(prefix)) { byPath.delete(key); changedFiles++; }
        }
        continue;
      }
      if (entry['.tag'] === 'file') {
        const normalized = normalizeFile(entry, media);
        if (!normalized) {
          if (byPath.delete(path)) changedFiles++;
          continue;
        }
        const old = byId.get(normalized.id);
        // Los cambios detectados en carpetas Update reciben la fecha actual de Santo Domingo.
        // No se usa server_modified de Dropbox como fecha visible del catálogo.
        if (normalized.is_update) normalized.added = santoDomingoDate(new Date());
        else if (old && old.added) normalized.added = old.added;
        if (old && old.path && old.path.toLowerCase() !== String(normalized.path).toLowerCase()) {
          byPath.delete(old.path.toLowerCase());
        }
        byPath.set(String(normalized.path).toLowerCase(), normalized);
        changedFiles++;
      }
    }
    await writeYear(store, media, year, Array.from(byPath.values()));
  }

  // Advance only after all changed years have been persisted.
  if (page.cursor) await store.set(media + ':cursor', page.cursor);
  let totalFiles = 0;
  for (const year of YEARS) {
    const meta = await store.get(media + ':' + year + ':meta', { type: 'json', consistency: 'strong' });
    totalFiles += Number(meta && meta.count || 0);
  }
  await store.setJSON(media + ':ready', {
    ready: true, updatedAt: new Date().toISOString(), totalFiles, incremental: true
  });
  return { media, mode: 'incremental', changes: changes.length, changedFiles, pages: pages + 1, yearsUpdated: touchedYears.size };
}

const crypto = require('crypto');

function authorized(event) {
  const expected = (process.env.DROPBOX_REFRESH_TOKEN || '').trim();
  const headers = event.headers || {};
  const auth = headers.authorization || headers.Authorization || '';
  const supplied = auth.replace(/^Bearer\s+/i, '').trim();
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.handler = async event => {
  console.log('[dropbox-catalog-sync-background] Invocation received.');
  if (!authorized(event)) {
    console.error('[dropbox-catalog-sync-background] Authorization failed.');
    return { statusCode: 403, body: 'Forbidden' };
  }
  const startedAt = Date.now();
  try {
    console.log('[dropbox-catalog-sync-background] Refreshing Dropbox access token.');
    const token = await getAccessToken();
    console.log('[dropbox-catalog-sync-background] Dropbox token ready; opening catalog store.');
    const { getStore } = await import('@netlify/blobs');
    const store = getStore({ name: 'vipremixestools-dropbox-catalog', consistency: 'strong' });

    // A short-lived guard reduces duplicate work when Dropbox batches notifications.
    const lockKey = 'sync:lock';
    const existingLock = await store.get(lockKey, { type: 'json', consistency: 'strong' });
    if (existingLock && existingLock.until > Date.now()) {
      console.log('[dropbox-catalog-sync-background] Another sync is already running.');
      return { statusCode: 200, body: JSON.stringify({ ok: true, skipped: 'sync-in-progress' }) };
    }
    await store.setJSON(lockKey, { until: Date.now() + 25 * 60 * 1000 });
    try {
      const audio = await incrementalSyncMedia('audio', token, store);
      const video = await incrementalSyncMedia('video', token, store);
      console.log('[dropbox-catalog-sync-background] Complete', JSON.stringify({ audio, video, durationMs: Date.now() - startedAt }));
      return { statusCode: 200, body: JSON.stringify({ ok: true, audio, video }) };
    } finally {
      await store.delete(lockKey);
    }
  } catch (error) {
    console.error('[dropbox-catalog-sync-background] Failed:', error && error.message || error);
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: error && error.message || 'Sync failed' }) };
  }
};
