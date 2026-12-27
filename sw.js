// Abre la app sin conexión y enseña las notificaciones. Nunca guarda datos de Supabase.
const CAJA = 'horas-2', FICHEROS = ['./', 'index.html', 'config.js', 'nube.js', 'supabase.js', 'manifest.webmanifest', 'icono-180.png', 'icono-192.png', 'icono-512.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CAJA).then(c => c.addAll(FICHEROS))) });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('horas-') && x !== CAJA).map(x => caches.delete(x)))).then(() => clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !(e.request.mode === 'navigate' || FICHEROS.includes(u.pathname.split('/').pop()))) return;
  // Primero la red, para tener siempre la última versión; si no hay o tarda, la copia
  const copia = async () => await caches.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined);
  const red = fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(CAJA).then(x => x.put(e.request, c)) } return r });
  const lento = new Promise(r => setTimeout(r, 2500)).then(copia).then(r => r || red);
  e.respondWith(Promise.race([red, lento]).catch(async () => await copia() || Response.error()));
  e.waitUntil(red.catch(() => {}));
});
self.addEventListener('push', e => e.waitUntil((async () => {
  let d = {}; try { d = e.data.json() } catch {}
  await self.navigator.setAppBadge?.().catch(() => {});
  await self.registration.showNotification(d.titulo || 'Mis horas', { body: d.cuerpo || 'Tienes un mensaje nuevo', icon: 'icono-192.png', badge: 'icono-192.png', tag: d.msg || 'mensaje', lang: 'es' });
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil((async () => {
  const w = (await clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
  if (w) { w.postMessage({ abre: 'mensajes' }); return w.focus() }
  return clients.openWindow('./#mensajes');
})()) });
