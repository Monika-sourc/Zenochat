// ============================================================
// ZENOCHAT — Logique frontend (Auth + Chats + Messagerie)
// API : Cloudflare Worker + D1 (zenochat-api)
// ============================================================

const API_BASE = 'https://zenochat-api.noreplyinfo-pl.workers.dev';
const TOKEN_KEY = 'zenochat_token';
const USER_KEY = 'zenochat_user';

const state = {
    token: localStorage.getItem(TOKEN_KEY) || null,
    user: JSON.parse(localStorage.getItem(USER_KEY) || 'null'),
    chats: [],
    activeChatUser: null,
    activeMessages: [],
    pollTimer: null,
    chatPollTimer: null
};

// ============================================================
// UTILITAIRES
// ============================================================
function $(id) {
    return document.getElementById(id);
}

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}

function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) {
        return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
}

function isOnline(lastSeen) {
    return lastSeen && (Date.now() - lastSeen < 60000);
}

function showToast(msg, type = 'info') {
    const t = $('toast');
    const icon = type === 'success'
        ? 'fa-circle-check'
        : type === 'error'
            ? 'fa-circle-xmark'
            : 'fa-circle-info';

    t.className = 'toast ' + type;
    t.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${escapeHtml(msg)}</span>`;
    requestAnimationFrame(() => t.classList.add('show'));

    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3200);
}

function setAuthError(msg) {
    const el = $('auth-error');
    if (!el) return;
    if (!msg) {
        el.classList.remove('show');
        el.textContent = '';
        return;
    }
    el.textContent = msg;
    el.classList.add('show');
}

// ============================================================
// APPELS API
// ============================================================
async function api(path, options = {}) {
    const headers = { 'Accept': 'application/json', ...(options.headers || {}) };

    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(API_BASE + path, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });

    let data = {};
    try { data = await res.json(); } catch {}

    if (!res.ok) {
        const err = new Error(data.error || `Erreur ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return data;
}

// ============================================================
// SESSION
// ============================================================
function saveSession(token, user) {
    state.token = token;
    state.user = user;
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
}

function clearSession() {
    state.token = null;
    state.user = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    stopPolling();
}

function showAuthScreen() {
    $('auth-screen').classList.remove('hidden');
    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.add('hidden');
}

function showHomeScreen() {
    $('auth-screen').classList.add('hidden');
    $('home-screen').classList.remove('hidden');
    $('chat-screen').classList.add('hidden');

    if (state.user) {
        $('my-name').textContent = state.user.name;
        $('my-phone').textContent = state.user.phone;
        const av = $('my-avatar');
        av.textContent = initials(state.user.name);
        av.style.background = state.user.avatarColor || '#2563eb';
    }
}

// ============================================================
// ONGLETS CONNEXION / INSCRIPTION
// ============================================================
$('tab-login').addEventListener('click', () => {
    $('tab-login').classList.add('active');
    $('tab-register').classList.remove('active');
    $('form-login').classList.remove('hidden');
    $('form-register').classList.add('hidden');
    setAuthError('');
});

$('tab-register').addEventListener('click', () => {
    $('tab-register').classList.add('active');
    $('tab-login').classList.remove('active');
    $('form-register').classList.remove('hidden');
    $('form-login').classList.add('hidden');
    setAuthError('');
});

// ============================================================
// CONNEXION
// ============================================================
$('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');

    const btn = $('btn-login');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Connexion...';

    try {
        const phone = $('login-phone').value.trim();
        const password = $('login-password').value;

        const data = await api('/login', {
            method: 'POST',
            body: { phone, password }
        });

        saveSession(data.token, data.user);
        await enterApp();
    } catch (err) {
        setAuthError(err.message || 'Connexion impossible');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Se connecter';
    }
});

// ============================================================
// INSCRIPTION
// ============================================================
$('form-register').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');

    const btn = $('btn-register');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Création...';

    try {
        const name = $('reg-name').value.trim();
        const phone = $('reg-phone').value.trim();
        const password = $('reg-password').value;

        const data = await api('/register', {
            method: 'POST',
            body: { name, phone, password }
        });

        saveSession(data.token, data.user);
        showToast('Compte créé ! Bienvenue sur ZenoChat', 'success');
        await enterApp();
    } catch (err) {
        setAuthError(err.message || 'Inscription impossible');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Créer mon compte';
    }
});

// ============================================================
// DÉCONNEXION
// ============================================================
$('btn-logout').addEventListener('click', async () => {
    try { await api('/logout', { method: 'POST' }); } catch {}
    clearSession();
    showAuthScreen();
    showToast('Déconnecté', 'info');
});

// ============================================================
// ENTRÉE DANS L'APP
// ============================================================
async function enterApp() {
    showHomeScreen();
    startPolling();
    await loadChats();
}

// ============================================================
// POLLING LISTE DES CHATS
// ============================================================
function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
        if (document.visibilityState === 'visible' && !state.activeChatUser) {
            loadChats(true);
        }
    }, 4000);
}

function stopPolling() {
    if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
    }
    if (state.chatPollTimer) {
        clearInterval(state.chatPollTimer);
        state.chatPollTimer = null;
    }
}

// ============================================================
// LISTE DES DISCUSSIONS
// ============================================================
async function loadChats(silent = false) {
    try {
        const data = await api('/chats');
        state.chats = data.chats || [];
        renderChats();
    } catch (err) {
        if (err.status === 401) {
            clearSession();
            showAuthScreen();
            showToast('Session expirée, reconnectez-vous', 'error');
        } else if (!silent) {
            showToast(err.message || 'Erreur chargement discussions', 'error');
        }
    }
}

function renderChats() {
    const list = $('chats-list');

    if (!state.chats.length) {
        list.innerHTML = `
            <div class="empty-state">
                <i class="fa-regular fa-comment-dots"></i>
                <p>Aucune discussion</p>
                <small>Saisissez un numéro inscrit ci-dessus pour commencer</small>
            </div>`;
        return;
    }

    list.innerHTML = state.chats.map((c) => {
        const u = c.user;
        const lm = c.lastMessage;
        const preview = lm
            ? `<span class="${lm.fromMe ? 'mine' : ''}">${lm.fromMe ? 'Vous : ' : ''}${escapeHtml(lm.content.slice(0, 60))}</span>`
            : 'Nouvelle discussion';

        return `
            <div class="chat-item" data-user-id="${escapeHtml(u.id)}">
                <div class="chat-avatar" style="background:${escapeHtml(u.avatarColor || '#2563eb')}">
                    ${escapeHtml(initials(u.name))}
                </div>
                <div class="chat-info">
                    <div class="chat-top">
                        <div class="chat-name">${escapeHtml(u.name)}</div>
                        <div class="chat-time">${lm ? formatTime(lm.createdAt) : ''}</div>
                    </div>
                    <div class="chat-bottom">
                        <div class="chat-preview">${preview}</div>
                        ${c.unread > 0 ? `<div class="unread-badge">${c.unread}</div>` : ''}
                    </div>
                </div>
            </div>`;
    }).join('');

    list.querySelectorAll('.chat-item').forEach((el) => {
        el.addEventListener('click', () => {
            const uid = el.dataset.userId;
            const chat = state.chats.find((c) => c.user.id === uid);
            if (chat) openChat(chat.user);
        });
    });
}

// ============================================================
// RECHERCHE / NOUVEAU CHAT PAR NUMÉRO
// ============================================================
$('btn-lookup').addEventListener('click', lookupAndOpen);
$('lookup-phone').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        lookupAndOpen();
    }
});

async function lookupAndOpen() {
    const raw = $('lookup-phone').value.trim();
    if (!raw) {
        showToast('Entrez un numéro de téléphone', 'error');
        return;
    }

    const btn = $('btn-lookup');
    btn.disabled = true;

    try {
        const data = await api(`/lookup?phone=${encodeURIComponent(raw)}`);

        if (!data.found) {
            showToast("Ce numéro n'est pas inscrit sur ZenoChat", 'error');
            return;
        }
        if (data.user.id === state.user.id) {
            showToast("C'est votre propre numéro", 'error');
            return;
        }

        $('lookup-phone').value = '';
        await openChat(data.user);
    } catch (err) {
        showToast(err.message || 'Numéro introuvable', 'error');
    } finally {
        btn.disabled = false;
    }
}

// ============================================================
// ÉCRAN DISCUSSION
// ============================================================
async function openChat(otherUser) {
    state.activeChatUser = otherUser;
    state.activeMessages = [];

    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.remove('hidden');

    const av = $('chat-avatar');
    av.textContent = initials(otherUser.name);
    av.style.background = otherUser.avatarColor || '#2563eb';
    $('chat-name').textContent = otherUser.name;
    updateChatStatus(otherUser);

    await loadMessages(true);
    startChatPolling();
}

function updateChatStatus(u) {
    const el = $('chat-status');
    if (isOnline(u.lastSeen)) {
        el.textContent = 'En ligne';
        el.classList.add('online');
    } else {
        el.textContent = u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : u.phone;
        el.classList.remove('online');
    }
}

function startChatPolling() {
    if (state.chatPollTimer) clearInterval(state.chatPollTimer);
    state.chatPollTimer = setInterval(() => {
        if (document.visibilityState === 'visible' && state.activeChatUser) {
            loadMessages(false);
        }
    }, 2000);
}

$('btn-back-chat').addEventListener('click', async () => {
    if (state.chatPollTimer) {
        clearInterval(state.chatPollTimer);
        state.chatPollTimer = null;
    }
    state.activeChatUser = null;
    state.activeMessages = [];
    $('chat-screen').classList.add('hidden');
    $('home-screen').classList.remove('hidden');
    await loadChats(true);
});

async function loadMessages(scrollToBottom = false) {
    if (!state.activeChatUser) return;

    try {
        const otherId = state.activeChatUser.id;
        const data = await api(`/messages?with=${encodeURIComponent(otherId)}`);

        const prevCount = state.activeMessages.length;
        state.activeMessages = data.messages || [];

        if (data.other) {
            state.activeChatUser = data.other;
            updateChatStatus(data.other);
        }

        renderMessages(scrollToBottom || state.activeMessages.length > prevCount);
    } catch (err) {
        if (err.status === 401) {
            clearSession();
            showAuthScreen();
        }
    }
}

function renderMessages(scrollBottom) {
    const area = $('messages-area');

    if (!state.activeMessages.length) {
        area.innerHTML = `
            <div class="empty-state" style="margin:auto;">
                <i class="fa-regular fa-comments"></i>
                <p>Démarrez la discussion</p>
                <small>Envoyez votre premier message</small>
            </div>`;
        return;
    }

    area.innerHTML = state.activeMessages.map((m) => {
        const cls = m.fromMe ? 'me' : 'other';
        const check = m.fromMe
            ? `<span class="check ${m.isRead ? '' : 'unread'}">${m.isRead ? '✓✓' : '✓'}</span>`
            : '';

        return `
            <div class="msg-row ${cls}" data-msg-id="${escapeHtml(m.id)}">
                <div class="msg-bubble">${escapeHtml(m.content)}</div>
                <div class="msg-meta">
                    <span>${formatTime(m.createdAt)}</span>
                    ${check}
                </div>
            </div>`;
    }).join('');

    if (scrollBottom) {
        requestAnimationFrame(() => {
            area.scrollTop = area.scrollHeight;
        });
    }
}

// ============================================================
// ENVOI DE MESSAGE
// ============================================================
async function sendMessage() {
    const input = $('message-input');
    const content = input.value.trim();

    if (!content || !state.activeChatUser) return;

    const btn = $('btn-send');
    btn.disabled = true;

    try {
        await api('/messages', {
            method: 'POST',
            body: { toUserId: state.activeChatUser.id, content }
        });

        input.value = '';
        input.style.height = '44px';
        await loadMessages(true);
    } catch (err) {
        showToast(err.message || "Impossible d'envoyer le message", 'error');
    } finally {
        btn.disabled = false;
    }
}

$('btn-send').addEventListener('click', sendMessage);

$('message-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
});

$('message-input').addEventListener('input', (e) => {
    e.target.style.height = '44px';
    e.target.style.height = Math.min(e.target.scrollHeight, 110) + 'px';
});

// ============================================================
// DÉMARRAGE
// ============================================================
async function init() {
    if (state.token && state.user) {
        try {
            const me = await api('/me');
            state.user = me.user;
            localStorage.setItem(USER_KEY, JSON.stringify(me.user));
            await enterApp();
            return;
        } catch {
            clearSession();
        }
    }
    showAuthScreen();
}

init();
