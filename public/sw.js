// Service worker mínimo: só permite instalar a FamiliaTV como app (tela cheia).
// Não guarda nada em cache, para o catálogo do dia sempre vir novo.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function () { /* deixa a rede responder */ });
