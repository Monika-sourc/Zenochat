// ============================================================
// ZENOCHAT — Service Worker (PWA + Web Push)
// ============================================================

const SW_VERSION = 'zenochat-sw-v2';

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        try {
            const keys = await caches.keys();
            await Promise.all(
                keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))
            );
        } catch {}
        await self.clients.claim();
    })());
});

// ------------------------------------------------------------
// FETCH handler (obligatoire pour proposer l'installation PWA)
// On laisse tout passer au réseau (aucune mise en cache API/médias).
// ------------------------------------------------------------
self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    // On ne touche pas aux API / médias / cross-origin
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    event.respondWith(fetch(req).catch(() => {
        // Si hors-ligne et requête navigation, on peut renvoyer l'index
        if (req.mode === 'navigate') {
            return caches.match('./index.html').then((cached) => cached || Response.error());
        }
        return Response.error();
    }));
});

// ------------------------------------------------------------
// WEB PUSH : réception d'une notification
// ------------------------------------------------------------
self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch (e) {
        try {
            payload = { body: event.data ? event.data.text() : '' };
        } catch {}
    }

    const title = payload.title || 'ZenoChat';
    const body = payload.body || 'Nouveau message';
    const chatId = payload.chatId || '';
    const senderName = payload.senderName || '';

    const options = {
        body,
        icon: './icon-512.png',
        badge: './icon-512.png',
        tag: chatId ? `zc-chat-${chatId}` : 'zc-message',
        renotify: true,
        vibrate: [120, 60, 120],
        silent: false,
        requireInteraction: false,
        data: {
            chatId,
            senderName,
            url: chatId ? `./?chat=${encodeURIComponent(chatId)}` : './'
        }
    };

    event.waitUntil(self.registration.showNotification(title, options));
});

// ------------------------------------------------------------
// Clic sur la notification -> ouvre / focus l'app et ouvre le chat
// ------------------------------------------------------------
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const data = event.notification.data || {};
    const chatId = data.chatId || '';
    const targetUrl = data.url || (chatId ? `./?chat=${encodeURIComponent(chatId)}` : './');

    event.waitUntil((async () => {
        const allClients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true
        });

        // 1) Si une fenêtre ZenoChat est déjà ouverte, on la focus + on envoie l'info
        for (const client of allClients) {
            if (!('focus' in client)) continue;
            try {
                await client.focus();
                if (chatId && 'postMessage' in client) {
                    client.postMessage({
                        type: 'zenochat-open-chat',
                        chatId
                    });
                }
                return;
            } catch {}
        }

        // 2) Sinon, on ouvre une nouvelle fenêtre sur la conversation
        if (self.clients.openWindow) {
            await self.clients.openWindow(targetUrl);
        }
    })());
});

// ------------------------------------------------------------
// Message provenant de la page (ex : test de notification)
// ------------------------------------------------------------
self.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'zenochat-test-notification') {
        const title = data.title || 'ZenoChat';
        const body = data.body || 'Ceci est une notification de test.';
        self.registration.showNotification(title, {
            body,
            icon: './icon-512.png',
            badge: './icon-512.png',
            vibrate: [120, 60, 120],
            data: { url: './' }
        });
    }
});
