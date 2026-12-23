/* global self, caches, fetch, AbortSignal, URL, Request, Response, __ARCHIVOS__ */
// Deja que el punto de venta abra sin internet. Solo se instala en los equipos con una caja que vende sin conexión.
// Al compilar, vite.config.ts reemplaza la lista por los archivos del punto de venta, y la versión cambia con ellos.
const VERSION = 'erpia-__VERSION__';
const ARCHIVOS = ['/', ...__ARCHIVOS__];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(ARCHIVOS.map((a) => new Request(a, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((claves) => Promise.all(claves.filter((c) => c.startsWith('erpia-') && c !== VERSION).map((c) => caches.delete(c))))
      .then(() => self.clients.claim()),
  );
});

// Se ignora `Vary`: el archivo es el mismo venga de donde venga el pedido, y con «Vary: Origin» los scripts no se encontrarían.
const buscar = (que) => caches.match(que, { ignoreVary: true });
const guardada = (que) => buscar(que).then((r) => r ?? Response.error());

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // La página: siempre la del servidor si contesta; si no, la guardada. Una versión nueva se ve apenas se publica.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request, { signal: AbortSignal.timeout(4000) })
        .then((r) => (r.status >= 500 ? guardada('/') : r))
        .catch(() => guardada('/')),
    );
    return;
  }
  // Los archivos de /assets/ llevan su versión en el nombre: el guardado es siempre el correcto.
  if (url.pathname.startsWith('/assets/')) e.respondWith(buscar(e.request).then((r) => r ?? fetch(e.request)));
});
