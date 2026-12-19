// ============================================================
// ZENOCHAT — Service Worker (PWA + Web Push + Alerte in-app)
// Version 5
// ============================================================

const SW_VERSION = 'zenochat-sw-v5';

self.addEventListener('install', () => {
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
// FETCH handler (requis pour l'installation PWA)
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
// WEB PUSH : réception d'un message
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
    const messageId = payload.messageId || '';
    const ts = payload.timestamp || Date.now();

    const targetUrl = chatId
        ? `./?chat=${encodeURIComponent(chatId)}`
        : (payload.url || './');

    const options = {
        body,
        icon: iconUrl,
        badge: badgeUrl,
        tag: chatId ? `zc-chat-${chatId}` : 'zc-message',
        renotify: true,
        vibrate: [200, 100, 200],
        silent: false,
        requireInteraction: false,
        dir: 'ltr',
        lang: 'fr',
        timestamp: ts,
        actions: [
            { action: 'reply', title: 'Répondre' },
            { action: 'mark_read', title: 'Marquer comme lu' }
        ],
        data: {
            chatId,
            senderName,
            messageId,
            url: targetUrl
        }
    };

    event.waitUntil((async () => {
        // 1) Notification système (barre de notification / écran verrouillé)
        await self.registration.showNotification(title, options);

        // 2) Si l'application est ouverte, on prévient aussi la page
        try {
            const allClients = await self.clients.matchAll({
                type: 'window',
                includeUncontrolled: true
            });
            for (const client of allClients) {
                if (client.visibilityState === 'visible') {
                    client.postMessage({
                        type: 'zenochat-inapp-alert',
                        title,
                        body,
                        chatId,
                        senderName,
                        messageId
                    });
                }
            }
        } catch {}
    })());
});

// ------------------------------------------------------------
// CLIC sur notification ou action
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
                    } else if (action === 'reply' && chatId) {
                        client.postMessage({
                            type: 'zenochat-open-chat',
                            chatId,
                            focusReply: true
                        });
                    } else if (chatId) {
                        client.postMessage({
                            type: 'zenochat-open-chat',
                            chatId,
                            focusReply: false
                        });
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
// Messages provenant de la page (test de notification, etc.)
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
            tag: 'zc-test',
            renotify: true,
            vibrate: [200, 100, 200],
            silent: false,
            dir: 'ltr',
            lang: 'fr',
            timestamp: Date.now(),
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
        try {
            const clients = await self.clients.matchAll({ type: 'window' });
            for (const client of clients) {
                client.postMessage({ type: 'zenochat-resubscribe-push' });
            }
        } catch {}
    })());
});
