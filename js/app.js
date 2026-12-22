// ============================================================
// ZENOCHAT — Logique frontend complète (PWA + Push + Médias + Appels)
// Worker v5 + Pont natif Android (FCM + notifications + appels plein écran)
// FIX v5 : TURN + audio séparé + vidéo muette + attente vraie frame vidéo
// ============================================================

const API_BASE = 'https://zenochat-api.noreplyinfo-pl.workers.dev';
const TOKEN_KEY = 'zenochat_token';
const USER_KEY = 'zenochat_user';
const CHAT_BG_IMG_KEY = 'zenochat_chat_bg_id';
const CHATS_CACHE_KEY = 'zenochat_chats_cache_v1';
const MSG_CACHE_PREFIX = 'zenochat_msgs_v1_';
const AUTO_PUSH_TRIED_KEY = 'zenochat_auto_push_tried';
const KNOWN_UNREAD_KEY = 'zenochat_known_unread_v1';

const MAX_AVATARS = 5;
const MAX_BACKGROUNDS = 5;
const MAX_MEDIA_BYTES = 380 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const CHUNK_BYTES = 240 * 1024;

const SETTINGS_PROFILE_FIELDS = [
    'bio', 'location', 'country', 'age', 'gender',
    'profession', 'email', 'availability', 'website'
];

function isNativeAndroidApp() {
    try {
        return !!(window.AndroidBridge) || /ZenoChatNative/i.test(navigator.userAgent || '');
    } catch { return false; }
}

function syncNativeAuth() {
    try {
        if (window.AndroidBridge && window.AndroidBridge.syncAuth && state.token) {
            window.AndroidBridge.syncAuth(state.token, state.user ? state.user.id : '');
        }
    } catch {}
}

const state = {
    token: localStorage.getItem(TOKEN_KEY) || null,
    user: JSON.parse(localStorage.getItem(USER_KEY) || 'null'),
    chats: [],
    chatsSig: '',
    loadingChats: false,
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
    voiceTargetId: null,
    uploadingMedia: false,
    pendingChatId: null,
    pendingChatFocusReply: false,
    pendingIncomingCall: null,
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
    videoCheckInt: null,
    booted: false,
    deferredInstallPrompt: null,
    inappAlertChatId: null,
    inappAlertShownFor: null
};

const msgRender = {
    chatId: null,
    rows: new Map(),
    emptyShown: false,
    loadingShown: false,
    errorShown: false
};

const imgEditor = {
    open: false,
    mediaId: null,
    targetUserId: null,
    sourceImage: null,
    initialW: 0,
    initialH: 0,
    baseCanvas: null,
    annotCanvas: null,
    viewCanvas: null,
    annotCtx: null,
    viewCtx: null,
    tool: 'pen',
    color: '#ef4444',
    drawing: false,
    lastPoint: null,
    cropStart: null,
    cropRect: null,
    undoStack: []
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

function applyProfileCover(el, user) {
    if (!el || !user) return;
    const id =
        user.coverMediaId ||
        user.cover_media_id ||
        (Array.isArray(user.backgrounds) && user.backgrounds[0]) ||
        null;
    if (id) {
        el.style.background = `#1e293b url("${mediaUrl(id)}") center/cover no-repeat`;
    } else {
        const c = user.avatarColor || user.avatar_color || '#4f46e5';
        el.style.background = `linear-gradient(135deg, ${c}, #10b981)`;
    }
}

function themeLabel(theme) {
    if (theme === 'dark') return 'Noir';
    if (theme === 'light') return 'Clair';
    return 'Bleu nuit';
}

function userPublicProfile() {
    const u = state.user || {};
    return (u.profile && typeof u.profile === 'object') ? u.profile : {};
}

// ============================================================
// SONNERIE WEB (secours pour PWA sans APK)
// ============================================================
let webRingtoneCtx = null;
let webRingtoneInterval = null;

function startWebRingtone() {
    if (window.AndroidBridge) return;
    if (webRingtoneInterval) return;
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        webRingtoneCtx = new Ctx();
        const beep = () => {
            try {
                if (!webRingtoneCtx) return;
                const o = webRingtoneCtx.createOscillator();
                const g = webRingtoneCtx.createGain();
                o.type = 'sine';
                o.frequency.value = 880;
                g.gain.value = 0.15;
                o.connect(g);
                g.connect(webRingtoneCtx.destination);
                o.start();
                setTimeout(() => { try { o.stop(); } catch {} }, 420);
            } catch {}
        };
        beep();
        webRingtoneInterval = setInterval(beep, 1500);
    } catch {}
}

function stopWebRingtone() {
    if (webRingtoneInterval) {
        clearInterval(webRingtoneInterval);
        webRingtoneInterval = null;
    }
    try {
        if (webRingtoneCtx) {
            webRingtoneCtx.close();
            webRingtoneCtx = null;
        }
    } catch {}
}

// ============================================================
// MISE À JOUR UI PROFIL / PARAMÈTRES
// ============================================================
function updateProfileTabUi() {
    const u = state.user;
    if (!u) return;
    const p = userPublicProfile();

    if ($('tab-my-name')) $('tab-my-name').textContent = u.name || u.phone;
    if ($('tab-my-phone')) $('tab-my-phone').textContent = u.phone;
    if ($('tab-profile-fullname')) $('tab-profile-fullname').textContent = u.name || u.phone;
    if ($('tab-profile-phone-row')) $('tab-profile-phone-row').textContent = u.phone;

    applyAvatar($('tab-my-avatar'), u);
    applyProfileCover($('tab-profile-cover'), u);

    const setVal = (id, val, fallback = 'Non renseigné') => {
        const el = $(id);
        if (!el) return;
        el.textContent = val && String(val).trim() ? val : fallback;
    };

    setVal('tab-profile-bio', p.bio);
    setVal('tab-profile-location', p.location);
    setVal('tab-profile-country', p.country);
    setVal('tab-profile-age', p.age);
    setVal('tab-profile-gender', p.gender, 'Non précisé');
    setVal('tab-profile-profession', p.profession);
    setVal('tab-profile-email', p.email);
    setVal('tab-profile-availability', p.availability);
    setVal('tab-profile-website', p.website);

    let notifStatus = 'Notifications activées';
    if (window.AndroidBridge) notifStatus = 'Notifications activées';
    else if ('Notification' in window) {
        if (Notification.permission === 'granted') notifStatus = 'Notifications activées';
        else if (Notification.permission === 'denied') notifStatus = 'Notifications bloquées';
        else notifStatus = 'Notifications désactivées';
    }
    if ($('tab-profile-notif-status')) $('tab-profile-notif-status').textContent = notifStatus;

    if ($('tab-profile-app-status')) $('tab-profile-app-status').textContent = 'Application mobile';
}

function updateSettingsValues() {
    const u = state.user;
    if (!u) return;
    const p = userPublicProfile();

    const setVal = (field, val, fallback = 'Non renseigné') => {
        const el = $('set-value-' + field);
        if (!el) return;
        el.textContent = (val !== undefined && val !== null && String(val).trim()) ? val : fallback;
    };

    setVal('firstName', u.firstName);
    setVal('lastName', u.lastName);
    setVal('phone', u.phone);
    setVal('bio', p.bio);
    setVal('location', p.location);
    setVal('country', p.country);
    setVal('age', p.age);
    setVal('gender', p.gender, 'Non précisé');
    setVal('profession', p.profession);
    setVal('email', p.email);
    setVal('availability', p.availability);
    setVal('website', p.website);
    setVal('theme', themeLabel(u.theme));
    setVal('chatBg', (u.chatBg && u.chatBg !== 'default') ? u.chatBg : 'Par défaut');
}

function refreshUserUi() {
    const u = state.user;
    if (!u) return;
    if ($('my-name')) $('my-name').textContent = u.name || u.phone;
    if ($('my-phone')) $('my-phone').textContent = u.phone;
    applyAvatar($('my-avatar'), u);
    updateProfileTabUi();
    updateSettingsValues();
}

// ============================================================
// MENU 3 POINTS + ONGLETS BAS
// ============================================================
function hideTopMenu() {
    $('top-menu-dropdown')?.classList.add('hidden');
}

function setupTopMenu() {
    const btn = $('btn-top-menu');
    const dropdown = $('top-menu-dropdown');
    if (!btn || !dropdown) return;

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        dropdown.classList.toggle('hidden');
    });

    document.addEventListener('click', (e) => {
        if (dropdown.classList.contains('hidden')) return;
        if (dropdown.contains(e.target) || btn.contains(e.target)) return;
        dropdown.classList.add('hidden');
    });

    $('btn-settings')?.addEventListener('click', () => {
        dropdown.classList.add('hidden');
    });

    $('btn-logout')?.addEventListener('click', () => {
        dropdown.classList.add('hidden');
    });
}

function switchHomeTab(tab) {
    hideTopMenu();
    document.querySelectorAll('.bottom-nav-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
        p.classList.add('hidden');
    });
    const target = $(`tab-${tab}`);
    if (target) target.classList.remove('hidden');
    if (tab === 'profile') updateProfileTabUi();
}

function setupBottomNav() {
    document.querySelectorAll('.bottom-nav-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            if (tab) switchHomeTab(tab);
        });
    });

    $('btn-tab-change-avatar')?.addEventListener('click', () => {
        const avatars = Array.isArray(state.user?.avatars) ? state.user.avatars : [];
        if (avatars.length >= MAX_AVATARS) {
            showToast(`Maximum ${MAX_AVATARS} photos de profil`, 'error');
            return;
        }
        $('input-avatar-file').value = '';
        $('input-avatar-file').click();
    });

    $('btn-tab-change-cover')?.addEventListener('click', () => {
        const bgs = Array.isArray(state.user?.backgrounds) ? state.user.backgrounds : [];
        if (bgs.length >= MAX_BACKGROUNDS) {
            showToast(`Maximum ${MAX_BACKGROUNDS} fonds d'écran`, 'error');
            return;
        }
        $('input-bg-file').value = '';
        $('input-bg-file').click();
    });

    $('btn-tab-logout')?.addEventListener('click', async () => {
        try { await api('/logout', { method: 'POST' }); } catch {}
        clearSession();
        showAuthScreen();
        showToast('Déconnecté', 'info');
    });
}

// ============================================================
// ÉDITEURS DE PARAMÈTRES (crayon ✏️)
// ============================================================
function openSettingsEditor(field) {
    const editor = $('set-editor-' + field);
    const value = $('set-value-' + field);
    if (!editor || !value) return;
    value.classList.add('hidden');
    editor.classList.remove('hidden');

    if (field === 'theme') {
        const cur = state.user?.theme || 'midnight';
        document.querySelectorAll('#set-editor-theme .theme-option').forEach((b) => {
            b.classList.toggle('active', b.dataset.themeValue === cur);
        });
        return;
    }

    const input = $('set-input-' + field);
    if (!input) return;

    const u = state.user || {};
    const p = userPublicProfile();
    let current = '';

    if (field === 'firstName') current = u.firstName || '';
    else if (field === 'lastName') current = u.lastName || '';
    else if (field === 'phone') current = u.phone || '';
    else if (field === 'chatBg') {
        current = (u.chatBg && /^#[0-9a-fA-F]{6}$/.test(u.chatBg)) ? u.chatBg : '#070b14';
    } else {
        current = p[field] || '';
    }

    input.value = current;
    setTimeout(() => { try { input.focus(); } catch {} }, 40);
}

function closeSettingsEditor(field) {
    const editor = $('set-editor-' + field);
    const value = $('set-value-' + field);
    if (editor) editor.classList.add('hidden');
    if (value) value.classList.remove('hidden');
}

async function saveSettingsField(field) {
    const u = state.user;
    if (!u) return;

    let body = null;

    if (field === 'firstName' || field === 'lastName') {
        const fn = field === 'firstName' ? ($('set-input-firstName').value || '').trim() : (u.firstName || '');
        const ln = field === 'lastName' ? ($('set-input-lastName').value || '').trim() : (u.lastName || '');
        if (!fn) { showSettingsFeedback('Prénom requis', true); return; }
        body = { firstName: fn, lastName: ln };
    } else if (field === 'phone') {
        const ph = ($('set-input-phone').value || '').trim();
        if (!ph) { showSettingsFeedback('Numéro requis', true); return; }
        body = { phone: ph };
    } else if (field === 'chatBg') {
        const v = $('set-input-chatBg')?.value || '#070b14';
        body = { chatBg: v };
    } else if (SETTINGS_PROFILE_FIELDS.includes(field)) {
        let v = ($('set-input-' + field)?.value || '').trim();
        if (field === 'age' && v) {
            const n = parseInt(v, 10);
            if (!isFinite(n) || n < 5 || n > 120) { showSettingsFeedback('Âge invalide', true); return; }
            v = String(n);
        }
        if (field === 'email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
            showSettingsFeedback('Email invalide', true); return;
        }
        body = { profile: { [field]: v } };
    } else {
        return;
    }

    try {
        const data = await api('/me', { method: 'PATCH', body });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(state.user));
        refreshUserUi();
        closeSettingsEditor(field);
        if (field === 'chatBg') applyChatBg();
        showSettingsFeedback('Modifié');
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur', true);
    }
}

function setupSettingsEditors() {
    const container = document.querySelector('#settings-screen .modal-sheet-body');
    if (!container || container._zcSettingsEditors) return;
    container._zcSettingsEditors = true;

    container.addEventListener('click', async (e) => {
        const pen = e.target.closest('.set-pen');
        if (pen) {
            const field = pen.dataset.penFor;
            if (field) openSettingsEditor(field);
            return;
        }
        const save = e.target.closest('.set-save');
        if (save) {
            const field = save.dataset.saveFor;
            if (field) await saveSettingsField(field);
            return;
        }
        const cancel = e.target.closest('.set-cancel');
        if (cancel) {
            const field = cancel.dataset.cancelFor;
            if (field) closeSettingsEditor(field);
            return;
        }
        const themeBtn = e.target.closest('.theme-option[data-theme-value]');
        if (themeBtn) {
            const theme = themeBtn.dataset.themeValue;
            try {
                applyTheme(theme);
                const data = await api('/me', { method: 'PATCH', body: { theme } });
                state.user = data.user;
                localStorage.setItem(USER_KEY, JSON.stringify(state.user));
                updateSettingsValues();
                updateProfileTabUi();
                closeSettingsEditor('theme');
                showSettingsFeedback('Thème mis à jour');
            } catch (err) {
                showSettingsFeedback(err.message || 'Erreur thème', true);
            }
            return;
        }
    });
}

// ============================================================
// ALERTE NOUVEAU MESSAGE (DANS L'APP)
// ============================================================
function loadKnownUnread() {
    try {
        const raw = localStorage.getItem(KNOWN_UNREAD_KEY);
        if (!raw) return {};
        const obj = JSON.parse(raw);
        return obj && typeof obj === 'object' ? obj : {};
    } catch { return {}; }
}
function saveKnownUnread(obj) {
    try { localStorage.setItem(KNOWN_UNREAD_KEY, JSON.stringify(obj || {})); } catch {}
}

function previewForMessage(lm) {
    if (!lm) return 'Nouveau message';
    if (lm.deleted) return 'Message supprimé';
    if (lm.mediaType === 'image') return '📷 Photo';
    if (lm.mediaType === 'audio') return '🎤 Message vocal';
    if (lm.mediaType === 'video') return '🎥 Vidéo';
    return lm.content || 'Nouveau message';
}

function showInAppAlert(chat, messagePreview) {
    if (!chat || !chat.user) return;
    state.inappAlertChatId = chat.user.id;
    const av = $('inapp-alert-avatar');
    if (av) applyAvatar(av, chat.user);
    if ($('inapp-alert-title')) $('inapp-alert-title').textContent = chat.user.name || chat.user.phone || 'Nouveau message';
    if ($('inapp-alert-body')) $('inapp-alert-body').textContent = messagePreview || 'Vous avez reçu un nouveau message.';
    $('inapp-alert-modal').classList.remove('hidden');
    pushNav('inapp-alert');
}

function hideInAppAlert() {
    $('inapp-alert-modal').classList.add('hidden');
    state.inappAlertChatId = null;
}

$('inapp-alert-close')?.addEventListener('click', () => {
    hideInAppAlert();
    if (history.state && history.state.zc === 'inapp-alert') {
        try { history.back(); } catch {}
    }
});

$('inapp-alert-open')?.addEventListener('click', async () => {
    const cid = state.inappAlertChatId;
    hideInAppAlert();
    if (history.state && history.state.zc === 'inapp-alert') {
        try { history.back(); } catch {}
    }
    if (cid) await openChatById(cid);
});

function detectNewIncomingAndAlert() {
    if (!state.chats || !state.chats.length) return;
    const known = loadKnownUnread();
    const nextKnown = { ...known };
    let detected = null;

    for (const c of state.chats) {
        const u = c.user;
        if (!u) continue;
        const lm = c.lastMessage;
        if (!lm || lm.fromMe) {
            nextKnown[u.id] = { lastId: lm ? lm.id : null, unread: c.unread || 0 };
            continue;
        }
        const prev = known[u.id];
        const prevUnread = prev ? (prev.unread || 0) : 0;
        const prevLastId = prev ? prev.lastId : null;
        const isNewUnread = (c.unread || 0) > prevUnread || (lm.id && lm.id !== prevLastId);
        const active = state.activeChatUser && state.activeChatUser.id === u.id;
        if (isNewUnread && !active) {
            if (!detected) detected = { chat: c, messagePreview: previewForMessage(lm) };
        }
        nextKnown[u.id] = { lastId: lm ? lm.id : null, unread: c.unread || 0 };
    }
    saveKnownUnread(nextKnown);

    if (detected && !state.call && !state.incomingCall) {
        const modalHidden = $('inapp-alert-modal').classList.contains('hidden');
        if (modalHidden) showInAppAlert(detected.chat, detected.messagePreview);
    }
}

// ============================================================
// ÉCRAN DE DÉMARRAGE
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
// API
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
    syncNativeAuth();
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
    state.activeChatUser = null;
    state.activeMessages = [];
    state.loadingMessages = false;
    state.messagesLoadError = false;
    state.msgFetchingChatId = null;
    resetMessageRenderer();
    hideMsgActionMenu();
    closeImageEditorUi();
    hideInAppAlert();
    hideTopMenu();
    $('edit-bar').classList.add('hidden');
    $('settings-screen').classList.add('hidden');
    $('profile-modal').classList.add('hidden');
    $('incoming-call-overlay').classList.add('hidden');
    $('call-overlay').classList.add('hidden');
}

function applyTheme(theme) {
    const t = ['midnight', 'dark', 'light'].includes(theme) ? theme : 'midnight';
    document.documentElement.setAttribute('data-theme', t);
    document.querySelectorAll('.theme-option[data-theme-value]').forEach((el) => {
        el.classList.toggle('active', el.dataset.themeValue === t);
    });
    updateSettingsValues();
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

function onPopState() {
    if (state.call) {
        if (!history.state || history.state.zc !== 'chat') {
            try { history.pushState({ zc: 'chat' }, '', location.href); } catch {}
        }
        return;
    }
    if (state.incomingCall) { rejectIncomingCall(); return; }
    if (!$('inapp-alert-modal').classList.contains('hidden')) { hideInAppAlert(); return; }
    if (!$('image-editor-modal').classList.contains('hidden')) { closeImageEditorUi(); return; }
    if (!$('profile-modal').classList.contains('hidden')) { closeProfileUi(); return; }
    if (!$('settings-screen').classList.contains('hidden')) { closeSettingsUi(); return; }
    if (!$('chat-screen').classList.contains('hidden')) { closeChatUi(); return; }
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
    hideTopMenu();
    try { await api('/logout', { method: 'POST' }); } catch {}
    clearSession();
    showAuthScreen();
    showToast('Déconnecté', 'info');
});

// ============================================================
// ÉCRANS
// ============================================================
function showAuthScreen() {
    hideTopMenu();
    $('auth-screen').classList.remove('hidden');
    $('home-screen').classList.add('hidden');
    $('chat-screen').classList.add('hidden');
    $('settings-screen').classList.add('hidden');
    $('profile-modal').classList.add('hidden');
    $('image-editor-modal').classList.add('hidden');
    $('inapp-alert-modal').classList.add('hidden');
    try { history.replaceState({ zc: 'auth' }, '', location.href); } catch {}
}

function showHomeScreen() {
    hideTopMenu();
    $('auth-screen').classList.add('hidden');
    $('home-screen').classList.remove('hidden');
    $('chat-screen').classList.add('hidden');

    const u = state.user;
    if (!u) return;
    $('my-name').textContent = u.name || u.phone;
    $('my-phone').textContent = u.phone;
    applyAvatar($('my-avatar'), u);

    updateProfileTabUi();
    applyTheme(u.theme);
    applyChatBg();
    updateInstallBannerVisibility();
}

async function enterApp() {
    try { history.replaceState({ zc: 'home' }, '', location.href); } catch {}
    showHomeScreen();
    restoreChatsCache();
    renderChats();
    startAllPolling();
    syncNativeAuth();
    await loadChats(true);
    await processPendingChat();
    processPendingIncomingCall();
    if (isStandaloneMode()) setTimeout(() => { tryAutoEnablePush(); }, 600);
}

function consumeChatParamFromUrl() {
    try {
        const params = new URLSearchParams(location.search);
        const cid = params.get('chat');
        if (cid) {
            state.pendingChatId = cid;
            params.delete('chat');
            const qs = params.toString();
            history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : ''));
        }
    } catch {}
}

async function processPendingChat() {
    if (!state.pendingChatId) return;
    if (!state.user || !state.token) return;
    const cid = state.pendingChatId;
    const focusReply = !!state.pendingChatFocusReply;
    state.pendingChatId = null;
    state.pendingChatFocusReply = false;
    await openChatById(cid, { focusReply });
}

function processPendingIncomingCall() {
    if (!state.pendingIncomingCall) return;
    if (!state.user || !state.token) return;
    const p = state.pendingIncomingCall;
    state.pendingIncomingCall = null;
    window.ZenoHandleIncomingCall(p.callId, p.callerId, p.callerName, p.autoAccept);
}

async function openChatById(userId, opts = {}) {
    if (!userId) return;
    if (!state.user || !state.token) {
        state.pendingChatId = userId;
        state.pendingChatFocusReply = !!opts.focusReply;
        return;
    }
    if (state.call) return;
    try {
        const data = await api(`/user?id=${encodeURIComponent(userId)}`);
        if (data && data.user) {
            if (data.user.id === state.user.id) return;
            openChat(data.user, opts);
        }
    } catch (err) {
        showToast(err.message || 'Discussion introuvable', 'error');
    }
}

window.ZenoOpenChat = async (chatId) => {
    if (!chatId) return;
    await openChatById(chatId);
};

// ============================================================
// CACHES
// ============================================================
function saveChatsCache() {
    if (!state.user) return;
    try {
        localStorage.setItem(CHATS_CACHE_KEY, JSON.stringify({ userId: state.user.id, chats: state.chats }));
    } catch {}
}

function restoreChatsCache() {
    if (!state.user) return;
    try {
        const raw = localStorage.getItem(CHATS_CACHE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (data && data.userId === state.user.id && Array.isArray(data.chats)) state.chats = data.chats;
    } catch {}
}

function msgCacheKey(otherId) {
    return `${MSG_CACHE_PREFIX}${state.user ? state.user.id : 'anon'}_${otherId}`;
}

function saveMessagesCache(otherId, messages) {
    if (!state.user || !otherId) return;
    try {
        localStorage.setItem(msgCacheKey(otherId), JSON.stringify({ messages: (messages || []).slice(-200) }));
    } catch {}
}

function loadMessagesCache(otherId) {
    if (!state.user || !otherId) return [];
    try {
        const raw = localStorage.getItem(msgCacheKey(otherId));
        if (!raw) return [];
        const data = JSON.parse(raw);
        return data && Array.isArray(data.messages) ? data.messages : [];
    } catch { return []; }
}

// ============================================================
// POLLING
// ============================================================
function startAllPolling() {
    stopAllPolling();

    state.pollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (!state.activeChatUser && !state.call && !state.incomingCall) loadChats(true);
    }, 4000);

    state.chatPollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (state.activeChatUser && !state.call) loadMessages(false);
    }, 2000);

    state.callPollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        pollCalls();
    }, 1500);
}

function stopAllPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.chatPollTimer) { clearInterval(state.chatPollTimer); state.chatPollTimer = null; }
    if (state.callPollTimer) { clearInterval(state.callPollTimer); state.callPollTimer = null; }
}

// ============================================================
// DISCUSSIONS
// ============================================================
async function loadChats(silent = true) {
    if (state.loadingChats) return;
    state.loadingChats = true;
    try {
        const data = await api('/chats');
        state.chats = data.chats || [];
        saveChatsCache();
        renderChats();
        detectNewIncomingAndAlert();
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

    const prevScroll = list.scrollTop;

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
        el.addEventListener('click', () => { if (chat) openChat(chat.user); });
    });

    if (prevScroll > 0) list.scrollTop = prevScroll;
}

// ============================================================
// RECHERCHE PAR NUMÉRO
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
        if (!data.found) { showToast("Ce numéro n'est pas inscrit sur ZenoChat", 'error'); return; }
        if (data.user.id === state.user.id) { showToast("C'est votre propre numéro", 'error'); return; }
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
function openChat(otherUser, opts = {}) {
    if (!otherUser) return;
    if (state.call) return;
    closeSettingsUi();
    closeProfileUi();
    hideMsgActionMenu();
    hideInAppAlert();
    hideTopMenu();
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
    if (cached.length) { state.activeMessages = cached; state.loadingMessages = false; }
    else state.activeMessages = [];
    renderMessages(true, true);
    loadMessages(false);
    if (opts && opts.focusReply) {
        setTimeout(() => {
            const input = $('message-input');
            if (input) { input.focus(); input.scrollIntoView({ block: 'nearest' }); }
        }, 250);
    }
}

function updateChatStatus(u) {
    const el = $('chat-status');
    if (!el) return;
    if (isOnline(u.lastSeen)) { el.textContent = 'En ligne'; el.classList.add('online'); }
    else { el.textContent = u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : u.phone; el.classList.remove('online'); }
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
    if (history.state && history.state.zc === 'chat') history.back();
    else closeChatUi();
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
            if (!$('profile-modal').classList.contains('hidden')) {
                renderPublicProfileFields(data.other);
                applyProfileCover($('profile-modal-cover'), data.other);
                applyAvatar($('profile-modal-avatar'), data.other);
            }
        }
        renderMessages(scrollToBottom);
    } catch (err) {
        if (seq !== state.msgFetchSeq) return;
        if (err.status === 401) { clearSession(); showAuthScreen(); return; }
        if (!state.activeChatUser || state.activeChatUser.id !== otherId) return;
        state.loadingMessages = false;
        if (!state.activeMessages.length) { state.messagesLoadError = true; renderMessages(false); }
    } finally {
        if (state.msgFetchingChatId === otherId) state.msgFetchingChatId = null;
    }
}

// ============================================================
// RENDU INCRÉMENTAL DES MESSAGES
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
    return [m.deleted ? 1 : 0, m.content || '', m.mediaId || '', m.mediaType || '', m.editedAt || 0, m.mediaMeta ? JSON.stringify(m.mediaMeta) : ''].join('|');
}
function metaSigOf(m) { return [(m.isRead ? 1 : 0), m.createdAt || 0].join('|'); }

function buildMetaInner(m) {
    const edited = (!m.deleted && m.editedAt) ? '<span class="msg-edited">modifié</span>' : '';
    const check = m.fromMe ? `<span class="check ${m.isRead ? '' : 'unread'}">${m.isRead ? '✓✓' : '✓'}</span>` : '';
    return `<span>${formatTime(m.createdAt)}</span>${edited}${check}`;
}

function buildMessageRow(m) {
    const row = document.createElement('div');
    row.className = 'msg-row ' + (m.fromMe ? 'me' : 'other');
    row.dataset.msgId = m.id;

    const isCallMsg = typeof m.content === 'string' && /^📞|^📹/.test(m.content);

    let inner = '';
    if (m.deleted) inner = `<div class="msg-bubble msg-deleted">Message supprimé</div>`;
    else {
        let mediaHtml = '';
        if (m.mediaId && m.mediaType === 'image') mediaHtml = `<div class="msg-media-wrap"><img class="msg-media-img" loading="lazy" src="${mediaUrl(m.mediaId)}" data-media-id="${escapeHtml(m.mediaId)}" alt="Photo"></div>`;
        else if (m.mediaId && m.mediaType === 'video') mediaHtml = `<div class="msg-media-wrap"><video class="msg-media-video" controls preload="metadata" src="${mediaUrl(m.mediaId)}"></video></div>`;
        else if (m.mediaId && m.mediaType === 'audio') mediaHtml = `<audio class="msg-audio-player" controls preload="metadata" src="${mediaUrl(m.mediaId)}"></audio>`;
        const textHtml = m.content ? `<span>${escapeHtml(m.content)}</span>` : '';
        inner = `<div class="msg-bubble" data-own="${m.fromMe ? '1' : '0'}" data-msg-id="${escapeHtml(m.id)}" data-has-text="${m.content ? '1' : '0'}" ${isCallMsg ? 'data-call="1"' : ''}>${mediaHtml}${textHtml}</div>`;
    }

    row.innerHTML = `${inner}<div class="msg-meta">${buildMetaInner(m)}</div>`;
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

    if (!state.activeMessages.length) {
        if (state.loadingMessages) {
            if (!msgRender.loadingShown) {
                area.innerHTML = `<div class="empty-state" style="margin:auto;"><i class="fa-solid fa-spinner fa-spin"></i><p>Chargement des messages...</p></div>`;
                msgRender.loadingShown = true; msgRender.emptyShown = false; msgRender.errorShown = false; msgRender.rows.clear();
            }
            return;
        }
        if (state.messagesLoadError) {
            if (!msgRender.errorShown) {
                area.innerHTML = `<div class="empty-state" style="margin:auto;"><i class="fa-solid fa-wifi"></i><p>Impossible de charger les messages</p><small>Vérifiez votre connexion, nouvelle tentative...</small></div>`;
                msgRender.errorShown = true; msgRender.emptyShown = false; msgRender.loadingShown = false; msgRender.rows.clear();
            }
            return;
        }
        if (!msgRender.emptyShown) {
            area.innerHTML = `<div class="empty-state" style="margin:auto;"><i class="fa-regular fa-comments"></i><p>Démarrez la discussion</p><small>Envoyez votre premier message</small></div>`;
            msgRender.emptyShown = true; msgRender.loadingShown = false; msgRender.errorShown = false; msgRender.rows.clear();
        }
        return;
    }

    if (msgRender.loadingShown || msgRender.emptyShown || msgRender.errorShown || area.querySelector('.empty-state')) {
        area.innerHTML = '';
        msgRender.loadingShown = false; msgRender.emptyShown = false; msgRender.errorShown = false; msgRender.rows.clear();
    }

    const desiredIds = new Set(state.activeMessages.map((m) => m.id));
    for (const [id, info] of Array.from(msgRender.rows.entries())) {
        if (!desiredIds.has(id)) { info.el.remove(); msgRender.rows.delete(id); }
    }

    for (const m of state.activeMessages) {
        const contentSig = contentSigOf(m);
        const metaSig = metaSigOf(m);
        const existing = msgRender.rows.get(m.id);
        if (existing) {
            if (existing.contentSig !== contentSig) {
                const newEl = buildMessageRow(m);
                existing.el.replaceWith(newEl);
                existing.el = newEl; existing.contentSig = contentSig; existing.metaSig = metaSig;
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

    const domIds = Array.from(area.children).map((ch) => ch.dataset.msgId).filter(Boolean);
    const desiredArr = state.activeMessages.map((m) => m.id);
    const orderOk = domIds.length === desiredArr.length && domIds.every((id, i) => id === desiredArr[i]);
    if (!orderOk) {
        const frag = document.createDocumentFragment();
        msgRender.rows.clear();
        for (const m of state.activeMessages) {
            const el = buildMessageRow(m);
            frag.appendChild(el);
            msgRender.rows.set(m.id, { el, contentSig: contentSigOf(m), metaSig: metaSigOf(m) });
        }
        area.innerHTML = '';
        area.appendChild(frag);
    }

    if (scrollBottom || wasAtBottom) requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
    else area.scrollTop = prevScrollTop;
}

// ============================================================
// CLIC + APPUI LONG SUR MESSAGE
// ============================================================
function setupMessageClickDelegate() {
    const area = $('messages-area');
    if (!area || area._zcDelegated) return;
    area._zcDelegated = true;

    area.addEventListener('click', (e) => {
        const imgEl = e.target.closest('.msg-media-img');
        if (imgEl) { e.stopPropagation(); openImageEditor(imgEl.dataset.mediaId); return; }
    });

    let lpTimer = null;
    let lpStart = null;

    area.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const bubble = e.target.closest('.msg-bubble');
        if (!bubble) return;
        if (bubble.classList.contains('msg-deleted')) return;
        if (bubble.dataset.call === '1') return;
        if (e.target.closest('audio, video, img, a, button')) return;

        lpStart = { x: e.clientX, y: e.clientY };
        clearTimeout(lpTimer);
        lpTimer = setTimeout(() => {
            lpTimer = null;
            openMsgActionMenu(
                bubble.dataset.msgId,
                bubble.dataset.hasText === '1',
                bubble.dataset.own === '1'
            );
            try { if (navigator.vibrate) navigator.vibrate(30); } catch {}
        }, 450);
    });

    area.addEventListener('pointermove', (e) => {
        if (!lpTimer || !lpStart) return;
        const dx = Math.abs(e.clientX - lpStart.x);
        const dy = Math.abs(e.clientY - lpStart.y);
        if (dx > 10 || dy > 10) { clearTimeout(lpTimer); lpTimer = null; }
    });

    const cancelLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } lpStart = null; };
    area.addEventListener('pointerup', cancelLp);
    area.addEventListener('pointercancel', cancelLp);
    area.addEventListener('pointerleave', cancelLp);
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
        const res = await api('/messages', { method: 'POST', body: { toUserId: state.activeChatUser.id, content } });
        input.value = '';
        input.style.height = '42px';
        if (res && res.message) { mergeLocalMessage(res.message); renderMessages(true); loadMessages(false); }
        else loadMessages(true);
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
// MENU ACTION MESSAGE
// ============================================================
function openMsgActionMenu(msgId, hasText, isOwn) {
    state.selectedMsgId = msgId;
    const menu = $('msg-action-menu');
    if (!menu) return;
    const copyBtn = $('btn-msg-copy');
    if (copyBtn) copyBtn.style.display = hasText ? 'flex' : 'none';
    const editBtn = $('btn-msg-edit');
    if (editBtn) editBtn.style.display = (hasText && isOwn) ? 'flex' : 'none';
    const delBtn = $('btn-msg-delete');
    if (delBtn) delBtn.style.display = isOwn ? 'flex' : 'none';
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
    if (!msg.fromMe) { showToast('Vous ne pouvez modifier que vos propres messages', 'error'); return; }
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
    if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && !e.target.closest('.msg-bubble')) hideMsgActionMenu();
});

function ensureCopyButton() {
    const menu = $('msg-action-menu');
    if (!menu || $('btn-msg-copy')) return;
    const copyBtn = document.createElement('button');
    copyBtn.id = 'btn-msg-copy';
    copyBtn.type = 'button';
    copyBtn.innerHTML = '<i class="fa-solid fa-copy"></i> Copier';
    menu.insertBefore(copyBtn, menu.firstChild);
    copyBtn.addEventListener('click', async () => {
        const id = state.selectedMsgId;
        if (!id) return;
        const msg = state.activeMessages.find((m) => m.id === id);
        if (!msg || !msg.content) { showToast('Rien à copier', 'error'); return; }
        try {
            await navigator.clipboard.writeText(msg.content);
            showToast('Message copié', 'success');
        } catch {
            try {
                const ta = document.createElement('textarea');
                ta.value = msg.content;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
                showToast('Message copié', 'success');
            } catch { showToast('Copie non supportée', 'error'); }
        }
        hideMsgActionMenu();
    });
}

// ============================================================
// MÉDIAS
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
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Image introuvable'));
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
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    let q = quality;
    let out = canvas.toDataURL('image/jpeg', q);
    while (out.length * 3 / 4 > maxBinaryBytes && q > 0.35) { q -= 0.08; out = canvas.toDataURL('image/jpeg', q); }
    while (out.length * 3 / 4 > maxBinaryBytes && w > 200) {
        w = Math.round(w * 0.8); h = Math.round(h * 0.8);
        canvas.width = w; canvas.height = h;
        ctx.drawImage(img, 0, 0, w, h);
        out = canvas.toDataURL('image/jpeg', 0.6);
    }
    return out;
}

async function compressCanvasToDataUrl(sourceCanvas, maxDim = 1400, quality = 0.82, maxBinaryBytes = MAX_MEDIA_BYTES) {
    let cvs = sourceCanvas;
    let scale = Math.min(1, maxDim / Math.max(cvs.width, cvs.height));
    if (scale < 1) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(cvs.width * scale));
        c.height = Math.max(1, Math.round(cvs.height * scale));
        c.getContext('2d').drawImage(cvs, 0, 0, c.width, c.height);
        cvs = c;
    }
    let q = quality;
    let out = cvs.toDataURL('image/jpeg', q);
    while (out.length * 3 / 4 > maxBinaryBytes && q > 0.35) { q -= 0.08; out = cvs.toDataURL('image/jpeg', q); }
    while (out.length * 3 / 4 > maxBinaryBytes && cvs.width > 200) {
        const c = document.createElement('canvas');
        c.width = Math.round(cvs.width * 0.8);
        c.height = Math.round(cvs.height * 0.8);
        c.getContext('2d').drawImage(cvs, 0, 0, c.width, c.height);
        cvs = c;
        out = cvs.toDataURL('image/jpeg', 0.65);
    }
    return out;
}

async function uploadMedia(kind, dataUrl, mime) {
    return api('/media', { method: 'POST', body: { kind, data: dataUrl, mime } });
}

async function uploadVideoChunked(file) {
    if (file.size > MAX_VIDEO_BYTES) throw new Error('Vidéo trop volumineuse (max 20 Mo).');
    const mime = file.type || 'video/mp4';
    const totalSize = file.size;
    const totalChunks = Math.max(1, Math.ceil(totalSize / CHUNK_BYTES));
    let mediaId = null;
    for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_BYTES;
        const end = Math.min(totalSize, start + CHUNK_BYTES);
        const blob = file.slice(start, end);
        const dataUrl = await fileToDataURL(blob);
        const comma = dataUrl.indexOf(',');
        const base64 = comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl;
        const body = { kind: 'video', chunkIndex: i, totalChunks, mime, totalSize, data: base64 };
        if (mediaId) body.mediaId = mediaId;
        const res = await api('/media', { method: 'POST', body });
        if (i === 0) mediaId = res.id;
    }
    return { id: mediaId, mime, size: totalSize };
}

async function sendMediaMessageTo(targetUserId, mediaId, mediaMeta = null, content = '') {
    if (!targetUserId) return null;
    const res = await api('/messages', {
        method: 'POST',
        body: { toUserId: targetUserId, content, mediaId, mediaMeta }
    });
    if (res && res.message && state.activeChatUser && state.activeChatUser.id === targetUserId) {
        mergeLocalMessage(res.message);
        renderMessages(true);
        loadMessages(false);
    } else {
        loadChats(true);
    }
    return res;
}

$('btn-attach-media').addEventListener('click', () => {
    if (state.uploadingMedia) return;
    $('input-media-file').value = '';
    $('input-media-file').click();
});

$('input-media-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.activeChatUser) return;
    const targetId = state.activeChatUser.id;
    const name = file.name || '';
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
    const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|3gp|mkv)$/i.test(name);
    state.uploadingMedia = true;
    $('btn-attach-media').disabled = true;
    try {
        if (isImage) {
            if (file.size > 15 * 1024 * 1024) { showToast('Image trop lourde (max 15 Mo)', 'error'); return; }
            showToast('Compression de la photo...', 'info');
            const dataUrl = await compressImageFile(file, 1000, 0.72, MAX_MEDIA_BYTES);
            const up = await uploadMedia('image', dataUrl, 'image/jpeg');
            await sendMediaMessageTo(targetId, up.id, { name }, '');
            showToast('Photo envoyée', 'success');
        } else if (isVideo) {
            showToast('Envoi de la vidéo en cours...', 'info');
            const up = await uploadVideoChunked(file);
            await sendMediaMessageTo(targetId, up.id, { name, size: up.size }, '');
            showToast('Vidéo envoyée', 'success');
        } else {
            showToast('Type de fichier non supporté', 'error');
        }
    } catch (err) {
        showToast(err.message || "Impossible d'envoyer le média", 'error');
    } finally {
        state.uploadingMedia = false;
        $('btn-attach-media').disabled = false;
    }
});

// ============================================================
// MESSAGE VOCAL
// ============================================================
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
        state.voiceTargetId = state.activeChatUser.id;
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
            const targetId = state.voiceTargetId;
            stopVoiceTracks();
            state.recorder = null;
            $('voice-rec-bar').classList.add('hidden');
            $('chat-input-bar').classList.remove('hidden');
            if (wasCancelled || !chunks.length) return;
            const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
            if (blob.size > MAX_MEDIA_BYTES) { showToast('Vocal trop long. Réessayez avec un message plus court.', 'error'); return; }
            try {
                const dataUrl = await fileToDataURL(blob);
                const up = await uploadMedia('audio', dataUrl, blob.type || 'audio/webm');
                await sendMediaMessageTo(targetId, up.id, { duration: seconds }, '');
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
            if (state.recSeconds >= 25) $('btn-voice-stop').click();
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
// ÉDITEUR D'IMAGE
// ============================================================
function setEditorTool(tool) {
    if (tool === 'reset') {
        resetEditorImage();
        imgEditor.tool = 'pen';
        document.querySelectorAll('.editor-tool[data-tool]').forEach((b) => {
            b.classList.toggle('active', b.dataset.tool === 'pen');
        });
        return;
    }
    imgEditor.tool = tool;
    document.querySelectorAll('.editor-tool[data-tool]').forEach((b) => {
        b.classList.toggle('active', b.dataset.tool === tool);
    });
}

function composeEditor(drawCropRect = true) {
    const v = imgEditor.viewCanvas;
    if (!v || !imgEditor.baseCanvas || !imgEditor.annotCanvas) return;
    const ctx = imgEditor.viewCtx;
    ctx.clearRect(0, 0, v.width, v.height);
    ctx.drawImage(imgEditor.baseCanvas, 0, 0);
    ctx.drawImage(imgEditor.annotCanvas, 0, 0);
    if (drawCropRect && imgEditor.cropRect) {
        const r = imgEditor.cropRect;
        ctx.save();
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = Math.max(2, v.width / 500);
        ctx.setLineDash([8, 6]);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
    }
}

function pushEditorUndo() {
    if (!imgEditor.baseCanvas || !imgEditor.annotCanvas) return;
    const snap = {
        w: imgEditor.baseCanvas.width,
        h: imgEditor.baseCanvas.height,
        base: imgEditor.baseCanvas.toDataURL('image/jpeg', 0.85),
        annot: imgEditor.annotCanvas.toDataURL('image/png')
    };
    imgEditor.undoStack.push(snap);
    if (imgEditor.undoStack.length > 8) imgEditor.undoStack.shift();
}

async function restoreEditorSnapshot(snap) {
    if (!snap) return;
    try {
        const baseImg = await loadImage(snap.base);
        const annImg = snap.annot ? await loadImage(snap.annot) : null;
        imgEditor.baseCanvas.width = snap.w;
        imgEditor.baseCanvas.height = snap.h;
        imgEditor.baseCanvas.getContext('2d').drawImage(baseImg, 0, 0, snap.w, snap.h);
        imgEditor.annotCanvas.width = snap.w;
        imgEditor.annotCanvas.height = snap.h;
        imgEditor.annotCtx = imgEditor.annotCanvas.getContext('2d');
        if (annImg) {
            imgEditor.annotCtx.clearRect(0, 0, snap.w, snap.h);
            imgEditor.annotCtx.drawImage(annImg, 0, 0, snap.w, snap.h);
        }
        const v = imgEditor.viewCanvas;
        v.width = snap.w; v.height = snap.h;
        imgEditor.viewCtx = v.getContext('2d');
        composeEditor();
    } catch (err) {
        console.warn('Undo restore error', err);
    }
}

async function undoEditor() {
    const snap = imgEditor.undoStack.pop();
    if (!snap) return;
    await restoreEditorSnapshot(snap);
}

function resetEditorImage() {
    if (!imgEditor.sourceImage) return;
    const w = imgEditor.initialW;
    const h = imgEditor.initialH;
    imgEditor.baseCanvas.width = w; imgEditor.baseCanvas.height = h;
    imgEditor.baseCanvas.getContext('2d').clearRect(0, 0, w, h);
    imgEditor.baseCanvas.getContext('2d').drawImage(imgEditor.sourceImage, 0, 0, w, h);
    imgEditor.annotCanvas.width = w; imgEditor.annotCanvas.height = h;
    imgEditor.annotCtx = imgEditor.annotCanvas.getContext('2d');
    const v = imgEditor.viewCanvas;
    v.width = w; v.height = h;
    imgEditor.viewCtx = v.getContext('2d');
    imgEditor.undoStack = [];
    imgEditor.cropRect = null;
    imgEditor.cropStart = null;
    imgEditor.drawing = false;
    composeEditor();
}

function getEditorPoint(e) {
    const v = imgEditor.viewCanvas;
    const rect = v.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left) * (v.width / rect.width),
        y: (e.clientY - rect.top) * (v.height / rect.height)
    };
}

function currentEditorLineWidth() {
    const w = imgEditor.viewCanvas ? imgEditor.viewCanvas.width : 800;
    if (imgEditor.tool === 'marker') return Math.max(10, w / 90);
    if (imgEditor.tool === 'eraser') return Math.max(12, w / 80);
    return Math.max(3, w / 240);
}

function editorPointerDown(e) {
    if (!imgEditor.baseCanvas || !imgEditor.open) return;
    e.preventDefault();
    const p = getEditorPoint(e);
    if (imgEditor.tool === 'crop') {
        pushEditorUndo();
        imgEditor.drawing = true;
        imgEditor.cropStart = p;
        imgEditor.cropRect = { x: p.x, y: p.y, w: 0, h: 0 };
        try { imgEditor.viewCanvas.setPointerCapture(e.pointerId); } catch {}
        composeEditor();
        return;
    }
    pushEditorUndo();
    imgEditor.drawing = true;
    imgEditor.lastPoint = p;
    const ctx = imgEditor.annotCtx;
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = imgEditor.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = imgEditor.tool === 'marker' ? 0.35 : 1;
    ctx.strokeStyle = imgEditor.color;
    ctx.lineWidth = currentEditorLineWidth();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 0.01, p.y + 0.01);
    ctx.stroke();
    ctx.restore();
    composeEditor();
}

function editorPointerMove(e) {
    if (!imgEditor.drawing || !imgEditor.open) return;
    e.preventDefault();
    const p = getEditorPoint(e);
    if (imgEditor.tool === 'crop' && imgEditor.cropStart) {
        const x = Math.min(imgEditor.cropStart.x, p.x);
        const y = Math.min(imgEditor.cropStart.y, p.y);
        const w = Math.abs(p.x - imgEditor.cropStart.x);
        const h = Math.abs(p.y - imgEditor.cropStart.y);
        imgEditor.cropRect = { x, y, w, h };
        composeEditor();
        return;
    }
    const ctx = imgEditor.annotCtx;
    if (!ctx || !imgEditor.lastPoint) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = imgEditor.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = imgEditor.tool === 'marker' ? 0.35 : 1;
    ctx.strokeStyle = imgEditor.color;
    ctx.lineWidth = currentEditorLineWidth();
    ctx.beginPath();
    ctx.moveTo(imgEditor.lastPoint.x, imgEditor.lastPoint.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.restore();
    imgEditor.lastPoint = p;
    composeEditor();
}

function editorPointerUp(e) {
    if (!imgEditor.drawing || !imgEditor.open) return;
    imgEditor.drawing = false;
    try { imgEditor.viewCanvas.releasePointerCapture(e.pointerId); } catch {}
    if (imgEditor.tool === 'crop' && imgEditor.cropStart) {
        const r = imgEditor.cropRect;
        imgEditor.cropStart = null;
        imgEditor.cropRect = null;
        const v = imgEditor.viewCanvas;
        if (r && r.w >= 20 && r.h >= 20) {
            const x = Math.max(0, Math.round(r.x));
            const y = Math.max(0, Math.round(r.y));
            const w = Math.min(v.width - x, Math.round(r.w));
            const h = Math.min(v.height - y, Math.round(r.h));
            if (w > 10 && h > 10) {
                composeEditor(false);
                const cropped = document.createElement('canvas');
                cropped.width = w; cropped.height = h;
                cropped.getContext('2d').drawImage(v, x, y, w, h, 0, 0, w, h);
                imgEditor.baseCanvas.width = w; imgEditor.baseCanvas.height = h;
                imgEditor.baseCanvas.getContext('2d').clearRect(0, 0, w, h);
                imgEditor.baseCanvas.getContext('2d').drawImage(cropped, 0, 0);
                imgEditor.annotCanvas.width = w; imgEditor.annotCanvas.height = h;
                imgEditor.annotCtx = imgEditor.annotCanvas.getContext('2d');
                v.width = w; v.height = h;
                imgEditor.viewCtx = v.getContext('2d');
                composeEditor();
            } else composeEditor();
        } else composeEditor();
        return;
    }
    imgEditor.lastPoint = null;
}

async function openImageEditor(mediaId) {
    if (!mediaId || !state.activeChatUser) return;
    imgEditor.mediaId = mediaId;
    imgEditor.targetUserId = state.activeChatUser.id;
    imgEditor.open = true;
    $('img-editor-title').textContent = 'Modifier l’image';
    $('img-editor-send-label').textContent = 'Envoyer';
    $('image-editor-modal').classList.remove('hidden');
    pushNav('image-editor');
    try {
        const img = await loadImage(mediaUrl(mediaId));
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
        const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
        imgEditor.sourceImage = img;
        imgEditor.initialW = w;
        imgEditor.initialH = h;
        imgEditor.baseCanvas = document.createElement('canvas');
        imgEditor.baseCanvas.width = w;
        imgEditor.baseCanvas.height = h;
        imgEditor.baseCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
        imgEditor.annotCanvas = document.createElement('canvas');
        imgEditor.annotCanvas.width = w;
        imgEditor.annotCanvas.height = h;
        imgEditor.annotCtx = imgEditor.annotCanvas.getContext('2d');
        const v = $('img-editor-canvas');
        v.width = w; v.height = h;
        imgEditor.viewCanvas = v;
        imgEditor.viewCtx = v.getContext('2d');
        imgEditor.undoStack = [];
        imgEditor.cropRect = null;
        imgEditor.cropStart = null;
        imgEditor.drawing = false;
        imgEditor.lastPoint = null;
        imgEditor.color = $('editor-color') ? $('editor-color').value : '#ef4444';
        setEditorTool('pen');
        composeEditor();
    } catch (err) {
        showToast("Impossible de charger l'image", 'error');
        requestCloseImageEditor();
    }
}

function closeImageEditorUi() {
    imgEditor.open = false;
    imgEditor.mediaId = null;
    imgEditor.targetUserId = null;
    imgEditor.drawing = false;
    imgEditor.lastPoint = null;
    imgEditor.cropStart = null;
    imgEditor.cropRect = null;
    imgEditor.undoStack = [];
    $('image-editor-modal').classList.add('hidden');
}

function requestCloseImageEditor() {
    if (history.state && history.state.zc === 'image-editor') history.back();
    else closeImageEditorUi();
}

async function sendEditedImage() {
    const targetId = imgEditor.targetUserId || (state.activeChatUser ? state.activeChatUser.id : null);
    if (!targetId) { showToast('Aucune discussion active', 'error'); return; }
    const v = imgEditor.viewCanvas;
    if (!v) return;
    const btn = $('btn-img-editor-send');
    btn.disabled = true;
    try {
        imgEditor.cropRect = null;
        composeEditor(false);
        const dataUrl = await compressCanvasToDataUrl(v, 1400, 0.82, MAX_MEDIA_BYTES);
        const up = await uploadMedia('image', dataUrl, 'image/jpeg');
        await sendMediaMessageTo(targetId, up.id, { edited: true }, '');
        showToast('Image envoyée', 'success');
        requestCloseImageEditor();
    } catch (err) {
        showToast(err.message || "Impossible d'envoyer l'image", 'error');
    } finally {
        btn.disabled = false;
    }
}

function setupImageEditorEvents() {
    const canvas = $('img-editor-canvas');
    if (!canvas || canvas._zcEditorEvents) return;
    canvas._zcEditorEvents = true;
    canvas.addEventListener('pointerdown', editorPointerDown);
    canvas.addEventListener('pointermove', editorPointerMove);
    canvas.addEventListener('pointerup', editorPointerUp);
    canvas.addEventListener('pointercancel', editorPointerUp);
    canvas.addEventListener('pointerleave', () => {
        if (imgEditor.drawing && imgEditor.tool !== 'crop') imgEditor.lastPoint = null;
    });
    $('btn-img-editor-close').addEventListener('click', requestCloseImageEditor);
    $('btn-img-editor-cancel').addEventListener('click', requestCloseImageEditor);
    $('btn-img-editor-undo').addEventListener('click', undoEditor);
    $('btn-img-editor-send').addEventListener('click', sendEditedImage);
    document.querySelectorAll('.editor-tool[data-tool]').forEach((btn) => {
        btn.addEventListener('click', () => setEditorTool(btn.dataset.tool));
    });
    $('editor-color').addEventListener('input', (e) => { imgEditor.color = e.target.value; });
}

// ============================================================
// PROFIL DE L'AUTRE (LECTURE SEULE)
// ============================================================
function renderPublicProfileFields(user) {
    const container = $('profile-modal-fields');
    if (!container) return;
    const p = (user && user.profile && typeof user.profile === 'object') ? user.profile : {};

    const rows = [];
    const push = (icon, label, val, fallback = 'Non renseigné') => {
        const text = (val !== undefined && val !== null && String(val).trim() !== '')
            ? String(val).trim()
            : fallback;
        rows.push(`
            <div class="profile-public-row">
                <div class="profile-public-icon"><i class="fa-solid ${icon}"></i></div>
                <div class="profile-public-text">
                    <span>${escapeHtml(label)}</span>
                    <strong>${escapeHtml(text)}</strong>
                </div>
            </div>
        `);
    };

    push('fa-phone', 'Numéro de téléphone', user.phone);
    push('fa-quote-left', 'Bio', p.bio);
    push('fa-location-dot', 'Localisation', p.location);
    push('fa-globe', 'Pays', p.country);
    push('fa-cake-candles', 'Âge', p.age);
    push('fa-venus-mars', 'Genre', p.gender, 'Non précisé');
    push('fa-briefcase', 'Profession', p.profession);
    push('fa-envelope', 'Email', p.email);
    push('fa-calendar-days', 'Disponibilité', p.availability);
    push('fa-link', 'Site web', p.website);

    container.innerHTML = rows.join('');
}

function openProfileUi() {
    const u = state.activeChatUser;
    if (!u) return;
    applyAvatar($('profile-modal-avatar'), u);
    applyProfileCover($('profile-modal-cover'), u);
    $('profile-modal-name').textContent = u.name || u.phone;
    $('profile-modal-phone').textContent = u.phone;
    $('profile-modal-status').textContent = isOnline(u.lastSeen)
        ? 'En ligne'
        : (u.lastSeen ? 'Vu ' + formatTime(u.lastSeen) : 'Hors ligne');
    renderPublicProfileFields(u);
    $('profile-modal').classList.remove('hidden');
    pushNav('profile');

    (async () => {
        try {
            const data = await api(`/user?id=${encodeURIComponent(u.id)}`);
            if (!data || !data.user) return;
            if (!state.activeChatUser || state.activeChatUser.id !== u.id) return;
            state.activeChatUser = { ...state.activeChatUser, ...data.user };
            const fresh = state.activeChatUser;
            if (!$('profile-modal').classList.contains('hidden')) {
                applyAvatar($('profile-modal-avatar'), fresh);
                applyProfileCover($('profile-modal-cover'), fresh);
                $('profile-modal-name').textContent = fresh.name || fresh.phone;
                $('profile-modal-phone').textContent = fresh.phone;
                $('profile-modal-status').textContent = isOnline(fresh.lastSeen)
                    ? 'En ligne'
                    : (fresh.lastSeen ? 'Vu ' + formatTime(fresh.lastSeen) : 'Hors ligne');
                renderPublicProfileFields(fresh);
            }
        } catch {}
    })();
}

function closeProfileUi() { $('profile-modal').classList.add('hidden'); }

function requestCloseProfile() {
    if (history.state && history.state.zc === 'profile') history.back();
    else closeProfileUi();
}

$('chat-header-clickable').addEventListener('click', openProfileUi);
$('btn-close-profile').addEventListener('click', requestCloseProfile);
$('profile-modal').addEventListener('click', (e) => {
    if (e.target === $('profile-modal')) requestCloseProfile();
});

$('btn-profile-voice')?.addEventListener('click', () => {
    if (!state.activeChatUser) return;
    closeProfileUi();
    startOutgoingCall('audio');
});

$('btn-profile-video')?.addEventListener('click', () => {
    if (!state.activeChatUser) return;
    closeProfileUi();
    startOutgoingCall('video');
});

$('btn-profile-message')?.addEventListener('click', () => {
    closeProfileUi();
    if ($('chat-screen').classList.contains('hidden')) {
        if (state.activeChatUser) openChat(state.activeChatUser);
    }
});

// ============================================================
// PARAMÈTRES
// ============================================================
function openSettings() {
    const u = state.user;
    if (!u) return;
    hideTopMenu();
    document.querySelectorAll('.set-editor').forEach((e) => e.classList.add('hidden'));
    document.querySelectorAll('.set-value').forEach((e) => e.classList.remove('hidden'));
    updateSettingsValues();
    applyTheme(u.theme);
    renderSettingsMedia();
    $('settings-feedback').classList.add('hidden');
    $('settings-screen').classList.remove('hidden');
    pushNav('settings');
    updatePushUi();
    updateInstallUi();
}

function closeSettingsUi() { $('settings-screen').classList.add('hidden'); }

function requestCloseSettings() {
    if (history.state && history.state.zc === 'settings') history.back();
    else closeSettingsUi();
}

$('btn-open-settings').addEventListener('click', openSettings);
$('btn-settings').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', requestCloseSettings);
$('settings-screen').addEventListener('click', (e) => {
    if (e.target === $('settings-screen')) requestCloseSettings();
});

// ============================================================
// MÉDIAS DANS PARAMÈTRES
// ============================================================
function renderSettingsMedia() {
    const u = state.user;
    if (!u) return;
    const avatars = Array.isArray(u.avatars) ? u.avatars : [];
    const backgrounds = Array.isArray(u.backgrounds) ? u.backgrounds : [];

    const avList = $('avatars-list');
    if (avList) {
        if (!avatars.length) avList.innerHTML = `<div class="media-empty">Aucune photo de profil pour le moment.</div>`;
        else avList.innerHTML = avatars.map((id) => `
            <div class="media-item ${u.avatarMediaId === id ? 'selected' : ''}" data-media-id="${escapeHtml(id)}" data-kind="avatar">
                <img src="${mediaUrl(id)}" alt="Photo de profil">
                ${u.avatarMediaId === id ? '<span class="media-active-tag">Actif</span>' : ''}
                <button class="media-delete" data-action="delete" type="button" title="Supprimer"><i class="fa-solid fa-xmark"></i></button>
            </div>`).join('');
    }

    const bgList = $('backgrounds-list');
    if (bgList) {
        if (!backgrounds.length) bgList.innerHTML = `<div class="media-empty">Aucun fond d'écran pour le moment.</div>`;
        else bgList.innerHTML = backgrounds.map((id) => `
            <div class="media-item ${state.chatBgImageId === id ? 'selected' : ''}" data-media-id="${escapeHtml(id)}" data-kind="background">
                <img src="${mediaUrl(id)}" alt="Fond d'écran">
                ${state.chatBgImageId === id ? '<span class="media-active-tag">Actif</span>' : ''}
                <button class="media-delete" data-action="delete" type="button" title="Supprimer"><i class="fa-solid fa-xmark"></i></button>
            </div>`).join('');
    }

    avList?.querySelectorAll('.media-item').forEach((el) => {
        const id = el.dataset.mediaId;
        el.addEventListener('click', async (e) => {
            if (e.target.closest('[data-action="delete"]')) return;
            try {
                const data = await api('/me', { method: 'PATCH', body: { avatarMediaId: id } });
                state.user = data.user;
                localStorage.setItem(USER_KEY, JSON.stringify(data.user));
                renderSettingsMedia();
                refreshUserUi();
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

    bgList?.querySelectorAll('.media-item').forEach((el) => {
        const id = el.dataset.mediaId;
        el.addEventListener('click', (e) => {
            if (e.target.closest('[data-action="delete"]')) return;
            state.chatBgImageId = id;
            localStorage.setItem(CHAT_BG_IMG_KEY, id);
            applyChatBg();
            renderSettingsMedia();
            updateProfileTabUi();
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
        refreshUserUi();
        showSettingsFeedback('Image supprimée');
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur suppression', true);
    }
}

$('btn-add-avatar').addEventListener('click', () => {
    const avatars = Array.isArray(state.user?.avatars) ? state.user.avatars : [];
    if (avatars.length >= MAX_AVATARS) { showSettingsFeedback(`Maximum ${MAX_AVATARS} photos de profil`, true); return; }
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
        const data = await api('/me', { method: 'PATCH', body: { avatars: current, avatarMediaId: up.id } });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        renderSettingsMedia();
        refreshUserUi();
        showSettingsFeedback('Photo de profil ajoutée');
    } catch (err) {
        showSettingsFeedback(err.message || 'Impossible d\'ajouter la photo', true);
    }
});

$('btn-add-bg').addEventListener('click', () => {
    const bgs = Array.isArray(state.user?.backgrounds) ? state.user.backgrounds : [];
    if (bgs.length >= MAX_BACKGROUNDS) { showSettingsFeedback(`Maximum ${MAX_BACKGROUNDS} fonds d'écran`, true); return; }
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
        current.unshift(up.id);
        const data = await api('/me', { method: 'PATCH', body: { backgrounds: current } });
        state.user = data.user;
        localStorage.setItem(USER_KEY, JSON.stringify(state.user));
        renderSettingsMedia();
        refreshUserUi();
        showSettingsFeedback('Fond d\'écran ajouté');
    } catch (err) {
        showSettingsFeedback(err.message || 'Impossible d\'ajouter le fond', true);
    }
});

// ============================================================
// PWA : INSTALLATION
// ============================================================
function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function hideInstallBanner() { $('install-banner')?.classList.add('hidden'); }

function showInstallBanner() {
    if (isStandaloneMode() || isNativeAndroidApp()) { hideInstallBanner(); return; }
    const b = $('install-banner');
    if (b) b.classList.remove('hidden');
}

function updateInstallBannerVisibility() {
    if (isStandaloneMode() || isNativeAndroidApp()) hideInstallBanner();
    else showInstallBanner();
}

function updateInstallUi() {
    const statusEl = $('install-status');
    const btn = $('btn-install-app');
    if (!statusEl || !btn) return;
    if (isNativeAndroidApp()) {
        statusEl.textContent = "ZenoChat fonctionne comme une application Android native.";
        btn.classList.add('hidden');
        return;
    }
    if (isStandaloneMode()) {
        statusEl.textContent = "ZenoChat est installé et fonctionne comme une application.";
        btn.classList.add('hidden');
        return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
    if (state.deferredInstallPrompt) statusEl.textContent = "Installez ZenoChat sur votre téléphone pour l’utiliser comme une vraie application.";
    else if (isIOS) statusEl.textContent = "Sur iPhone : touchez Partager (icône en bas) puis « Sur l’écran d’accueil ».";
    else statusEl.textContent = "Utilisez le menu du navigateur → « Installer l’application » (ou « Ajouter à l’écran d’accueil »).";
    btn.classList.remove('hidden');
}

async function promptInstall() {
    if (state.deferredInstallPrompt) {
        try {
            state.deferredInstallPrompt.prompt();
            const choice = await state.deferredInstallPrompt.userChoice;
            if (choice && choice.outcome === 'accepted') showToast('Installation lancée...', 'success');
            state.deferredInstallPrompt = null;
            updateInstallUi();
            updateInstallBannerVisibility();
        } catch {
            state.deferredInstallPrompt = null;
            updateInstallUi();
        }
    } else {
        const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
        showToast(isIOS ? "Partager → « Sur l'écran d'accueil »" : "Menu du navigateur → « Installer l'application »", 'info');
    }
}

function setupInstallUi() {
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        state.deferredInstallPrompt = e;
        updateInstallUi();
        updateInstallBannerVisibility();
    });
    window.addEventListener('appinstalled', () => {
        state.deferredInstallPrompt = null;
        hideInstallBanner();
        updateInstallUi();
        updateProfileTabUi();
        showToast('ZenoChat installé !', 'success');
        setTimeout(() => { tryAutoEnablePush(); }, 400);
    });
    const btnBanner = $('btn-install-banner');
    if (btnBanner) btnBanner.addEventListener('click', promptInstall);
    const btnDismiss = $('btn-install-dismiss');
    if (btnDismiss) btnDismiss.classList.add('hidden');
    const btnInstall = $('btn-install-app');
    if (btnInstall) btnInstall.addEventListener('click', promptInstall);
    updateInstallUi();
    updateInstallBannerVisibility();
}

// ============================================================
// NOTIFICATIONS WEB PUSH + NATIF ANDROID
// ============================================================
function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
}

let swRegistrationPromise = null;

async function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    if (swRegistrationPromise) return swRegistrationPromise;
    swRegistrationPromise = (async () => {
        try {
            const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
            await navigator.serviceWorker.ready;
            return reg;
        } catch (err) {
            console.warn('Service Worker erreur:', err);
            return null;
        }
    })();
    return swRegistrationPromise;
}

async function updatePushUi() {
    const statusEl = $('push-status');
    const enableBtn = $('btn-enable-push');
    const disableBtn = $('btn-disable-push');
    if (!statusEl || !enableBtn || !disableBtn) return;
    if (window.AndroidBridge) {
        statusEl.textContent = "Notifications natives Android activées pour ZenoChat.";
        enableBtn.classList.add('hidden');
        disableBtn.classList.add('hidden');
        updateProfileTabUi();
        return;
    }
    const supported = ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
    if (!supported) {
        statusEl.textContent = "Les notifications push ne sont pas supportées sur ce navigateur.";
        enableBtn.classList.add('hidden');
        disableBtn.classList.add('hidden');
        updateProfileTabUi();
        return;
    }
    const reg = await ensureServiceWorker();
    let sub = null;
    if (reg) { try { sub = await reg.pushManager.getSubscription(); } catch {} }
    if (sub) {
        statusEl.textContent = "Notifications activées sur cet appareil.";
        enableBtn.classList.add('hidden');
        disableBtn.classList.remove('hidden');
    } else if (Notification.permission === 'denied') {
        statusEl.textContent = "Notifications bloquées par le navigateur. Autorisez-les dans les paramètres du site.";
        enableBtn.classList.remove('hidden');
        disableBtn.classList.add('hidden');
    } else {
        statusEl.textContent = "Recevez une notification sur cet appareil même lorsque ZenoChat est fermé.";
        enableBtn.classList.remove('hidden');
        disableBtn.classList.add('hidden');
    }
    updateProfileTabUi();
}

async function enablePushNotifications(silent = false) {
    try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
            if (!silent) showSettingsFeedback("Notifications non supportées sur ce navigateur", true);
            return false;
        }
        const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (perm !== 'granted') {
            if (!silent) showSettingsFeedback("Autorisation refusée. Autorisez les notifications dans le navigateur.", true);
            updatePushUi();
            return false;
        }
        const reg = await ensureServiceWorker();
        if (!reg) { if (!silent) showSettingsFeedback("Service Worker indisponible", true); return false; }
        const keyData = await api('/push/key');
        if (!keyData || !keyData.publicKey) {
            if (!silent) showSettingsFeedback("Clé de notification indisponible", true);
            return false;
        }
        const applicationServerKey = urlBase64ToUint8Array(keyData.publicKey);
        let sub = await reg.pushManager.getSubscription();
        if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
        if (!silent) showSettingsFeedback('Notifications activées');
        updatePushUi();
        return true;
    } catch (err) {
        console.error('Enable push error:', err);
        if (!silent) showSettingsFeedback(err.message || "Impossible d'activer les notifications", true);
        updatePushUi();
        return false;
    }
}

async function disablePushNotifications() {
    try {
        const reg = await ensureServiceWorker();
        if (!reg) return;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
            const endpoint = sub.endpoint;
            await sub.unsubscribe();
            await api('/push/unsubscribe', { method: 'POST', body: { endpoint } });
        }
        showSettingsFeedback('Notifications désactivées');
        updatePushUi();
    } catch (err) {
        showSettingsFeedback(err.message || "Impossible de désactiver les notifications", true);
    }
}

async function tryAutoEnablePush() {
    try {
        if (!state.token || !state.user) return;
        if (window.AndroidBridge) return;
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
        const reg = await ensureServiceWorker();
        if (!reg) return;
        if (Notification.permission === 'granted') {
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
                const keyData = await api('/push/key');
                if (!keyData || !keyData.publicKey) return;
                sub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
                });
            }
            await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
            updatePushUi();
            return;
        }
        if (Notification.permission === 'default') {
            if (localStorage.getItem(AUTO_PUSH_TRIED_KEY) === '1') return;
            localStorage.setItem(AUTO_PUSH_TRIED_KEY, '1');
            await enablePushNotifications(true);
        }
    } catch (err) { console.warn('tryAutoEnablePush:', err); }
}

async function sendTestNotification() {
    try {
        if (window.AndroidBridge && typeof window.AndroidBridge.showTestNotification === 'function') {
            window.AndroidBridge.showTestNotification();
            showSettingsFeedback('Notification de test envoyée');
            return;
        }
        if (!('Notification' in window) || Notification.permission !== 'granted') {
            showSettingsFeedback("Autorisez d'abord les notifications (bouton Activer).", true);
            await enablePushNotifications(false);
            return;
        }
        const reg = await ensureServiceWorker();
        if (!reg) { showSettingsFeedback("Service Worker indisponible", true); return; }
        const target = reg.active || reg.waiting || reg.installing;
        if (target) {
            target.postMessage({
                type: 'zenochat-test-notification',
                title: 'ZenoChat — Test',
                body: 'La notification fonctionne ! 🎉'
            });
            showSettingsFeedback('Notification de test envoyée');
        }
    } catch (err) {
        showSettingsFeedback(err.message || 'Erreur test notification', true);
    }
}

$('btn-enable-push').addEventListener('click', () => enablePushNotifications(false));
$('btn-disable-push').addEventListener('click', disablePushNotifications);
$('btn-test-push')?.addEventListener('click', sendTestNotification);

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e.data || {};
        if (d.type === 'zenochat-open-chat' && d.chatId) {
            const opts = { focusReply: !!d.focusReply };
            if (state.user && state.token) openChatById(d.chatId, opts);
            else { state.pendingChatId = d.chatId; state.pendingChatFocusReply = opts.focusReply; }
        } else if (d.type === 'zenochat-open-app') {
            if (state.user && state.token) closeChatUi();
        } else if (d.type === 'zenochat-inapp-alert') {
            if (document.visibilityState === 'visible' && !state.call && !state.incomingCall) {
                const chat = state.chats.find((c) => c.user && c.user.id === d.chatId);
                const preview = d.body || 'Nouveau message';
                if (chat) showInAppAlert(chat, preview);
                else if (d.chatId) showInAppAlert({
                    user: { id: d.chatId, name: d.senderName || d.title || 'Nouveau message', phone: '' }
                }, preview);
            }
        } else if (d.type === 'zenochat-mark-read' && d.chatId) {
            if (state.user && state.token) {
                if (state.activeChatUser && state.activeChatUser.id === d.chatId) loadMessages(false);
                else api(`/messages?with=${encodeURIComponent(d.chatId)}`).then(() => loadChats(true)).catch(() => {});
            }
        } else if (d.type === 'zenochat-resubscribe-push') {
            tryAutoEnablePush();
        }
    });
}

// ============================================================
// APPELS — FIX v5 (TURN + vidéo muette + audio séparé + vraie frame)
// ============================================================
const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject'
    },
    {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject'
    },
    {
        urls: 'turn:openrelay.metered.ca:443?transport=tcp',
        username: 'openrelayproject',
        credential: 'openrelayproject'
    }
];

function rtcSupported() {
    return !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

async function getAudioVideoStream(type) {
    try {
        return await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: type === 'video' ? { facingMode: 'user' } : false
        });
    } catch (err1) {
        console.warn('getUserMedia avancé échoué, tentative simple:', err1);
        return navigator.mediaDevices.getUserMedia({
            audio: true,
            video: type === 'video' ? true : false
        });
    }
}

function logPc(label, pc) {
    if (!pc) return;
    try {
        pc.onconnectionstatechange = () => {
            console.log(`[${label}] connectionState:`, pc.connectionState);
            const el = $('call-status');
            if (!el) return;
            if (pc.connectionState === 'connected') {
                el.textContent = 'Connecté';
            } else if (pc.connectionState === 'failed') {
                el.textContent = 'Connexion échouée';
            } else if (pc.connectionState === 'disconnected') {
                el.textContent = 'Connexion interrompue...';
            }
        };
        pc.oniceconnectionstatechange = () => console.log(`[${label}] iceConnectionState:`, pc.iceConnectionState);
        pc.onicegatheringstatechange = () => console.log(`[${label}] iceGatheringState:`, pc.iceGatheringState);
    } catch {}
}

async function pollCalls() {
    if (!state.token || !state.user) return;
    if (state.callsBusy) return;
    state.callsBusy = true;
    try {
        if (state.call) { await pollActiveCall(); return; }
        const data = await api('/calls/active');
        const call = data.call;
        if (!call) {
            if (state.incomingCall) {
                state.incomingCall = null;
                $('incoming-call-overlay').classList.add('hidden');
                stopWebRingtone();
                try {
                    if (window.AndroidBridge && window.AndroidBridge.stopIncomingRingtoneNative) {
                        window.AndroidBridge.stopIncomingRingtoneNative();
                    }
                } catch {}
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
            stopWebRingtone();
        }
    } catch (err) {} finally { state.callsBusy = false; }
}

function showIncomingCall(call) {
    const peer = call.peer || { name: 'Inconnu', phone: '' };
    $('incoming-caller-name').textContent = peer.name || peer.phone || 'Inconnu';
    $('incoming-call-type').textContent = call.type === 'video' ? 'Appel vidéo entrant...' : 'Appel audio entrant...';
    applyAvatar($('incoming-caller-avatar'), peer);
    $('incoming-call-overlay').classList.remove('hidden');
    startWebRingtone();
}

async function rejectIncomingCall() {
    const call = state.incomingCall;
    stopWebRingtone();
    try {
        if (window.AndroidBridge && window.AndroidBridge.rejectIncomingCallNative) {
            window.AndroidBridge.rejectIncomingCallNative();
        }
    } catch {}
    if (!call) { $('incoming-call-overlay').classList.add('hidden'); return; }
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
    stopWebRingtone();
    try {
        if (!call.offer) {
            const data = await api(`/calls?id=${encodeURIComponent(call.id)}`);
            if (data && data.call) {
                call.offer = data.call.offer;
                call.type = data.call.type;
                if (data.call.peer) call.peer = data.call.peer;
                call.callerId = data.call.callerId;
                call.calleeId = data.call.calleeId;
                call.status = data.call.status;
            }
        }
        if (!call.offer) throw new Error('Appel introuvable ou terminé');
        await acceptCall(call);
    } catch (err) {
        showToast(err.message || "Impossible d'accepter l'appel", 'error');
        cleanupCall(true);
    }
});

$('btn-audio-call').addEventListener('click', () => startOutgoingCall('audio'));
$('btn-video-call').addEventListener('click', () => startOutgoingCall('video'));

async function startOutgoingCall(type) {
    if (!rtcSupported()) { showToast("Les appels ne sont pas supportés par ce navigateur", 'error'); return; }
    if (!state.activeChatUser || state.call) return;
    const peer = state.activeChatUser;
    try {
        if (window.AndroidBridge && window.AndroidBridge.startCallAudio) {
            window.AndroidBridge.startCallAudio(type);
        }

        const stream = await getAudioVideoStream(type);
        state.localStream = stream;

        const hasAudio = stream.getAudioTracks().length > 0;
        const hasVideo = stream.getVideoTracks().length > 0;
        console.log(`[CALLER] Stream: audio=${hasAudio}, video=${hasVideo}`);
        if (!hasAudio) { showToast("Micro indisponible", 'error'); cleanupCall(true); return; }
        if (type === 'video' && !hasVideo) { console.warn('Caméra indisponible — audio seul'); }

        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        state.pc = pc;
        state.localIce = [];
        state.remoteIceAdded = 0;
        state.remoteStream = new MediaStream();

        logPc('CALLER', pc);

        stream.getTracks().forEach((t) => pc.addTrack(t, stream));

        pc.onicecandidate = (e) => {
            if (e.candidate) {
                state.localIce.push(e.candidate.toJSON());
                scheduleCallPatch();
            }
        };

        pc.ontrack = (e) => {
            console.log('[CALLER] ontrack:', e.track.kind);
            if (e.track && !state.remoteStream.getTracks().some(t => t.id === e.track.id)) {
                state.remoteStream.addTrack(e.track);
            }
            attachRemoteStream(e.track.kind === 'video');
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const data = await api('/calls', {
            method: 'POST',
            body: { calleeId: peer.id, type, offer: pc.localDescription }
        });

        state.call = { id: data.call.id, type, role: 'caller', peer, status: 'ringing' };
        state.callStartedAt = null;
        showCallUi(peer, 'Appel en cours...');
        $('call-overlay').classList.remove('hidden');
        if (type === 'video') {
            $('local-video').srcObject = stream;
            $('local-video').classList.remove('hidden');
        }

        if (state.localIce.length > 0) scheduleCallPatch();

        const outgoingCallId = data.call.id;
        setTimeout(() => {
            if (state.call && state.call.id === outgoingCallId && state.call.status === 'ringing') {
                api('/calls', { method: 'PATCH', body: { id: outgoingCallId, status: 'missed' } }).catch(() => {});
            }
        }, 45000);
    } catch (err) {
        console.error('[CALLER] startOutgoingCall erreur:', err);
        cleanupCall(true);
        showToast("Micro/caméra inaccessible ou appel impossible", 'error');
    }
}

async function acceptCall(call) {
    try {
        if (window.AndroidBridge && window.AndroidBridge.acceptIncomingCallNative) {
            window.AndroidBridge.acceptIncomingCallNative();
        }
        if (window.AndroidBridge && window.AndroidBridge.startCallAudio) {
            window.AndroidBridge.startCallAudio(call.type || 'audio');
        }
    } catch {}

    const peer = call.peer || { name: 'Inconnu', phone: '' };
    const type = call.type === 'video' ? 'video' : 'audio';

    const stream = await getAudioVideoStream(type);
    state.localStream = stream;

    const hasAudio = stream.getAudioTracks().length > 0;
    const hasVideo = stream.getVideoTracks().length > 0;
    console.log(`[CALLEE] Stream: audio=${hasAudio}, video=${hasVideo}`);
    if (!hasAudio) { showToast("Micro indisponible", 'error'); cleanupCall(true); return; }
    if (type === 'video' && !hasVideo) { console.warn('Caméra indisponible — audio seul'); }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    state.pc = pc;
    state.localIce = [];
    state.remoteIceAdded = 0;
    state.remoteStream = new MediaStream();

    logPc('CALLEE', pc);

    stream.getTracks().forEach((t) => pc.addTrack(t, stream));

    pc.onicecandidate = (e) => {
        if (e.candidate) {
            state.localIce.push(e.candidate.toJSON());
            scheduleCallPatch();
        }
    };

    pc.ontrack = (e) => {
        console.log('[CALLEE] ontrack:', e.track.kind);
        if (e.track && !state.remoteStream.getTracks().some(t => t.id === e.track.id)) {
            state.remoteStream.addTrack(e.track);
        }
        attachRemoteStream(e.track.kind === 'video');
    };

    state.call = { id: call.id, type, role: 'callee', peer, status: 'accepted' };
    state.callStartedAt = Date.now();

    showCallUi(peer, 'Connexion...');
    $('call-overlay').classList.remove('hidden');
    startCallTimer();
    if (type === 'video') {
        $('local-video').srcObject = stream;
        $('local-video').classList.remove('hidden');
    }

    await pc.setRemoteDescription(new RTCSessionDescription(call.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await api('/calls', {
        method: 'PATCH',
        body: { id: call.id, status: 'accepted', answer: pc.localDescription }
    });

    if (state.localIce.length > 0) scheduleCallPatch();
}

function showCallUi(peer, statusText) {
    applyAvatar($('call-peer-avatar'), peer);
    $('call-peer-name').textContent = peer.name || peer.phone || 'Appel';
    $('call-status').textContent = statusText;
    $('call-timer').textContent = '00:00';
    const rv = $('remote-video');
    if (rv) {
        rv.classList.add('hidden');
        rv.removeAttribute('data-ready');
        try { rv.srcObject = null; } catch {}
    }
    $('local-video').classList.add('hidden');
    $('call-audio-placeholder').classList.remove('hidden');
}

// ============================================================
// FIX v5 : AUDIO SÉPARÉ + VIDÉO MUTED + ATTENTE VRAIE FRAME
// ============================================================
function ensureRemoteAudioEl() {
    if (state.remoteAudioEl) return state.remoteAudioEl;
    const a = document.createElement('audio');
    a.autoplay = true;
    a.playsInline = true;
    a.style.cssText = 'position: fixed; left: -9999px; top: -9999px; width: 1px; height: 1px; opacity: 0.01; pointer-events: none;';
    $('call-overlay')?.appendChild(a);
    state.remoteAudioEl = a;
    return a;
}

function attachRemoteStream(forceVideoReassign = false) {
    if (!state.remoteStream || !state.call) return;
    const isVideo = state.call.type === 'video';
    const rv = $('remote-video');
    const placeholder = $('call-audio-placeholder');

    // 1) TOUJOURS jouer l'audio via un <audio> dédié (verrouillé ou non)
    if (state.remoteStream.getAudioTracks().length > 0) {
        const a = ensureRemoteAudioEl();
        if (a.srcObject !== state.remoteStream) a.srcObject = state.remoteStream;
        a.muted = false;
        const ap = a.play();
        if (ap && ap.catch) {
            ap.catch(() => {
                a.muted = true;
                a.play().then(() => {
                    setTimeout(() => { try { a.muted = false; } catch {} }, 250);
                }).catch(() => {});
            });
        }
    }

    // 2) Si c'est un appel vocal -> pas de vidéo
    if (!isVideo) {
        if (rv) { rv.classList.add('hidden'); rv.removeAttribute('data-ready'); }
        if (placeholder) placeholder.classList.remove('hidden');
        return;
    }

    // 3) Appel vidéo : n'afficher <video> QUE quand la vraie piste vidéo est là
    const hasLiveVideoTrack = state.remoteStream.getVideoTracks().some(t => t.readyState === 'live');
    if (!hasLiveVideoTrack) {
        if (rv) {
            rv.classList.add('hidden');
            rv.removeAttribute('data-ready');
        }
        if (placeholder) placeholder.classList.remove('hidden');
        return;
    }

    if (!rv) return;

    // <video> TOUJOURS muet (le son sort déjà par remoteAudioEl)
    rv.muted = true;
    rv.playsInline = true;
    rv.autoplay = true;

    // Forcer Android WebView à recharger le flux quand la piste vidéo arrive après l'audio
    if (forceVideoReassign || rv.srcObject !== state.remoteStream) {
        try {
            rv.srcObject = null;
            rv.srcObject = state.remoteStream;
            try { rv.load(); } catch {}
        } catch {}
    }

    const tryPlayAndReveal = () => {
        if (!state.call || state.call.type !== 'video') return;
        const p = rv.play();
        if (p && p.catch) p.catch(() => {});
        if (rv.videoWidth > 0 && rv.videoHeight > 0) {
            rv.classList.remove('hidden');
            rv.setAttribute('data-ready', '1');
            if (placeholder) placeholder.classList.add('hidden');
        } else {
            // Tant qu'aucune image réelle n'est reçue, on garde l'avatar (pas le bouton Play)
            rv.classList.add('hidden');
            rv.removeAttribute('data-ready');
            if (placeholder) placeholder.classList.remove('hidden');
            setTimeout(tryPlayAndReveal, 150);
        }
    };
    tryPlayAndReveal();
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
                const st = $('call-status');
                if (st && st.textContent === 'Appel en cours...') st.textContent = 'Connexion...';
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
    if (!state.pc.currentRemoteDescription) return;
    while (state.remoteIceAdded < list.length) {
        const cand = list[state.remoteIceAdded];
        try {
            await state.pc.addIceCandidate(new RTCIceCandidate(cand));
            state.remoteIceAdded++;
        } catch (e) {
            console.warn('[ICE] candidat en échec, retry au prochain poll', e);
            break;
        }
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
        try { await api('/calls', { method: 'PATCH', body: { id: state.call.id, status: 'ended' } }); } catch {}
    }
    cleanupCall(true);
});

function cleanupCall(updateUi = true) {
    if (state.videoCheckInt) { clearInterval(state.videoCheckInt); state.videoCheckInt = null; }
    clearTimeout(state.icePatchTimer);
    if (state.callTimerInt) { clearInterval(state.callTimerInt); state.callTimerInt = null; }
    if (state.localStream) {
        state.localStream.getTracks().forEach((t) => t.stop());
        state.localStream = null;
    }
    if (state.pc) { try { state.pc.close(); } catch {} state.pc = null; }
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

    stopWebRingtone();
    try {
        if (window.AndroidBridge && window.AndroidBridge.stopCallAudio) window.AndroidBridge.stopCallAudio();
        if (window.AndroidBridge && window.AndroidBridge.stopIncomingRingtoneNative) window.AndroidBridge.stopIncomingRingtoneNative();
    } catch {}

    if (updateUi) {
        $('call-overlay').classList.add('hidden');
        $('incoming-call-overlay').classList.add('hidden');
        const rv = $('remote-video');
        if (rv) { rv.srcObject = null; rv.classList.add('hidden'); rv.removeAttribute('data-ready'); }
        $('local-video').srcObject = null;
        $('btn-call-mute').classList.remove('active');
        $('btn-call-mute').innerHTML = '<i class="fa-solid fa-microphone"></i>';
    }
}

// ============================================================
// HOOK NATIF : appel entrant + autoAccept
// ============================================================
window.ZenoHandleIncomingCall = async (callId, callerId, callerName, autoAccept) => {
    if (!callId) return;
    if (!state.user || !state.token) {
        state.pendingIncomingCall = {
            callId, callerId, callerName,
            autoAccept: !!autoAccept
        };
        return;
    }
    if (state.incomingCall && state.incomingCall.id === callId) return;
    if (state.call) return;

    const provisionalCall = {
        id: callId, type: 'audio', status: 'ringing',
        callerId: callerId || '',
        peer: { id: callerId || '', name: callerName || 'Inconnu', phone: '' },
        offer: null, _provisional: true
    };
    state.incomingCall = provisionalCall;

    if (autoAccept) {
        stopWebRingtone();
    } else {
        showIncomingCall(provisionalCall);
    }

    try {
        const data = await api(`/calls?id=${encodeURIComponent(callId)}`);
        if (data && data.call) {
            if (state.incomingCall && state.incomingCall.id === callId) {
                const fullCall = data.call;
                if (!fullCall.peer && fullCall.callerId) {
                    try {
                        const ud = await api(`/user?id=${encodeURIComponent(fullCall.callerId)}`);
                        if (ud && ud.user) fullCall.peer = ud.user;
                    } catch {}
                }
                fullCall._provisional = false;
                state.incomingCall = fullCall;

                if (autoAccept && fullCall.offer) {
                    $('incoming-call-overlay').classList.add('hidden');
                    state.incomingCall = null;
                    stopWebRingtone();
                    await acceptCall(fullCall);
                } else {
                    showIncomingCall(fullCall);
                }
            }
        } else if (state.incomingCall && state.incomingCall.id === callId) {
            state.incomingCall = null;
            $('incoming-call-overlay').classList.add('hidden');
            stopWebRingtone();
        }
    } catch (err) {
        if (err && err.status === 404 && state.incomingCall && state.incomingCall.id === callId) {
            state.incomingCall = null;
            $('incoming-call-overlay').classList.add('hidden');
            stopWebRingtone();
        }
    }
};

// ============================================================
// DÉMARRAGE
// ============================================================
async function boot() {
    if (state.booted) return;
    state.booted = true;
    const auth = $('auth-screen');
    if (auth) auth.classList.add('hidden');
    const splash = showBootSplash();
    consumeChatParamFromUrl();
    setupMessageClickDelegate();
    ensureCopyButton();
    setupImageEditorEvents();
    setupInstallUi();
    setupTopMenu();
    setupBottomNav();
    setupSettingsEditors();
    window.addEventListener('popstate', onPopState);
    if ('serviceWorker' in navigator && !window.AndroidBridge) ensureServiceWorker();

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.token && state.user) {
            if (state.activeChatUser) loadMessages(false);
            else loadChats(true);
            pollCalls();
            syncNativeAuth();
            updateProfileTabUi();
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

    if (state.token && state.user) {
        applyTheme(state.user.theme);
        applyChatBg();
        await enterApp();
        hideBootSplash(splash);
        api('/me').then(me => {
            if (!me || !me.user) return;
            state.user = me.user;
            localStorage.setItem(USER_KEY, JSON.stringify(state.user));
            refreshUserUi();
            applyTheme(state.user.theme);
            applyChatBg();
        }).catch(err => {
            if (err.status === 401 || err.status === 403) {
                clearSession();
                showAuthScreen();
            }
        });
    } else {
        applyTheme('midnight');
        showAuthScreen();
        hideBootSplash(splash);
    }
}

window.addEventListener('beforeunload', () => { cleanupCall(false); });

boot();
