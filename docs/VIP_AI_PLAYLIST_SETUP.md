# VIP AI Playlist — configuración de Netlify

La función `netlify/functions/ai-playlist.js` necesita estas variables en el sitio de Netlify:

- `OPENAI_API_KEY`: clave privada de API de OpenAI.
- `SUPABASE_URL`: URL del proyecto Supabase que autentica las sesiones.
- `SUPABASE_ANON_KEY`: clave publicable/anon del mismo proyecto.
- `APISH_API_KEY`: clave privada de API.SH para consultar los charts de DJ de 1001Tracklists cuando se selecciona un año.
- `OPENAI_MODEL` (opcional): modelo compatible con Chat Completions. Por defecto: `gpt-4o-mini`.

## Archivo de entorno

El repositorio incluye `.env.example` con los nombres de todas las variables necesarias. Para desarrollo local, copia ese archivo como `.env` y completa los valores reales. `.env` está excluido de Git mediante `.gitignore`; nunca subas claves reales al repositorio.

## Configuración en Netlify

1. Abre el sitio de VIP Remixes Tools en Netlify.
2. Entra en **Site configuration → Environment variables**.
3. Agrega las variables indicadas. No pongas claves privadas en GitHub ni en `index.html`.
4. Confirma que Supabase URL y la clave publicable correspondan al proyecto que utiliza actualmente la web.
5. Para usar playlists por año, crea una clave en API.SH y guárdala como `APISH_API_KEY` en Netlify. La consulta de charts tiene un costo de créditos por llamada según el plan de API.SH.
6. Ejecuta un nuevo deploy para que la función reciba las variables.

## Funcionamiento

- Sin año seleccionado, la función usa Deezer Global Top Tracks como referencia.
- Con un año entre 2014 y 2026, consulta el chart anual de 1001Tracklists. El ranking anual utiliza el apoyo de DJs distintos (`unique_dj_support`) como señal de popularidad en sets. La función sigue la paginación oficial (`next_page`) y reúne hasta 200 temas; cada página consultada consume créditos de API.SH.
- 2027 todavía es futuro al momento de esta implementación: se usan las tendencias actuales como proyección, no como un ranking anual confirmado.
- El año seleccionado se aplica a la investigación musical, nunca a la fecha de los remixes. La IA compara las referencias con los remixes disponibles en el catálogo, sin descartar un remix por su fecha de subida o lanzamiento.
- El navegador compara todos los remixes de audio cargados contra el chart para localizar coincidencias. Para evitar el error HTTP 413, envía a la IA como máximo 250 remixes que ya coinciden con esos éxitos; no se limita por fecha del catálogo.

El navegador permite revisar la selección y agregar canciones a una playlist existente mediante las tablas `playlists` y `playlist_tracks`.

No se copian, mueven, suben ni eliminan archivos de audio. Los audios continúan en su almacenamiento actual.
