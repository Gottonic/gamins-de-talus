/* Gamins de Talus : fonctionne hors ligne. Changer VERSION à chaque mise à jour du code. */
const VERSION = 'gdt-2026-12-07-1';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'lib/supabase.js', 'lib/jspdf.umd.min.js', 'lib/qrcode.js', 'lib/jszip.min.js',
  'js/calc.js', 'js/core.js', 'js/comptes.js', 'js/fichiers.js', 'js/pdf.js', 'js/m-accueil.js', 'js/m-factures.js', 'js/m-contacts.js', 'js/m-finances.js',
  'js/categories.js', 'js/m-calendrier.js', 'js/m-taches.js', 'js/m-cultures.js', 'js/m-inventaire.js', 'js/m-reglages.js', 'js/m-messages.js', 'js/m-bouclement.js', 'js/releves.js', 'js/banque.js', 'js/m-irrigation.js', 'js/m-stock.js', 'js/m-precommandes.js', 'js/m-tournee.js', 'js/police-carter.js', 'img/twint-qr.png', 'fonts/carter-one.woff2', 'js/m-statsself.js', 'js/m-journal.js', 'js/copie-locale.js', 'js/m-parcelle.js', 'js/m-itineraires.js', 'js/m-idees.js', 'js/nouveautes.js', 'js/m-drive.js', 'js/main.js',
  'icons/gdt-192.png', 'icons/gdt-512.png', 'icons/gdt-maskable-512.png', 'icons/gdt-180.png', 'icons/favicon.svg', 'icons/favicon-32.png', 'icons/badge-96.png',
  'fonts/bricolage-grotesque-latin-600-normal.woff2', 'fonts/bricolage-grotesque-latin-800-normal.woff2',
  'fonts/atkinson-hyperlegible-latin-400-normal.woff2', 'fonts/atkinson-hyperlegible-latin-700-normal.woff2',
  'fonts/ibm-plex-mono-latin-400-normal.woff2', 'fonts/ibm-plex-mono-latin-500-normal.woff2',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; /* les données (Supabase) ne passent jamais par le cache */
  /* Réseau d'abord (pour avoir toujours la dernière version), copie locale si hors ligne. */
  /* « no-cache » : le navigateur redemande toujours au serveur si le fichier a changé (sinon il garde jusqu'à 10 min une ancienne version). */
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(req.mode === 'navigate' ? 'index.html' : req, cp)); }
    return r;
  }).catch(() => caches.match(req.mode === 'navigate' ? 'index.html' : req).then((hit) => hit || caches.match(req, { ignoreSearch: true }))));
});

/* Notifications « pop-up » envoyées par la fonction Supabase « notifier » (nouveau message, mail, journée) */
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { texte: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titre || 'Gamins de Talus', { body: d.texte || '', tag: d.tag || undefined, renotify: !!d.tag, icon: 'icons/gdt-192.png', badge: 'icons/badge-96.png', data: { url: d.url || './' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => x.url.startsWith(self.registration.scope));
    /* App déjà ouverte : on la montre et elle change de page elle-même (navigate() la rechargerait et perdrait ce qu'on écrit) */
    if (c) return c.focus().then((f) => { (f || c).postMessage({ aller: url }); }).catch(() => self.clients.openWindow(url));
    return self.clients.openWindow(url);
  }));
});
