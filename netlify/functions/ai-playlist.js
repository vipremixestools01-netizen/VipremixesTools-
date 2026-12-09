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
    key: String(t.key || ""), camelot: String(t.camelot || ""), popularity: Number(t.popularity) || 0
  })) : [];
  const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (genre) tracks = tracks.filter(t => normalize(t.genre) === normalize(genre));
  tracks.sort((a, b) => style === "bpm"
    ? (Number(Boolean(b.bpm && b.camelot)) - Number(Boolean(a.bpm && a.camelot))) || (b.popularity - a.popularity)
    : (b.popularity - a.popularity));
  tracks = tracks.slice(0, 350);

  let referenceTracks = [];
  let chartSource = "Deezer Global Top Tracks";
  let yearGuidance = "Sin año seleccionado: usa el Top Global de Deezer como señal de popularidad actual.";
  try {
    if (Array.isArray(body.referenceTracks)) {
      referenceTracks = body.referenceTracks.slice(0, 200).map((t, i) => ({
        rank: Number(t.rank) || i + 1, title: String(t.title || ""), artist: String(t.artist || ""),
        genre: String(t.genre || ""), unique_dj_support: Number(t.unique_dj_support) || 0,
        tracklist_plays: Number(t.tracklist_plays) || 0, url: String(t.url || "")
      })).filter(t => t.title);
      chartSource = String(body.chartSource || (year ? (Number(year) > new Date().getFullYear() ? "1001Tracklists Trending Chart" : "1001Tracklists DJ Annual Chart") : "Deezer Global Top Tracks"));
      yearGuidance = Number(year) > new Date().getFullYear()
        ? "El año es futuro: las tendencias actuales son solo una proyección para 2027, no éxitos confirmados."
        : year ? "El año filtra únicamente el chart histórico de DJ. No filtres los remixes por fecha; prioriza el puesto y el apoyo de DJs distintos."
        : "Usa el Top Global de Deezer como referencia.";
    } else if (year) {
      const apiKey = process.env.APISH_API_KEY;
      if (!apiKey) return json(503, { error: "Para buscar éxitos históricos y apoyo de DJs, agrega APISH_API_KEY en Netlify. Es la API de charts de 1001Tracklists; el selector de año no filtra las fechas de tus remixes." });
      const isForecast = Number(year) > new Date().getFullYear();
      // API.SH pagina los charts con next_page; "limit" no es un parámetro
      // documentado para este endpoint. Reunimos hasta 200 temas para que la
      // comparación no se limite a las primeras 20 posiciones.
      let page = 1;
      const seenChartTracks = new Set();
      while (page && page <= 20 && referenceTracks.length < 200) {
        const params = new URLSearchParams({ chart: isForecast ? "trending" : "annual", page: String(page) });
        if (!isForecast) params.set("year", year);
        const chartRes = await fetch("https://api.api.sh/1001tracklists/v1/charts?" + params.toString(), {
          headers: { "x-api-key": apiKey, Accept: "application/json" }
        });
        const chartData = await chartRes.json().catch(() => ({}));
        if (!chartRes.ok || chartData.success === false) return json(502, { error: chartData.error || "No se pudo consultar el ranking histórico de DJs." });
        const pageTracks = Array.isArray(chartData.tracks) ? chartData.tracks : [];
        pageTracks.forEach((t, i) => {
          const title = String(t.title || "");
          const artist = String(t.artist || "");
          const identity = String(t.id || (artist + "|" + title)).toLowerCase();
          if (!title || seenChartTracks.has(identity)) return;
          seenChartTracks.add(identity);
          referenceTracks.push({
            rank: Number(t.rank) || referenceTracks.length + 1, title, artist,
            genre: String(t.genre || ""), unique_dj_support: Number(t.unique_dj_support) || 0,
            tracklist_plays: Number(t.tracklist_plays) || 0, url: String(t.url || "")
          });
        });
        const nextPage = Number(chartData.next_page);
        page = Number.isInteger(nextPage) && nextPage > page ? nextPage : 0;
      }
      referenceTracks = referenceTracks.slice(0, 200);
      if (!referenceTracks.length) return json(502, { error: "La fuente no devolvió canciones para ese año. Prueba otro año." });
      chartSource = isForecast ? "1001Tracklists Trending Chart" : "1001Tracklists DJ Annual Chart";
      yearGuidance = isForecast
        ? "El año solicitado es futuro. Usa las tendencias actuales solo como proyección orientativa para 2027; no afirmes que son éxitos confirmados de 2027 ni inventes datos futuros."
        : "Usa exclusivamente el ranking anual histórico indicado como referencia del año seleccionado. Prioriza el puesto y unique_dj_support (cantidad de DJs distintos que tocaron cada tema). El año se refiere a la investigación musical, NUNCA a las fechas de los remixes del catálogo.";
    } else {
      const chartRes = await fetch("https://api.deezer.com/chart/0/tracks?limit=100");
      if (!chartRes.ok) throw new Error("No se pudo consultar el Top Global de Deezer.");
      const chartData = await chartRes.json();
      referenceTracks = (chartData.data || []).map((t, i) => ({
        rank: t.rank || i + 1, title: t.title, artist: t.artist?.name || "", unique_dj_support: 0
      }));
    }
    if (body.mode === "reference") return json(200, { referenceTracks, chartSource, year, forecast: Number(year) > new Date().getFullYear() });
    if (!tracks.length) return json(200, { playlist: [], referenceTracks, chartSource, year, message: "No hay canciones de ese género en tu catálogo." });
    const prompt = {
      genre: genre || "Todos los géneros",
      year: year || "Cualquier año",
      count,
      style,
      source: chartSource,
      yearGuidance,
      guidance: style === "bpm" ? "Dentro de los temas del catálogo que correspondan musicalmente a la referencia, prioriza compatibilidad de BPM y tonalidad." : style === "recent" ? "Prioriza las canciones con mejor encaje con el ranking y apoyo DJ; no uses fechas del catálogo para descartar canciones." : "Prioriza los éxitos mejor posicionados y con mayor apoyo DJ.",
      referenceTracks: referenceTracks.slice(0, 200),
      vipCatalog: tracks.map(t => ({ id: t.id, title: t.title, artist: t.artist, remixer: t.remixer, genre: t.genre, bpm: t.bpm, key: t.key, camelot: t.camelot, popularity: t.popularity }))
    };
    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + aiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: 'Eres curador musical profesional para DJs. Compara la referencia musical del año con el catálogo VIP completo que recibes (sin filtrar por año de lanzamiento del remix). Selecciona únicamente canciones del catálogo que correspondan a los éxitos de referencia, usando título y artista para identificar coincidencias. Prioriza el ranking y el apoyo de DJs cuando estén disponibles. Respeta el género seleccionado y no repitas canciones. Si el año es futuro, presenta la selección como proyección, no como datos confirmados. Responde solo JSON: {"playlist":[{"id":"ID exacto del catálogo","reason":"motivo breve"}]}. Solo puedes elegir IDs presentes en vipCatalog; nunca inventes canciones ni IDs.' },
          { role: "user", content: JSON.stringify(prompt) }
        ]
      })
    });
    const result = await aiRes.json();
    if (!aiRes.ok) return json(502, { error: result.error?.message || "Error del servicio de IA." });
    const parsed = JSON.parse(result.choices?.[0]?.message?.content || "{}");
    const allowed = new Set(tracks.map(t => String(t.id)));
    const playlist = (Array.isArray(parsed.playlist) ? parsed.playlist : []).filter(x => allowed.has(String(x.id))).filter((x, i, a) => a.findIndex(y => String(y.id) === String(x.id)) === i).slice(0, count).map(x => ({ id: String(x.id), reason: String(x.reason || "Selección VIP AI").slice(0, 160) }));
    return json(200, { playlist, referenceTracks, chartSource, year, forecast: Number(year) > new Date().getFullYear() });
  } catch (error) {
    return json(502, { error: String(error.message || "No se pudo generar la playlist.").slice(0, 300) });
  }
};