// ============================================================
// ZENOCHAT — Logique frontend complète
// API : Cloudflare Worker v2 + D1 (zenochat-api)
// ============================================================

const API_BASE = 'https://zenochat-api.noreplyinfo-pl.workers.dev';
const TOKEN_KEY = 'zenochat_token';
const USER_KEY = 'zenochat_user';
const CHAT_BG_IMG_KEY = 'zenochat_chat_bg_id';

const MAX_AVATARS = 5;
const MAX_BACKGROUNDS = 5;
const MAX_MEDIA_BYTES = 380 * 1024; // ~380 Ko binaire (limite Worker D1)

const state = {
    token: localStorage.getItem(TOKEN_KEY) || null,
    user: JSON.parse(localStorage.getItem(USER_KEY) || 'null'),
    chats: [],
    activeChatUser: null,
    activeMessages: [],
    selectedMsgId: null,
    editingMsgId: null,
    chatBgImageId: localStorage.getItem(CHAT_BG_IMG_KEY) || null,
    pollTimer: null,
    chatPollTimer: null,
    callPollTimer: null,
    callTimerInt: null,
    // Vocal
    recorder: null,
    recStream: null,
    recTimer: null,
    recSeconds: 0,
    recCancelled: false,
    // Appels WebRTC
    incomingCall: null,
    call: null, // { id, type, role, peer, status }
    pc: null,
    localStream: null,
    remoteStream: null,
    remoteAudioEl: null,
    localIce: [],
    remoteIceAdded: 0,
    callStartedAt: null,
    callMuted: false,
    icePatchTimer: null
};

// ============================================================
// UTILITAIRES
// ============================================================
function $(id) { return document.getElementById(id); }

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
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
// API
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
    showHomeScreen();
    startAllPolling();
    await loadChats();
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
    if (!list) return;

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
                <div class="chat-avatar" data-avatar-user="${escapeHtml(u.id)}"></div>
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
    state.selectedMsgId = null;
    state.editingMsgId = null;
    hideMsgActionMenu();
    $('edit-bar').classList.add('hidden');

    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.remove('hidden');

    applyAvatar($('chat-avatar'), otherUser);
    $('chat-name').textContent = otherUser.name || otherUser.phone;
    updateChatStatus(otherUser);
    applyChatBg();

    await loadMessages(true);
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

$('btn-back-chat').addEventListener('click', async () => {
    if (state.call) return;
    state.activeChatUser = null;
    state.activeMessages = [];
    hideMsgActionMenu();
    $('edit-bar').classList.add('hidden');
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
            applyAvatar($('chat-avatar'), data.other);
            $('chat-name').textContent = data.other.name || data.other.phone;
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
    if (!area) return;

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

        let inner = '';
        if (m.deleted) {
            inner = `<div class="msg-bubble msg-deleted">Message supprimé</div>`;
        } else {
            let mediaHtml = '';
            if (m.mediaId && m.mediaType === 'image') {
                mediaHtml = `<div class="msg-media-wrap"><img class="msg-media-img" src="${mediaUrl(m.mediaId)}" alt="Photo"></div>`;
            } else if (m.mediaId && m.mediaType === 'video') {
                mediaHtml = `<div class="msg-media-wrap"><video class="msg-media-video" controls src="${mediaUrl(m.mediaId)}"></video></div>`;
            } else if (m.mediaId && m.mediaType === 'audio') {
                mediaHtml = `<audio class="msg-audio-player" controls src="${mediaUrl(m.mediaId)}"></audio>`;
            }
            const textHtml = m.content ? `<span>${escapeHtml(m.content)}</span>` : '';
            inner = `<div class="msg-bubble" data-own="${m.fromMe ? '1' : '0'}" data-msg-id="${escapeHtml(m.id)}" data-has-text="${m.content ? '1' : '0'}">${mediaHtml}${textHtml}</div>`;
        }

        const editedTag = (!m.deleted && m.editedAt) ? `<span class="msg-edited">modifié</span>` : '';

        return `
            <div class="msg-row ${cls}" data-msg-id="${escapeHtml(m.id)}">
                ${inner}
                <div class="msg-meta">
                    <span>${formatTime(m.createdAt)}</span>
                    ${editedTag}
                    ${check}
                </div>
            </div>`;
    }).join('');

    area.querySelectorAll('.msg-bubble[data-own="1"]').forEach((el) => {
        if (el.classList.contains('msg-deleted')) return;
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            openMsgActionMenu(el.dataset.msgId, el.dataset.hasText === '1');
        });
    });

    if (scrollBottom) {
        requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
    }
}

// ============================================================
// ENVOI DE MESSAGE TEXTE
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
        input.style.height = '42px';
        await loadMessages(true);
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
        await loadMessages(true);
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
        await loadMessages(true);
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
    const data = await api('/media', {
        method: 'POST',
        body: { kind, data: dataUrl, mime }
    });
    return data;
}

async function sendMediaMessage(mediaId, mediaMeta = null, content = '') {
    if (!state.activeChatUser) return;
    await api('/messages', {
        method: 'POST',
        body: {
            toUserId: state.activeChatUser.id,
            content,
            mediaId,
            mediaMeta
        }
    });
    await loadMessages(true);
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
$('chat-header-clickable').addEventListener('click', () => {
    const u = state.activeChatUser;
    if (!u) return;
    applyAvatar($('profile-modal-avatar'), u);
    $('profile-modal-name').textContent = u.name || u.phone;
    $('profile-modal-phone').textContent = u.phone;
    $('profile-modal-status').textContent = isOnline(u.lastSeen) ? 'En ligne' : (u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : 'Hors ligne');
    $('profile-modal').classList.remove('hidden');
});

$('btn-close-profile').addEventListener('click', () => {
    $('profile-modal').classList.add('hidden');
});

$('profile-modal').addEventListener('click', (e) => {
    if (e.target === $('profile-modal')) $('profile-modal').classList.add('hidden');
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
}

$('btn-open-settings').addEventListener('click', openSettings);
$('btn-settings').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', () => $('settings-screen').classList.add('hidden'));
$('settings-screen').addEventListener('click', (e) => {
    if (e.target === $('settings-screen')) $('settings-screen').classList.add('hidden');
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

    // Bindings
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
    if (state.call) {
        await pollActiveCall();
        return;
    }
    try {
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
            // Annulé par l'appelant
            state.incomingCall = null;
            $('incoming-call-overlay').classList.add('hidden');
        }
    } catch (err) {
        // ignore
    }
}

function showIncomingCall(call) {
    const peer = call.peer || { name: 'Inconnu', phone: '' };
    $('incoming-caller-name').textContent = peer.name || peer.phone || 'Inconnu';
    $('incoming-call-type').textContent = call.type === 'video' ? 'Appel vidéo entrant...' : 'Appel audio entrant...';
    applyAvatar($('incoming-caller-avatar'), peer);
    $('incoming-call-overlay').classList.remove('hidden');
}

$('btn-call-reject').addEventListener('click', async () => {
    const call = state.incomingCall;
    if (!call) return;
    $('incoming-call-overlay').classList.add('hidden');
    state.incomingCall = null;
    try {
        await api('/calls', { method: 'PATCH', body: { id: call.id, status: 'rejected' } });
    } catch {}
});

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
// DÉMARRAGE
// ============================================================
async function init() {
    if (state.token && state.user) {
        try {
            const me = await api('/me');
            state.user = me.user;
            localStorage.setItem(USER_KEY, JSON.stringify(me.user));
            applyTheme(state.user.theme);
            applyChatBg();
            await enterApp();
            return;
        } catch {
            clearSession();
        }
    }
    applyTheme('midnight');
    showAuthScreen();
}

// Nettoyage propre quand on quitte
window.addEventListener('beforeunload', () => {
    if (state.call) {
        try {
            navigator.sendBeacon(`${API_BASE}/calls?token=${encodeURIComponent(state.token || '')}`);
        } catch {}
    }
    cleanupCall(false);
});

init();
