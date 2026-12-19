// Background worker for full Dropbox catalog synchronization.
// Invoked only by the hourly scheduled starter; visitors never scan Dropbox.

const YEARS = Array.from({ length: 16 }, (_, i) => 2012 + i);
const CATALOG_CHUNK_SIZE = 4000;
const ROOTS = {
  audio: '/vipremixestools.com/Audio',
  video: '/vipremixestools.com/Video',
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
    throw new Error('Dropbox API ' + response.status + ': ' + (data.error_summary || data.error || 'Error desconocido'));
  }
}

async function listAllFiles(root, token) {
  let page = await dropboxPost('/files/list_folder', token, {
    path: root, recursive: true, include_deleted: false,
    include_non_downloadable_files: false, limit: 2000
  });
  const files = [];
  let pages = 0;
  while (true) {
    pages++;
    for (const entry of page.entries || []) {
      if (entry['.tag'] === 'file') files.push(entry);
    }
    if (!page.has_more) break;
    if (!page.cursor) throw new Error('Dropbox indicó más resultados, pero no entregó cursor.');
    page = await dropboxPost('/files/list_folder/continue', token, { cursor: page.cursor });
    if (pages > 200) throw new Error('Se alcanzó el límite de seguridad de páginas de Dropbox.');
  }
  return files;
}

function monthFromFolder(value) {
  const raw = String(value || '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
  // Prefer the written month name: "Update 02 diciembre" means December, not February.
  for (const [name, number] of Object.entries(MONTHS)) {
    if (new RegExp('(?:^|[^a-z])' + name + '(?:$|[^a-z])', 'i').test(raw)) return number;
  }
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
  const yearIndex = parts.findIndex(part => /^20\\d{2}$/.test(part));
  const year = yearIndex >= 0 ? Number(parts[yearIndex]) : 0;
  if (!YEARS.includes(year)) return null;
  const folderParts = parts.slice(yearIndex >= 0 ? yearIndex + 1 : 0, -1);
  const month = folderParts.map(monthFromFolder).find(Boolean) || 0;
  const isUpdateFolder = folderParts.some(part => /^(?:update|updates|actualizacion|actualización)\\b/i.test(String(part).trim()));
  const genre = folderParts.find(part => !monthFromFolder(part) && !/^(?:update|updates|actualizacion|actualización)\\b/i.test(String(part).trim())) || (media === 'video' ? 'Video' : 'Audio');
  const uploadDate = santoDomingoDate(file.server_modified) || (isUpdateFolder ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(new Date()) : '');
  return {
    id: file.id, path: file.path_lower || file.path_display, name,
    label: name.replace(/\\.[^.]+$/, ''), ext, size: file.size || 0,
    modified: file.server_modified || '', added: isUpdateFolder ? uploadDate : '', genre, year: String(year), month,
    video: media === 'video'
  };
}

async function syncMedia(media, token, store) {
  const root = ROOTS[media];
  const files = await listAllFiles(root, token);
  const byYear = new Map(YEARS.map(year => [year, []]));
  for (const file of files) {
    const item = normalizeFile(file, media);
    if (item) byYear.get(Number(item.year)).push(item);
  }
  for (const year of YEARS) {
    const items = byYear.get(year);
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
  await store.setJSON(media + ':ready', {
    ready: true, updatedAt: new Date().toISOString(), totalFiles: files.length
  });
  return { media, scanned: files.length, years: YEARS.length };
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
  if (!authorized(event)) return { statusCode: 403, body: 'Forbidden' };
  const startedAt = Date.now();
  try {
    const token = await getAccessToken();
    const { getStore } = await import('@netlify/blobs');
    const store = getStore({ name: 'vipremixestools-dropbox-catalog', consistency: 'strong' });
    const audio = await syncMedia('audio', token, store);
    const video = await syncMedia('video', token, store);
    console.log('[dropbox-catalog-sync-background] Complete', JSON.stringify({ audio, video, durationMs: Date.now() - startedAt }));
    return { statusCode: 200, body: JSON.stringify({ ok: true, audio, video }) };
  } catch (error) {
    console.error('[dropbox-catalog-sync-background] Failed:', error && error.message || error);
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: error && error.message || 'Sync failed' }) };
  }
};
