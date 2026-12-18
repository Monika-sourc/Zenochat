// ============================================================
// ZENOCHAT — Logique frontend robuste (Worker v2 + D1)
// ============================================================

const API_BASE = 'https://zenochat-api.noreplyinfo-pl.workers.dev';
const TOKEN_KEY = 'zenochat_token';
const USER_KEY = 'zenochat_user';
const CHAT_BG_IMG_KEY = 'zenochat_chat_bg_id';
const CHATS_CACHE_KEY = 'zenochat_chats_cache_v1';
const MSG_CACHE_PREFIX = 'zenochat_msgs_v1_';

const MAX_AVATARS = 5;
const MAX_BACKGROUNDS = 5;
const MAX_MEDIA_BYTES = 380 * 1024;

const state = {
    token: localStorage.getItem(TOKEN_KEY) || null,
    user: JSON.parse(localStorage.getItem(USER_KEY) || 'null'),
    chats: [],
    chatsSig: '',
    loadingChats: false,
    chatsCacheLoaded: false,
    activeChatUser: null,
    activeMessages: [],
    loadingMessages: false,
    messagesLoadError: false,
    msgFetchSeq: 0,
    msgFetchingChatId: null,
    selectedMsgId: null,
    editingMsgId: null,
    chatBgImageId: localStorage.getItem(CHAT_BG_IMG_KEY) || null,
    pollTimer: null,
    chatPollTimer: null,
    callPollTimer: null,
    callsBusy: false,
    callTimerInt: null,
    recorder: null,
    recStream: null,
    recTimer: null,
    recSeconds: 0,
    recCancelled: false,
    incomingCall: null,
    call: null,
    pc: null,
    localStream: null,
    remoteStream: null,
    remoteAudioEl: null,
    localIce: [],
    remoteIceAdded: 0,
    callStartedAt: null,
    callMuted: false,
    icePatchTimer: null,
    booted: false
};

// État du rendu incrémental des messages
const msgRender = {
    chatId: null,
    rows: new Map(), // id -> { el, contentSig, metaSig }
    emptyShown: false,
    loadingShown: false,
    errorShown: false
};

// ============================================================
// UTILITAIRES
// ============================================================
function $(id) { return document.getElementById(id); }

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
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
}

function formatDuration(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function isOnline(lastSeen) {
    return lastSeen && (Date.now() - lastSeen < 60000);
}

function mediaUrl(id) {
    return `${API_BASE}/media?id=${encodeURIComponent(id)}`;
}

function showToast(msg, type = 'info') {
    const t = $('toast');
    if (!t) return;
    const icon = type === 'success' ? 'fa-circle-check' : type === 'error' ? 'fa-circle-xmark' : 'fa-circle-info';
    t.className = 'toast ' + type;
    t.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${escapeHtml(msg)}</span>`;
    requestAnimationFrame(() => t.classList.add('show'));
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3200);
}

function setAuthError(msg) {
    const el = $('auth-error');
    if (!el) return;
    if (!msg) { el.classList.remove('show'); el.textContent = ''; return; }
    el.textContent = msg;
    el.classList.add('show');
}

function showSettingsFeedback(msg, isError = false) {
    const el = $('settings-feedback');
    if (!el) return;
    if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = msg;
    el.classList.toggle('error', isError);
    el.classList.remove('hidden');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add('hidden'), 3000);
}

function applyAvatar(el, user) {
    if (!el || !user) return;
    const id = user.avatarMediaId || user.avatar_media_id || null;
    if (id) {
        el.style.background = `#1e293b url("${mediaUrl(id)}") center/cover no-repeat`;
        el.textContent = '';
    } else {
        el.style.background = user.avatarColor || user.avatar_color || '#2563eb';
        el.textContent = initials(user.name);
    }
}

// ============================================================
// ÉCRAN DE DÉMARRAGE (évite le flash de la page de connexion)
// ============================================================
function showBootSplash() {
    const el = document.createElement('div');
    el.id = 'boot-splash';
    el.style.cssText = `
        position: fixed; inset: 0; z-index: 9999;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
        background: var(--bg-deep, #070b14); color: var(--text, #f1f5f9);
        font-family: 'Cabin', sans-serif; transition: opacity 0.25s;
    `;
    el.innerHTML = `
        <div style="width:62px;height:62px;border-radius:18px;background:linear-gradient(135deg,#4f46e5,#10b981);display:flex;align-items:center;justify-content:center;font-size:27px;color:#fff;box-shadow:0 10px 30px rgba(79,70,229,.35);">
            <i class="fa-solid fa-comments"></i>
        </div>
        <div style="font-size:20px;font-weight:700;">ZenoChat</div>
        <div style="font-size:13px;opacity:.7;">Chargement...</div>
    `;
    document.body.appendChild(el);
    return el;
}

function hideBootSplash(el) {
    if (!el) return;
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
}

// ============================================================
// API (ne déconnecte pas en cas de coupure réseau)
// ============================================================
async function api(path, options = {}) {
    const headers = { 'Accept': 'application/json', ...(options.headers || {}) };
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    let res;
    try {
        res = await fetch(API_BASE + path, {
            method: options.method || 'GET',
            headers,
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined
        });
    } catch (e) {
        const err = new Error('Connexion instable. Nouvelle tentative...');
        err.network = true;
        throw err;
    }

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
// SESSION / THÈMES / FOND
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
    stopAllPolling();
    cleanupCall(true);
    state.chats = [];
    state.chatsSig = '';
    state.chatsCacheLoaded = false;
    state.activeChatUser = null;
    state.activeMessages = [];
    state.loadingMessages = false;
    state.messagesLoadError = false;
    state.msgFetchingChatId = null;
    resetMessageRenderer();
    hideMsgActionMenu();
    $('edit-bar').classList.add('hidden');
    $('settings-screen').classList.add('hidden');
    $('profile-modal').classList.add('hidden');
    $('incoming-call-overlay').classList.add('hidden');
    $('call-overlay').classList.add('hidden');
}

function applyTheme(theme) {
    const t = ['midnight', 'dark', 'light'].includes(theme) ? theme : 'midnight';
    document.documentElement.setAttribute('data-theme', t);
    document.querySelectorAll('.theme-option').forEach((el) => {
        el.classList.toggle('active', el.dataset.theme === t);
    });
}

function applyChatBg() {
    const area = $('messages-area');
    if (!area) return;
    const user = state.user;
    let color = 'var(--chat-bg-default)';
    if (user && user.chatBg && user.chatBg !== 'default') color = user.chatBg;

    if (state.chatBgImageId) {
        area.style.backgroundImage = `url("${mediaUrl(state.chatBgImageId)}")`;
        area.style.backgroundSize = 'cover';
        area.style.backgroundPosition = 'center';
        area.style.backgroundColor = color;
    } else {
        area.style.backgroundImage = '';
        area.style.backgroundColor = color;
    }
}

// ============================================================
// NAVIGATION / TOUCHE RETOUR
// ============================================================
function pushNav(view) {
    try {
        if (history.state && history.state.zc === view) return;
        history.pushState({ zc: view }, '', location.href);
    } catch {}
}

function onPopState(e) {
    // Pendant un appel actif : on reste dans l'appel
    if (state.call) {
        if (!history.state || history.state.zc !== 'chat') {
            try { history.pushState({ zc: 'chat' }, '', location.href); } catch {}
        }
        return;
    }

    // Pendant une sonnerie entrante : Retour = refuser
    if (state.incomingCall) {
        rejectIncomingCall();
        return;
    }

    if (!$('profile-modal').classList.contains('hidden')) {
        closeProfileUi();
        return;
    }

    if (!$('settings-screen').classList.contains('hidden')) {
        closeSettingsUi();
        return;
    }

    if (!$('chat-screen').classList.contains('hidden')) {
        closeChatUi();
        return;
    }
}

// ============================================================
// AUTHENTIFICATION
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

$('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const btn = $('btn-login');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Connexion...';
    try {
        const phone = $('login-phone').value.trim();
        const password = $('login-password').value;
        const data = await api('/login', { method: 'POST', body: { phone, password } });
        saveSession(data.token, data.user);
        await enterApp();
    } catch (err) {
        setAuthError(err.message || 'Connexion impossible');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Se connecter';
    }
});

$('form-register').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const btn = $('btn-register');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Création...';
    try {
        const firstName = $('reg-firstname').value.trim();
        const lastName = $('reg-lastname').value.trim();
        const phone = $('reg-phone').value.trim();
        const password = $('reg-password').value;
        const data = await api('/register', {
            method: 'POST',
            body: { firstName, lastName, phone, password }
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

$('btn-logout').addEventListener('click', async () => {
    try { await api('/logout', { method: 'POST' }); } catch {}
    clearSession();
    showAuthScreen();
    showToast('Déconnecté', 'info');
});

// ============================================================
// NAVIGATION ÉCRANS
// ============================================================
function showAuthScreen() {
    $('auth-screen').classList.remove('hidden');
    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.add('hidden');
    $('settings-screen').classList.add('hidden');
    $('profile-modal').classList.add('hidden');
    try { history.replaceState({ zc: 'auth' }, '', location.href); } catch {}
}

function showHomeScreen() {
    $('auth-screen').classList.add('hidden');
    $('home-screen').classList.remove('hidden');
    $('chat-screen').classList.add('hidden');

    const u = state.user;
    if (!u) return;
    $('my-name').textContent = u.name || u.phone;
    $('my-phone').textContent = u.phone;
    applyAvatar($('my-avatar'), u);
    applyTheme(u.theme);
    applyChatBg();
}

async function enterApp() {
    try { history.replaceState({ zc: 'home' }, '', location.href); } catch {}
    showHomeScreen();
    restoreChatsCache();
    renderChats(true);
    startAllPolling();
    await loadChats(true);
}

// ============================================================
// CACHE DISCUSSIONS
// ============================================================
function saveChatsCache() {
    if (!state.user) return;
    try {
        localStorage.setItem(CHATS_CACHE_KEY, JSON.stringify({
            userId: state.user.id,
            chats: state.chats
        }));
    } catch {}
}

function restoreChatsCache() {
    if (!state.user) return;
    try {
        const raw = localStorage.getItem(CHATS_CACHE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (data && data.userId === state.user.id && Array.isArray(data.chats)) {
            state.chats = data.chats;
        }
    } catch {}
}

// ============================================================
// CACHE MESSAGES
// ============================================================
function msgCacheKey(otherId) {
    return `${MSG_CACHE_PREFIX}${state.user ? state.user.id : 'anon'}_${otherId}`;
}

function saveMessagesCache(otherId, messages) {
    if (!state.user || !otherId) return;
    try {
        localStorage.setItem(msgCacheKey(otherId), JSON.stringify({
            messages: (messages || []).slice(-200)
        }));
    } catch {}
}

function loadMessagesCache(otherId) {
    if (!state.user || !otherId) return [];
    try {
        const raw = localStorage.getItem(msgCacheKey(otherId));
        if (!raw) return [];
        const data = JSON.parse(raw);
        return data && Array.isArray(data.messages) ? data.messages : [];
    } catch {
        return [];
    }
}

// ============================================================
// POLLING GLOBAL
// ============================================================
function startAllPolling() {
    stopAllPolling();

    state.pollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (!state.activeChatUser && !state.call && !state.incomingCall) {
            loadChats(true);
        }
    }, 4000);

    state.chatPollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (state.activeChatUser && !state.call) {
            loadMessages(false);
        }
    }, 2000);

    state.callPollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        pollCalls();
    }, 2000);
}

function stopAllPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.chatPollTimer) { clearInterval(state.chatPollTimer); state.chatPollTimer = null; }
    if (state.callPollTimer) { clearInterval(state.callPollTimer); state.callPollTimer = null; }
}

// ============================================================
// LISTE DES DISCUSSIONS
// ============================================================
async function loadChats(silent = true) {
    if (state.loadingChats) return;
    state.loadingChats = true;
    try {
        const data = await api('/chats');
        state.chats = data.chats || [];
        saveChatsCache();
        renderChats(true);
    } catch (err) {
        if (err.status === 401) {
            clearSession();
            showAuthScreen();
            showToast('Session expirée, reconnectez-vous', 'error');
        } else if (!silent) {
            showToast(err.message || 'Erreur chargement discussions', 'error');
        }
    } finally {
        state.loadingChats = false;
    }
}

function chatsSignature(chats) {
    return JSON.stringify((chats || []).map((c) => ({
        id: c.user.id,
        name: c.user.name,
        av: c.user.avatarMediaId || '',
        color: c.user.avatarColor || '',
        lm: c.lastMessage ? [
            c.lastMessage.id,
            c.lastMessage.content,
            c.lastMessage.createdAt,
            c.lastMessage.fromMe ? 1 : 0,
            c.lastMessage.isRead ? 1 : 0,
            c.lastMessage.deleted ? 1 : 0,
            c.lastMessage.editedAt || 0
        ] : null,
        unread: c.unread || 0
    })));
}

function renderChats(force = false) {
    const list = $('chats-list');
    if (!list) return;

    const sig = chatsSignature(state.chats);
    if (!force && sig === state.chatsSig) return;
    state.chatsSig = sig;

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
            ? `<span class="${lm.fromMe ? 'mine' : ''}">${lm.fromMe ? 'Vous : ' : ''}${escapeHtml(lm.content || '')}</span>`
            : 'Nouvelle discussion';

        return `
            <div class="chat-item" data-user-id="${escapeHtml(u.id)}">
                <div class="chat-avatar"></div>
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
        const uid = el.dataset.userId;
        const av = el.querySelector('.chat-avatar');
        const chat = state.chats.find((c) => c.user.id === uid);
        if (chat && av) applyAvatar(av, chat.user);

        el.addEventListener('click', () => {
            if (chat) openChat(chat.user);
        });
    });
}

// ============================================================
// NOUVEAU CHAT PAR NUMÉRO
// ============================================================
$('btn-lookup').addEventListener('click', lookupAndOpen);
$('lookup-phone').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); lookupAndOpen(); }
});

async function lookupAndOpen() {
    const raw = $('lookup-phone').value.trim();
    if (!raw) { showToast('Entrez un numéro de téléphone', 'error'); return; }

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
        openChat(data.user);
    } catch (err) {
        showToast(err.message || 'Numéro introuvable', 'error');
    } finally {
        btn.disabled = false;
    }
}

// ============================================================
// ÉCRAN DISCUSSION
// ============================================================
function openChat(otherUser) {
    if (!otherUser) return;
    if (state.call) return;

    closeSettingsUi();
    closeProfileUi();
    hideMsgActionMenu();
    state.editingMsgId = null;
    $('edit-bar').classList.add('hidden');

    state.activeChatUser = otherUser;
    state.loadingMessages = true;
    state.messagesLoadError = false;

    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.remove('hidden');
    pushNav('chat');

    applyAvatar($('chat-avatar'), otherUser);
    $('chat-name').textContent = otherUser.name || otherUser.phone;
    updateChatStatus(otherUser);
    applyChatBg();

    resetMessageRenderer();

    const cached = loadMessagesCache(otherUser.id);
    if (cached.length) {
        state.activeMessages = cached;
        state.loadingMessages = false;
    } else {
        state.activeMessages = [];
    }

    renderMessages(true, true);
    loadMessages(false);
}

function updateChatStatus(u) {
    const el = $('chat-status');
    if (!el) return;
    if (isOnline(u.lastSeen)) {
        el.textContent = 'En ligne';
        el.classList.add('online');
    } else {
        el.textContent = u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : u.phone;
        el.classList.remove('online');
    }
}

function closeChatUi() {
    if (state.call) return;
    state.activeChatUser = null;
    state.activeMessages = [];
    state.loadingMessages = false;
    state.messagesLoadError = false;
    state.msgFetchingChatId = null;
    hideMsgActionMenu();
    $('edit-bar').classList.add('hidden');
    resetMessageRenderer();
    $('chat-screen').classList.add('hidden');
    $('home-screen').classList.remove('hidden');
    loadChats(true);
}

function requestCloseChat() {
    if (state.call) return;
    if (history.state && history.state.zc === 'chat') {
        history.back();
    } else {
        closeChatUi();
    }
}

$('btn-back-chat').addEventListener('click', requestCloseChat);

async function loadMessages(scrollToBottom = false) {
    if (!state.activeChatUser) return;
    const otherId = state.activeChatUser.id;

    if (state.msgFetchingChatId === otherId) return;
    state.msgFetchingChatId = otherId;
    const seq = ++state.msgFetchSeq;

    try {
        const data = await api(`/messages?with=${encodeURIComponent(otherId)}`);

        if (seq !== state.msgFetchSeq) return;
        if (!state.activeChatUser || state.activeChatUser.id !== otherId) return;

        state.activeMessages = data.messages || [];
        state.loadingMessages = false;
        state.messagesLoadError = false;
        saveMessagesCache(otherId, state.activeMessages);

        if (data.other) {
            state.activeChatUser = data.other;
            updateChatStatus(data.other);
            applyAvatar($('chat-avatar'), data.other);
            $('chat-name').textContent = data.other.name || data.other.phone;
        }

        renderMessages(scrollToBottom);
    } catch (err) {
        if (seq !== state.msgFetchSeq) return;
        if (err.status === 401) {
            clearSession();
            showAuthScreen();
            return;
        }
        if (!state.activeChatUser || state.activeChatUser.id !== otherId) return;

        state.loadingMessages = false;
        if (!state.activeMessages.length) {
            state.messagesLoadError = true;
            renderMessages(false);
        }
    } finally {
        if (state.msgFetchingChatId === otherId) {
            state.msgFetchingChatId = null;
        }
    }
}

// ============================================================
// RENDU INCRÉMENTAL DES MESSAGES (pas de clignotement)
// ============================================================
function resetMessageRenderer() {
    msgRender.chatId = null;
    msgRender.rows.clear();
    msgRender.emptyShown = false;
    msgRender.loadingShown = false;
    msgRender.errorShown = false;
    const area = $('messages-area');
    if (area) area.innerHTML = '';
}

function contentSigOf(m) {
    return [
        m.deleted ? 1 : 0,
        m.content || '',
        m.mediaId || '',
        m.mediaType || '',
        m.editedAt || 0,
        m.mediaMeta ? JSON.stringify(m.mediaMeta) : ''
    ].join('|');
}

function metaSigOf(m) {
    return [(m.isRead ? 1 : 0), m.createdAt || 0].join('|');
}

function buildMetaInner(m) {
    const edited = (!m.deleted && m.editedAt) ? '<span class="msg-edited">modifié</span>' : '';
    const check = m.fromMe
        ? `<span class="check ${m.isRead ? '' : 'unread'}">${m.isRead ? '✓✓' : '✓'}</span>`
        : '';
    return `<span>${formatTime(m.createdAt)}</span>${edited}${check}`;
}

function buildMessageRow(m) {
    const row = document.createElement('div');
    row.className = 'msg-row ' + (m.fromMe ? 'me' : 'other');
    row.dataset.msgId = m.id;

    let inner = '';
    if (m.deleted) {
        inner = `<div class="msg-bubble msg-deleted">Message supprimé</div>`;
    } else {
        let mediaHtml = '';
        if (m.mediaId && m.mediaType === 'image') {
            mediaHtml = `<div class="msg-media-wrap"><img class="msg-media-img" loading="lazy" src="${mediaUrl(m.mediaId)}" alt="Photo"></div>`;
        } else if (m.mediaId && m.mediaType === 'video') {
            mediaHtml = `<div class="msg-media-wrap"><video class="msg-media-video" controls preload="metadata" src="${mediaUrl(m.mediaId)}"></video></div>`;
        } else if (m.mediaId && m.mediaType === 'audio') {
            mediaHtml = `<audio class="msg-audio-player" controls preload="metadata" src="${mediaUrl(m.mediaId)}"></audio>`;
        }
        const textHtml = m.content ? `<span>${escapeHtml(m.content)}</span>` : '';
        inner = `<div class="msg-bubble" data-own="${m.fromMe ? '1' : '0'}" data-msg-id="${escapeHtml(m.id)}" data-has-text="${m.content ? '1' : '0'}">${mediaHtml}${textHtml}</div>`;
    }

    row.innerHTML = `
        ${inner}
        <div class="msg-meta">${buildMetaInner(m)}</div>
    `;
    return row;
}

function renderMessages(scrollBottom = false, forceRebuild = false) {
    const area = $('messages-area');
    if (!area || !state.activeChatUser) return;

    const chatId = state.activeChatUser.id;

    if (forceRebuild || msgRender.chatId !== chatId) {
        area.innerHTML = '';
        msgRender.rows.clear();
        msgRender.chatId = chatId;
        msgRender.emptyShown = false;
        msgRender.loadingShown = false;
        msgRender.errorShown = false;
    }

    const prevScrollTop = area.scrollTop;
    const wasAtBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 90;

    // Aucun message
    if (!state.activeMessages.length) {
        if (state.loadingMessages) {
            if (!msgRender.loadingShown) {
                area.innerHTML = `
                    <div class="empty-state" style="margin:auto;">
                        <i class="fa-solid fa-spinner fa-spin"></i>
                        <p>Chargement des messages...</p>
                    </div>`;
                msgRender.loadingShown = true;
                msgRender.emptyShown = false;
                msgRender.errorShown = false;
                msgRender.rows.clear();
            }
            return;
        }

        if (state.messagesLoadError) {
            if (!msgRender.errorShown) {
                area.innerHTML = `
                    <div class="empty-state" style="margin:auto;">
                        <i class="fa-solid fa-wifi"></i>
                        <p>Impossible de charger les messages</p>
                        <small>Vérifiez votre connexion, nouvelle tentative...</small>
                    </div>`;
                msgRender.errorShown = true;
                msgRender.emptyShown = false;
                msgRender.loadingShown = false;
                msgRender.rows.clear();
            }
            return;
        }

        if (!msgRender.emptyShown) {
            area.innerHTML = `
                <div class="empty-state" style="margin:auto;">
                    <i class="fa-regular fa-comments"></i>
                    <p>Démarrez la discussion</p>
                    <small>Envoyez votre premier message</small>
                </div>`;
            msgRender.emptyShown = true;
            msgRender.loadingShown = false;
            msgRender.errorShown = false;
            msgRender.rows.clear();
        }
        return;
    }

    // Il y a des messages : enlever les placeholders
    if (msgRender.loadingShown || msgRender.emptyShown || msgRender.errorShown || area.querySelector('.empty-state')) {
        area.innerHTML = '';
        msgRender.loadingShown = false;
        msgRender.emptyShown = false;
        msgRender.errorShown = false;
        msgRender.rows.clear();
    }

    const desiredIds = new Set(state.activeMessages.map((m) => m.id));

    // Supprimer les lignes obsolètes
    for (const [id, info] of Array.from(msgRender.rows.entries())) {
        if (!desiredIds.has(id)) {
            info.el.remove();
            msgRender.rows.delete(id);
        }
    }

    // Ajouter / mettre à jour
    for (const m of state.activeMessages) {
        const contentSig = contentSigOf(m);
        const metaSig = metaSigOf(m);
        const existing = msgRender.rows.get(m.id);

        if (existing) {
            if (existing.contentSig !== contentSig) {
                const newEl = buildMessageRow(m);
                existing.el.replaceWith(newEl);
                existing.el = newEl;
                existing.contentSig = contentSig;
                existing.metaSig = metaSig;
            } else if (existing.metaSig !== metaSig) {
                const metaEl = existing.el.querySelector('.msg-meta');
                if (metaEl) metaEl.innerHTML = buildMetaInner(m);
                existing.metaSig = metaSig;
            }
        } else {
            const el = buildMessageRow(m);
            area.appendChild(el);
            msgRender.rows.set(m.id, { el, contentSig, metaSig });
        }
    }

    // Vérifier l'ordre du DOM
    const domIds = Array.from(area.children)
        .map((ch) => ch.dataset.msgId)
        .filter(Boolean);
    const desiredArr = state.activeMessages.map((m) => m.id);
    const orderOk = domIds.length === desiredArr.length && domIds.every((id, i) => id === desiredArr[i]);

    if (!orderOk) {
        const frag = document.createDocumentFragment();
        msgRender.rows.clear();
        for (const m of state.activeMessages) {
            const el = buildMessageRow(m);
            frag.appendChild(el);
            msgRender.rows.set(m.id, {
                el,
                contentSig: contentSigOf(m),
                metaSig: metaSigOf(m)
            });
        }
        area.innerHTML = '';
        area.appendChild(frag);
    }

    if (scrollBottom || wasAtBottom) {
        requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
    } else {
        area.scrollTop = prevScrollTop;
    }
}

// Délégation de clic sur les bulles (une seule fois)
function setupMessageClickDelegate() {
    const area = $('messages-area');
    if (!area || area._zcDelegated) return;
    area._zcDelegated = true;
    area.addEventListener('click', (e) => {
        const bubble = e.target.closest('.msg-bubble');
        if (!bubble) return;
        if (bubble.dataset.own !== '1') return;
        if (bubble.classList.contains('msg-deleted')) return;
        if (e.target.closest('audio, video, img, a, button')) return;
        e.stopPropagation();
        openMsgActionMenu(bubble.dataset.msgId, bubble.dataset.hasText === '1');
    });
}

// ============================================================
// ENVOI DE MESSAGE TEXTE
// ============================================================
function mergeLocalMessage(msg) {
    if (!msg || !state.activeChatUser) return;
    if (state.activeMessages.some((m) => m.id === msg.id)) return;
    state.activeMessages.push(msg);
    state.activeMessages.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    saveMessagesCache(state.activeChatUser.id, state.activeMessages);
}

async function sendMessage() {
    const input = $('message-input');
    const content = input.value.trim();
    if (!content || !state.activeChatUser) return;

    const btn = $('btn-send');
    btn.disabled = true;
    try {
        const res = await api('/messages', {
            method: 'POST',
            body: { toUserId: state.activeChatUser.id, content }
        });
        input.value = '';
        input.style.height = '42px';
        if (res && res.message) {
            mergeLocalMessage(res.message);
            renderMessages(true);
            loadMessages(false);
        } else {
            loadMessages(true);
        }
    } catch (err) {
        showToast(err.message || "Impossible d'envoyer le message", 'error');
    } finally {
        btn.disabled = false;
    }
}

$('btn-send').addEventListener('click', sendMessage);
$('message-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});
$('message-input').addEventListener('input', (e) => {
    e.target.style.height = '42px';
    e.target.style.height = Math.min(e.target.scrollHeight, 110) + 'px';
});

// ============================================================
// MENU ACTION MESSAGE (MODIFIER / SUPPRIMER)
// ============================================================
function openMsgActionMenu(msgId, hasText) {
    state.selectedMsgId = msgId;
    const menu = $('msg-action-menu');
    if (!menu) return;
    $('btn-msg-edit').style.display = hasText ? 'flex' : 'none';
    menu.classList.remove('hidden');
}

function hideMsgActionMenu() {
    const menu = $('msg-action-menu');
    if (menu) menu.classList.add('hidden');
    state.selectedMsgId = null;
}

$('btn-msg-cancel').addEventListener('click', hideMsgActionMenu);

$('btn-msg-edit').addEventListener('click', () => {
    const id = state.selectedMsgId;
    if (!id) return;
    const msg = state.activeMessages.find((m) => m.id === id);
    if (!msg || !msg.content) { showToast('Ce message ne contient pas de texte à modifier', 'error'); return; }
    state.editingMsgId = id;
    const input = $('edit-input');
    input.value = msg.content;
    $('edit-bar').classList.remove('hidden');
    hideMsgActionMenu();
    input.focus();
});

$('btn-edit-cancel').addEventListener('click', () => {
    state.editingMsgId = null;
    $('edit-bar').classList.add('hidden');
});

$('btn-edit-save').addEventListener('click', async () => {
    const id = state.editingMsgId;
    const content = $('edit-input').value.trim();
    if (!id || !content) { showToast('Message vide', 'error'); return; }
    try {
        await api('/messages', { method: 'PATCH', body: { id, content } });
        state.editingMsgId = null;
        $('edit-bar').classList.add('hidden');
        showToast('Message modifié', 'success');
        loadMessages(false);
    } catch (err) {
        showToast(err.message || 'Impossible de modifier', 'error');
    }
});

$('btn-msg-delete').addEventListener('click', async () => {
    const id = state.selectedMsgId;
    if (!id) return;
    if (!confirm('Supprimer ce message ?')) return;
    try {
        await api(`/messages?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        hideMsgActionMenu();
        showToast('Message supprimé', 'success');
        loadMessages(false);
    } catch (err) {
        showToast(err.message || 'Impossible de supprimer', 'error');
    }
});

document.addEventListener('click', (e) => {
    const menu = $('msg-action-menu');
    if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && !e.target.closest('.msg-bubble')) {
        hideMsgActionMenu();
    }
});

// ============================================================
// MÉDIAS : IMAGE / VIDÉO / VOCAL
// ============================================================
function fileToDataURL(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
    });
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

async function compressImageFile(file, maxDim = 900, quality = 0.72, maxBinaryBytes = MAX_MEDIA_BYTES) {
    const dataUrl = await fileToDataURL(file);
    const img = await loadImage(dataUrl);
    let scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    let w = Math.max(1, Math.round(img.width * scale));
    let h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);

    let q = quality;
    let out = canvas.toDataURL('image/jpeg', q);
    while (out.length * 3 / 4 > maxBinaryBytes && q > 0.35) {
        q -= 0.08;
        out = canvas.toDataURL('image/jpeg', q);
    }
    while (out.length * 3 / 4 > maxBinaryBytes && w > 200) {
        w = Math.round(w * 0.8);
        h = Math.round(h * 0.8);
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(img, 0, 0, w, h);
        out = canvas.toDataURL('image/jpeg', 0.6);
    }
    return out;
}

async function uploadMedia(kind, dataUrl, mime) {
    return api('/media', {
        method: 'POST',
        body: { kind, data: dataUrl, mime }
    });
}

async function sendMediaMessage(mediaId, mediaMeta = null, content = '') {
    if (!state.activeChatUser) return null;
    const toUserId = state.activeChatUser.id;
    const res = await api('/messages', {
        method: 'POST',
        body: {
            toUserId,
            content,
            mediaId,
            mediaMeta
        }
    });
    if (res && res.message && state.activeChatUser && state.activeChatUser.id === toUserId) {
        mergeLocalMessage(res.message);
        renderMessages(true);
        loadMessages(false);
    }
    return res;
}

$('btn-attach-media').addEventListener('click', () => {
    $('input-media-file').value = '';
    $('input-media-file').click();
});

$('input-media-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.activeChatUser) return;

    try {
        if (file.type.startsWith('image/')) {
            if (file.size > 15 * 1024 * 1024) { showToast('Image trop lourde (max 15 Mo)', 'error'); return; }
            showToast('Compression de la photo...', 'info');
            const dataUrl = await compressImageFile(file, 1000, 0.72, MAX_MEDIA_BYTES);
            const up = await uploadMedia('image', dataUrl, 'image/jpeg');
            await sendMediaMessage(up.id, { name: file.name }, '');
            showToast('Photo envoyée', 'success');
        } else if (file.type.startsWith('video/')) {
            if (file.size > MAX_MEDIA_BYTES) {
                showToast('Vidéo trop volumineuse (max ~380 Ko). Choisissez une vidéo plus courte.', 'error');
                return;
            }
            const dataUrl = await fileToDataURL(file);
            const up = await uploadMedia('video', dataUrl, file.type || 'video/mp4');
            await sendMediaMessage(up.id, { name: file.name }, '');
            showToast('Vidéo envoyée', 'success');
        } else {
            showToast('Type de fichier non supporté', 'error');
        }
    } catch (err) {
        showToast(err.message || "Impossible d'envoyer le média", 'error');
    }
});

// ---------- Enregistrement vocal ----------
function pickAudioMime() {
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const c of candidates) {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(c)) return c;
    }
    return '';
}

$('btn-voice-record').addEventListener('click', startVoiceRecording);

async function startVoiceRecording() {
    if (!state.activeChatUser) return;
    if (state.recorder && state.recorder.state !== 'inactive') return;
    if (!navigator.mediaDevices || !window.MediaRecorder) {
        showToast("L'enregistrement vocal n'est pas supporté par ce navigateur", 'error');
        return;
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        state.recStream = stream;
        state.recSeconds = 0;
        state.recCancelled = false;

        const mime = pickAudioMime();
        const opts = { audioBitsPerSecond: 32000 };
        if (mime) opts.mimeType = mime;
        const rec = new MediaRecorder(stream, opts);
        state.recorder = rec;
        const chunks = [];

        rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
        rec.onstop = async () => {
            clearInterval(state.recTimer);
            state.recTimer = null;
            const wasCancelled = state.recCancelled;
            const seconds = state.recSeconds;
            stopVoiceTracks();
            state.recorder = null;
            $('voice-rec-bar').classList.add('hidden');
            $('chat-input-bar').classList.remove('hidden');

            if (wasCancelled || !chunks.length) return;

            const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
            if (blob.size > MAX_MEDIA_BYTES) {
                showToast('Vocal trop long. Réessayez avec un message plus court.', 'error');
                return;
            }
            try {
                const dataUrl = await fileToDataURL(blob);
                const up = await uploadMedia('audio', dataUrl, blob.type || 'audio/webm');
                await sendMediaMessage(up.id, { duration: seconds }, '');
                showToast('Message vocal envoyé', 'success');
            } catch (err) {
                showToast(err.message || "Impossible d'envoyer le vocal", 'error');
            }
        };

        rec.start();
        $('chat-input-bar').classList.add('hidden');
        $('voice-rec-bar').classList.remove('hidden');
        $('voice-rec-timer').textContent = '0:00';

        state.recTimer = setInterval(() => {
            state.recSeconds++;
            $('voice-rec-timer').textContent = formatDuration(state.recSeconds);
            if (state.recSeconds >= 25) {
                $('btn-voice-stop').click();
            }
        }, 1000);
    } catch (err) {
        showToast("Micro inaccessible. Autorisez l'accès au microphone.", 'error');
    }
}

function stopVoiceTracks() {
    if (state.recStream) {
        state.recStream.getTracks().forEach((t) => t.stop());
        state.recStream = null;
    }
}

$('btn-voice-stop').addEventListener('click', () => {
    if (state.recorder && state.recorder.state !== 'inactive') {
        state.recCancelled = false;
        state.recorder.stop();
    }
});

$('btn-voice-cancel').addEventListener('click', () => {
    if (state.recorder && state.recorder.state !== 'inactive') {
        state.recCancelled = true;
        state.recorder.stop();
    } else {
        stopVoiceTracks();
        $('voice-rec-bar').classList.add('hidden');
        $('chat-input-bar').classList.remove('hidden');
    }
});

// ============================================================
// PROFIL DE L'AUTRE (CLIC SUR L'EN-TÊTE)
// ============================================================
function openProfileUi() {
    const u = state.activeChatUser;
    if (!u) return;
    applyAvatar($('profile-modal-avatar'), u);
    $('profile-modal-name').textContent = u.name || u.phone;
    $('profile-modal-phone').textContent = u.phone;
    $('profile-modal-status').textContent = isOnline(u.lastSeen) ? 'En ligne' : (u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : 'Hors ligne');
    $('profile-modal').classList.remove('hidden');
    pushNav('profile');
}

function closeProfileUi() {
    $('profile-modal').classList.add('hidden');
}

function requestCloseProfile() {
    if (history.state && history.state.zc === 'profile') {
        history.back();
    } else {
        closeProfileUi();
    }
}

$('chat-header-clickable').addEventListener('click', openProfileUi);
$('btn-close-profile').addEventListener('click', requestCloseProfile);
$('profile-modal').addEventListener('click', (e) => {
    if (e.target === $('profile-modal')) requestCloseProfile();
});

// ============================================================
// PARAMÈTRES DU PROFIL
// ============================================================
function openSettings() {
    const u = state.user;
    if (!u) return;
    $('set-firstname').value = u.firstName || '';
    $('set-lastname').value = u.lastName || '';
    $('set-phone').value = u.phone || '';
    $('set-chat-bg').value = (u.chatBg && /^#[0-9a-fA-F]{6}$/.test(u.chatBg)) ? u.chatBg : '#070b14';
    applyTheme(u.theme);
    renderSettingsMedia();
    $('settings-feedback').classList.add('hidden');
    $('settings-screen').classList.remove('hidden');
    pushNav('settings');
}

function closeSettingsUi() {
    $('settings-screen').classList.add('hidden');
}

function requestCloseSettings() {
    if (history.state && history.state.zc === 'settings') {
        history.back();
    } else {
        closeSettingsUi();
    }
}

$('btn-open-settings').addEventListener('click', openSettings);
$('btn-settings').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', requestCloseSettings);
$('settings-screen').addEventListener('click', (e) => {
    if (e.target === $('settings-screen')) requestCloseSettings();
});

$('btn-save-profile').addEventListener('click', async () => {
    const btn = $('btn-save-profile');
    btn.disabled = true;
    try {
        const firstName = $('set-firstname').value.trim();
        const lastName = $('set-lastname').value.trim();
        const phone = $('set-phone').value.trim();
        const data = await api('/me', {
            method: 'PATCH',
            body: { firstName, lastName, phone }
        });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        showHomeScreen();
        showSettingsFeedback('Profil mis à jour');
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur sauvegarde', true);
    } finally {
        btn.disabled = false;
    }
});

// ---------- Médias de profil / fond ----------
function renderSettingsMedia() {
    const u = state.user;
    if (!u) return;
    const avatars = Array.isArray(u.avatars) ? u.avatars : [];
    const backgrounds = Array.isArray(u.backgrounds) ? u.backgrounds : [];

    const avList = $('avatars-list');
    if (!avatars.length) {
        avList.innerHTML = `<div class="media-empty">Aucune photo de profil pour le moment.</div>`;
    } else {
        avList.innerHTML = avatars.map((id) => `
            <div class="media-item ${u.avatarMediaId === id ? 'selected' : ''}" data-media-id="${escapeHtml(id)}" data-kind="avatar">
                <img src="${mediaUrl(id)}" alt="Photo de profil">
                ${u.avatarMediaId === id ? '<span class="media-active-tag">Actif</span>' : ''}
                <button class="media-delete" data-action="delete" type="button" title="Supprimer">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        `).join('');
    }

    const bgList = $('backgrounds-list');
    if (!backgrounds.length) {
        bgList.innerHTML = `<div class="media-empty">Aucun fond d'écran pour le moment.</div>`;
    } else {
        bgList.innerHTML = backgrounds.map((id) => `
            <div class="media-item ${state.chatBgImageId === id ? 'selected' : ''}" data-media-id="${escapeHtml(id)}" data-kind="background">
                <img src="${mediaUrl(id)}" alt="Fond d'écran">
                ${state.chatBgImageId === id ? '<span class="media-active-tag">Actif</span>' : ''}
                <button class="media-delete" data-action="delete" type="button" title="Supprimer">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        `).join('');
    }

    avList.querySelectorAll('.media-item').forEach((el) => {
        const id = el.dataset.mediaId;
        el.addEventListener('click', async (e) => {
            if (e.target.closest('[data-action="delete"]')) return;
            try {
                const data = await api('/me', { method: 'PATCH', body: { avatarMediaId: id } });
                state.user = data.user;
                localStorage.setItem(USER_KEY, JSON.stringify(data.user));
                renderSettingsMedia();
                showHomeScreen();
                showSettingsFeedback('Photo de profil active');
            } catch (err) {
                showSettingsFeedback(err.message || 'Erreur', true);
            }
        });
        el.querySelector('[data-action="delete"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            await deleteMedia(id);
        });
    });

    bgList.querySelectorAll('.media-item').forEach((el) => {
        const id = el.dataset.mediaId;
        el.addEventListener('click', (e) => {
            if (e.target.closest('[data-action="delete"]')) return;
            state.chatBgImageId = id;
            localStorage.setItem(CHAT_BG_IMG_KEY, id);
            applyChatBg();
            renderSettingsMedia();
            showSettingsFeedback('Fond d\'écran appliqué');
        });
        el.querySelector('[data-action="delete"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (state.chatBgImageId === id) {
                state.chatBgImageId = null;
                localStorage.removeItem(CHAT_BG_IMG_KEY);
                applyChatBg();
            }
            await deleteMedia(id);
        });
    });
}

async function deleteMedia(id) {
    if (!confirm('Supprimer cette image ?')) return;
    try {
        await api(`/media?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        const me = await api('/me');
        state.user = me.user;
        localStorage.setItem(USER_KEY, JSON.stringify(state.user));
        if (state.chatBgImageId === id) {
            state.chatBgImageId = null;
            localStorage.removeItem(CHAT_BG_IMG_KEY);
        }
        applyChatBg();
        renderSettingsMedia();
        showHomeScreen();
        showSettingsFeedback('Image supprimée');
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur suppression', true);
    }
}

$('btn-add-avatar').addEventListener('click', () => {
    const avatars = Array.isArray(state.user?.avatars) ? state.user.avatars : [];
    if (avatars.length >= MAX_AVATARS) {
        showSettingsFeedback(`Maximum ${MAX_AVATARS} photos de profil`, true);
        return;
    }
    $('input-avatar-file').value = '';
    $('input-avatar-file').click();
});

$('input-avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
        showSettingsFeedback('Ajout de la photo...');
        const dataUrl = await compressImageFile(file, 512, 0.75, MAX_MEDIA_BYTES);
        const up = await uploadMedia('avatar', dataUrl, 'image/jpeg');
        const current = Array.isArray(state.user.avatars) ? state.user.avatars.slice() : [];
        current.push(up.id);
        const data = await api('/me', {
            method: 'PATCH',
            body: { avatars: current, avatarMediaId: up.id }
        });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        renderSettingsMedia();
        showHomeScreen();
        showSettingsFeedback('Photo de profil ajoutée');
    } catch (err) {
        showSettingsFeedback(err.message || 'Impossible d\'ajouter la photo', true);
    }
});

$('btn-add-bg').addEventListener('click', () => {
    const bgs = Array.isArray(state.user?.backgrounds) ? state.user.backgrounds : [];
    if (bgs.length >= MAX_BACKGROUNDS) {
        showSettingsFeedback(`Maximum ${MAX_BACKGROUNDS} fonds d'écran`, true);
        return;
    }
    $('input-bg-file').value = '';
    $('input-bg-file').click();
});

$('input-bg-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
        showSettingsFeedback('Ajout du fond d\'écran...');
        const dataUrl = await compressImageFile(file, 900, 0.7, MAX_MEDIA_BYTES);
        const up = await uploadMedia('background', dataUrl, 'image/jpeg');
        const current = Array.isArray(state.user.backgrounds) ? state.user.backgrounds.slice() : [];
        current.push(up.id);
        const data = await api('/me', {
            method: 'PATCH',
            body: { backgrounds: current }
        });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        renderSettingsMedia();
        showSettingsFeedback('Fond d\'écran ajouté');
    } catch (err) {
        showSettingsFeedback(err.message || 'Impossible d\'ajouter le fond', true);
    }
});

// ---------- Thèmes ----------
document.querySelectorAll('.theme-option').forEach((btn) => {
    btn.addEventListener('click', async () => {
        const theme = btn.dataset.theme;
        applyTheme(theme);
        try {
            const data = await api('/me', { method: 'PATCH', body: { theme } });
            state.user = data.user;
            localStorage.setItem(USER_KEY, JSON.stringify(data.user));
            showSettingsFeedback('Thème mis à jour');
        } catch (err) {
            showSettingsFeedback(err.message || 'Erreur thème', true);
        }
    });
});

// ---------- Couleur de fond du chat ----------
let bgColorDebounce = null;
$('set-chat-bg').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(bgColorDebounce);
    bgColorDebounce = setTimeout(async () => {
        try {
            const data = await api('/me', { method: 'PATCH', body: { chatBg: val } });
            state.user = data.user;
            localStorage.setItem(USER_KEY, JSON.stringify(data.user));
            applyChatBg();
        } catch (err) {
            showSettingsFeedback(err.message || 'Erreur couleur', true);
        }
    }, 400);
});

$('btn-chat-bg-reset').addEventListener('click', async () => {
    try {
        const data = await api('/me', { method: 'PATCH', body: { chatBg: 'default' } });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        state.chatBgImageId = null;
        localStorage.removeItem(CHAT_BG_IMG_KEY);
        $('set-chat-bg').value = '#070b14';
        applyChatBg();
        renderSettingsMedia();
        showSettingsFeedback('Fond d\'écran réinitialisé');
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur réinitialisation', true);
    }
});

// ============================================================
// APPELS AUDIO / VIDÉO (WebRTC)
// ============================================================
const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
];

function rtcSupported() {
    return !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

async function pollCalls() {
    if (!state.token || !state.user) return;
    if (state.callsBusy) return;
    state.callsBusy = true;
    try {
        if (state.call) {
            await pollActiveCall();
            return;
        }
        const data = await api('/calls/active');
        const call = data.call;
        if (!call) {
            if (state.incomingCall) {
                state.incomingCall = null;
                $('incoming-call-overlay').classList.add('hidden');
            }
            return;
        }

        if (call.calleeId === state.user.id && call.status === 'ringing') {
            if (!state.incomingCall || state.incomingCall.id !== call.id) {
                state.incomingCall = call;
                showIncomingCall(call);
            }
        } else if (call.status === 'ringing' && call.callerId !== state.user.id && state.incomingCall && state.incomingCall.id === call.id) {
            state.incomingCall = null;
            $('incoming-call-overlay').classList.add('hidden');
        }
    } catch (err) {
        // silencieux
    } finally {
        state.callsBusy = false;
    }
}

function showIncomingCall(call) {
    const peer = call.peer || { name: 'Inconnu', phone: '' };
    $('incoming-caller-name').textContent = peer.name || peer.phone || 'Inconnu';
    $('incoming-call-type').textContent = call.type === 'video' ? 'Appel vidéo entrant...' : 'Appel audio entrant...';
    applyAvatar($('incoming-caller-avatar'), peer);
    $('incoming-call-overlay').classList.remove('hidden');
}

async function rejectIncomingCall() {
    const call = state.incomingCall;
    if (!call) {
        $('incoming-call-overlay').classList.add('hidden');
        return;
    }
    $('incoming-call-overlay').classList.add('hidden');
    state.incomingCall = null;
    try {
        await api('/calls', { method: 'PATCH', body: { id: call.id, status: 'rejected' } });
    } catch {}
}

$('btn-call-reject').addEventListener('click', rejectIncomingCall);

$('btn-call-accept').addEventListener('click', async () => {
    const call = state.incomingCall;
    if (!call) return;
    $('incoming-call-overlay').classList.add('hidden');
    state.incomingCall = null;
    try {
        await acceptCall(call);
    } catch (err) {
        showToast(err.message || "Impossible d'accepter l'appel", 'error');
        cleanupCall(true);
    }
});

$('btn-audio-call').addEventListener('click', () => startOutgoingCall('audio'));
$('btn-video-call').addEventListener('click', () => startOutgoingCall('video'));

async function startOutgoingCall(type) {
    if (!rtcSupported()) {
        showToast("Les appels ne sont pas supportés par ce navigateur", 'error');
        return;
    }
    if (!state.activeChatUser || state.call) return;

    const peer = state.activeChatUser;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: type === 'video' ? { facingMode: 'user' } : false
        });
        state.localStream = stream;

        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        state.pc = pc;
        state.localIce = [];
        state.remoteIceAdded = 0;

        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        pc.onicecandidate = (e) => {
            if (e.candidate) {
                state.localIce.push(e.candidate.toJSON());
                scheduleCallPatch();
            }
        };
        pc.ontrack = (e) => {
            if (e.streams && e.streams[0]) {
                state.remoteStream = e.streams[0];
                attachRemoteStream();
            }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const data = await api('/calls', {
            method: 'POST',
            body: { calleeId: peer.id, type, offer: pc.localDescription }
        });

        state.call = {
            id: data.call.id,
            type,
            role: 'caller',
            peer,
            status: 'ringing'
        };
        state.callStartedAt = null;
        showCallUi(peer, 'Appel en cours...');
        $('call-overlay').classList.remove('hidden');
        if (type === 'video') {
            $('local-video').srcObject = stream;
            $('local-video').classList.remove('hidden');
        }
    } catch (err) {
        cleanupCall(true);
        showToast("Micro/caméra inaccessible ou appel impossible", 'error');
    }
}

async function acceptCall(call) {
    const peer = call.peer || { name: 'Inconnu', phone: '' };
    const type = call.type === 'video' ? 'video' : 'audio';

    const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: type === 'video' ? { facingMode: 'user' } : false
    });
    state.localStream = stream;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    state.pc = pc;
    state.localIce = [];
    state.remoteIceAdded = 0;

    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => {
        if (e.candidate) {
            state.localIce.push(e.candidate.toJSON());
            scheduleCallPatch();
        }
    };
    pc.ontrack = (e) => {
        if (e.streams && e.streams[0]) {
            state.remoteStream = e.streams[0];
            attachRemoteStream();
        }
    };

    await pc.setRemoteDescription(new RTCSessionDescription(call.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await api('/calls', {
        method: 'PATCH',
        body: { id: call.id, status: 'accepted', answer: pc.localDescription }
    });

    state.call = {
        id: call.id,
        type,
        role: 'callee',
        peer,
        status: 'accepted'
    };
    state.callStartedAt = Date.now();
    showCallUi(peer, 'Connecté');
    $('call-overlay').classList.remove('hidden');
    startCallTimer();
    if (type === 'video') {
        $('local-video').srcObject = stream;
        $('local-video').classList.remove('hidden');
    }
}

function showCallUi(peer, statusText) {
    applyAvatar($('call-peer-avatar'), peer);
    $('call-peer-name').textContent = peer.name || peer.phone || 'Appel';
    $('call-status').textContent = statusText;
    $('call-timer').textContent = '00:00';
    $('remote-video').classList.add('hidden');
    $('local-video').classList.add('hidden');
    $('call-audio-placeholder').classList.remove('hidden');
}

function attachRemoteStream() {
    if (!state.remoteStream || !state.call) return;
    const isVideo = state.call.type === 'video';
    if (isVideo) {
        const rv = $('remote-video');
        rv.srcObject = state.remoteStream;
        rv.classList.remove('hidden');
        $('call-audio-placeholder').classList.add('hidden');
    } else {
        if (!state.remoteAudioEl) {
            const a = document.createElement('audio');
            a.autoplay = true;
            a.style.display = 'none';
            $('call-overlay').appendChild(a);
            state.remoteAudioEl = a;
        }
        state.remoteAudioEl.srcObject = state.remoteStream;
        $('call-audio-placeholder').classList.remove('hidden');
    }
}

function scheduleCallPatch() {
    if (!state.call) return;
    clearTimeout(state.icePatchTimer);
    state.icePatchTimer = setTimeout(async () => {
        if (!state.call) return;
        try {
            const body = { id: state.call.id };
            if (state.call.role === 'caller') body.callerIce = state.localIce;
            else body.calleeIce = state.localIce;
            await api('/calls', { method: 'PATCH', body });
        } catch {}
    }, 300);
}

async function pollActiveCall() {
    if (!state.call) return;
    try {
        const data = await api(`/calls?id=${encodeURIComponent(state.call.id)}`);
        const call = data.call;
        if (!call) { cleanupCall(true); return; }

        if (['ended', 'rejected', 'missed'].includes(call.status)) {
            if (call.status === 'rejected') showToast('Appel refusé', 'info');
            cleanupCall(true);
            return;
        }

        if (state.call.role === 'caller') {
            if (call.status === 'accepted' && call.answer && state.pc && !state.pc.currentRemoteDescription) {
                await state.pc.setRemoteDescription(new RTCSessionDescription(call.answer));
                state.call.status = 'accepted';
                $('call-status').textContent = 'Connecté';
                state.callStartedAt = Date.now();
                startCallTimer();
            }
            await processRemoteIce(call.calleeIce);
        } else {
            await processRemoteIce(call.callerIce);
        }
    } catch (err) {
        if (err.status === 404) cleanupCall(true);
    }
}

async function processRemoteIce(list) {
    if (!state.pc || !Array.isArray(list)) return;
    while (state.remoteIceAdded < list.length) {
        const cand = list[state.remoteIceAdded++];
        try {
            await state.pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch {}
    }
}

function startCallTimer() {
    if (state.callTimerInt) clearInterval(state.callTimerInt);
    state.callTimerInt = setInterval(() => {
        if (!state.callStartedAt) return;
        const sec = Math.floor((Date.now() - state.callStartedAt) / 1000);
        $('call-timer').textContent = formatDuration(sec);
    }, 1000);
}

$('btn-call-mute').addEventListener('click', () => {
    if (!state.localStream) return;
    state.callMuted = !state.callMuted;
    state.localStream.getAudioTracks().forEach((t) => { t.enabled = !state.callMuted; });
    $('btn-call-mute').classList.toggle('active', state.callMuted);
    $('btn-call-mute').innerHTML = state.callMuted
        ? '<i class="fa-solid fa-microphone-slash"></i>'
        : '<i class="fa-solid fa-microphone"></i>';
});

$('btn-call-end').addEventListener('click', async () => {
    if (state.call) {
        try {
            await api('/calls', { method: 'PATCH', body: { id: state.call.id, status: 'ended' } });
        } catch {}
    }
    cleanupCall(true);
});

function cleanupCall(updateUi = true) {
    clearTimeout(state.icePatchTimer);
    if (state.callTimerInt) { clearInterval(state.callTimerInt); state.callTimerInt = null; }
    if (state.localStream) {
        state.localStream.getTracks().forEach((t) => t.stop());
        state.localStream = null;
    }
    if (state.pc) {
        try { state.pc.close(); } catch {}
        state.pc = null;
    }
    if (state.remoteAudioEl) {
        try { state.remoteAudioEl.srcObject = null; state.remoteAudioEl.remove(); } catch {}
        state.remoteAudioEl = null;
    }
    state.remoteStream = null;
    state.localIce = [];
    state.remoteIceAdded = 0;
    state.call = null;
    state.callStartedAt = null;
    state.callMuted = false;

    if (updateUi) {
        $('call-overlay').classList.add('hidden');
        $('incoming-call-overlay').classList.add('hidden');
        $('remote-video').srcObject = null;
        $('local-video').srcObject = null;
        $('btn-call-mute').classList.remove('active');
        $('btn-call-mute').innerHTML = '<i class="fa-solid fa-microphone"></i>';
    }
}

// ============================================================
// DÉMARRAGE ROBUSTE
// ============================================================
async function boot() {
    if (state.booted) return;
    state.booted = true;

    // Cacher immédiatement l'écran de connexion pour éviter le flash
    const auth = $('auth-screen');
    if (auth) auth.classList.add('hidden');

    const splash = showBootSplash();

    setupMessageClickDelegate();
    window.addEventListener('popstate', onPopState);

    // Rafraîchissement immédiat au retour sur l'onglet / réseau
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.token && state.user) {
            if (state.activeChatUser) loadMessages(false);
            else loadChats(true);
            pollCalls();
        }
    });

    window.addEventListener('online', () => {
        if (state.token && state.user) {
            if (state.activeChatUser) loadMessages(false);
            else loadChats(true);
        }
    });

    window.addEventListener('pageshow', (e) => {
        if (e.persisted && state.token && state.user) {
            if (state.activeChatUser) loadMessages(false);
            else loadChats(true);
            pollCalls();
        }
    });

    let restored = false;

    if (state.token && state.user) {
        try {
            const me = await api('/me');
            state.user = me.user;
            localStorage.setItem(USER_KEY, JSON.stringify(state.user));
            restored = true;
        } catch (err) {
            if (err.status === 401 || err.status === 403) {
                // Session réellement expirée
                clearSession();
            } else {
                // Coupure réseau : on garde la session en cache
                restored = true;
            }
        }
    }

    if (restored && state.token && state.user) {
        applyTheme(state.user.theme);
        applyChatBg();
        await enterApp();
    } else {
        applyTheme('midnight');
        showAuthScreen();
    }

    hideBootSplash(splash);
}

window.addEventListener('beforeunload', () => {
    cleanupCall(false);
});

boot();
