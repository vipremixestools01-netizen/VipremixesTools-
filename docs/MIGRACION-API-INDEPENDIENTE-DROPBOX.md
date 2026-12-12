# Migración segura: API independiente con Dropbox como música central

## Estado
- Rama aislada: `migration/independent-api-dropbox-central`.
- La rama `main` y el despliegue actual no se modifican.
- Dropbox es la fuente principal de los archivos musicales.
- Backblaze B2 se conserva como almacenamiento secundario/respaldo; no se borra ni se migra.
- Supabase continúa gestionando identidad, perfiles, membresías y permisos.

## Hallazgos confirmados en el código actual
1. `netlify/functions/dropbox-shared-catalog.js` publica/lee el índice desde Netlify Blobs (`vipremixestools-dropbox-catalog`), con años/chunks y paginación.
2. `netlify/functions/dropbox-catalog-sync-background.js` recorre Dropbox en `/vipremixestools.com/Audio` y `/vipremixestools.com/Video`, normaliza los metadatos y publica snapshots.
3. `netlify/functions/dropbox-catalog.js` obtiene enlaces temporales de Dropbox y valida membresía mediante Supabase.
4. El cliente de escritorio solicita el índice y enlaces a través de rutas `/.netlify/functions/*`; esa dependencia debe retirarse en una fase posterior.
5. La función `audio.js` sirve archivos cuyo path empieza por `b2/`; es una ruta heredada/ secundaria y no debe eliminarse durante esta migración.

## Arquitectura objetivo
- API: Cloudflare Workers, bajo `api.vipremixestools.com`.
- Índice compartido: Cloudflare D1 (metadatos del catálogo; no almacena audio).
- Música original: Dropbox, en las carpetas existentes.
- Identidad y membresías: Supabase Auth + tabla `profiles`.
- Respaldo secundario: Backblaze B2, conservado sin cambios.
- Web y aplicación Mac: clientes independientes que consumen la misma API.

## Contrato de API a mantener
- `GET /v1/catalog/years?media=audio|video`
- `GET /v1/catalog/songs?media=audio|video&year=YYYY&offset=0&limit=1000`
- `GET /v1/catalog/search?... ` (fase posterior; respetar filtros existentes)
- `POST /v1/audio/link` (miembros; path validado contra raíces autorizadas)
- `POST /v1/audio/preview-link` (solo preview permitido)
- `GET /v1/updates/months?year=YYYY`
- Rutas administrativas para sincronizar/publicar y subir solo tras validar admin.

La respuesta de canciones debe conservar como mínimo los campos que consume el cliente actual: `id`, `path`, `name`, `label`, `artist`, `genre`, `year`, `month`, `ext`, `size`, `modified`, `key`, `version`, `remix_type`, `edit_type`, `type` y `video` cuando existan.

## Migración sin interrupción
1. Crear Worker y D1 en un entorno de prueba; no apuntar producción todavía.
2. Configurar secretos de Dropbox y Supabase como secretos del Worker, nunca en código cliente.
3. Implementar sincronización incremental/paginada de Dropbox y publicar snapshots versionados en D1. No ejecutar un escaneo masivo hasta validar límites, cursor y conteos.
4. Comparar años, recuentos y muestras del índice nuevo contra Netlify Blobs y Dropbox.
5. Conectar primero una compilación de prueba de la app a la API nueva.
6. Conectar una copia/preview de la web.
7. Hacer corte controlado solo después de validar login, membresía, filtros, reproducción, descarga, previews y permisos admin.
8. Mantener Netlify Functions/Blobs y la ruta B2 disponibles durante el periodo de rollback. No borrar datos anteriores hasta confirmar estabilidad.

## Requisitos pendientes antes del despliegue
- Acceso a una cuenta Cloudflare para crear Worker, D1 y DNS.
- Crear el binding D1 y configurar `api.vipremixestools.com`.
- Guardar los secretos `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN`, `SUPABASE_URL` y la clave pública apropiada para validar tokens.
- Revisar el flujo OAuth de Dropbox: el endpoint actual solicita `files.metadata.read files.content.read`; para futuras cargas administrativas puede ser necesario ampliar scopes de escritura, con consentimiento del administrador.
- No copiar claves privadas desde Netlify ni incluirlas en GitHub.

## Criterios de aceptación
- La app funciona aunque el dominio web/Netlify esté temporalmente caído.
- La web y la app leen el mismo índice y los mismos archivos de Dropbox.
- Los conteos por año coinciden con el catálogo actual.
- Las descargas y previews respetan membresía y límites.
- Solo un administrador puede sincronizar/subir/publicar.
- Backblaze B2 permanece intacto como respaldo secundario.
- Existe rollback inmediato a los endpoints actuales.
