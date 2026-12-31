import { $, NanaCore, esc, askNana, update, push, onValue } from "./nana-core.js?v=2.9.54";

const { role, isAdminFamilyMember, senderName, refs, settings, state, hooks, showScreen, CONFIG, SERVICE_TOKEN, PORTAL_NODE_ID } = NanaCore;
// Strictly limit queue editing/adding/deleting/sorting to Admin (Ryan); other family members can only Play, Pause & Make Active
const canEditQueue = isAdminFamilyMember;
const videoEl = $('nana-video-el');

if (videoEl) videoEl.removeAttribute('crossorigin');
if ($('btn-toggle-admin-drawer')) {
  $('btn-toggle-admin-drawer').style.display = canEditQueue ? 'block' : 'none';
}

let editingQueueIndex = null;
let selectedFamilyQueueIdx = null; // Local selection in Family/Admin UI (does NOT change Nana's active episode)
let loadedVideoItemId = null;      // Tracks the exact episode ID currently loaded in <video>
let localPlayRequestedItemId = null; // Tracks local Play before Firebase echoes state='playing'
let lastLoadedVideoUrl = "";
let lastLoadedSubUrl = "";
let activeSubBlobUrl = null;
let lastSavedTimeSec = 0;
let isHandlingVideoEnd = false;
let screenWakeLock = null;
let lastObservedVideoTime = -1;
let lastVideoProgressMs = 0;
let lastWorkingProgressStartMs = 0;
const failedVideoIdsInRun = new Set();
const notifiedBrokenVideoIds = new Set();
const videoRetryCountInRun = new Map();
// Set when Play is requested and cleared once frames actually play, so extra taps while
// a slow video is loading don't flip it straight back to Pause (max 20s, then taps work again)
const VIDEO_STARTUP_TAP_LOCK_MS = 20000;
let videoStartupPendingSinceMs = 0;
const isVideoStartupPending = () => videoStartupPendingSinceMs > 0 && (Date.now() - videoStartupPendingSinceMs) < VIDEO_STARTUP_TAP_LOCK_MS;
const MAX_AUTO_VIDEO_RETRIES = 3;
let videoRetryTimer = null;

function resetVideoWatchdog(initialTime = -1) {
  lastObservedVideoTime = initialTime;
  lastVideoProgressMs = Date.now();
  lastWorkingProgressStartMs = 0;
}

function describeMediaError(err) {
  if (!err) return 'media load error';
  const codeMap = {
    1: 'MEDIA_ERR_ABORTED (aborted)',
    2: 'MEDIA_ERR_NETWORK (network/connection error)',
    3: 'MEDIA_ERR_DECODE (decode/codec error)',
    4: 'MEDIA_ERR_SRC_NOT_SUPPORTED (unsupported format/codec or HTTP error)'
  };
  const base = codeMap[err.code] || `media error code ${err.code}`;
  const detail = err.message ? `: ${err.message}` : '';
  return `${base}${detail}`;
}

// --- 1. WAKE LOCK & ACTIVE PLAYBACK HELPERS ---
export function isNanaVideoActivelyPlaying() {
  return !!(role === 'nana' && videoEl && !videoEl.paused && !videoEl.ended && $('video-screen')?.classList.contains('active'));
}
NanaCore.isNanaVideoActivelyPlaying = isNanaVideoActivelyPlaying;

async function requestVideoWakeLock() {
  if (role !== 'nana' || NanaCore.isLowPowerMode() || !('wakeLock' in navigator)) return;
  try {
    if (!screenWakeLock) {
      screenWakeLock = await navigator.wakeLock.request('screen');
      screenWakeLock.addEventListener('release', () => { screenWakeLock = null; });
    }
  } catch (_) {}
}

function releaseVideoWakeLock() {
  if (screenWakeLock) {
    screenWakeLock.release().catch(() => {});
    screenWakeLock = null;
  }
}

function keepScreenAwakeIfPlayingVideo() {
  if (!isNanaVideoActivelyPlaying() || NanaCore.isVideoBlockedByLowPower?.()) return;
  const overlay = $('brightness-overlay');
  if (overlay) { overlay.style.opacity = '0'; overlay.style.pointerEvents = 'none'; }
  if ($('night-dimmer') && $('night-dimmer').style.display !== 'none') window.wakeFromNightMode?.();
  window.wakeScreenAndResetDimTimer?.();
}

function startNormalDimCountdownOnPause() {
  releaseVideoWakeLock();
  window.wakeScreenAndResetDimTimer?.();
}
hooks.startNormalDimCountdownOnPause = startNormalDimCountdownOnPause;

if (role === 'nana' && videoEl) {
  setInterval(() => {
    if (NanaCore.isVideoBlockedByLowPower?.()) {
      releaseVideoWakeLock();
      return;
    }
    if (isNanaVideoActivelyPlaying()) { keepScreenAwakeIfPlayingVideo(); requestVideoWakeLock(); }
  }, 5000);
}

// --- 2. STREAM DATA NORMALIZATION & VOLUME ---
function normalizeStreamData(raw) {
  const d = raw || {};
  let queue = Array.isArray(d.queue) ? d.queue.filter(Boolean)
    : (d.queue && typeof d.queue === 'object' ? Object.values(d.queue).filter(Boolean)
    : (d.url ? [{ id: 'v_legacy', url: d.url, title: d.title || 'Family Video', subtitleUrl: d.subtitleUrl || '' }] : []));
  const viewCounts = (d.viewCounts && typeof d.viewCounts === 'object') ? { ...d.viewCounts } : {};
  queue = queue.map((item, idx) => {
    const id = item.id || `vid_item_${idx}`;
    return {
      id,
      title: item.title || `Video ${idx + 1}`,
      url: item.url || '',
      subtitleUrl: item.subtitleUrl || '',
      views: Number(viewCounts[id] ?? item.views ?? 0)
    };
  });
  const currentIndex = queue.length ? Math.max(0, Math.min(queue.length - 1, Number(d.currentIndex) || 0)) : 0;
  const savedTimes = (d.savedTimes && typeof d.savedTimes === 'object') ? { ...d.savedTimes } : {};
  return { queue, currentIndex, state: d.state || 'paused', savedTimes, viewCounts };
}

export function getCurrentQueueItem(data = state.streamData) {
  if (!data.queue || !data.queue.length) return null;
  const idx = Math.max(0, Math.min(data.queue.length - 1, Number(data.currentIndex) || 0));
  return { item: data.queue[idx], index: idx, total: data.queue.length };
}
NanaCore.getCurrentQueueItem = getCurrentQueueItem;

// Trust Firebase savedTimes when present (so a 0 reset in Firebase is never overridden by stale localStorage)
const getSavedTimeForItem = (item, idx, data = state.streamData) => {
  if (!item) return 0;
  if (data.savedTimes && data.savedTimes[item.id] !== undefined) {
    return Math.max(0, Number(data.savedTimes[item.id]) || 0);
  }
  if (idx !== undefined && data.savedTimes && data.savedTimes[idx] !== undefined) {
    return Math.max(0, Number(data.savedTimes[idx]) || 0);
  }
  return item.url ? Math.max(0, Number(localStorage.getItem(`nana_vid_pos_${item.url}`) || 0)) : 0;
};

const getViewCountForItem = (item, data = state.streamData) =>
  item ? Number(data.viewCounts?.[item.id] ?? item.views ?? 0) : 0;

function applyVideoVolume(volPct) {
  const vol = Math.max(5, Math.min(100, Number(volPct ?? settings.videoVolume) || 80));
  settings.videoVolume = vol;
  if ($('nana-video-vol-display')) $('nana-video-vol-display').innerText = `${vol}%`;
  if (videoEl) videoEl.volume = Math.min(1.0, Math.max(0.05, vol / 100));
}

window.adjustNanaVideoVolume = async (delta) => {
  const nextVol = Math.max(5, Math.min(100, (Number(settings.videoVolume) || 80) + delta));
  applyVideoVolume(nextVol);
  await update(refs.settings, { videoVolume: nextVol });
};

hooks.onSettingsChanged.push((s) => {
  if (s.videoVolume !== undefined) applyVideoVolume(s.videoVolume);
});

// --- 3. SUBTITLES & VIDEO PLAYER CONTROLS ---
let subtitleLoadToken = 0;
let playAttemptToken = 0;

async function attachSubtitleTrack(subUrl, forceReload = false) {
  if (!videoEl || (!forceReload && subUrl === lastLoadedSubUrl)) return;
  const mySubToken = ++subtitleLoadToken;
  const targetItemId = loadedVideoItemId;
  lastLoadedSubUrl = subUrl;
  videoEl.querySelectorAll('track').forEach(t => t.remove());
  if (activeSubBlobUrl) { URL.revokeObjectURL(activeSubBlobUrl); activeSubBlobUrl = null; }
  if (!subUrl) return;

  let trackSrc = subUrl;
  try {
    const res = await fetch(subUrl);
    if (mySubToken !== subtitleLoadToken || loadedVideoItemId !== targetItemId) {
      lastLoadedSubUrl = '';
      return;
    }
    if (res.ok) {
      let text = await res.text();
      if (mySubToken !== subtitleLoadToken || loadedVideoItemId !== targetItemId) {
        lastLoadedSubUrl = '';
        return;
      }
      if (!text.trim().startsWith('WEBVTT')) {
        text = 'WEBVTT\n\n' + text.replace(/\r\n/g, '\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      }
      activeSubBlobUrl = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
      trackSrc = activeSubBlobUrl;
    }
  } catch (_) {
    if (mySubToken !== subtitleLoadToken || loadedVideoItemId !== targetItemId) return;
  }

  const track = document.createElement('track');
  track.kind = 'subtitles'; track.label = 'English'; track.srclang = 'en'; track.default = true;
  track.src = trackSrc;
  videoEl.appendChild(track);
  const enableTrack = () => { if (videoEl.textTracks?.[0]) videoEl.textTracks[0].mode = 'showing'; };
  track.addEventListener('load', enableTrack);
  setTimeout(enableTrack, 300);
}

function loadQueueItemIntoVideoElement(item, forceSubReload = false) {
  if (!videoEl || !item || !item.url) return;
  if (lastLoadedVideoUrl !== item.url || loadedVideoItemId !== item.id || !videoEl.getAttribute('src')) {
    playAttemptToken++;
    if (loadedVideoItemId !== item.id) localPlayRequestedItemId = null;
    clearTimeout(videoRetryTimer);
    videoRetryTimer = null;
    if (lastLoadedVideoUrl !== item.url && item.id) {
      notifiedBrokenVideoIds.delete(item.id);
      failedVideoIdsInRun.delete(item.id);
      videoRetryCountInRun.delete(item.id);
    }
    isHandlingVideoEnd = false;
    loadedVideoItemId = item.id;
    lastLoadedVideoUrl = item.url;
    lastSavedTimeSec = 0;
    resetVideoWatchdog(-1);
    videoEl.src = item.url;
    attachSubtitleTrack(item.subtitleUrl || '', true);
  } else if (forceSubReload) {
    attachSubtitleTrack(item.subtitleUrl || '', true);
  }
}

window.openVideoScreen = () => {
  if ($('bulletin-modal')?.style.display === 'flex') window.closeFamilyBulletin?.();
  window.stopRadioAndSync?.(true);
  showScreen('video-screen');
  window.wakeScreenAndResetDimTimer?.();

  const curItem = getCurrentQueueItem();
  if (videoEl && curItem && curItem.item.url) {
    loadQueueItemIntoVideoElement(curItem.item);
    const itemId = curItem.item.id;
    if (videoEl.paused) {
      const seekWhenReady = () => {
        const freshCur = getCurrentQueueItem();
        const savedSec = freshCur && freshCur.item.id === itemId ? getSavedTimeForItem(freshCur.item, freshCur.index) : 0;
        if (loadedVideoItemId === itemId && savedSec >= 1 && Math.abs((videoEl.currentTime || 0) - savedSec) > 1) {
          try { videoEl.currentTime = savedSec; } catch (_) {}
        }
      };
      if (videoEl.readyState >= 1) seekWhenReady();
      else videoEl.addEventListener('loadedmetadata', seekWhenReady, { once: true });
    }
  }

  hooks.broadcastScreen?.();
  syncVideoUI();
};
hooks.openVideoScreen = window.openVideoScreen;

function saveCurrentVideoTime(force = false) {
  if (isHandlingVideoEnd || !videoEl || videoEl.ended || videoEl.readyState < 1) return;
  const curItem = getCurrentQueueItem();
  // Strictly ensure the video loaded in <video> is the active queue item so timestamps never bleed across episodes
  if (!curItem || loadedVideoItemId !== curItem.item.id) return;

  const dur = Number(videoEl.duration) || 0;
  const cur = Math.floor(videoEl.currentTime || 0);
  // Don't overwrite 0 reset when video is at the very end
  if (dur > 0 && dur - cur <= 5) return;
  if (cur >= 1 && (force || Math.abs(cur - lastSavedTimeSec) >= 10)) {
    lastSavedTimeSec = cur;
    localStorage.setItem(`nana_vid_pos_${curItem.item.url}`, String(cur));
    if (!state.streamData.savedTimes) state.streamData.savedTimes = {};
    state.streamData.savedTimes[curItem.item.id] = cur;
    if (role === 'nana') {
      update(refs.videoStream, { [`savedTimes/${curItem.item.id}`]: cur, updatedAt: Date.now() }).catch(() => {});
    }
  }
}

function speakUnpluggedVideoNotice() {
  if (role === 'nana' && !NanaCore.isCurrentlyInNightWindow?.()) {
    NanaCore.speakMsg?.(state.isTabletUnplugged
      ? 'Please plug in the tablet charger to watch videos.'
      : 'Low power mode is switched on at the moment.');
  }
}

export function syncVideoUI(customStatusMessage = null) {
  const curItem = getCurrentQueueItem();
  const lowPowerBlocked = role === 'nana' && !!NanaCore.isVideoBlockedByLowPower?.();
  const playing = !!(videoEl && !videoEl.paused && !videoEl.ended && curItem && !lowPowerBlocked);
  const buffering = !!(playing && videoEl.readyState < 3);
  const overlay = $('video-tap-overlay'), icon = $('video-overlay-icon'), main = $('video-overlay-main'), sub = $('video-overlay-sub'), btn = $('btn-bottom-video-toggle');

  $('video-screen')?.classList.toggle('video-is-playing', playing && !buffering && !customStatusMessage);

  if ($('video-title-banner')) {
    $('video-title-banner').innerText = curItem
      ? `🎬 (${curItem.index + 1}/${curItem.total}) ${curItem.item.title || 'Family Video'}${curItem.item.subtitleUrl ? ' [CC]' : ''}`
      : '🎬 Family Video Player';
  }
  if (lowPowerBlocked) {
    overlay?.classList.remove('playing-hidden');
    if (icon) icon.innerText = state.isTabletUnplugged ? '🔌' : '🔋';
    if (main) main.innerText = 'Low Power Mode — Video Paused';
    if (sub) sub.innerText = state.isTabletUnplugged
      ? 'Plug in the tablet charger to watch videos'
      : 'Low Power Mode is currently turned on by family controls';
  } else if (!curItem) {
    overlay?.classList.remove('playing-hidden');
    if (icon) icon.innerText = '🎬';
    if (main) main.innerText = 'No videos in queue yet';
    if (sub) sub.innerText = 'Family can select a video for you from their phone';
  } else if (playing && !buffering && !customStatusMessage) {
    overlay?.classList.add('playing-hidden');
  } else if (buffering && !customStatusMessage) {
    overlay?.classList.remove('playing-hidden');
    if (icon) icon.innerText = '⏳';
    if (main) main.innerText = `Loading "${curItem.item.title || 'Video'}"...`;
    if (sub) sub.innerText = 'Please wait a moment while the video loads';
  } else {
    overlay?.classList.remove('playing-hidden');
    const rem = getSavedTimeForItem(curItem.item, curItem.index);
    const mins = Math.floor(rem / 60), secs = String(rem % 60).padStart(2, '0');
    if (icon) icon.innerText = customStatusMessage ? '⏳' : '▶️';
    if (main) {
      main.innerText = customStatusMessage
        || (rem >= 1 ? `${curItem.item.title || 'Video'} — Paused at ${mins}:${secs}` : `Ready: ${curItem.item.title || 'Video'} (${curItem.index + 1} of ${curItem.total})`);
    }
    if (sub) sub.innerText = 'Tap anywhere on the video screen or press Play Video below';
  }
  if (btn) {
    if (lowPowerBlocked) {
      btn.innerText = state.isTabletUnplugged ? '🔌 Plug In to Play' : '🔋 Low Power Mode';
      btn.style.background = '#475569';
      btn.style.borderColor = '#fbbf24';
    } else {
      const loadingNow = playing && role === 'nana' && isVideoStartupPending();
      btn.innerText = loadingNow ? '⏳ Loading...' : (playing ? '⏸️ Pause Video' : '▶️ Play Video');
      btn.style.background = playing ? '#b45309' : '#059669';
      btn.style.borderColor = playing ? '#fde047' : '#4ade80';
    }
  }
}
hooks.syncVideoUI = syncVideoUI;

let videoStartedAtMs = 0;

function pauseVideoAndSavePosition(reason = 'manual') {
  if (isHandlingVideoEnd) return;
  playAttemptToken++;
  const curItem = getCurrentQueueItem();
  const isSameLoadedItem = !!(curItem && loadedVideoItemId === curItem.item.id && videoEl && videoEl.readyState >= 1);

  if (role === 'nana' && videoStartedAtMs > 0) {
    const durSec = Math.round((Date.now() - videoStartedAtMs) / 1000);
    videoStartedAtMs = 0;
    const vTitle = curItem?.item?.title || 'Video';
    NanaCore.logDiagEvent?.('media', 'vid_stop', `${vTitle} (${reason})`, { dur: durSec });
    if (durSec < 10 && reason !== 'ended' && reason !== 'auto_next') {
      NanaCore.logDiagEvent?.('struggle', 'vid_early_exit', `${vTitle} stopped after ${durSec}s (${reason})`, { dur: durSec });
    }
  }

  if (!videoEl || videoEl.paused) {
    if (isSameLoadedItem) saveCurrentVideoTime(true);
    startNormalDimCountdownOnPause();
    if (role === 'nana' && state.streamData.state === 'playing') {
      const savedPos = isSameLoadedItem
        ? Math.floor(videoEl.currentTime || 0)
        : (curItem ? getSavedTimeForItem(curItem.item, curItem.index) : 0);
      const payload = { state: 'paused', pauseReason: reason, updatedAt: Date.now() };
      if (curItem && savedPos >= 1) payload[`savedTimes/${curItem.item.id}`] = savedPos;
      update(refs.videoStream, payload).catch(() => {});
    }
    syncVideoUI();
    hooks.broadcastScreen?.();
    return;
  }

  if (isSameLoadedItem) saveCurrentVideoTime(true);
  videoEl.pause();
  syncVideoUI();
  startNormalDimCountdownOnPause();
  hooks.broadcastScreen?.();
  if (role === 'nana' && curItem && isSameLoadedItem) {
    const dur = Number(videoEl.duration) || 0;
    const rawCur = Math.floor(videoEl.currentTime || 0);
    const exactSec = (dur > 0 && dur - rawCur <= 5) ? 0 : rawCur;
    const payload = {
      state: 'paused',
      pauseReason: reason,
      updatedAt: Date.now()
    };
    if (exactSec >= 1) {
      localStorage.setItem(`nana_vid_pos_${curItem.item.url}`, String(exactSec));
      if (!state.streamData.savedTimes) state.streamData.savedTimes = {};
      state.streamData.savedTimes[curItem.item.id] = exactSec;
      payload[`savedTimes/${curItem.item.id}`] = exactSec;
    }
    update(refs.videoStream, payload).catch(() => {});
  }
}
hooks.pauseVideo = pauseVideoAndSavePosition;

function startOrResumeVideo() {
  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    pauseVideoAndSavePosition('low_power_unplugged');
    syncVideoUI();
    return;
  }
  const curItem = getCurrentQueueItem();
  if (!videoEl || !curItem || !curItem.item.url) {
    syncVideoUI('No video in queue yet');
    return;
  }
  isHandlingVideoEnd = false;
  window.stopRadioAndSync?.(false);

  const { item, index } = curItem;
  videoEl.removeAttribute('crossorigin');
  loadQueueItemIntoVideoElement(item);
  const myPlayToken = ++playAttemptToken;
  videoStartupPendingSinceMs = Date.now();
  if (role === 'nana') localPlayRequestedItemId = item.id;

  const targetResume = getSavedTimeForItem(item, index);
  const applySeek = () => {
    if (loadedVideoItemId !== item.id) return;
    const latestResume = getSavedTimeForItem(item, index);
    if (latestResume >= 1 && Math.abs((videoEl.currentTime || 0) - latestResume) > 1.5) {
      try { videoEl.currentTime = latestResume; } catch (_) {}
    } else if (latestResume === 0 && (videoEl.currentTime || 0) > 2) {
      try { videoEl.currentTime = 0; } catch (_) {}
    }
    if (videoEl.textTracks?.[0]) videoEl.textTracks[0].mode = 'showing';
  };

  if (videoEl.readyState >= 1) applySeek();
  else {
    syncVideoUI(`⏳ Loading "${item.title || 'Video'}"...`);
    videoEl.addEventListener('loadedmetadata', applySeek, { once: true });
  }

  applyVideoVolume(settings.videoVolume);
  videoEl.muted = false;

  const playPromise = videoEl.play();
  if (playPromise !== undefined) {
    playPromise.then(() => {
      if (myPlayToken !== playAttemptToken || loadedVideoItemId !== item.id) return;
      if (state.currentState && state.currentState !== 'idle') {
        try { videoEl.pause(); } catch (_) {}
        return;
      }
      if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
        pauseVideoAndSavePosition('low_power_unplugged');
        return;
      }
      if (!videoEl.paused && videoEl.readyState >= 3) videoStartupPendingSinceMs = 0;
      requestVideoWakeLock();
      keepScreenAwakeIfPlayingVideo();
      syncVideoUI();
      hooks.broadcastScreen?.();
      if (role === 'nana') {
        const curFloor = Math.floor(videoEl.currentTime || 0);
        const posToSave = curFloor >= 1 ? curFloor : Math.floor(targetResume || 0);
        const payload = {
          state: 'playing',
          currentIndex: index,
          updatedAt: Date.now()
        };
        if (posToSave >= 1 || targetResume === 0) {
          payload[`savedTimes/${item.id}`] = posToSave;
        }
        update(refs.videoStream, payload).catch(() => {});
      }
    }).catch((err) => {
      if (myPlayToken !== playAttemptToken || loadedVideoItemId !== item.id) return;
      if (err?.name === 'AbortError' || (state.currentState && state.currentState !== 'idle')) return;
      console.warn("Video play interrupted or blocked:", err);
      if (role === 'nana' && err?.name !== 'NotAllowedError' && state.streamData.state === 'playing') {
        attemptVideoAutoRetryOrSkip(curItem, err?.message || 'Could not load video file');
        return;
      }
      syncVideoUI();
      startNormalDimCountdownOnPause();
      if (role === 'nana') {
        update(refs.videoStream, { state: 'paused', pauseReason: 'autoplay_blocked', updatedAt: Date.now() }).catch(() => {});
        hooks.broadcastScreen?.();
      }
    });
  }
}
hooks.resumeVideo = startOrResumeVideo;

let lastVideoToggleMs = 0;

function performVideoPlayPauseToggle(pauseReason) {
  const now = Date.now();
  if (now - lastVideoToggleMs < 600) return;
  lastVideoToggleMs = now;

  const curItem = getCurrentQueueItem();
  if (!videoEl || !curItem) return syncVideoUI('No video in queue yet');
  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    pauseVideoAndSavePosition('low_power_unplugged');
    speakUnpluggedVideoNotice();
    return;
  }
  if (!videoEl.paused) {
    if (role === 'nana' && isVideoStartupPending()) {
      NanaCore.logUxFriction?.('guard_reject', 'video_loading_tap_ignored', { reason: pauseReason });
      syncVideoUI();
      return;
    }
    pauseVideoAndSavePosition(pauseReason);
  } else {
    if (videoEl.error) {
      try { videoEl.load(); } catch (_) {}
    }
    startOrResumeVideo();
  }
}

window.handleVideoStageTap = (ev) => {
  if (ev) ev.stopPropagation();
  performVideoPlayPauseToggle('screen_touch');
};

window.toggleNanaVideoPlayback = () => {
  performVideoPlayPauseToggle('button_tap');
};

// Prompt Yes/No before restarting from the beginning of the episode
window.restartNanaVideoFromBeginning = async () => {
  const curItem = getCurrentQueueItem();
  if (!videoEl || !curItem) return;
  const wasPlaying = !videoEl.paused && !videoEl.ended;
  pauseVideoAndSavePosition('restart_confirm_prompt');
  await askNana('restart_video_prompt', 'Are you sure you want to return to the start of the episode?', 'Video Player', {
    resumeOnCancel: wasPlaying
  });
};

// Executed only when Nana taps "✅ YES" on the restart confirmation modal
hooks.confirmRestartVideo = async () => {
  const curItem = getCurrentQueueItem();
  if (!videoEl || !curItem) return;
  isHandlingVideoEnd = false;
  lastSavedTimeSec = 0;
  localStorage.setItem(`nana_vid_pos_${curItem.item.url}`, '0');
  if (!state.streamData.savedTimes) state.streamData.savedTimes = {};
  state.streamData.savedTimes[curItem.item.id] = 0;
  try { videoEl.currentTime = 0; } catch (_) {}
  if (role === 'nana' && NanaCore.isVideoBlockedByLowPower?.()) {
    await update(refs.videoStream, {
      [`savedTimes/${curItem.item.id}`]: 0,
      state: 'paused',
      pauseReason: 'low_power_unplugged',
      updatedAt: Date.now()
    }).catch(() => {});
    syncVideoUI();
    speakUnpluggedVideoNotice();
    return;
  }
  await update(refs.videoStream, {
    [`savedTimes/${curItem.item.id}`]: 0,
    state: 'playing',
    updatedAt: Date.now()
  }).catch(() => {});
  startOrResumeVideo();
};

async function handleVideoEndedOnNana() {
  if (isHandlingVideoEnd) return;
  isHandlingVideoEnd = true;
  startNormalDimCountdownOnPause();

  try {
    const curItem = getCurrentQueueItem();
    if (!curItem) return;

    // 1. Reset saved playback position for the finished episode to 0
    lastSavedTimeSec = 0;
    localStorage.setItem(`nana_vid_pos_${curItem.item.url}`, '0');
    if (!state.streamData.savedTimes) state.streamData.savedTimes = {};
    state.streamData.savedTimes[curItem.item.id] = 0;

    // 2. Increment view count for the finished episode
    const newViewCount = getViewCountForItem(curItem.item) + 1;
    if (!state.streamData.viewCounts) state.streamData.viewCounts = {};
    state.streamData.viewCounts[curItem.item.id] = newViewCount;

    // 3. Calculate the next episode in the queue, but DO NOT change currentIndex yet!
    // currentIndex only advances after Nana confirms on the popup (or if a family member explicitly activates an episode)
    const nextIndex = (curItem.index + 1) % curItem.total;
    const nextItem = state.streamData.queue[nextIndex];
    state.streamData.state = 'paused';

    await update(refs.videoStream, {
      state: 'paused',
      pauseReason: 'video_ended',
      [`savedTimes/${curItem.item.id}`]: 0,
      [`viewCounts/${curItem.item.id}`]: newViewCount,
      updatedAt: Date.now()
    }).catch(() => {});

    syncVideoUI('🎬 Episode finished!');
    hooks.broadcastScreen?.();

    const nextTitle = nextItem?.title || `Video ${nextIndex + 1}`;
    const promptText = curItem.total > 1
      ? `That episode has finished. Would you like to play the next episode: "${nextTitle}"?`
      : `That episode has finished. Would you like to watch "${nextTitle}" again?`;

    await askNana('next_video_prompt', promptText, 'Video Player', {
      fromIndex: curItem.index,
      nextIndex
    });
  } finally {
    isHandlingVideoEnd = false;
  }
}

function notifyRyanBrokenVideo(item, index, reason = 'not playing') {
  if (!item || notifiedBrokenVideoIds.has(item.id) || NanaCore.isTelemetryPaused?.()) return;
  notifiedBrokenVideoIds.add(item.id);
  const title = item.title || `Video ${index + 1}`;
  NanaCore.logDiagEvent?.('err', 'vid_issue', `${title}: ${reason}`);
  push(refs.videoIssues, {
    videoId: item.id || '',
    title,
    url: item.url || '',
    reason,
    timestamp: Date.now()
  }).catch(() => {});
}

async function handleBrokenOrStalledVideo(reason = 'view time not advancing') {
  if (role !== 'nana' || isHandlingVideoEnd) return;
  const curItem = getCurrentQueueItem();
  const isActiveAttempt = curItem && (state.streamData.state === 'playing' || localPlayRequestedItemId === curItem.item.id);
  if (!isActiveAttempt) return;
  if (state.currentState && state.currentState !== 'idle') return;

  localPlayRequestedItemId = null;
  clearTimeout(videoRetryTimer);
  videoRetryTimer = null;
  isHandlingVideoEnd = true;
  failedVideoIdsInRun.add(curItem.item.id);
  notifyRyanBrokenVideo(curItem.item, curItem.index, reason);

  resetVideoWatchdog(-1);

  if (curItem.total <= 1 || failedVideoIdsInRun.size >= curItem.total) {
    state.streamData.state = 'paused';
    try { videoEl?.pause(); } catch (_) {}
    await update(refs.videoStream, {
      state: 'paused',
      pauseReason: 'video_failed',
      updatedBy: 'Video Watchdog',
      updatedAt: Date.now()
    }).catch(() => {});
    syncVideoUI('⚠️ Video unavailable — Ryan has been notified');
    startNormalDimCountdownOnPause();
    hooks.broadcastScreen?.();
    isHandlingVideoEnd = false;
    return;
  }

  let nextIndex = (curItem.index + 1) % curItem.total;
  const q = state.streamData.queue || [];
  for (let step = 1; step <= curItem.total; step++) {
    const idx = (curItem.index + step) % curItem.total;
    if (q[idx] && !failedVideoIdsInRun.has(q[idx].id)) {
      nextIndex = idx;
      break;
    }
  }

  syncVideoUI(`⚠️ Skipping broken video → "${q[nextIndex]?.title || `Video ${nextIndex + 1}`}"...`);
  await update(refs.videoStream, {
    currentIndex: nextIndex,
    state: 'playing',
    updatedBy: 'Video Watchdog',
    updatedAt: Date.now()
  }).catch(() => {});
  isHandlingVideoEnd = false;
}

if (role === 'nana' && videoEl) {
  setInterval(() => {
    const curItem = getCurrentQueueItem();
    const shouldBePlaying = !!(
      document.visibilityState === 'visible' &&
      !videoEl.paused &&
      !NanaCore.isVideoBlockedByLowPower?.() &&
      curItem &&
      (state.streamData.state === 'playing' || localPlayRequestedItemId === curItem.item.id) &&
      $('video-screen')?.classList.contains('active') &&
      (!state.currentState || state.currentState === 'idle') &&
      !isHandlingVideoEnd &&
      !videoRetryTimer
    );
    if (!shouldBePlaying) {
      resetVideoWatchdog(-1);
      return;
    }

    const curT = Number(videoEl.currentTime) || 0;
    const now = Date.now();
    // If episode restarted or seeked backward, re-baseline instead of treating it as stalled
    if (lastObservedVideoTime < 0 || curT < lastObservedVideoTime - 0.5) {
      resetVideoWatchdog(curT);
      return;
    }

    if (curT > lastObservedVideoTime + 0.4) {
      lastObservedVideoTime = curT;
      lastVideoProgressMs = now;
      if (!lastWorkingProgressStartMs) lastWorkingProgressStartMs = now;
      else if (now - lastWorkingProgressStartMs >= 3000) {
        failedVideoIdsInRun.clear();
        videoRetryCountInRun.clear();
      }
    } else {
      const activelyBuffering = videoEl.readyState < 3 && videoEl.networkState === 2;
      const stallLimitMs = activelyBuffering ? 30000 : 18000;
      if (now - lastVideoProgressMs >= stallLimitMs) {
        const stallWhy = activelyBuffering
          ? `buffering timed out (${Math.round(stallLimitMs / 1000)}s, readyState=${videoEl.readyState})`
          : `playback stalled (readyState=${videoEl.readyState}, networkState=${videoEl.networkState})`;
        attemptVideoAutoRetryOrSkip(curItem, stallWhy);
      }
    }
  }, 3000);
}

function attemptVideoAutoRetryOrSkip(curItem, reason = 'Could not load video file') {
  if (role !== 'nana' || isHandlingVideoEnd) return false;
  if (videoRetryTimer) return true;
  const isActiveAttempt = curItem && (state.streamData.state === 'playing' || localPlayRequestedItemId === curItem.item.id);
  if (!isActiveAttempt) return false;
  if (state.currentState && state.currentState !== 'idle') return false;

  const retriesSoFar = videoRetryCountInRun.get(curItem.item.id) || 0;
  if (retriesSoFar < MAX_AUTO_VIDEO_RETRIES) {
    const nextAttempt = retriesSoFar + 1;
    videoRetryCountInRun.set(curItem.item.id, nextAttempt);
    syncVideoUI(`⏳ Could not load video — retrying (${nextAttempt}/${MAX_AUTO_VIDEO_RETRIES})...`);
    clearTimeout(videoRetryTimer);
    videoRetryTimer = setTimeout(() => {
      videoRetryTimer = null;
      const stillSame = getCurrentQueueItem();
      const stillActive = stillSame && (state.streamData.state === 'playing' || localPlayRequestedItemId === stillSame.item.id);
      if (!stillActive || stillSame.item.id !== curItem.item.id) return;
      resetVideoWatchdog(-1);
      try {
        videoEl.load();
      } catch (_) {}
      startOrResumeVideo();
    }, 2500);
    return true;
  }

  handleBrokenOrStalledVideo(reason);
  return false;
}

if (videoEl) {
  videoEl.addEventListener('loadstart', () => {
    resetVideoWatchdog(-1);
  });
  videoEl.addEventListener('seeking', () => {
    resetVideoWatchdog(Number(videoEl.currentTime) || 0);
  });
  videoEl.addEventListener('timeupdate', () => {
    const curT = Number(videoEl.currentTime) || 0;
    if (lastObservedVideoTime < 0 || curT < lastObservedVideoTime - 0.5) {
      resetVideoWatchdog(curT);
    } else if (curT > lastObservedVideoTime + 0.4) {
      if (videoStartupPendingSinceMs) {
        videoStartupPendingSinceMs = 0;
        syncVideoUI();
      }
      lastObservedVideoTime = curT;
      lastVideoProgressMs = Date.now();
      if (!lastWorkingProgressStartMs) lastWorkingProgressStartMs = lastVideoProgressMs;
    }
    saveCurrentVideoTime(false);
  });
  videoEl.addEventListener('playing', () => {
    videoStartupPendingSinceMs = 0;
    clearTimeout(videoRetryTimer);
    videoRetryTimer = null;
    isHandlingVideoEnd = false;
    lastVideoProgressMs = Date.now();
    syncVideoUI();
    hooks.broadcastScreen?.();
  });
  videoEl.addEventListener('pause', () => {
    videoStartupPendingSinceMs = 0;
    if (!isHandlingVideoEnd && !videoEl.ended) saveCurrentVideoTime(true);
    syncVideoUI();
    startNormalDimCountdownOnPause();
    hooks.broadcastScreen?.();
  });
  videoEl.addEventListener('play', () => {
    isHandlingVideoEnd = false;
    lastVideoProgressMs = Date.now();
    requestVideoWakeLock();
    keepScreenAwakeIfPlayingVideo();
    syncVideoUI();
    hooks.broadcastScreen?.();
  });
  videoEl.addEventListener('ended', () => { if (role === 'nana') handleVideoEndedOnNana(); });
  videoEl.addEventListener('error', () => {
    const errReason = describeMediaError(videoEl.error);
    const curItem = getCurrentQueueItem();
    if (role === 'nana' && state.streamData.state === 'playing' && curItem) {
      attemptVideoAutoRetryOrSkip(curItem, errReason);
      return;
    }
    syncVideoUI('⚠️ Could not load video file — tap screen to try again');
  });

  if (role === 'nana' && NanaCore.bindFeatherTap) {
    const stageEl = $('video-stage-touch');
    if (stageEl) {
      stageEl.onclick = null;
      stageEl.removeAttribute('onclick');
      NanaCore.bindFeatherTap(stageEl, (ev) => window.handleVideoStageTap(ev), { instant: true });
    }
    document.querySelectorAll('.video-bottom-bar button[onclick]').forEach(btn => {
      const orig = btn.onclick;
      if (typeof orig !== 'function') return;
      btn.onclick = null;
      btn.removeAttribute('onclick');
      NanaCore.bindFeatherTap(btn, (ev) => orig.call(btn, ev), { instant: true });
    });
  }
}

// --- 4. FAMILY ADMIN DRAWER (RYAN ONLY) & FAMILY QUEUE SELECTION ---
window.toggleAdminVideoDrawer = (forceOpen = null) => {
  if (!canEditQueue) return;
  const drawer = $('fam-admin-video-editor'), btn = $('btn-toggle-admin-drawer');
  if (!drawer) return;
  const nextOpen = forceOpen !== null ? forceOpen : (drawer.style.display === 'none');
  drawer.style.display = nextOpen ? 'block' : 'none';
  if (btn) btn.innerText = nextOpen ? '🔼 Hide Add / Edit & Sort Controls' : '➕ Add / Edit Video Links & Sort Queue ▾';
};

window.sortVideoQueue = async (mode) => {
  if (!canEditQueue) return;
  const q = [...(state.streamData.queue || [])];
  if (q.length < 2) return;
  if (editingQueueIndex !== null) window.cancelEditQueueItem();

  // Preserve Nana's active episode by ID so sorting never changes what she is watching!
  const activeId = q[state.streamData.currentIndex || 0]?.id;
  const selectedId = selectedFamilyQueueIdx !== null ? q[selectedFamilyQueueIdx]?.id : null;

  q.sort((a, b) => {
    if (mode === 'alpha_asc') return (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' });
    if (mode === 'alpha_desc') return (b.title || '').localeCompare(a.title || '', undefined, { numeric: true, sensitivity: 'base' });
    const vA = getViewCountForItem(a), vB = getViewCountForItem(b);
    if (mode === 'views_asc') return vA !== vB ? vA - vB : (a.title || '').localeCompare(b.title || '');
    if (mode === 'views_desc') return vB !== vA ? vB - vA : (a.title || '').localeCompare(b.title || '');
    return 0;
  });

  const newActiveIndex = activeId ? Math.max(0, q.findIndex(item => item.id === activeId)) : 0;
  if (selectedId) {
    const newSel = q.findIndex(item => item.id === selectedId);
    selectedFamilyQueueIdx = newSel >= 0 ? newSel : newActiveIndex;
  }
  await update(refs.videoStream, { queue: q, currentIndex: newActiveIndex, updatedBy: senderName, updatedAt: Date.now() });
};

function setEditFormUI(isEditing, idx = null) {
  if (!canEditQueue) return;
  editingQueueIndex = isEditing ? idx : null;
  if (isEditing) window.toggleAdminVideoDrawer(true);
  if ($('fam-vid-add-row')) $('fam-vid-add-row').style.display = isEditing ? 'none' : 'flex';
  if ($('fam-vid-edit-row')) $('fam-vid-edit-row').style.display = isEditing ? 'flex' : 'none';
  if ($('fam-vid-form-heading')) $('fam-vid-form-heading').innerText = isEditing ? `✏️ Editing Video #${idx + 1}` : "🎬 Video Queue on Nana's Tablet";
  ['fam-vid-title', 'fam-vid-url', 'fam-vid-sub'].forEach(id => $(id)?.classList.toggle('editing-active', isEditing));
  lastQueueRenderSig = '';
  renderFamilyQueueUI();
}

window.editQueueIndex = (idx, ev) => {
  if (ev) ev.stopPropagation();
  if (!canEditQueue) return;
  selectedFamilyQueueIdx = idx;
  const item = state.streamData.queue?.[idx];
  if (!item) return;
  if ($('fam-vid-title')) $('fam-vid-title').value = item.title || '';
  if ($('fam-vid-url')) $('fam-vid-url').value = item.url || '';
  if ($('fam-vid-sub')) $('fam-vid-sub').value = item.subtitleUrl || '';
  setEditFormUI(true, idx);
  $('fam-vid-url')?.focus();
};

window.cancelEditQueueItem = () => {
  if (!canEditQueue) return;
  ['fam-vid-title', 'fam-vid-url', 'fam-vid-sub'].forEach(id => { if ($(id)) $(id).value = ''; });
  setEditFormUI(false, null);
};

window.saveEditedQueueItem = async () => {
  if (!canEditQueue) return;
  const idx = editingQueueIndex;
  const q = [...(state.streamData.queue || [])];
  if (idx === null || !q[idx]) return window.cancelEditQueueItem();

  const newUrl = ($('fam-vid-url')?.value || '').trim();
  const newSub = ($('fam-vid-sub')?.value || '').trim();
  const newTitle = ($('fam-vid-title')?.value || '').trim() || `Video ${idx + 1}`;
  if (!newUrl) return alert("Please enter a valid video URL (.mkv or .mp4)");

  const prevItem = q[idx];
  const urlChanged = prevItem.url !== newUrl;
  q[idx] = { ...prevItem, title: newTitle, url: newUrl, subtitleUrl: newSub };

  const payload = { queue: q, updatedBy: NanaCore.senderName, updatedAt: Date.now() };
  if (urlChanged && prevItem.id) {
    payload[`savedTimes/${prevItem.id}`] = 0;
    localStorage.removeItem(`nana_vid_pos_${prevItem.url}`);
    localStorage.removeItem(`nana_vid_pos_${newUrl}`);
  }

  window.cancelEditQueueItem();
  await update(refs.videoStream, payload);
};

// Selecting a row in the Family/Admin list ONLY highlights it in your controls without changing Nana's active episode!
window.highlightFamilyQueueItem = (idx) => {
  selectedFamilyQueueIdx = idx;
  lastQueueRenderSig = '';
  renderFamilyQueueUI();
};

let lastQueueRenderSig = '';
function renderFamilyQueueUI() {
  const box = $('fam-queue-container');
  if (!box) return;
  const q = state.streamData.queue || [];
  if (selectedFamilyQueueIdx === null || selectedFamilyQueueIdx >= q.length) {
    selectedFamilyQueueIdx = state.streamData.currentIndex || 0;
  }

  const sig = JSON.stringify([
    q.map(item => {
      const sv = getSavedTimeForItem(item);
      return [item.id, item.title, item.subtitleUrl ? 1 : 0, getViewCountForItem(item), sv > 0 ? Math.floor(sv / 15) + 1 : 0];
    }),
    state.streamData.currentIndex, selectedFamilyQueueIdx, state.presenceSnap?.currentScreen === 'video_playing', editingQueueIndex, canEditQueue
  ]);
  if (sig === lastQueueRenderSig) return;
  lastQueueRenderSig = sig;
  box.innerHTML = '';
  if (!q.length) {
    box.innerHTML = `<div style="color:#94a3b8;font-size:0.85rem;padding:6px;">No videos in queue yet.</div>`;
    return;
  }

  const isTrulyPlayingOnTablet = state.presenceSnap?.currentScreen === 'video_playing';
  q.forEach((item, idx) => {
    const isNanaActive = idx === state.streamData.currentIndex;
    const isSelectedInControls = idx === selectedFamilyQueueIdx;
    const isEditingThis = canEditQueue && idx === editingQueueIndex;
    const isPlayingNow = isNanaActive && isTrulyPlayingOnTablet;
    const savedSec = getSavedTimeForItem(item, idx);
    const views = getViewCountForItem(item);
    const timeTag = savedSec > 0 ? ` (${Math.floor(savedSec / 60)}:${String(savedSec % 60).padStart(2, '0')})` : '';

    const row = document.createElement('div');
    row.className = `fam-queue-item${isNanaActive ? ' active-q' : ''}${isEditingThis ? ' editing-q' : ''}`;
    if (isSelectedInControls && !isNanaActive) {
      row.style.borderColor = '#38bdf8';
      row.style.background = 'rgba(2, 132, 199, 0.22)';
    }

    const adminBtns = canEditQueue && isSelectedInControls ? `
      <button class="fam-q-mini-btn" title="Edit Video & Subtitle Links" style="background:#b45309;border-color:#fde047;" onclick="editQueueIndex(${idx}, event)">✏️</button>
      <button class="fam-q-mini-btn" title="Move Up" ${idx === 0 ? 'disabled' : ''} onclick="moveQueueItem(${idx}, -1, event)">⬆️</button>
      <button class="fam-q-mini-btn" title="Move Down" ${idx === q.length - 1 ? 'disabled' : ''} onclick="moveQueueItem(${idx}, 1, event)">⬇️</button>
      <button class="fam-q-mini-btn" title="Delete" style="background:#7f1d1d;border-color:#f87171;" onclick="removeQueueIndex(${idx}, event)">🗑️</button>
    ` : '';

    const activateBtns = isNanaActive ? `
      <button class="fam-q-mini-btn" title="Play Active Video on Nana's Tablet" style="background:#059669;border-color:#4ade80;padding:4px 9px;" onclick="selectQueueIndex(${idx}, true, event)">▶️ Play</button>
    ` : `
      <button class="fam-q-mini-btn" title="Make This Nana's Active Episode (Paused)" style="background:#0284c7;border-color:#7dd3fc;padding:4px 8px;" onclick="selectQueueIndex(${idx}, false, event)">🎯 Make Active</button>
      <button class="fam-q-mini-btn" title="Make Active & Play Now on Nana's Tablet" style="background:#059669;border-color:#4ade80;padding:4px 8px;" onclick="selectQueueIndex(${idx}, true, event)">▶️</button>
    `;

    let statusBadge = `<strong>${idx + 1}.</strong> `;
    if (isNanaActive) {
      statusBadge = `<span class="fam-q-badge">${isPlayingNow ? '▶ PLAYING ON TABLET' : '✓ ACTIVE ON TABLET'}</span>`;
    } else if (isSelectedInControls) {
      statusBadge = `<span class="fam-q-badge" style="background:#38bdf8;color:#000;">SELECTED</span><strong>${idx + 1}.</strong> `;
    }

    row.innerHTML = `
      <div class="fam-q-title" onclick="highlightFamilyQueueItem(${idx})" title="Tap to select in controls (does not change Nana's active episode)">
        ${statusBadge}
        ${esc(item.title || 'Video')}${item.subtitleUrl ? ' 💬' : ''}${timeTag}
        <span class="fam-view-pill" title="Number of times Nana has finished this video">👁️ ${views}</span>
      </div>
      <div style="display:flex;gap:4px;flex-shrink:0;">${adminBtns}${activateBtns}</div>
    `;
    box.appendChild(row);
  });
}

window.addVideoToQueue = async (playImmediately = false) => {
  if (!canEditQueue) return;
  const url = ($('fam-vid-url')?.value || '').trim();
  const subUrl = ($('fam-vid-sub')?.value || '').trim();
  const rawTitle = ($('fam-vid-title')?.value || '').trim();
  if (!url) return alert("Please enter a valid video URL (.mkv or .mp4)");

  const q = [...(state.streamData.queue || [])];
  const title = rawTitle || `Video ${q.length + 1}`;
  const id = `vid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  q.push({ id, title, url, subtitleUrl: subUrl, views: 0 });

  // Only change Nana's currentIndex if "Add & Play Now" was explicitly clicked
  const newIndex = playImmediately ? (q.length - 1) : (state.streamData.currentIndex || 0);
  selectedFamilyQueueIdx = q.length - 1;

  await update(refs.videoStream, {
    queue: q,
    currentIndex: newIndex,
    state: playImmediately ? 'playing' : (state.streamData.state || 'paused'),
    updatedBy: NanaCore.senderName,
    updatedAt: Date.now()
  });

  ['fam-vid-title', 'fam-vid-url', 'fam-vid-sub'].forEach(fid => { if ($(fid)) $(fid).value = ''; });
};

// Explicitly makes `idx` Nana's active episode on the tablet
window.selectQueueIndex = async (idx, startPlaying = true, ev = null) => {
  if (ev) ev.stopPropagation();
  const q = state.streamData.queue || [];
  if (!q[idx]) return;
  selectedFamilyQueueIdx = idx;

  const isSwitchingEpisode = idx !== (state.streamData.currentIndex || 0);
  const isTabletPlaying = state.presenceSnap?.currentScreen === 'video_playing';
  if (isSwitchingEpisode && isTabletPlaying) {
    if (!confirm(`Nana is currently watching "${q[state.streamData.currentIndex || 0]?.title}". Switch her active episode to "${q[idx].title}"?`)) {
      return;
    }
  }

  await update(refs.videoStream, {
    currentIndex: idx,
    state: startPlaying ? 'playing' : 'paused',
    updatedBy: NanaCore.senderName,
    updatedAt: Date.now()
  });
};
window.playQueueIndex = (idx) => window.selectQueueIndex(idx, true);

window.moveQueueItem = async (idx, direction, ev = null) => {
  if (ev) ev.stopPropagation();
  if (!canEditQueue) return;
  const q = [...(state.streamData.queue || [])];
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= q.length) return;
  if (editingQueueIndex !== null) window.cancelEditQueueItem();

  // Keep Nana's active episode locked to the same video ID even when reordering around it
  const activeId = q[state.streamData.currentIndex || 0]?.id;
  [q[idx], q[targetIdx]] = [q[targetIdx], q[idx]];
  const newActiveIndex = activeId ? Math.max(0, q.findIndex(item => item.id === activeId)) : 0;
  selectedFamilyQueueIdx = targetIdx;

  await update(refs.videoStream, { queue: q, currentIndex: newActiveIndex, updatedBy: NanaCore.senderName, updatedAt: Date.now() });
};

window.removeQueueIndex = async (idx, ev = null) => {
  if (ev) ev.stopPropagation();
  if (!canEditQueue) return;
  const q = [...(state.streamData.queue || [])];
  if (!q[idx]) return;
  if (!confirm(`Remove "${q[idx].title}" from the video queue?`)) return;
  if (editingQueueIndex === idx) window.cancelEditQueueItem();

  const activeId = q[state.streamData.currentIndex || 0]?.id;
  const removed = q.splice(idx, 1)[0];

  let nextIdx = activeId ? q.findIndex(item => item.id === activeId) : 0;
  if (nextIdx < 0) nextIdx = Math.min(idx, Math.max(0, q.length - 1));
  selectedFamilyQueueIdx = Math.min(idx, Math.max(0, q.length - 1));

  const payload = {
    queue: q.length ? q : null,
    currentIndex: nextIdx,
    state: q.length ? state.streamData.state : 'paused',
    updatedBy: NanaCore.senderName,
    updatedAt: Date.now()
  };
  if (removed?.id) { payload[`savedTimes/${removed.id}`] = null; payload[`viewCounts/${removed.id}`] = null; }
  await update(refs.videoStream, payload);
};

window.remoteCommandVideo = async (cmd) => {
  const q = state.streamData.queue || [];
  if (!q.length) {
    if (canEditQueue) {
      const typedUrl = ($('fam-vid-url')?.value || '').trim();
      if (typedUrl) return window.addVideoToQueue(cmd === 'play');
    }
    return alert("No videos in the queue yet.");
  }
  let nextIndex = state.streamData.currentIndex || 0;
  let nextState = state.streamData.state || 'paused';
  if (cmd === 'play') {
    nextState = 'playing';
  } else if (cmd === 'pause') {
    nextState = 'paused';
  } else if (cmd === 'next' || cmd === 'prev') {
    const candidateIdx = cmd === 'next' ? (nextIndex + 1) % q.length : (nextIndex - 1 + q.length) % q.length;
    if (!confirm(`Switch Nana's active episode to "${q[candidateIdx]?.title || 'Episode ' + (candidateIdx + 1)}"?`)) return;
    nextIndex = candidateIdx;
    selectedFamilyQueueIdx = candidateIdx;
  }

  await update(refs.videoStream, { currentIndex: nextIndex, state: nextState, updatedBy: NanaCore.senderName, updatedAt: Date.now() });
};

function updateFamilyVideoStatus() {
  if (role !== 'family') return;
  renderFamilyQueueUI();
  const st = $('fam-vid-status');
  if (!st) return;
  const curItem = getCurrentQueueItem();
  const lpMode = settings.lowPowerModeSetting || 'auto';
  const lpActive = lpMode === 'on' || (lpMode === 'auto' && (state.presenceSnap?.isCharging === false || !!state.presenceSnap?.lowPowerMode));
  const videoBlocked = lpActive && settings.lowPowerBlockVideo !== false;
  if (videoBlocked) {
    const why = state.presenceSnap?.isCharging === false ? 'Tablet Unplugged (Low Power)' : 'Low Power Mode ON';
    st.innerText = curItem
      ? `🔋 ${why} — Video disabled (#${curItem.index + 1}: ${curItem.item.title})`
      : `🔋 ${why} — Video disabled`;
    st.style.color = '#f59e0b';
    return;
  }
  if (!curItem) {
    st.innerText = 'Queue Empty';
    st.style.color = '#94a3b8';
  } else {
    const isTrulyPlaying = state.presenceSnap?.currentScreen === 'video_playing';
    const sec = getSavedTimeForItem(curItem.item, curItem.index);
    const mins = Math.floor(sec / 60), secs = String(sec % 60).padStart(2, '0');
    st.innerText = isTrulyPlaying
      ? `▶️ Playing #${curItem.index + 1}: ${curItem.item.title} (${mins}:${secs})`
      : `⏸️ Active #${curItem.index + 1}: ${curItem.item.title} (${mins}:${secs})`;
    st.style.color = isTrulyPlaying ? '#4ade80' : '#fbbf24';
  }
}
hooks.updateFamilyVideoStatus = updateFamilyVideoStatus;

if (role === 'nana') {
  hooks.onPowerModeChanged.push((isLP, _lvl, videoBlocked) => {
    if (isLP) releaseVideoWakeLock();
    if (videoBlocked) {
      if (videoEl && !videoEl.paused) {
        pauseVideoAndSavePosition('low_power_unplugged');
      } else if (state.streamData.state === 'playing') {
        update(refs.videoStream, {
          state: 'paused',
          pauseReason: 'low_power_unplugged',
          updatedAt: Date.now()
        }).catch(() => {});
      }
    }
    syncVideoUI();
  });
}

onValue(refs.videoStream, snap => {
  const prevItem = getCurrentQueueItem();
  const prevStreamState = state.streamData?.state;
  state.streamData = normalizeStreamData(snap.val());
  const curItem = getCurrentQueueItem();

  if (role === 'family') {
    renderFamilyQueueUI();
    hooks.refreshFamilyPresence?.();
    updateFamilyVideoStatus();
  } else if (role === 'nana') {
    const urlChanged = prevItem?.item?.url !== curItem?.item?.url;
    const subChanged = prevItem?.item?.subtitleUrl !== curItem?.item?.subtitleUrl;
    const idChanged  = prevItem?.item?.id !== curItem?.item?.id;

    // Keep localStorage synced when Firebase resets a saved time to 0
    if (curItem?.item?.url && state.streamData.savedTimes?.[curItem.item.id] === 0) {
      localStorage.setItem(`nana_vid_pos_${curItem.item.url}`, '0');
    }

    if (curItem && (urlChanged || idChanged) && videoEl) {
      // Pause cleanly before swapping source so old currentTime is never saved onto the new episode
      if (!videoEl.paused) {
        isHandlingVideoEnd = true;
        videoEl.pause();
      }
      videoEl.removeAttribute('crossorigin');
      loadQueueItemIntoVideoElement(curItem.item, true);
    } else if (curItem && subChanged && videoEl) {
      attachSubtitleTrack(curItem.item.subtitleUrl || '', true);
    }

    const callBusy = !!state.currentState && state.currentState !== 'idle';
    if (state.streamData.state === 'playing' && curItem && callBusy) {
      update(refs.videoStream, { state: 'paused', pauseReason: 'call_in_progress', updatedAt: Date.now() }).catch(() => {});
    } else if (state.streamData.state === 'playing' && curItem && NanaCore.isVideoBlockedByLowPower?.()) {
      releaseVideoWakeLock();
      if (videoEl && !videoEl.paused) videoEl.pause();
      update(refs.videoStream, { state: 'paused', pauseReason: 'low_power_unplugged', updatedAt: Date.now() }).catch(() => {});
    } else if (state.streamData.state === 'playing' && curItem) {
      if (!$('video-screen')?.classList.contains('active')) window.openVideoScreen();
      if (videoEl?.paused || urlChanged || idChanged) startOrResumeVideo();
    } else if (state.streamData.state === 'paused') {
      if (videoEl && !videoEl.paused) videoEl.pause();
      else if (prevStreamState === 'playing') startNormalDimCountdownOnPause();
    }
    syncVideoUI();
  }
});