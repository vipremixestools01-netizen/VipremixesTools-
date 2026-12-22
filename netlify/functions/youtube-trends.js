// netlify/functions/youtube-trends.js
// Busca videos musicales publicados en los últimos 3 meses y con más vistas
// en YouTube para República Dominicana. Compara sus títulos con los remixes.
// La API key permanece en el servidor: process.env.YOUTUBE_API_KEY.
const YT_SEARCH_ENDPOINT = 'https://www.googleapis.com/youtube/v3/search';
const YT_VIDEOS_ENDPOINT = 'https://www.googleapis.com/youtube/v3/videos';

function normalize(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .replace(/\\.(mp3|wav|m4a|aac|flac|ogg)$/i, '')
    .replace(/\\[[^\\]]*\\]|\\([^)]*\\)/g, ' ')
    .replace(/\\b(official|video|audio|lyric|lyrics|visualizer|remix|edit|intro|outro|clean|dirty|extended|short|version|dj|bootleg|mashup|rework|mix|202[0-9]|19[0-9]{2})\\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim();
}

function candidates(title) {
  const raw = String(title || '').replace(/\\.(mp3|wav|m4a|aac|flac|ogg)$/i, '');
  const parts = raw.split(/\\s[-–—|]\\s/).map(x => normalize(x)).filter(x => x.length >= 4);
  const whole = normalize(raw);
  return [...new Set([whole, ...parts])].filter(x => x.length >= 4);
}

function isMatch(trackTitle, videoTitle) {
  const tracks = candidates(trackTitle);
  const video = candidates(videoTitle);
  for (const a of tracks) for (const b of video) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) >= 8 && (a.includes(b) || b.includes(a))) return true;
  }
  return false;
}

exports.handler = async function(event) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido.' }) };
  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) return { statusCode: 500, headers, body: JSON.stringify({ error: 'Falta configurar YOUTUBE_API_KEY en Netlify.' }) };

  try {
    const payload = JSON.parse(event.body || '{}');
    const items = Array.isArray(payload.items) ? payload.items.slice(0, 25000) : [];
    if (!items.length) return { statusCode: 200, headers, body: JSON.stringify({ matches: [], checked: 0 }) };

    // Tres meses calendario hacia atrás, calculados en cada consulta.
    const publishedAfter = new Date();
    publishedAfter.setUTCMonth(publishedAfter.getUTCMonth() - 3);
    const publishedAfterISO = publishedAfter.toISOString();

    const searchUrl = new URL(YT_SEARCH_ENDPOINT);
    searchUrl.search = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      order: 'viewCount',
      publishedAfter: publishedAfterISO,
      regionCode: 'DO',
      videoCategoryId: '10',
      maxResults: '50',
      key: apiKey
    }).toString();

    const searchResponse = await fetch(searchUrl.toString());
    const searchData = await searchResponse.json();
    if (!searchResponse.ok) {
      const reason = searchData && searchData.error && searchData.error.message ? searchData.error.message : 'YouTube API respondió ' + searchResponse.status;
      return { statusCode: 502, headers, body: JSON.stringify({ error: reason }) };
    }

    const videoIds = (searchData.items || [])
      .map(v => v.id && v.id.videoId)
      .filter(Boolean);
    if (!videoIds.length) {
      return { statusCode: 200, headers, body: JSON.stringify({ matches: [], checked: 0, region: 'DO', publishedAfter: publishedAfterISO }) };
    }

    const detailsUrl = new URL(YT_VIDEOS_ENDPOINT);
    detailsUrl.search = new URLSearchParams({
      part: 'snippet,statistics',
      id: videoIds.join(','),
      key: apiKey
    }).toString();
    const detailsResponse = await fetch(detailsUrl.toString());
    const detailsData = await detailsResponse.json();
    if (!detailsResponse.ok) {
      const reason = detailsData && detailsData.error && detailsData.error.message ? detailsData.error.message : 'YouTube API respondió ' + detailsResponse.status;
      return { statusCode: 502, headers, body: JSON.stringify({ error: reason }) };
    }

    const videos = (detailsData.items || []).map(v => ({
      title: v.snippet && v.snippet.title || '',
      views: Number(v.statistics && v.statistics.viewCount) || 0,
      publishedAt: v.snippet && v.snippet.publishedAt || ''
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
        matches.push({ id, views: hit.views, youtubeTitle: hit.title, publishedAt: hit.publishedAt });
      }
    }
    matches.sort((a, b) => b.views - a.views);
    return {
      statusCode: 200,
      headers: { ...headers, 'Cache-Control': 'public, max-age=1800' },
      body: JSON.stringify({ matches, checked: videos.length, region: 'DO', publishedAfter: publishedAfterISO, windowMonths: 3 })
    };
  } catch (error) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: error.message || 'Error consultando YouTube.' }) };
  }
};
