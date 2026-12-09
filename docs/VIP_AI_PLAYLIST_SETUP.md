# VIP AI Playlist — configuración de Netlify

La función `netlify/functions/ai-playlist.js` necesita estas variables en el sitio de Netlify:

- `OPENAI_API_KEY`: clave privada de API de OpenAI.
- `SUPABASE_URL`: URL del proyecto Supabase que autentica las sesiones.
- `SUPABASE_ANON_KEY`: clave publicable/anon del mismo proyecto.
- `OPENAI_MODEL` (opcional): modelo compatible con Chat Completions. Por defecto: `gpt-4o-mini`.

## Configuración

1. Abre el sitio de VIP Remixes Tools en Netlify.
2. Entra en **Site configuration → Environment variables**.
3. Agrega las variables indicadas. No pongas la clave privada de OpenAI en GitHub ni en `index.html`.
4. Confirma que Supabase URL y la clave publicable correspondan al proyecto que utiliza actualmente la web.
5. Ejecuta un nuevo deploy para que la función reciba las variables.

## Funcionamiento

La función consulta Deezer Global Top Tracks, compara esas referencias con los metadatos del catálogo que ya carga la web y pide a la IA que elija únicamente IDs del catálogo VIP. El navegador permite revisar la selección y agregar canciones a una playlist existente mediante las tablas `playlists` y `playlist_tracks`.

No se copian, mueven, suben ni eliminan archivos de audio. Los audios continúan en su almacenamiento actual.
