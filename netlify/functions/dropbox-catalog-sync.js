// Hourly starter. The full Dropbox scan runs as a background function
// so it is not cut off by the 30-second scheduled-function limit.
exports.handler = async () => {
  try {
    const secret = (process.env.DROPBOX_REFRESH_TOKEN || '').trim();
    if (!secret) throw new Error('Falta DROPBOX_REFRESH_TOKEN en Netlify.');
    const base = (process.env.URL || process.env.DEPLOY_PRIME_URL || 'https://vipremixestools.com').replace(/\\/+$/, '');
    const response = await fetch(base + '/.netlify/functions/dropbox-catalog-sync-background', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret }
    });
    if (response.status !== 202 && !response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error('No se pudo iniciar la sincronización en segundo plano (' + response.status + '). ' + detail.slice(0, 180));
    }
    console.log('[dropbox-catalog-sync] Background sync started.');
    return { statusCode: 200, body: JSON.stringify({ ok: true, started: true }) };
  } catch (error) {
    console.error('[dropbox-catalog-sync] Could not start:', error && error.message || error);
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: error && error.message || 'No se pudo iniciar la sincronización.' }) };
  }
};
