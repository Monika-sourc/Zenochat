// ============================================================
// ZENOCHAT — Service Worker (notifications Web Push)
// ============================================================

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

// ---------- Réception d'une notification push ----------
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
        tag: chatId ? `zc-chat-${chatId}` : 'zc-message',
        renotify: true,
        vibrate: [120, 60, 120],
        data: {
            chatId,
            senderName,
            url: chatId ? `./?chat=${encodeURIComponent(chatId)}` : './'
        }
    };

    event.waitUntil(self.registration.showNotification(title, options));
});

// ---------- Clic sur la notification ----------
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

        if (self.clients.openWindow) {
            await self.clients.openWindow(targetUrl);
        }
    })());
});
