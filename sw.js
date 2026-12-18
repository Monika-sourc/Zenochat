// ============================================================
// ZENOCHAT — Service Worker (PWA + Web Push + Actions WhatsApp-like)
// ============================================================

const SW_VERSION = 'zenochat-sw-v3';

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
// FETCH handler (obligatoire pour l'installation PWA)
// ------------------------------------------------------------
self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    event.respondWith(fetch(req).catch(() => {
        if (req.mode === 'navigate') {
            return caches.match('./index.html').then((cached) => cached || Response.error());
        }
        return Response.error();
    }));
});

// ------------------------------------------------------------
// WEB PUSH : réception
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

    const scope = self.registration.scope;
    const iconUrl = new URL('icon-512.png', scope).href;
    const badgeUrl = new URL('icon-512.png', scope).href;

    const title = payload.title || 'ZenoChat';
    const body = payload.body || 'Nouveau message';
    const chatId = payload.chatId || '';
    const senderName = payload.senderName || '';

    const options = {
        body,
        icon: iconUrl,
        badge: badgeUrl,
        tag: chatId ? `zc-chat-${chatId}` : 'zc-message',
        renotify: true,
        vibrate: [120, 60, 120],
        silent: false,
        requireInteraction: false,
        actions: [
            { action: 'reply', title: 'Répondre' },
            { action: 'mark_read', title: 'Marquer comme lu' }
        ],
        data: {
            chatId,
            senderName,
            url: chatId ? `./?chat=${encodeURIComponent(chatId)}` : './'
        }
    };

    event.waitUntil(self.registration.showNotification(title, options));
});

// ------------------------------------------------------------
// CLIC sur notification / action
// ------------------------------------------------------------
self.addEventListener('notificationclick', (event) => {
    const action = event.action;
    const data = event.notification.data || {};
    const chatId = data.chatId || '';
    const targetUrl = data.url || (chatId ? `./?chat=${encodeURIComponent(chatId)}` : './');

    event.notification.close();

    event.waitUntil((async () => {
        const allClients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true
        });

        for (const client of allClients) {
            if (!('focus' in client)) continue;
            try {
                await client.focus();
                if ('postMessage' in client) {
                    if (action === 'mark_read' && chatId) {
                        client.postMessage({ type: 'zenochat-mark-read', chatId });
                    } else if (chatId) {
                        client.postMessage({ type: 'zenochat-open-chat', chatId });
                    } else {
                        client.postMessage({ type: 'zenochat-open-app' });
                    }
                }
                return;
            } catch {}
        }

        if (self.clients.openWindow) {
            await self.clients.openWindow(targetUrl);
        }
    })());
});

// ------------------------------------------------------------
// Message depuis la page
// ------------------------------------------------------------
self.addEventListener('message', (event) => {
    const data = event.data || {};

    if (data.type === 'zenochat-test-notification') {
        const scope = self.registration.scope;
        const iconUrl = new URL('icon-512.png', scope).href;
        self.registration.showNotification(data.title || 'ZenoChat', {
            body: data.body || 'Ceci est une notification de test.',
            icon: iconUrl,
            badge: iconUrl,
            vibrate: [120, 60, 120],
            actions: [
                { action: 'reply', title: 'Répondre' },
                { action: 'mark_read', title: 'Marquer comme lu' }
            ],
            data: { url: './' }
        });
    }
});

// ------------------------------------------------------------
// Renouvellement automatique de l'abonnement push
// ------------------------------------------------------------
self.addEventListener('pushsubscriptionchange', (event) => {
    event.waitUntil((async () => {
        const clients = await self.clients.matchAll({ type: 'window' });
        for (const client of clients) {
            try { client.postMessage({ type: 'zenochat-resubscribe-push' }); } catch {}
        }
    })());
});
