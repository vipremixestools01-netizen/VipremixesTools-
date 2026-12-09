// Secure server-side VIP AI Playlist endpoint.
const json = (statusCode, data) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(data) });
exports.handler = async event => {
  if (event.httpMethod !== "POST") return json(405, { error: "Usa POST." });
  const token = String(event.headers?.authorization || event.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return json(401, { error: "Inicia sesión para crear una playlist." });
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return json(503, { error: "Configura SUPABASE_URL y SUPABASE_ANON_KEY en Netlify." });
  const valid = await fetch(supabaseUrl.replace(/\/+$/, "") + "/auth/v1/user", { headers: { apikey: supabaseKey, Authorization: "Bearer " + token } });
  if (!valid.ok) return json(401, { error: "La sesión expiró. Vuelve a iniciar sesión." });
  const aiKey = process.env.OPENAI_API_KEY;
  if (!aiKey) return json(503, { error: "Falta OPENAI_API_KEY en las variables privadas de Netlify." });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (_) { return json(400, { error: "Solicitud inválida." }); }
  const genre = String(body.genre || "").slice(0, 80);
  const count = Math.min(100, Math.max(10, Number(body.count) || 50));
  const style = ["popular", "recent", "bpm"].includes(body.style) ? body.style : "popular";
  const year = /^(201[4-9]|202[0-7])$/.test(String(body.year || "")) ? String(body.year) : "";
  let tracks = Array.isArray(body.tracks) ? body.tracks.filter(t => t && t.id && t.title).map(t => ({
    id: String(t.id), title: String(t.title || ""), artist: String(t.artist || ""),
    remixer: String(t.remixer || ""), genre: String(t.genre || ""), bpm: Number(t.bpm) || null,
    key: String(t.key || ""), camelot: String(t.camelot || ""), popularity: Number(t.popularity) || 0,
    releaseDate: String(t.releaseDate || ""), date: String(t.date || "")
  })) : [];
  const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (genre) tracks = tracks.filter(t => normalize(t.genre) === normalize(genre));
  if (year) tracks = tracks.filter(t => String(t.releaseDate || t.date || "").match(/(?:19|20)\\d{2}/)?.[0] === year);
  if (!tracks.length) return json(200, { playlist: [], missing: [], message: "No hay canciones de ese género en tu catálogo." });
  const dateOf = t => t.releaseDate || t.date || "";
  tracks.sort((a, b) => style === "recent"
    ? dateOf(b).localeCompare(dateOf(a))
    : style === "bpm"
      ? (Number(Boolean(b.bpm && b.camelot)) - Number(Boolean(a.bpm && a.camelot))) || (b.popularity - a.popularity)
      : (b.popularity - a.popularity) || dateOf(b).localeCompare(dateOf(a)));
  tracks = tracks.slice(0, 350);
  try {
    const chartRes = await fetch("https://api.deezer.com/chart/0/tracks?limit=100");
    if (!chartRes.ok) throw new Error("No se pudo consultar el Top Global de Deezer.");
    const chartData = await chartRes.json();
    const chart = (chartData.data || []).map((t, i) => ({ rank: t.rank || i + 1, title: t.title, artist: t.artist?.name || "" }));
    const prompt = {
      genre: genre || "Todos los géneros",
      year: year || "Cualquier año",
      count,
      style,
      guidance: style === "bpm" ? "Ordena para mezclar con BPM y tonalidades compatibles cuando existan." : style === "recent" ? "Prioriza lanzamientos recientes." : "Prioriza éxitos y popularidad.",
      deezerGlobalTop: year ? [] : chart,
      vipCatalog: tracks.map(t => ({ id: String(t.id), title: t.title, artist: t.artist, remixer: t.remixer, genre: t.genre, bpm: t.bpm, key: t.key, camelot: t.camelot, popularity: t.popularity, releaseDate: t.releaseDate }))
    };
    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + aiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: 'Eres curador musical para DJs. Si se indica un año, selecciona únicamente canciones cuya fecha del catálogo corresponda a ese año. Responde solo JSON: {"playlist":[{"id":"ID exacto del catálogo","reason":"motivo breve"}]}. Solo puedes elegir IDs presentes en vipCatalog; nunca inventes canciones ni IDs. Respeta el género y no repitas canciones.' },
          { role: "user", content: JSON.stringify(prompt) }
        ]
      })
    });
    const result = await aiRes.json();
    if (!aiRes.ok) return json(502, { error: result.error?.message || "Error del servicio de IA." });
    const parsed = JSON.parse(result.choices?.[0]?.message?.content || "{}");
    const allowed = new Set(tracks.map(t => String(t.id)));
    const playlist = (Array.isArray(parsed.playlist) ? parsed.playlist : []).filter(x => allowed.has(String(x.id))).filter((x, i, a) => a.findIndex(y => String(y.id) === String(x.id)) === i).slice(0, count).map(x => ({ id: String(x.id), reason: String(x.reason || "Selección VIP AI").slice(0, 160) }));
    const missing = chart.filter(hit => !tracks.some(t => {
      const titleA = String(hit.title || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\\s+/).filter(Boolean);
      const titleB = String(t.title || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\\s+/).filter(Boolean);
      const common = titleA.filter(w => titleB.includes(w)).length;
      return titleA.length && titleB.length && common / Math.max(titleA.length, titleB.length) >= 0.65;
    })).slice(0, 20);
    return json(200, { playlist, missing, chartSource: "Deezer Global Top Tracks" });
  } catch (error) {
    return json(502, { error: String(error.message || "No se pudo generar la playlist.").slice(0, 300) });
  }
};