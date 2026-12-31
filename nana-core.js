import { getApps, getApp, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, set, update, push, onValue, remove, runTransaction, onDisconnect, serverTimestamp, query, limitToLast, limitToFirst, goOffline, goOnline } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

export const APP_VERSION = "2.9.55";
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export { ref, set, update, push, onValue, remove, runTransaction, onDisconnect, serverTimestamp, query, limitToLast, limitToFirst, goOffline, goOnline };

// --- 1. VERSION GUARD & CACHE BUSTER ---
(function versionGuard() {
  const pageV = window.__NANA_PAGE_VERSION;
  if (pageV && pageV !== APP_VERSION) {
    if (!sessionStorage.getItem('nana_vguard')) {
      sessionStorage.setItem('nana_vguard', '1');
      const u = new URL(window.location.href);
      u.searchParams.set('r', String(Date.now()));
      window.location.replace(u.toString());
      throw new Error('Version mismatch');
    }
  } else {
    sessionStorage.removeItem('nana_vguard');
  }
})();
window.__nanaAppLoaded = true;

// --- 2. ZERO-KNOWLEDGE SHA-256 VERIFICATION ---
export const EXPECTED_KEY_HASH = "6b1b29f5d03d71ed2fdef0b65a19d5a7230f5e6684b7a13d33ef7e50ff55f93e";
export const EXPECTED_PIN_HASH = "21c6f9835cd57d3477b314cc62426c063918538b8c0317e620bb62f9e6832373";

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// Who this device is (role + member id), remembered so the installed home-screen app,
// which always opens at "./?source=pwa", knows whose portal to show.
const SAVED_PROFILE_KEY = 'nana_saved_profile';
const readSavedProfile = () => {
  try {
    const p = JSON.parse(localStorage.getItem(SAVED_PROFILE_KEY) || 'null');
    return (p && (p.role === 'nana' || p.role === 'family')) ? p : null;
  } catch (_) { return null; }
};

// Accepts either the bare family key or a whole personal link pasted from Telegram
window.submitManualKey = () => {
  const raw = ($('manual-key-input')?.value || '').trim();
  if (!raw) return;
  let key = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      key = (u.searchParams.get('key') || '').trim();
      const r = u.searchParams.get('role');
      if (r === 'nana' || r === 'family') {
        localStorage.setItem(SAVED_PROFILE_KEY, JSON.stringify({ role: r, id: u.searchParams.get('id') || '' }));
      }
    } catch (_) { key = ''; }
    if (!key) { alert("That link doesn't contain an access key. Please paste your personal link from the Family Telegram Bot."); return; }
  }
  localStorage.setItem('nana_service_token', key);
  window.location.replace(window.location.pathname + '?source=pwa');
};

const params = new URLSearchParams(window.location.search);
const IS_STANDALONE_APP = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
const EXPLICIT_ROLE_IN_URL = !!params.get('role');
if (!EXPLICIT_ROLE_IN_URL && (params.get('source') === 'pwa' || IS_STANDALONE_APP)) {
  const saved = readSavedProfile();
  if (saved) {
    params.set('role', saved.role);
    if (saved.id) params.set('id', saved.id);
    params.delete('source');
    window.history.replaceState({}, document.title, window.location.pathname + '?' + params.toString());
  }
}
if (params.get('key')) {
  localStorage.setItem('nana_service_token', params.get('key').trim());
  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete('key');
  window.history.replaceState({}, document.title, cleanUrl.pathname + cleanUrl.search);
}

const SERVICE_TOKEN = (localStorage.getItem('nana_service_token') || '').trim();
const TEST_MODE = params.get('test') === '1';
const role = params.get('role') || 'nana';
// Family links without an ?id= fall back to a non-admin "Family" guest (never to the admin account)
const DEFAULT_CALLER_ID = role === 'family' ? 'family' : 'ryan';
const callerId = (params.get('id') || DEFAULT_CALLER_ID).toLowerCase().replace(/[^a-z0-9_-]/g, '') || DEFAULT_CALLER_ID;
const autoAnswerFromTelegram = params.get('answer') === 'true';
const isRealAndroidTablet = !!(window.AndroidBridge || /Lenovo|TB-|Tab/i.test(navigator.userAgent));

document.body.classList.add(role === 'nana' ? 'role-nana' : 'role-family');

export function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(id)?.classList.add('active');
}

const computedKeyHash = SERVICE_TOKEN ? await sha256Hex("nana-v2-salt:" + SERVICE_TOKEN) : "";
if (computedKeyHash !== EXPECTED_KEY_HASH) {
  localStorage.removeItem('nana_service_token');
  showScreen('auth-error-screen');
  throw new Error("Unauthorized: Valid access key required.");
} else {
  showScreen(role === 'family' ? 'family-screen' : 'grid-screen');
  if (EXPLICIT_ROLE_IN_URL && !TEST_MODE) {
    try { localStorage.setItem(SAVED_PROFILE_KEY, JSON.stringify({ role, id: params.get('id') || '' })); } catch (_) {}
  }
}

const PORTAL_NODE_ID = `nana_${computedKeyHash.slice(0, 24)}`;
const DERIVED_DAILY_ROOM = `NanaPhone_${computedKeyHash.slice(0, 12)}`;

// --- 3. CONFIGURATION & FAMILY MEMBERS ---
const mkMember = (id, name, spokenName, av, bg) => ({
  id, name, spokenName, photo: `photos/${id}.jpg`,
  fallback: `https://ui-avatars.com/api/?name=${av}&size=256&background=${bg}&color=fff&bold=true`,
  isBuiltIn: true, hasProfilePhoto: true
});

export const DEFAULT_FAMILY_MEMBERS = [
  mkMember("phil", "Phil", "Phil", "Phil", "1d4ed8"),
  mkMember("nicky-s", "Nicky S", "Nicky", "NS", "be185d"),
  mkMember("denise", "Denise", "Denise", "Denise", "047857"),
  mkMember("gill", "Gill", "Gill", "Gill", "b45309"),
  mkMember("ryan", "Ryan", "Ryan", "Ryan", "4338ca"),
  mkMember("nicola-p", "Nicola P", "Nicola", "NP", "0e7490"),
  mkMember("zara", "Zara", "Zara", "Zara", "6d28d9"),
  mkMember("megan", "Megan", "Megan", "Megan", "be123c")
];

const BUILTIN_MEMBER_IDS = new Set(DEFAULT_FAMILY_MEMBERS.map(m => m.id));
const CUSTOM_AVATAR_PALETTE = ["0284c7", "059669", "7c3aed", "d97706", "db2777", "4338ca", "0f766e", "b91c1c"];
export const makeFallbackAvatarUrl = (name, idHint = '') => {
  const clean = String(name || idHint || 'Family').trim() || 'Family';
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
  const bg = CUSTOM_AVATAR_PALETTE[Math.abs(hash) % CUSTOM_AVATAR_PALETTE.length];
  const safeName = encodeURIComponent(clean).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `https://ui-avatars.com/api/?name=${safeName}&size=256&background=${bg}&color=fff&bold=true`;
};
const prettifyMemberId = (id) => String(id || 'family')
  .split(/[-_]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || 'Family';

const CUSTOM_MEMBERS_CACHE_KEY = `nana_family_members_cache_${PORTAL_NODE_ID}_${TEST_MODE ? 'test' : 'live'}`;
let initialCachedMembersMap = {};
try {
  const raw = localStorage.getItem(CUSTOM_MEMBERS_CACHE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') initialCachedMembersMap = parsed;
  }
} catch (_) {}

function buildResolvedMemberList(overridesMap = {}) {
  const resolved = DEFAULT_FAMILY_MEMBERS.map(base => {
    const ov = overridesMap?.[base.id];
    if (!ov || typeof ov !== 'object') return { ...base };
    const name = String(ov.name || base.name).trim() || base.name;
    const defaultSpoken = name === base.name ? base.spokenName : name;
    const spokenName = String(ov.spokenName || defaultSpoken).trim() || defaultSpoken;
    const customPhoto = typeof ov.photoDataUrl === 'string' && ov.photoDataUrl.startsWith('data:image/') ? ov.photoDataUrl : null;
    return {
      ...base,
      name,
      spokenName,
      photo: customPhoto || base.photo,
      fallback: customPhoto ? base.fallback : makeFallbackAvatarUrl(name, base.id),
      isBuiltIn: true,
      hasProfilePhoto: true,
      portalAccess: (ov.portalAccess && typeof ov.portalAccess === 'object') ? { ...ov.portalAccess } : null,
      updatedAt: Number(ov.updatedAt || 0)
    };
  });

  const customList = Object.entries(overridesMap || {})
    .map(([k, v]) => ({ key: String(v?.id || k).toLowerCase(), raw: v }))
    .filter(x => /^[a-z0-9_-]+$/.test(x.key))
    .filter(x => x.raw && typeof x.raw === 'object' && !BUILTIN_MEMBER_IDS.has(x.key))
    .filter(x => String(x.raw.name || '').trim().length > 0)
    .sort((a, b) => (Number(a.raw.createdAt || 0) - Number(b.raw.createdAt || 0)) || a.key.localeCompare(b.key));

  customList.forEach(({ key, raw }) => {
    const name = String(raw.name || prettifyMemberId(key)).trim();
    const spokenName = String(raw.spokenName || name).trim() || name;
    const fb = makeFallbackAvatarUrl(name, key);
    const hasCustomPhoto = typeof raw.photoDataUrl === 'string' && raw.photoDataUrl.startsWith('data:image/');
    resolved.push({
      id: key,
      name,
      spokenName,
      photo: hasCustomPhoto ? raw.photoDataUrl : fb,
      fallback: fb,
      isBuiltIn: false,
      isCustom: true,
      hasProfilePhoto: hasCustomPhoto,
      portalAccess: (raw.portalAccess && typeof raw.portalAccess === 'object') ? { ...raw.portalAccess } : null,
      createdAt: Number(raw.createdAt || 0),
      updatedAt: Number(raw.updatedAt || 0)
    });
  });

  return resolved;
}

const initialMembers = buildResolvedMemberList(initialCachedMembersMap);

export const CONFIG = {
  appVersion: APP_VERSION,
  apkFileName: "nanaphone.apk",
  dailyRoomUrl: "https://nanaphone.daily.co/" + (params.get('room') || DERIVED_DAILY_ROOM),
  telegramBotUsername: "Nanaphone_Bot",
  googleScriptUrl: "https://script.google.com/macros/s/AKfycbwsFHE8oyj1RBGxLJT79bbPsvJ2hTkVrF9dCoj369ApEREXyrdQKE_vA0QrobBOeLE2/exec",
  classicFmStream: "https://media-ice.musicradio.com/ClassicFMMP3",
  // Clean 100ms 8kHz 16-bit mono all-zero PCM WAV (prevents 1-sample buffer-underrun clicking/popping)
  silentWav: (() => {
    const sr = 8000, samples = 800, buf = new ArrayBuffer(44 + samples * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, samples * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  })(),
  firebase: { databaseURL: "https://nanaphone-f644b-default-rtdb.europe-west1.firebasedatabase.app" },
  familyMembers: initialMembers
};

export const FAMILY_NAMES = Object.fromEntries(CONFIG.familyMembers.map(m => [m.id, m.name]));
const resolveActiveMemberSnapshot = (membersList) => {
  const match = membersList.find(m => m.id === callerId);
  if (match) return { ...match };
  if (params.get('id') || role === 'family') {
    const pretty = prettifyMemberId(callerId);
    const fb = makeFallbackAvatarUrl(pretty, callerId);
    return { id: callerId, name: pretty, spokenName: pretty, photo: fb, fallback: fb, isBuiltIn: false, isCustom: true, hasProfilePhoto: false };
  }
  return { ...(membersList.find(m => m.id === 'ryan') || membersList[0]) };
};
export const activeFamilyMember = resolveActiveMemberSnapshot(CONFIG.familyMembers);
export const isAdminFamilyMember = (role === 'family' && callerId === 'ryan');

// Remote APK installs are only accepted from this site or Ryan's own GitHub (https only)
export function isTrustedApkUrl(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const siteBase = window.location.origin + window.location.pathname.replace(/\/[^\/]*$/, '/');
  const trustedPrefixes = [
    siteBase,
    'https://ryan-seg.github.io/NanaPhone/',
    'https://github.com/ryan-seg/',
    'https://raw.githubusercontent.com/ryan-seg/'
  ];
  return trustedPrefixes.some(p => u.href.toLowerCase().startsWith(p.toLowerCase()));
}

// --- 4. TEST MODE SANDBOX INTERCEPTOR ---
if (TEST_MODE) {
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => {
    if (!String(url).startsWith(CONFIG.googleScriptUrl)) return realFetch(url, opts);
    let parsedBody = null;
    try { parsedBody = opts?.body ? JSON.parse(opts.body) : null; } catch (_) {}
    if (parsedBody?.action === 'add_google_album') {
      return Promise.resolve(new Response(JSON.stringify({
        ok: false, error: 'Google Photos sync requires live mode (TEST_MODE intercepts Apps Script requests).', test: true
      }), { headers: { 'Content-Type': 'application/json' } }));
    }
    return Promise.resolve(new Response(JSON.stringify({
      ok: true, messageId: null, connected: CONFIG.familyMembers.map(m => m.id),
      groupChatId: null, broadcastCount: 0, syncedCount: 0, test: true
    }), { headers: { 'Content-Type': 'application/json' } }));
  };
  const r = document.createElement('div');
  r.innerText = "🧪 TEST MODE - separate from Nana's real tablet";
  r.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#7c3aed;color:#fff;font:700 12px sans-serif;padding:3px 10px;border-bottom-right-radius:10px;pointer-events:none;';
  document.body.appendChild(r);
}

// --- 5. FIREBASE INITIALIZATION & CENTRAL REFS ---
const app = getApps().length ? getApp() : initializeApp(CONFIG.firebase);
const db = getDatabase(app);
const basePath = TEST_MODE ? `portals/${PORTAL_NODE_ID}__test` : `portals/${PORTAL_NODE_ID}`;

export const refs = {
  callState:        ref(db, `${basePath}/callState`),
  callHistory:      ref(db, `${basePath}/callHistory`),
  presence:         ref(db, `${basePath}/presence`),
  bulletin:         ref(db, `${basePath}/bulletin`),
  googleAlbums:     ref(db, `${basePath}/googleAlbums`),
  settings:         ref(db, `${basePath}/settings`),
  missedCalls:      ref(db, `${basePath}/missedCalls`),
  nanaCallAttempts: ref(db, `${basePath}/nanaCallAttempts`),
  connectedMembers: ref(db, `${basePath}/connectedMembers`),
  familyMembers:    ref(db, `${basePath}/familyMembers`),
  memberLastCallAt: ref(db, `${basePath}/memberLastCallAt`),
  hiddenContacts:   ref(db, `${basePath}/hiddenContacts`),
  callSchedules:    ref(db, `${basePath}/callSchedules`),
  entertainment:    ref(db, `${basePath}/entertainment`),
  videoStream:      ref(db, `${basePath}/videoStream`),
  quickQuestion:    ref(db, `${basePath}/quickQuestion`),
  questionHistory:  ref(db, `${basePath}/questionHistory`),
  importantMessages: ref(db, `${basePath}/importantMessages`),
  callBeat:         ref(db, `${basePath}/callBeat`),
  dailyUsage:       ref(db, `${basePath}/dailyUsage`),
  videoIssues:      ref(db, `${basePath}/videoIssues`),
  alerts:           ref(db, `${basePath}/alerts`),
  uxFriction:       ref(db, `${basePath}/uxFriction`),
  diagLog:          ref(db, `${basePath}/diagLog`),
  callQuality:      ref(db, `${basePath}/callQuality`),
  reloadCmd:        ref(db, `${basePath}/commands/reloadAt`),
  reloadNanaCmd:    ref(db, `${basePath}/commands/reloadNanaAt`),
  reloadFamilyCmd:  ref(db, `${basePath}/commands/reloadFamilyAt`),
  apkUpdateCmd:     ref(db, `${basePath}/commands/apkUpdate`),
  remoteAssistCmd:  ref(db, `${basePath}/commands/remoteAssist`),
  connectedInfo:    ref(db, `.info/connected`),
  serverTimeOffset: ref(db, `.info/serverTimeOffset`)
};

let serverTimeOffsetMs = 0;
onValue(refs.serverTimeOffset, snap => {
  const v = Number(snap.val());
  if (Number.isFinite(v)) serverTimeOffsetMs = v;
});
export const serverNow = () => Date.now() + serverTimeOffsetMs;
export const getServerTimeOffsetMs = () => serverTimeOffsetMs;

if (TEST_MODE) set(refs.connectedMembers, CONFIG.familyMembers.map(m => m.id)).catch(() => {});

// --- 6. SHARED AUDIO, SPEECH & CENTRAL STATE ---
export const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

export const settings = {
  callVolume: 85, radioVolume: 75, ringVolume: 85, videoVolume: 80,
  ringDurationSec: 60, ringtone: 'uk-phone', voicePrompts: true, autoAnswer: false,
  speechRate: 0.9, awakeBrightness: 85, dimBrightness: 15, dimDelaySec: 120,
  nightModeEnabled: true, nightStartHour: 21, nightEndHour: 8, nightBlockCalls: false,
  batteryVoiceMutedUntil: 0, batteryVoiceIntervalMin: 0, batteryVoiceVolume: 85, batteryVoiceThresholdPct: 30,
  batteryChatAlertsEnabled: true,
  tgAlertUnplugged: false, tgAlertPluggedIn: false, tgAlertBattery50: true, tgAlertPluggedDrainEnabled: true,
  tgAlertReturnAfterIdleEnabled: false, tgAlertReturnAfterIdleHours: 4, tgAlertReturnExcludeMorningUntilHour: 11,
  lowPowerModeSetting: 'auto', lowPowerPluggedThresholdPct: 40, lowPowerBlockVideo: true, lowPowerMaxBrightness: 50, lowPowerDimDelaySec: 45,
  showBulletinBar: true, showReadAloud: false, colorTheme: 'classic-dark',
  voiceMessagingEnabled: true, voiceRecordingPrompt: true, voiceMessageMaxSec: 45, voiceAutoExtendEnabled: true, voiceHardCapSec: 120, voiceAutoSendSilenceSec: 6, voiceNoSpeechCancelSec: 15, voiceNoiseSuppression: true, voiceTvGuardMode: 'normal', callNoiseCancellation: true, callVoiceFilter: true, callSoundAnalysis: true, nanaMessageEntryMode: 'choice',
  keyboardLayout: 'qwerty', keyboardTimeoutSec: 60, keyGuardMs: 160, callConfirmTimeoutSec: 30, bulletinClearedAt: 0,
  callingEnabled: TEST_MODE,
  showTodaysCallsBanner: true, periodicPopupsEnabled: true, unreadChatPopupMin: 30,
  radioPromptHours: [10, 15], videoPromptHours: [14, 19], speakQuestions: true,
  guidedStarEnabled: true, guidedStarSpeed: 'normal', guidedStarSize: 'large', guidedStarEngagement: 'lively',
  guidedStarChat: true, guidedStarRadio: true, guidedStarVideo: true, guidedStarPatience: true,
  photoScreensaverEnabled: true, photoScreensaverDelaySec: 120, photoScreensaverIntervalSec: 30,
  photoScreensaverBrightness: 65, photoScreensaverShowCaption: true, photoScreensaverShowAlbumName: true,
  photoScreensaverMaxPhotos: 20, photoScreensaverSource: 'both', photoScreensaverOrder: 'recent_plus_shuffle',
  eveningCalmEnabled: true, eveningCalmStartHour: 16, eveningCalmEndHour: null,
  eveningCalmWarmTint: true, eveningCalmAlbumsBias: true,
  restlessnessAlertsEnabled: true, restlessnessEveningOnly: false,
  restlessnessThreshold: 3, restlessnessWindowMin: 15, restlessnessCooldownMin: 45,
  patienceRelaxedDeal: true, patienceAutoHint: true,
  patienceHintBehavior: 'stay', patienceHintAutoMoveCount: 3,
  patienceHighlightDrops: true, patienceLockedCardDarkness: 'dark',
  telemetryPauseUntilMs: 0
};

export function askNana(type, question, askedBy, extra = {}) {
  const now = Date.now();
  hooks.clearPendingQuestionHistoryIfOverwritten?.(now);
  const shortPromptTypes = new Set(['leave_video_prompt', 'restart_video_prompt']);
  const defaultTimeoutMin = shortPromptTypes.has(type) ? 3 : 20;
  const defaultExpiresAt = now + defaultTimeoutMin * 60 * 1000;
  return set(refs.quickQuestion, {
    id: `q_${type}_${now}`, type, question, askedBy,
    silent: !settings.speakQuestions, status: 'pending', answer: null, askedAt: now,
    timeoutMin: defaultTimeoutMin, expiresAt: defaultExpiresAt,
    ...extra
  });
}

export const state = {
  settingsLoaded: false,
  familyMembersLoaded: false,
  currentState: 'idle',
  screenClosedAtMs: 0, // When a screen last closed to show Nana's home page (see FACE_LOCK_MS in app.js)
  isRadioPlaying: false,
  isTabletUnplugged: false,
  pluggedLowPowerActive: false,
  currentBrightnessPct: 85,
  batteryLevel: null,
  isCharging: null,
  isBatteryDecreasingWhilePlugged: false,
  screensaverPowerReductionPct: 0,
  isPhotoScreensaverActive: false,
  lastPatienceActivityMs: 0,
  returnToVideoAfterCall: false,
  returnToPatienceAfterCall: false,
  callSnap: { status: 'idle' },
  presenceSnap: {},
  bulletinSnap: {},
  googleAlbumsSnap: {},
  entSnap: { activeKey: 'off', title: 'Off' },
  missedCallsByMember: {},
  connectedMemberIds: [],
  familyMembersSnap: { ...initialCachedMembersMap },
  memberLastCallAtSnap: {},
  hiddenSnap: {},
  callSchedulesSnap: {},
  callHistorySnap: {},
  questionHistorySnap: {},
  dailyUsageSnap: {},
  videoIssuesSnap: {},
  alertsSnap: {},
  uxFrictionSnap: {},
  diagLogSnap: {},
  callQualitySnap: {},
  lastTapHandledMs: 0,
  streamData: { queue: [], currentIndex: 0, state: "paused", savedTimes: {}, viewCounts: {} },
  familyComposerSilent: false,
  lastActivityOrCallMs: Date.now()
};

export const hooks = {
  onSettingsChanged: [],
  onPowerModeChanged: [],
  onFamilyMembersChanged: [],
  pauseVideo: null,
  resumeVideo: null,
  syncVideoUI: null,
  openVideoScreen: null,
  confirmRestartVideo: null,
  broadcastScreen: null,
  syncBatteryUI: null,
  refreshFamilyPresence: null,
  renderTodaysCallsBanner: null,
  startNormalDimCountdownOnPause: null,
  renderContacts: null,
  renderManageFamily: null,
  updateFamilyVideoStatus: null,
  clearPendingQuestionHistoryIfOverwritten: null,
  renderBulletinFeed: null,
  updateBulletinTicker: null,
  tryStartPhotoScreensaver: null,
  stopPhotoScreensaver: null,
  updateScreensaverBrightness: null,
  openPatienceScreen: null,
  cancelPatienceInteraction: null,
  onPatienceGameStarted: null,
  onPatienceStatsEvent: null,
  reportNanaRestlessnessEvent: null,
  resetNanaRestlessnessCalls: null
};

export const isLowPowerMode = () => {
  if (role !== 'nana') return false;
  const mode = settings.lowPowerModeSetting || 'auto';
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return state.isTabletUnplugged === true || state.pluggedLowPowerActive === true;
};

export const isVideoBlockedByLowPower = () => isLowPowerMode() && settings.lowPowerBlockVideo !== false;

export const isBatteryVoiceCurrentlyMuted = () => (Number(settings.batteryVoiceMutedUntil) || 0) > Date.now();

const TELEMETRY_PAUSE_KEY = 'nana_telemetry_pause_until_ms';
export const getTelemetryPauseRemainingMs = () => {
  const remoteUntil = Number(settings.telemetryPauseUntilMs || 0);
  if (remoteUntil > Date.now()) return remoteUntil - Date.now();
  // The saved copy only covers a reload until settings arrive; after that a Resume from a phone must win
  if (role !== 'nana' || state.settingsLoaded) return 0;
  try {
    const localUntil = Number(localStorage.getItem(TELEMETRY_PAUSE_KEY) || 0);
    if (localUntil > Date.now()) return localUntil - Date.now();
    if (localUntil > 0) localStorage.removeItem(TELEMETRY_PAUSE_KEY);
  } catch (_) {}
  return 0;
};
export const isTelemetryPaused = () => getTelemetryPauseRemainingMs() > 0;
export const saveTelemetryPause = () => {
  try {
    const until = Number(settings.telemetryPauseUntilMs || 0);
    if (until > Date.now()) localStorage.setItem(TELEMETRY_PAUSE_KEY, String(until));
    else localStorage.removeItem(TELEMETRY_PAUSE_KEY);
  } catch (_) {}
};
export const setTelemetryPaused = (paused, durationMs = 2 * 60 * 60 * 1000) => {
  const until = paused ? (Date.now() + Math.max(60000, durationMs)) : 0;
  settings.telemetryPauseUntilMs = until;
  if (role === 'nana') {
    try {
      if (paused) localStorage.setItem(TELEMETRY_PAUSE_KEY, String(until));
      else localStorage.removeItem(TELEMETRY_PAUSE_KEY);
    } catch (_) {}
  }
  return isTelemetryPaused();
};

export function speakMsg(text, isBatt = false, customVol = 1.0) {
  if (!settings.voicePrompts && !isBatt) return;
  if (isBatt && isBatteryVoiceCurrentlyMuted()) return;
  if ('speechSynthesis' in window && text) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = Number(settings.speechRate) || 0.9;
    u.volume = Math.min(1.0, Math.max(0.2, Number(customVol) || 1.0));
    window.speechSynthesis.speak(u);
  }
}

window.speakNote = (txt) => {
  if ('speechSynthesis' in window && txt) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(txt);
    u.rate = Number(settings.speechRate) || 0.9;
    window.speechSynthesis.speak(u);
  }
};

// When a button closes its own screen on touch, the browser still sends a click on release, which lands on
// whatever is underneath. Call this from such a button so that click is dropped.
export function swallowGhostClick() {
  let fallbackTimer = null;
  const stop = (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); done(); };
  const released = () => {
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(done, 350);
  };
  const done = () => {
    clearTimeout(fallbackTimer);
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('pointercancel', released, true);
  };
  fallbackTimer = setTimeout(done, 400);
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerup', released, true);
  window.addEventListener('pointercancel', released, true);
}

// The tap that wakes a sleeping screen (dimmed, night or photo frame) only wakes it, and taps in the next second are
// ignored, so waking the tablet can't open "Call Phil?" or press a button Nana couldn't see. Calls are never held up.
const WAKE_GUARD_MS = 1000;
if (role === 'nana') {
  const isIdle = () => !state.currentState || state.currentState === 'idle';
  const heldPointers = new Set(); // Ignored touches whose finger is still down
  let guardUntilMs = 0;
  let ignoreClickUntilMs = 0;
  let wake = null;

  const sleepingScreen = () => {
    if (!isIdle()) return '';
    if ($('night-dimmer')?.style.display === 'flex') return 'night screen';
    if (state.isPhotoScreensaverActive) return 'photo frame';
    return document.body.classList.contains('screen-dimmed') ? 'dimmed screen' : '';
  };
  // Stops the tap reaching what is under it; the window listeners that wake the screen and note the touch still run
  const block = (ev) => {
    ev.stopPropagation();
    if (ev.cancelable && ev.type === 'click') ev.preventDefault();
  };
  const logWake = () => {
    const w = wake;
    wake = null;
    const under = document.elementFromPoint(w.x, w.y)?.closest('button, .family-card, [onclick]');
    const label = (under?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 28);
    if (label) NanaCore.logUxFriction?.('wake_tap', `Woke the ${w.from}; "${label}" underneath was not pressed`, { count: w.taps });
  };

  window.addEventListener('pointerdown', (ev) => {
    const now = Date.now();
    const from = sleepingScreen();
    state.isWakeTap = !!from || (now < guardUntilMs && isIdle());
    if (!state.isWakeTap) {
      if (ev.isPrimary) heldPointers.clear(); // Android can drop a finger-up; never leave taps blocked
      else heldPointers.delete(ev.pointerId);
      ignoreClickUntilMs = 0;
      return;
    }
    heldPointers.add(ev.pointerId);
    block(ev);
    if (from) {
      guardUntilMs = now + WAKE_GUARD_MS;
      if (!wake) setTimeout(logWake, WAKE_GUARD_MS + 200);
      wake = { from, x: ev.clientX, y: ev.clientY, taps: 1 };
      if (from === 'night screen') window.wakeFromNightMode?.();
    } else if (wake) wake.taps++;
  }, true);
  ['pointerup', 'pointercancel'].forEach(type => window.addEventListener(type, (ev) => {
    if (!heldPointers.delete(ev.pointerId)) return;
    block(ev);
    ignoreClickUntilMs = Date.now() + 400; // The browser's own click follows the release
  }, true));
  window.addEventListener('click', (ev) => {
    if (ev.isTrusted && (heldPointers.size || Date.now() < ignoreClickUntilMs)) block(ev);
  }, true);
}

export function bindFeatherTap(el, handler, options = {}) {
  if (!el || typeof handler !== 'function') return () => {};
  el._featherCleanup?.();

  const {
    instant = false,
    maxMovePx = 32,
    preventDefault = true,
    flash = true
  } = options;

  let start = null;
  let flashTimer = null;

  const trigger = (ev) => {
    if (el.disabled) return;
    el._featherHandledAt = Date.now();
    state.lastTapHandledMs = el._featherHandledAt;
    if (flash) {
      el.classList.add('feather-tap-flash');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => el.classList.remove('feather-tap-flash'), 160);
    }
    handler(ev);
  };

  const onPointerDown = (ev) => {
    if (el.disabled) return;
    if (ev.isPrimary === false) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    if (instant) {
      if (preventDefault && ev.cancelable) ev.preventDefault();
      trigger(ev);
    } else {
      start = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
    }
  };

  const onPointerUp = (ev) => {
    if (instant || !start || ev.pointerId !== start.id) return;
    const dist = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
    start = null;
    if (el.disabled) return;
    if (dist > maxMovePx) {
      if (dist <= 95) {
        NanaCore.logUxFriction?.('guard_reject', 'tap_drift_exceeded', {
          distPx: Math.round(dist),
          maxMovePx,
          target: (el.innerText || el.id || el.className || 'button').toString().trim().slice(0, 32)
        });
      }
      return;
    }
    if (preventDefault && ev.cancelable) ev.preventDefault();
    trigger(ev);
  };

  const onPointerCancel = (ev) => {
    if (start && ev.pointerId === start.id) start = null;
  };

  const onClick = (ev) => {
    if (el.disabled) return;
    if (Date.now() - (el._featherHandledAt || 0) < 600) {
      ev?.preventDefault?.();
      return;
    }
    trigger(ev);
  };

  el.addEventListener('pointerdown', onPointerDown);
  if (!instant) {
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);
  }
  el.addEventListener('click', onClick);

  const cleanup = () => {
    clearTimeout(flashTimer);
    el.classList.remove('feather-tap-flash');
    el.removeEventListener('pointerdown', onPointerDown);
    if (!instant) {
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
    }
    el.removeEventListener('click', onClick);
    if (el._featherCleanup === cleanup) el._featherCleanup = null;
  };

  el._featherCleanup = cleanup;
  return cleanup;
}

export const PORTAL_FEATURES = [
  { key: 'call', label: '📹 Ring / Call Nana', desc: 'Video & voice call Nana from their portal' },
  { key: 'chat', label: '✈️ Family Chat', desc: 'Read & send messages/photos in Family Chat' },
  { key: 'avail', label: '⏰ Availability Tab', desc: 'Hide Me, Calling Hours, Telegram & Ringtone Guide' },
  { key: 'ask', label: '❓ Ask Nana Tab', desc: 'Send Yes/No pop-up questions & quick prompts' },
  { key: 'media', label: '🎬 Entertainment Tab', desc: 'Classic FM Radio & Video Queue controls' },
  { key: 'photos', label: '🖼️ Photos Tab', desc: 'Google Photos albums & screensaver photos' }
];

export function hasPortalFeature(featureKey, member = activeFamilyMember) {
  if (role !== 'family') return true;
  if (member?.id === 'ryan' || (!member && isAdminFamilyMember)) return true;
  const access = member?.portalAccess;
  if (!access || typeof access !== 'object') return true;
  return access[featureKey] !== false;
}

export const VOICE_DEFAULT_SILENCE_SEC = 6;

export const NanaCore = {
  APP_VERSION, CONFIG, SERVICE_TOKEN, TEST_MODE, PORTAL_NODE_ID,
  VOICE_DEFAULT_SILENCE_SEC,
  GOOGLE_SCRIPT_URL: CONFIG.googleScriptUrl,
  role, callerId, autoAnswerFromTelegram, isRealAndroidTablet, IS_STANDALONE_APP,
  activeFamilyMember, isAdminFamilyMember, isAdminFamily: isAdminFamilyMember,
  PORTAL_FEATURES, hasPortalFeature,
  FAMILY_NAMES, senderName: activeFamilyMember.name,
  basePath, db, refs, settings, state, hooks, audioCtx,
  showScreen, speakMsg, isBatteryVoiceCurrentlyMuted, isLowPowerMode, isVideoBlockedByLowPower, askNana,
  isTelemetryPaused, getTelemetryPauseRemainingMs, setTelemetryPaused, saveTelemetryPause,
  makeFallbackAvatarUrl, bindFeatherTap, swallowGhostClick, isTrustedApkUrl, serverNow, getServerTimeOffsetMs,
  isNanaVideoActivelyPlaying: () => false,
  isChatVideoActivelyPlaying: () => false,
  getCurrentQueueItem: () => null
};

onValue(refs.familyMembers, snap => {
  const remoteMap = snap.val() || {};
  state.familyMembersSnap = remoteMap;
  state.familyMembersLoaded = true;
  try {
    localStorage.setItem(CUSTOM_MEMBERS_CACHE_KEY, JSON.stringify(remoteMap));
  } catch (_) {
    try {
      const slimMap = {};
      Object.entries(remoteMap).forEach(([k, v]) => {
        if (v && typeof v === 'object') {
          const { photoDataUrl, ...rest } = v;
          slimMap[k] = rest;
        }
      });
      localStorage.setItem(CUSTOM_MEMBERS_CACHE_KEY, JSON.stringify(slimMap));
    } catch (__) {}
  }

  const nextMembers = buildResolvedMemberList(remoteMap);
  CONFIG.familyMembers.splice(0, CONFIG.familyMembers.length, ...nextMembers);

  Object.keys(FAMILY_NAMES).forEach(k => delete FAMILY_NAMES[k]);
  nextMembers.forEach(m => { FAMILY_NAMES[m.id] = m.name; });

  const resolvedSelf = resolveActiveMemberSnapshot(nextMembers);
  Object.keys(activeFamilyMember).forEach(k => delete activeFamilyMember[k]);
  Object.assign(activeFamilyMember, resolvedSelf);
  NanaCore.senderName = activeFamilyMember.name;

  hooks.onFamilyMembersChanged.forEach(fn => {
    try { fn(nextMembers, activeFamilyMember); } catch (_) {}
  });
  if (TEST_MODE) set(refs.connectedMembers, nextMembers.map(m => m.id)).catch(() => {});
});

// --- 7. GLOBAL NAVIGATION & VERSION FOOTER ---
(function initVersionBadges() {
  const stylesV = (getComputedStyle(document.documentElement).getPropertyValue('--nana-styles-version') || '').replace(/["'\s]/g, '') || '?';
  const pageV = window.__NANA_PAGE_VERSION || '?';
  const allMatch = (pageV === APP_VERSION && stylesV === APP_VERSION);
  const txt = `Page ${pageV} | App ${APP_VERSION} | Styles ${stylesV}${allMatch ? '' : ' ⚠️ MISMATCH'}`;
  document.querySelectorAll('.file-versions-line').forEach(e => { e.innerText = txt; e.style.color = allMatch ? '#94a3b8' : '#fbbf24'; });
  document.querySelectorAll('.gear-pill').forEach(e => { e.innerText = `⚙️ v${APP_VERSION}${allMatch ? '' : ' ⚠️'}`; });
})();

window.switchFamilyPortalTab = (tab) => {
  const tabs = ['avail', 'ask', 'media', 'photos'];
  let targetTab = tab;
  if (role === 'family' && !hasPortalFeature(targetTab)) {
    targetTab = tabs.find(t => hasPortalFeature(t)) || null;
  }
  tabs.forEach(t => {
    $(`fam-tab-btn-${t}`)?.classList.toggle('active', t === targetTab);
    $(`fam-pane-${t}`)?.classList.toggle('active', t === targetTab);
  });
};

window.openFamilyBulletin = window.openFamilyBulletin || (() => {
  const m = $('bulletin-modal');
  if (m) { m.classList.remove('kb-fullscreen'); m.style.display = 'flex'; }
});

window.closeFamilyBulletin = window.closeFamilyBulletin || (() => {
  if ($('bulletin-modal')) $('bulletin-modal').style.display = 'none';
});

window.openRadioScreen = window.openRadioScreen || (() => {
  showScreen('radio-screen');
});

window.openVideoScreen = window.openVideoScreen || (() => {
  showScreen('video-screen');
});

window.switchNanaMainTab = async (tab, forceLeaveVideo = false) => {
  if (role === 'nana' && tab !== 'video' && !forceLeaveVideo && NanaCore.isNanaVideoActivelyPlaying?.()) {
    hooks.pauseVideo?.('confirm_leave_video');
    const tabLabels = {
      calls: 'Family Calls',
      chat: 'Family Chat',
      radio: 'Classic FM Radio',
      patience: 'Patience'
    };
    const destName = tabLabels[tab] || 'another screen';
    await askNana('leave_video_prompt', `Your video is paused. Are you sure you want to leave the video to open ${destName}?`, 'Video Player', { targetTab: tab });
    return;
  }

  if (tab !== 'video') {
    state.returnToVideoAfterCall = false;
    hooks.pauseVideo?.('switched_tab');
  }
  if (tab !== 'patience' && tab !== 'chat') {
    state.returnToPatienceAfterCall = false;
    hooks.cancelPatienceInteraction?.();
  }
  if (tab !== 'chat' && $('bulletin-modal')?.style.display === 'flex') {
    window.closeFamilyBulletin?.();
  }
  if (tab !== 'radio') window.stopRadioAndSync?.(true);

  if (tab === 'calls') {
    showScreen('grid-screen');
  } else if (tab === 'chat') {
    window.openFamilyBulletin?.();
  } else if (tab === 'radio') {
    showScreen('radio-screen');
    window.openRadioScreen?.();
  } else if (tab === 'video') {
    showScreen('video-screen');
    hooks.openVideoScreen?.();
  } else if (tab === 'patience') {
    showScreen('patience-screen');
    hooks.openPatienceScreen?.();
  }

  hooks.broadcastScreen?.();
};