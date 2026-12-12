# Migración segura: API independiente con Dropbox como único almacenamiento musical

## Estado
- Rama aislada: `migration/independent-api-dropbox-central`.
- La rama `main` y el despliegue actual no se modifican.
- **Dropbox es el único almacenamiento de música y video**. Se mantienen las carpetas actuales.
- Supabase continúa gestionando identidad, perfiles, membresías y permisos.
- No se mueve, duplica ni vuelve a escanear masivamente el catálogo hasta validar el proceso incremental.

## Hallazgos confirmados
1. `dropbox-shared-catalog.js` publica/lee el índice compartido actualmente almacenado en Netlify Blobs.
2. `dropbox-catalog-sync-background.js` recorre Dropbox en `/vipremixestools.com/Audio` y `/Video` y publica snapshots.
3. `dropbox-catalog.js` obtiene enlaces temporales de Dropbox y valida membresía mediante Supabase.
4. La aplicación de escritorio consulta hoy las rutas Netlify `/.netlify/functions/*`; esa dependencia se retirará solo cuando la API nueva esté probada.
5. Algunas playlists antiguas pueden usar Supabase Storage; no se alteran en esta migración sin pruebas específicas.

## Arquitectura objetivo
- API independiente: Cloudflare Workers en `api.vipremixestools.com`.
- Índice compartido: Cloudflare D1 para metadatos; nunca almacena audio.
- Archivos de música y video: Dropbox, como fuente única.
- Identidad y membresías: Supabase Auth + tabla `profiles`.
- Web y aplicación Mac: clientes separados que consultan la misma API y el mismo catálogo.

## Contrato inicial
- `GET /v1/catalog/years?media=audio|video`
- `GET /v1/catalog/songs?media=audio|video&year=YYYY&offset=0&limit=1000`
- `GET /v1/catalog/search` (fase posterior; preservar filtros actuales)
- `POST /v1/audio/link` (miembros; ruta validada contra las raíces autorizadas)
- `POST /v1/audio/preview-link` (solo preview permitido)
- `GET /v1/updates/months?year=YYYY`
- Rutas administrativas protegidas para sincronizar y publicar el índice.

La respuesta de canciones debe conservar como mínimo: `id`, `path`, `name`, `label`, `artist`, `genre`, `year`, `month`, `ext`, `size`, `modified`, `key`, `version`, `remix_type`, `edit_type`, `type` y `video` cuando existan.

## Migración sin interrupción
1. Crear Worker y D1 en entorno de prueba.
2. Configurar credenciales Dropbox y Supabase como secretos del Worker; nunca en el cliente ni en Git.
3. Implementar importación incremental/paginada desde Dropbox y snapshots versionados en D1. No lanzar un escaneo masivo sin comprobar límites, cursores y conteos.
4. Comparar años, recuentos y muestras contra el índice publicado actual.
5. Probar la API con una herramienta de diagnóstico y luego con una compilación de prueba de la app.
6. Probar una copia/preview de la web.
7. Cambiar los clientes únicamente después de validar login, membresía, filtros, reproducción, descarga, previews y permisos de administrador.
8. Mantener los endpoints actuales como fallback durante la validación. No borrar datos ni funciones existentes durante el periodo de rollback.

## Requisitos externos pendientes
- Acceso a Cloudflare para crear Worker, D1 y el registro DNS `api.vipremixestools.com`.
- Configurar el binding D1.
- Guardar `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN`, `SUPABASE_URL` y la clave pública apropiada para validar sesiones.
- Confirmar permisos OAuth de Dropbox. La integración actual usa lectura; cualquier permiso de escritura requiere consentimiento explícito del administrador.

## Criterios de aceptación
- La app funciona aunque la web y Netlify estén temporalmente fuera de servicio.
- Web y app consultan el mismo índice y los mismos archivos de Dropbox.
- Los recuentos por año coinciden con el catálogo actual.
- Reproducción, previews y descargas respetan membresía.
- Solo el administrador puede sincronizar/publicar.
- Existe rollback inmediato a los endpoints actuales.
