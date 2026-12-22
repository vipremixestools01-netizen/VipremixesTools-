// netlify/functions/youtube-trends.js
// Consulta los videos musicales populares de YouTube en República Dominicana
// y devuelve únicamente remixes cuyo título coincide con una canción de esa lista.
// La API key permanece en el servidor: process.env.YOUTUBE_API_KEY.
// Endpoint esperado: /.netlify/functions/youtube-trends
const YT_ENDPOINT = 'https://www.googleapis.com/youtube/v3/videos';

function normalize(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.(mp3|wav|m4a|aac|flac|ogg)$/i, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(official|video|audio|lyric|lyrics|visualizer|remix|edit|intro|outro|clean|dirty|extended|short|version|dj|bootleg|mashup|rework|mix|202[0-9]|19[0-9]{2})\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function candidates(title) {
  const raw = String(title || '').replace(/\.(mp3|wav|m4a|aac|flac|ogg)$/i, '');
  const parts = raw.split(/\s[-–—|]\s/).map(x => normalize(x)).filter(x => x.length >= 4);
  const whole = normalize(raw);
  return [...new Set([whole, ...parts])].filter(x => x.length >= 4);
}

function isMatch(trackTitle, videoTitle) {
  const tracks = candidates(trackTitle);
  const video = candidates(videoTitle);
  for (const a of tracks) for (const b of video) {
    if (a === b) return true;
    // Solo acepta coincidencias por frase completa; evita emparejar palabras sueltas.
    if (Math.min(a.length, b.length) >= 8 && (a.includes(b) || b.includes(a))) return true;
  }
  return false;
}

exports.handler = async function(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }, body: '' };
  }
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: JSON.stringify({ error: 'Método no permitido.' }) };
  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) return { statusCode: 500, body: JSON.stringify({ error: 'Falta configurar YOUTUBE_API_KEY en Netlify.' }) };
  try {
    const payload = JSON.parse(event.body || '{}');
    const items = Array.isArray(payload.items) ? payload.items.slice(0, 25000) : [];
    if (!items.length) return { statusCode: 200, body: JSON.stringify({ matches: [], checked: 0 }) };
    const url = new URL(YT_ENDPOINT);
    url.search = new URLSearchParams({
      part: 'snippet,statistics',
      chart: 'mostPopular',
      regionCode: 'DO',
      videoCategoryId: '10',
      maxResults: '50',
      key: apiKey
    }).toString();
    const response = await fetch(url.toString());
    const data = await response.json();
    if (!response.ok) {
      const reason = data && data.error && data.error.message ? data.error.message : 'YouTube API respondió ' + response.status;
      return { statusCode: 502, body: JSON.stringify({ error: reason }) };
    }
    const videos = (data.items || []).map(v => ({
      title: v.snippet && v.snippet.title || '',
      views: Number(v.statistics && v.statistics.viewCount) || 0
    }));
    const matches = [];
    const seen = new Set();
    for (const item of items) {
      const id = String(item && item.id || '');
      const title = String(item && item.title || '');
      if (!id || !title || seen.has(id)) continue;
      const hit = videos.find(v => isMatch(title, v.title));
      if (hit) {
        seen.add(id);
        matches.push({ id, views: hit.views, youtubeTitle: hit.title });
      }
    }
    matches.sort((a, b) => b.views - a.views);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1800' },
      body: JSON.stringify({ matches, checked: videos.length, region: 'DO' })
    };
  } catch (error) {
    return { statusCode: 500, body: JSON.stringify({ error: error.message || 'Error consultando YouTube.' }) };
  }
};
