import {
  $, NanaCore, esc, ref, set, update, push, onValue, remove, runTransaction, query, limitToFirst
} from "./nana-core.js?v=2.9.54";
import { updateClock, isCurrentlyInNightWindow, isHiddenFromNana } from "./nana-settings.js?v=2.9.54";
import { startCallSoundMeter } from "./nana-callsound.js?v=2.9.54";
import { createSpiderSolitaire } from "./games/spider-solitaire.js?v=2.9.54";

const {
  CONFIG, SERVICE_TOKEN, TEST_MODE, PORTAL_NODE_ID,
  role, autoAnswerFromTelegram, isRealAndroidTablet,
  activeFamilyMember, isAdminFamilyMember, FAMILY_NAMES,
  basePath, db, refs, settings, state, hooks, audioCtx,
  showScreen, speakMsg
} = NanaCore;

// Unique per-tab ID so only the exact tab that pressed Call/Answer joins the video room
const CLIENT_TAB_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

let callObject = null;
let remoteVoiceFilterNodes = null;
let lastAppliedCallNoiseCancel = null;
let isJoiningOrInRoom = false;

function teardownRemoteVoiceFilter() {
  if (!remoteVoiceFilterNodes) return;
  const n = remoteVoiceFilterNodes;
  remoteVoiceFilterNodes = null;
  [n.source, n.hp, n.presence, n.lp, n.comp, n.gain].forEach(node => {
    try { node?.disconnect(); } catch (_) {}
  });
}

function isVoiceFilterPlaying() {
  return !!remoteVoiceFilterNodes && NanaCore.audioCtx?.state === 'running';
}

// One-time tip pointing family at the in-call sound switches; repeats on later calls until they tap a button on it
const SOUND_TIP_SEEN_KEY = 'nana_call_sound_tip_seen';
let soundTipTimer = null;
function scheduleInCallSoundTip(co) {
  if (role !== 'family' || soundTipTimer) return;
  try { if (localStorage.getItem(SOUND_TIP_SEEN_KEY)) return; } catch (_) {}
  soundTipTimer = setTimeout(() => {
    if (callObject === co) $('in-call-sound-tip')?.classList.add('visible');
  }, 6000);
}
function resetInCallSoundTip() {
  clearTimeout(soundTipTimer);
  soundTipTimer = null;
  $('in-call-sound-tip')?.classList.remove('visible');
  $('in-call-menu-wrap')?.classList.remove('menu-open');
}

function getCallRemoteAudioVol() {
  return role === 'nana' ? Math.min(1.0, Math.max(0.2, (Number(settings.callVolume) || 85) / 100)) : 1.0;
}

function syncRemoteVoiceFilter(aTrack, ra) {
  const ctx = NanaCore.audioCtx;
  const wantFilter = (
    role === 'family' &&
    settings.callVoiceFilter !== false &&
    aTrack &&
    aTrack.readyState === 'live' &&
    ctx &&
    typeof ctx.createBiquadFilter === 'function'
  );
  if (!wantFilter) {
    teardownRemoteVoiceFilter();
    if (ra) {
      ra.muted = false;
      ra.volume = getCallRemoteAudioVol();
      if (ra.paused && ra.srcObject) ra.play().catch(() => {});
    }
    return false;
  }
  const activateFilteredOutput = (nodes) => {
    if (!nodes || remoteVoiceFilterNodes !== nodes) return;
    if (!nodes.connectedToDest) {
      try {
        nodes.gain.connect(ctx.destination);
        nodes.connectedToDest = true;
      } catch (_) {}
    }
    if (ra) ra.muted = true;
  };
  if (remoteVoiceFilterNodes?.track === aTrack) {
    if (ctx.state === 'running') {
      activateFilteredOutput(remoteVoiceFilterNodes);
    } else {
      if (ra) {
        ra.muted = false;
        ra.volume = getCallRemoteAudioVol();
      }
      ctx.resume().then(() => {
        if (remoteVoiceFilterNodes?.track === aTrack && ctx.state === 'running') {
          activateFilteredOutput(remoteVoiceFilterNodes);
        }
      }).catch(() => {});
    }
    return true;
  }
  teardownRemoteVoiceFilter();
  try {
    const source = ctx.createMediaStreamSource(new MediaStream([aTrack]));
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 200;
    hp.Q.value = 0.7;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2200;
    presence.Q.value = 1.0;
    presence.gain.value = 4.5;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4200;
    lp.Q.value = 0.7;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -24;
    comp.knee.value = 18;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.15;

    const gain = ctx.createGain();
    gain.gain.value = 1.25;

    source.connect(hp);
    hp.connect(presence);
    presence.connect(lp);
    lp.connect(comp);
    comp.connect(gain);

    const nodes = { track: aTrack, source, hp, presence, lp, comp, gain, connectedToDest: false };
    remoteVoiceFilterNodes = nodes;
    if (ctx.state === 'running') {
      activateFilteredOutput(nodes);
    } else {
      if (ra) {
        ra.muted = false;
        ra.volume = getCallRemoteAudioVol();
      }
      ctx.resume().then(() => {
        if (remoteVoiceFilterNodes === nodes && ctx.state === 'running') {
          activateFilteredOutput(nodes);
        }
      }).catch(() => {});
    }
    return true;
  } catch (err) {
    console.warn('Remote voice filter unavailable:', err);
    teardownRemoteVoiceFilter();
    if (ra) {
      ra.muted = false;
      ra.volume = getCallRemoteAudioVol();
    }
    return false;
  }
}

function applyDailyNoiseCancellationSetting(co) {
  if (!co || typeof co.updateInputSettings !== 'function') return;
  const wantNc = settings.callNoiseCancellation !== false;
  if (lastAppliedCallNoiseCancel === wantNc) return;
  lastAppliedCallNoiseCancel = wantNc;
  const procType = wantNc ? 'noise-cancellation' : 'none';
  co.updateInputSettings({ audio: { processor: { type: procType } } })
    .then(() => {
      if (callObject !== co) return;
      logCall(wantNc ? 'noise-cancel-on' : 'noise-cancel-off');
      if (role === 'nana') {
        NanaCore.logDiagEvent?.('call', wantNc ? 'noise_cancel_on' : 'noise_cancel_off', wantNc ? 'Daily Krisp enabled' : 'Daily Krisp disabled');
      }
    })
    .catch((err) => {
      if (callObject !== co) return;
      lastAppliedCallNoiseCancel = false;
      logCall('noise-cancel-fallback', err?.message || err?.errorMsg || '');
      if (role === 'nana') {
        NanaCore.logDiagEvent?.('call', 'noise_cancel_fallback', String(err?.message || err?.errorMsg || 'unavailable').slice(0, 80));
      }
      try { co.setLocalAudio(true); } catch (_) {}
    });
}
let didManuallyInitiateOrAnswerOnThisTab = false;
let currentFacingMode = 'user';
let pendingCallContact = null;
let confirmTimer = null;
let ringInterval = null;
let telegramBurstInterval = null;
let lastTelegramMsgId = null;
let currentDialedMember = null;
let outboundTimeout = null;
let incomingRingTimeout = null;
let autoAnswerTimeout = null;
let activeMp3Ringtone = null;
let ringPreviewStopTimer = null;
let activeIncomingRingSig = null;
let ringingScreenShownAtMs = 0;
let activeCamWatchdog = null;
let activeCallConnectedAtMs = null;
let activeCallPartnerId = null;
let hadRemoteMediaInCurrentCall = false;
let endCallConfirmedByUser = false;
let endCallModalTimer = null;
let jitterHoldTimer = null;

const radioPlayer = $('nana-radio-stream');

// --- 1. DISPLAY ADAPTERS & AUDIO UNLOCK ---
// Neutralize legacy #ring-audio immediately so any cached alarm source can never loop
try {
  const legacyRingEl = $('ring-audio');
  if (legacyRingEl) {
    legacyRingEl.pause();
    legacyRingEl.loop = false;
    legacyRingEl.muted = true;
    legacyRingEl.removeAttribute('src');
    legacyRingEl.load();
  }
} catch (_) {}

// Silence background radio, video, ringtone, or TTS on Nana's tablet when starting/answering a call
function silenceAllBackgroundMediaOnTablet() {
  try {
    const rp = $('nana-radio-stream');
    if (rp && !rp.paused) {
      rp.pause();
      rp.muted = true;
      rp.removeAttribute('src');
      rp.load();
    }
    const vp = $('nana-video-el');
    if (vp && !vp.paused) {
      vp.pause();
      vp.muted = true;
    }
    const legacyRing = $('ring-audio');
    if (legacyRing) {
      legacyRing.pause();
      legacyRing.loop = false;
      legacyRing.removeAttribute('src');
    }
    window.stopChatVoiceAudio?.();
    window.speechSynthesis?.cancel();
    stopRingingUI();
  } catch (_) {}
}

function setCallStatusPill(txt) {
  const pill = $('call-status-pill');
  if (pill && txt) pill.innerText = txt;
}

// Synchronous Audio Pre-Unlock (Run during physical Answer/Call tap AFTER any confirm() dialog)
function unlockCallAudioImmediate() {
  try {
    if (audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
    const ra = $('remote-audio');
    const rv = $('remote-video');
    if (ra) {
      ra.loop = false; // Never loop fallback audio (prevents buffer-underrun clicking/popping)
      ra.muted = false;
      ra.volume = role === 'nana' ? Math.min(1.0, Math.max(0.2, (Number(settings.callVolume) || 85) / 100)) : 1.0;
      if (!ra.srcObject && !isRealAndroidTablet) {
        ra.src = CONFIG.silentWav;
        const p = ra.play();
        if (p !== undefined) {
          p.then(() => {
            if (!ra.srcObject) {
              ra.pause();
              ra.removeAttribute('src');
            }
          }).catch(() => {});
        }
      }
    }
    if (rv) {
      rv.muted = true;
      rv.volume = 0;
      if (rv.srcObject) rv.play().catch(() => {});
    }
  } catch (_) {}
}

(function initVideoCallStageAdapters() {
  let inCallTouchWakeTimer = null;

  // Hide legacy in-call buttons if cached HTML still has them
  ['btn-family-voice-boost', 'btn-nana-cam-cycle', 'btn-nana-mic-cycle'].forEach(id => {
    const el = $(id);
    if (el) el.style.display = 'none';
  });

  window.wakeInCallControls = (ev) => {
    window.resetIdleTimer?.();
    const cs = $('call-screen');
    if (!cs) return;

    cs.classList.add('touch-awake');

    if (!ev || !ev.target?.closest?.('#in-call-menu-wrap')) {
      $('in-call-menu-wrap')?.classList.remove('menu-open');
    }

    clearTimeout(inCallTouchWakeTimer);
    inCallTouchWakeTimer = setTimeout(() => {
      cs.classList.remove('touch-awake');
    }, 5000);
  };

  window.toggleInCallMenu = (ev) => {
    if (ev) ev.stopPropagation();
    const wrap = $('in-call-menu-wrap');
    if (!wrap) return;
    const isOpen = wrap.classList.toggle('menu-open');
    if (isOpen) {
      $('call-screen')?.classList.add('touch-awake');
      clearTimeout(inCallTouchWakeTimer);
      inCallTouchWakeTimer = setTimeout(() => {
        $('call-screen')?.classList.remove('touch-awake');
      }, 5000);
    }
  };

  // Family call-sound switches. Shared settings: noise cancel runs on both the tablet's and this phone's microphone, the voice filter only on this phone.
  window.setInCallSound = (key, on) => {
    logCall('sound-switch', `${key}=${on ? 'on' : 'off'}`);
    window.updateSetting(key, !!on).catch(() => {});
  };

  window.closeInCallSoundTip = (showControls = false) => {
    $('in-call-sound-tip')?.classList.remove('visible');
    try { localStorage.setItem(SOUND_TIP_SEEN_KEY, '1'); } catch (_) {}
    if (showControls && !$('in-call-menu-wrap')?.classList.contains('menu-open')) window.toggleInCallMenu();
  };

  const rv = $('remote-video');
  if (rv) {
    const apply = () => {
      if (!rv.videoWidth || !rv.videoHeight) return;
      const vAsp = rv.videoWidth / rv.videoHeight;
      const sAsp = (rv.clientWidth || window.innerWidth) / (rv.clientHeight || window.innerHeight);
      rv.style.objectFit = (Math.abs(vAsp / sAsp - 1) < 0.2) ? 'cover' : 'contain';
    };
    ['loadedmetadata', 'resize'].forEach(ev => rv.addEventListener(ev, apply));
    window.addEventListener('resize', apply);
  }

  const cs = $('call-screen');
  if (cs) {
    ['pointerdown', 'touchstart'].forEach(evtName => {
      cs.addEventListener(evtName, (ev) => {
        window.wakeInCallControls(ev);
        const ra = $('remote-audio');
        if (ra?.srcObject) {
          // Leave the raw audio muted while the voice filter is playing it, or both copies are heard at once
          if (!isVoiceFilterPlaying()) ra.muted = false;
          ra.play().catch(() => {});
        }
        if (rv?.srcObject && rv.paused) {
          rv.muted = true;
          rv.play().catch(() => {});
        }
      }, { passive: true });
    });
  }
})();

hooks.onSettingsChanged.push((s) => {
  if (role === 'nana' && state.settingsLoaded && !s.callingEnabled && state.callSnap?.status !== 'idle') {
    stopRingingUI();
    set(refs.callState, { status: 'idle', timestamp: Date.now() });
  }
});

// --- 3. MISSED CALLS, CALL RECENCY & CONTACT GRID ---
function resolveMemberById(id, fallbackName = null) {
  const cleanId = String(id || 'family').trim() || 'family';
  const found = CONFIG.familyMembers.find(m => m.id === cleanId);
  if (found) return found;
  const pretty = String(fallbackName || '').trim()
    || cleanId.split(/[-_]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
    || 'Family';
  const fb = NanaCore.makeFallbackAvatarUrl(pretty, cleanId);
  return {
    id: cleanId,
    name: pretty,
    spokenName: pretty,
    photo: fb,
    fallback: fb,
    isBuiltIn: false,
    isCustom: true,
    hasProfilePhoto: false
  };
}

function getLastCalledTimestamp(memberId) {
  let histMax = 0;
  Object.values(state.callHistorySnap || {}).forEach(c => {
    if (c && c.partnerId === memberId) {
      const t = Math.max(Number(c.endedAt || 0), Number(c.startedAt || 0));
      if (t > histMax) histMax = t;
    }
  });
  return Math.max(
    Number(state.memberLastCallAtSnap?.[memberId] || 0),
    Number(state.missedCallsByMember?.[memberId]?.timestamp || 0),
    histMax
  );
}

function touchMemberLastCallAt(memberId) {
  if (!memberId || memberId === 'nana' || memberId === 'family') return;
  const now = Date.now();
  state.memberLastCallAtSnap[memberId] = Math.max(Number(state.memberLastCallAtSnap[memberId] || 0), now);
  set(ref(db, `${basePath}/memberLastCallAt/${memberId}`), now).catch(() => {});
  if (role === 'nana') renderContacts(state.connectedMemberIds);
  else hooks.renderManageFamily?.();
}

const incrementMissedCallForMember = (id) =>
  runTransaction(ref(db, `${basePath}/missedCalls/${id}`), cur => ({
    count: (Number(cur?.count) || 0) + 1,
    timestamp: Date.now()
  }));

const clearMissedCallsForMember = (id) => id ? remove(ref(db, `${basePath}/missedCalls/${id}`)) : null;

window.clearAllMissedCalls = async () => {
  await remove(refs.missedCalls);
  state.missedCallsByMember = {};
  renderMissedCallsBanner();
  if (role === 'nana') renderContacts(state.connectedMemberIds);
};

function renderMissedCallsBanner() {
  const banner = $('missed-call-banner'), chips = $('missed-chips-container');
  if (!banner || !chips) return;
  chips.innerHTML = "";
  const entries = Object.entries(state.missedCallsByMember)
    .filter(([, v]) => v?.count > 0)
    .sort((a, b) => (b[1].timestamp || 0) - (a[1].timestamp || 0));
  if (!entries.length) {
    banner.style.display = 'none';
    return;
  }
  entries.forEach(([id, info]) => {
    const m = resolveMemberById(id);
    const t = info.timestamp ? new Date(info.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const btn = document.createElement('button');
    btn.className = 'missed-chip-btn';
    btn.innerText = `📞 Call ${m.name} (${info.count}${t ? ' • ' + t : ''})`;
    btn.onclick = () => startCallFromNana(m);
    chips.appendChild(btn);
  });
  banner.style.display = 'flex';
}

const PATIENCE_TILE_SVG = `
<svg viewBox="0 0 180 150" aria-hidden="true">
  <g transform="translate(22 18) rotate(-14 40 55)">
    <rect x="0" y="0" width="76" height="106" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="2.5"/>
    <rect x="5" y="5" width="66" height="96" rx="7" fill="#b91c1c"/>
    <ellipse cx="38" cy="58" rx="9" ry="12" fill="#160909"/>
    <circle cx="38" cy="43" r="6" fill="#160909"/>
    <path d="M32 46 L18 36 M44 46 L58 36 M30 53 L14 50 M46 53 L62 50 M30 60 L15 70 M46 60 L61 70 M33 67 L22 82 M43 67 L54 82" stroke="#160909" stroke-width="3" stroke-linecap="round"/>
  </g>
  <g transform="translate(76 14) rotate(10 40 55)">
    <rect x="0" y="0" width="78" height="108" rx="10" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>
    <text x="11" y="29" font-family="Arial,sans-serif" font-size="24" font-weight="900" fill="#111827">A</text>
    <path d="M61 12 C56 18 50 23 50 29 C50 33 53 35 56 35 C58 35 59.5 34 60.5 32.5 C60 35 59 37 57 38 L65 38 C63 37 62 35 61.5 32.5 C62.5 34 64 35 66 35 C69 35 72 33 72 29 C72 23 66 18 61 12 Z" fill="#111827"/>
    <path d="M39 42 C30 55 18 66 18 77 C18 85 24 90 31 90 C35 90 37.5 87.5 38.5 85 C38 90 36 94 31 97 L47 97 C42 94 40 90 39.5 85 C40.5 87.5 43 90 47 90 C54 90 60 85 60 77 C60 66 48 55 39 42 Z" fill="#111827"/>
  </g>
</svg>`;

let patienceGameInstance = null;
window.openPatienceScreen = () => {
  showScreen('patience-screen');
  const mount = $('patience-game-mount');
  if (mount && !patienceGameInstance) {
    patienceGameInstance = createSpiderSolitaire(mount, {
      defaultSuits: 1,
      simpleModal: true,
      relaxedDeal: settings.patienceRelaxedDeal !== false,
      autoHintEnabled: settings.patienceAutoHint !== false,
      unlockMode: '1_only',
      hintBehavior: settings.patienceHintBehavior || 'stay',
      hintAutoMoveCount: Number(settings.patienceHintAutoMoveCount ?? 3) || 3,
      highlightValidDrops: settings.patienceHighlightDrops !== false,
      lockedCardDarkness: settings.patienceLockedCardDarkness || 'dark',
      soundEnabled: true,
      onActivity: () => {
        state.lastPatienceActivityMs = Date.now();
        window.wakeScreenAndResetDimTimer?.();
        NanaCore.recordTouchActivity?.('Playing Patience');
      },
      onGameStarted: () => {
        hooks.onPatienceGameStarted?.();
      },
      onStatsEvent: (type, meta) => {
        hooks.onPatienceStatsEvent?.(type, meta);
      },
      onWin: (meta) => {
        hooks.onPatienceStatsEvent?.('win', { ...meta, completed: 8, dealsLeft: 0 });
      }
    });
  } else {
    requestAnimationFrame(() => patienceGameInstance?.relayout?.());
  }
  state.lastPatienceActivityMs = Date.now();
  window.wakeScreenAndResetDimTimer?.();
  NanaCore.recordTouchActivity?.('Opened Patience');
  hooks.broadcastScreen?.();
};
hooks.openPatienceScreen = window.openPatienceScreen;
hooks.cancelPatienceInteraction = () => patienceGameInstance?.cancelInteraction?.();
hooks.onSettingsChanged.push(() => {
  patienceGameInstance?.applyExternalOptions?.({
    relaxedDeal: settings.patienceRelaxedDeal !== false,
    autoHintEnabled: settings.patienceAutoHint !== false,
    unlockMode: '1_only',
    hintBehavior: settings.patienceHintBehavior || 'stay',
    hintAutoMoveCount: Number(settings.patienceHintAutoMoveCount ?? 3) || 3,
    highlightValidDrops: settings.patienceHighlightDrops !== false,
    lockedCardDarkness: settings.patienceLockedCardDarkness || 'dark'
  });
  if (callObject) {
    applyDailyNoiseCancellationSetting(callObject);
    const ra = $('remote-audio');
    const aTrack = ra?.srcObject?.getAudioTracks?.()?.[0];
    if (aTrack) syncRemoteVoiceFilter(aTrack, ra);
    if (settings.callSoundAnalysis === false && finishSoundMeter) {
      try { finishSoundMeter(); } catch (_) {}
      finishSoundMeter = null;
    }
  }
});

let lastContactsRenderSig = null;
export function renderContacts(connectedList = []) {
  const grid = $('family-grid');
  if (!grid) return;
  const connected = CONFIG.familyMembers.filter(m => connectedList.includes(m.id));
  const available = connected.filter(m => !isHiddenFromNana(m.id));
  // Show the 8 most recently called family contacts on Nana's home grid
  const display = [...available]
    .map((m, idx) => ({ m, idx, lastTs: getLastCalledTimestamp(m.id) }))
    .sort((a, b) => (b.lastTs - a.lastTs) || (a.idx - b.idx))
    .slice(0, 8)
    .map(x => x.m);

  const sig = 'contacts8|' + (display.length
    ? display.map(m => `${m.id}:${m.name}:${m.photo?.length || 0}:${Number(state.missedCallsByMember[m.id]?.count) || 0}`).join('|')
    : `empty:${connected.length}`);
  if (sig === lastContactsRenderSig && grid.children.length > 0) return;
  lastContactsRenderSig = sig;

  grid.innerHTML = "";

  if (!display.length) {
    const emptyNote = document.createElement('div');
    emptyNote.style.cssText = 'grid-column:1/-1;grid-row:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--text-muted);font-size:1.6rem;font-weight:700;padding:20px;text-align:center;';
    emptyNote.innerHTML = connected.length
      ? `😴 Nobody is available to call right now.<br>Try again later or play Patience!`
      : `<p>⏳ Waiting for family members to connect Telegram...</p><button class="tone-btn" style="font-size:1.2rem;background:#0284c7;" onclick="syncConnectedFamilyFromTelegram()">🔄 Check Now</button>`;
    grid.appendChild(emptyNote);
    return;
  }

  display.forEach(m => {
    const missed = Number(state.missedCallsByMember[m.id]?.count) || 0;
    const card = document.createElement('div');
    card.className = missed > 0 ? 'family-card has-missed' : 'family-card';
    if (missed > 0) {
      const badge = document.createElement('div');
      badge.className = 'missed-card-badge';
      badge.textContent = `📞 ${missed} MISSED`;
      card.appendChild(badge);
    }
    const photoWrap = document.createElement('div');
    photoWrap.className = 'photo-wrapper';
    const img = document.createElement('img');
    img.alt = m.name;
    img.onerror = () => { img.onerror = null; img.src = m.fallback; };
    img.src = m.photo;
    photoWrap.appendChild(img);
    const plate = document.createElement('div');
    plate.className = 'contact-nameplate';
    plate.textContent = m.name;
    card.append(photoWrap, plate);
    NanaCore.bindFeatherTap(card, () => {
      if (!isStrayRepeatTap(state.screenClosedAtMs, FACE_LOCK_MS, `Face: ${m.name}`)) window.openCallConfirmation(m);
    }, { instant: false, maxMovePx: 90 });
    grid.appendChild(card);
  });
}
hooks.renderContacts = renderContacts;

onValue(refs.missedCalls, snap => {
  state.missedCallsByMember = snap.val() || {};
  renderMissedCallsBanner();
  if (role === 'nana') renderContacts(state.connectedMemberIds);
  else hooks.renderManageFamily?.();
});

onValue(refs.memberLastCallAt, snap => {
  state.memberLastCallAtSnap = snap.val() || {};
  if (role === 'nana') renderContacts(state.connectedMemberIds);
  else hooks.renderManageFamily?.();
});

onValue(refs.connectedMembers, snap => {
  const val = snap.val();
  state.connectedMemberIds = Array.isArray(val) ? val : (val && typeof val === 'object' ? Object.values(val) : []);
  if (role === 'nana') renderContacts(state.connectedMemberIds);
  else {
    hooks.refreshFamilyPresence?.();
    hooks.renderManageFamily?.();
  }
});

hooks.onFamilyMembersChanged.push(() => {
  lastContactsRenderSig = null;
  if (role === 'nana') {
    renderMissedCallsBanner();
    renderContacts(state.connectedMemberIds);
  } else {
    if ($('family-greeting')) $('family-greeting').innerText = `Call Nana (as ${activeFamilyMember.name})`;
    const img = $('family-self-photo');
    if (img) {
      img.onerror = () => { img.src = activeFamilyMember.fallback; };
      img.src = activeFamilyMember.photo;
    }
    if ($('telegram-link-btn')) $('telegram-link-btn').href = `https://t.me/${CONFIG.telegramBotUsername}?start=${activeFamilyMember.id}_${SERVICE_TOKEN}`;
    hooks.refreshFamilyPresence?.();
    hooks.renderManageFamily?.();
  }
});

window.syncConnectedFamilyFromTelegram = async () => {
  try {
    const res = await fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: SERVICE_TOKEN, portalNode: PORTAL_NODE_ID, action: "sync",
        webhookUrl: CONFIG.googleScriptUrl, portalBaseUrl: window.location.origin + window.location.pathname
      })
    });
    const data = await res.json();
    if (data.ok && Array.isArray(data.connected)) {
      state.connectedMemberIds = data.connected;
      set(refs.connectedMembers, data.connected).catch(() => {});
      if (role === 'nana') renderContacts(state.connectedMemberIds);
      else {
        hooks.refreshFamilyPresence?.();
        hooks.renderManageFamily?.();
      }
    }
    return data;
  } catch (e) {
    return { ok: false, error: e.toString() };
  }
};

window.forceWebhookAndMemberSync = async () => {
  const lbl = $('lbl-sync-status');
  if (lbl) lbl.innerText = "Syncing...";
  const res = await window.syncConnectedFamilyFromTelegram();
  if (res?.ok) {
    if (lbl) lbl.innerText = `✅ Linked (${(res.connected || []).length} connected)`;
    alert(`Synced! Connected: ${(res.connected || []).join(", ") || "None yet"}`);
  } else if (lbl) {
    lbl.innerText = "⚠️ Check Script Deployment";
  }
};

let confirmOpenedAtMs = 0;
let radioToggledAtMs = 0;
// A shaky double-tap must not press whatever button appears under her finger next
const isStrayRepeatTap = (sinceMs, guardMs, target) => {
  const gapMs = Date.now() - sinceMs;
  if (gapMs >= guardMs) return false;
  NanaCore.logUxFriction?.('guard_reject', 'double_tap_guard', { gapMs, minGapMs: guardMs, target });
  return true;
};

// Nana often taps twice. When Cancel, No or Okay closes a screen, the second tap would land on the face underneath
// and ask her to call that person, so faces ignore taps for a moment.
const FACE_LOCK_MS = 1000;

window.openCallConfirmation = (member) => {
  hideNoAnswerScreen();
  confirmOpenedAtMs = Date.now();
  pendingCallContact = member;
  $('confirm-prompt-title').innerText = `Call ${member.name}?`;
  $('confirm-yes-btn').innerText = `📞 Yes, call ${member.name} now`;
  const img = $('confirm-photo');
  img.onerror = () => { img.src = member.fallback; };
  img.src = member.photo;
  const missed = Number(state.missedCallsByMember[member.id]?.count) || 0;
  const note = $('confirm-missed-note');
  note.innerText = missed > 0 ? `📞 ${member.name} tried calling you ${missed} ${missed === 1 ? 'time' : 'times'}` : '';
  note.style.display = missed > 0 ? 'block' : 'none';
  $('confirm-modal').style.display = 'flex';
  const confirmSec = Math.max(10, Number(settings.callConfirmTimeoutSec ?? 30) || 30);
  let s = confirmSec;
  $('confirm-timer').innerText = s;
  clearInterval(confirmTimer);
  confirmTimer = setInterval(() => {
    if (--s <= 0) {
      NanaCore.logUxFriction?.('call_friction', `Call confirm timed out (${confirmSec}s) for ${member.name}`, { target: member.name });
      window.dismissCallConfirm();
    } else $('confirm-timer').innerText = s;
  }, 1000);
};
window.dismissCallConfirm = () => {
  clearInterval(confirmTimer);
  $('confirm-modal').style.display = 'none';
  pendingCallContact = null;
  state.screenClosedAtMs = Date.now();
};
window.tapDismissCallConfirm = () => {
  if (!isStrayRepeatTap(confirmOpenedAtMs, 500, 'No, go back')) window.dismissCallConfirm();
};
window.executeConfirmedCall = () => {
  if (isStrayRepeatTap(confirmOpenedAtMs, 500, 'Yes, call now')) return;
  unlockCallAudioImmediate();
  const t = pendingCallContact;
  window.dismissCallConfirm();
  if (t) startCallFromNana(t);
};
// Cancel only appears a moment after the ringing screen, so a repeat of the tap on "Yes" can't land on it
const CANCEL_APPEARS_MS = 500;
let cancelAppearsTimer = null;
function showCancelButtonAfterDelay() {
  const btn = $('outbound-cancel-btn');
  if (!btn) return;
  clearTimeout(cancelAppearsTimer);
  btn.style.visibility = 'hidden';
  cancelAppearsTimer = setTimeout(() => { btn.style.visibility = 'visible'; }, CANCEL_APPEARS_MS);
}
window.tapCancelOutgoingCall = () => window.endCall(true);

// --- "ISN'T ANSWERING" SCREEN (Nana's tablet, after an unanswered or declined call) ---
let noAnswerMember = null;
let noAnswerTimer = null;
let noAnswerShownAtMs = 0;
const noAnswerIsShowing = () => $('no-answer-modal')?.style.display === 'flex';
function hideNoAnswerScreen() {
  clearTimeout(noAnswerTimer);
  noAnswerMember = null;
  if (noAnswerIsShowing()) state.screenClosedAtMs = Date.now();
  if ($('no-answer-modal')) $('no-answer-modal').style.display = 'none';
}
function showNoAnswerScreen(member, wasDeclined = false) {
  const modal = $('no-answer-modal');
  if (role !== 'nana' || !modal || !member) return;
  hideNoAnswerScreen();
  noAnswerMember = member;
  noAnswerShownAtMs = Date.now();
  const img = $('no-answer-photo');
  img.onerror = () => { img.onerror = null; img.src = member.fallback; };
  img.src = member.photo;
  $('no-answer-title').innerText = wasDeclined ? `${member.name} is busy right now` : `${member.name} isn't answering`;
  modal.style.display = 'flex';
  noAnswerTimer = setTimeout(hideNoAnswerScreen, 45000);
}
window.tapNoAnswerRetry = () => {
  if (isStrayRepeatTap(noAnswerShownAtMs, 700, 'Try again')) return;
  const member = noAnswerMember;
  hideNoAnswerScreen();
  if (member) startCallFromNana(member);
};
window.tapNoAnswerClose = () => {
  if (!isStrayRepeatTap(noAnswerShownAtMs, 700, 'Call someone else')) hideNoAnswerScreen();
};

// --- 4. CLASSIC FM RADIO STREAMING ---
function updateRadioButtonsUI(playing) {
  $('btn-classicfm')?.classList.toggle('playing', playing);
  if ($('radio-action-prompt')) $('radio-action-prompt').innerText = playing ? "Playing Live... (Tap to Stop)" : "(Tap to Start Radio)";
  if ($('radio-status-label')) $('radio-status-label').innerText = playing ? "Playing Classic FM 🎻" : "Radio Off";
  const bottomBtn = $('btn-bottom-radio-toggle');
  if (bottomBtn) {
    bottomBtn.innerText = playing ? "⏹️ Stop Radio" : "▶️ Start Radio";
    bottomBtn.style.background = playing ? "#7f1d1d" : "#059669";
    bottomBtn.style.borderColor = playing ? "#f87171" : "#4ade80";
  }
}

window.openRadioScreen = () => {
  showScreen('radio-screen');
  updateRadioButtonsUI(state.isRadioPlaying);
  window.wakeScreenAndResetDimTimer?.();
  NanaCore.recordTouchActivity?.("Opened Classic FM Radio");
  hooks.broadcastScreen?.();
};

window.closeRadioScreen = () => {
  window.stopRadioAndSync(true);
  showScreen('grid-screen');
  window.wakeScreenAndResetDimTimer?.();
  NanaCore.recordTouchActivity?.("On Home Grid");
  hooks.broadcastScreen?.();
};

window.tapToggleClassicFM = () => {
  if (isStrayRepeatTap(radioToggledAtMs, 900, 'Radio start/stop')) return;
  radioToggledAtMs = Date.now();
  window.toggleClassicFM();
};
window.toggleClassicFM = () => state.isRadioPlaying
  ? window.stopRadioAndSync(true)
  : set(refs.entertainment, { activeKey: "classicfm", title: "Classic FM Radio 🎻", timestamp: Date.now() });

window.remoteSetEntertainment = async (key) => {
  if (key !== 'off' && !confirm("Turn Classic FM radio ON on Nana's tablet now?")) return;
  await set(refs.entertainment, { activeKey: key === 'off' ? "off" : "classicfm", title: key === 'off' ? "Off" : "Classic FM Radio 🎻", timestamp: Date.now() });
};

let radioStartedAtMs = 0;

window.stopRadioAndSync = async (sync = true) => {
  const wasPlaying = !!(state.isRadioPlaying || radioStartedAtMs > 0);
  if (role === 'nana' && radioStartedAtMs > 0) {
    const durSec = Math.round((Date.now() - radioStartedAtMs) / 1000);
    radioStartedAtMs = 0;
    NanaCore.logDiagEvent?.('media', 'radio_off', 'Classic FM', { dur: durSec });
  }
  state.isRadioPlaying = false;
  if (radioPlayer) {
    radioPlayer.pause();
    radioPlayer.removeAttribute('src');
    radioPlayer.load();
  }
  updateRadioButtonsUI(false);
  window.wakeScreenAndResetDimTimer?.();
  if (sync && wasPlaying) {
    await set(refs.entertainment, { activeKey: "off", title: "Off", timestamp: Date.now() }).catch(() => {});
  }
};

function startLocalRadioStream() {
  if (!radioPlayer) return;
  state.isRadioPlaying = true;
  window.wakeScreenAndResetDimTimer?.();
  radioPlayer.muted = false;
  radioPlayer.volume = Math.min(1.0, Math.max(0.02, (Number(settings.radioVolume ?? 75)) / 100));
  radioPlayer.src = CONFIG.classicFmStream;
  updateRadioButtonsUI(true);
  radioPlayer.play().then(() => {
    if (role === 'nana' && state.isRadioPlaying) {
      radioStartedAtMs = Date.now();
      NanaCore.markDiagMeaningfulAction?.();
      NanaCore.logDiagEvent?.('media', 'radio_on', 'Classic FM');
    }
    if (state.isRadioPlaying) speakMsg("Playing Classic FM");
  }).catch((err) => {
    state.isRadioPlaying = false;
    updateRadioButtonsUI(false);
    set(refs.entertainment, { activeKey: "off", title: "Off", timestamp: Date.now() }).catch(() => {});
    if (role === 'nana') {
      NanaCore.logDiagEvent?.('err', 'radio_error', err?.message || 'Classic FM play failed');
    }
  });
}

onValue(refs.entertainment, snap => {
  const data = snap.val() || { activeKey: "off", title: "Off" };
  const activeKey = data.activeKey || "off";
  state.entSnap = data;
  if (role === 'family') {
    if ($('lbl-remote-ent-status')) $('lbl-remote-ent-status').innerText = activeKey === 'off' ? 'Off' : 'Playing 🎻';
    $('fam-ent-classicfm')?.classList.toggle('selected', activeKey !== 'off');
    hooks.refreshFamilyPresence?.();
  } else if (role === 'nana' && state.currentState === 'idle') {
    if (activeKey === 'off') {
      if (state.isRadioPlaying) {
        window.stopRadioAndSync(false);
        showScreen('grid-screen');
      }
      return;
    }
    if ($('bulletin-modal')?.style.display === 'flex') window.closeFamilyBulletin?.();
    if ($('patience-screen')?.classList.contains('active')) hooks.cancelPatienceInteraction?.();
    if ($('video-screen')?.classList.contains('active')) {
      hooks.pauseVideo?.('switched_to_radio');
    }
    if (!$('radio-screen').classList.contains('active')) showScreen('radio-screen');
    if (!state.isRadioPlaying) startLocalRadioStream();
    hooks.broadcastScreen?.();
  }
});

// --- 5. RINGTONE SYNTHESIZER (WITH HTML5 WAV FALLBACK) & 6-STAGE TELEGRAM RING BURST ---
let ringSynthGain = null;
let ringPlayGen = 0;

function playNote(freq, start, dur, type = 'sine', baseGain = 0.6, vol = 85) {
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  if (!ringSynthGain) {
    ringSynthGain = audioCtx.createGain();
    ringSynthGain.gain.value = 1;
    ringSynthGain.connect(audioCtx.destination);
  }
  const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(baseGain * (vol / 100), start);
  gain.gain.exponentialRampToValueAtTime(0.008, start + dur);
  osc.connect(gain);
  gain.connect(ringSynthGain);
  osc.start(start);
  osc.stop(start + dur);
}

// Generate a loud UK dual-tone phone ring WAV blob so HTML5 <audio> rings out loud even when AudioContext is suspended after a reload
let cachedUkRingWavUrl = null;
function getFallbackRingWavUrl() {
  if (cachedUkRingWavUrl) return cachedUkRingWavUrl;
  const sampleRate = 8000, durationSec = 1.6, numSamples = sampleRate * durationSec;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + numSamples * 2, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeStr(36, 'data'); view.setUint32(40, numSamples * 2, true);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const isOn = (t >= 0 && t < 0.4) || (t >= 0.6 && t < 1.0);
    const sample = isOn ? 0.45 * (Math.sin(2 * Math.PI * 400 * t) + Math.sin(2 * Math.PI * 450 * t)) : 0;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
  }
  cachedUkRingWavUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  return cachedUkRingWavUrl;
}

export function playSelectedRingtoneAudio(tone, vol = 85, isPreview = false) {
  const safeTone = String(tone || 'uk-phone');
  const safeVol = Math.min(1.0, Math.max(0.25, (Number(vol) || 85) / 100));
  clearTimeout(ringPreviewStopTimer);
  const myGen = isPreview ? ++ringPlayGen : ringPlayGen;

  const stopActiveMp3 = () => {
    if (activeMp3Ringtone) {
      activeMp3Ringtone.onended = null;
      activeMp3Ringtone.onerror = null;
      activeMp3Ringtone.pause();
      activeMp3Ringtone.currentTime = 0;
      activeMp3Ringtone = null;
    }
  };

  const playFallbackWav = (loopFlag) => {
    if (myGen !== ringPlayGen) return;
    stopActiveMp3();
    const el = new Audio(getFallbackRingWavUrl());
    el.volume = safeVol;
    el.loop = !!loopFlag;
    el.onended = () => { if (activeMp3Ringtone === el) activeMp3Ringtone = null; };
    el.onerror = () => { if (activeMp3Ringtone === el) activeMp3Ringtone = null; };
    activeMp3Ringtone = el;
    el.play().catch(() => { if (activeMp3Ringtone === el) activeMp3Ringtone = null; });
  };

  if (safeTone.endsWith('.mp3')) {
    if (activeMp3Ringtone && !isPreview) return;
    stopActiveMp3();
    const el = new Audio(safeTone);
    el.volume = safeVol;
    el.loop = !isPreview;
    el.onended = () => { if (activeMp3Ringtone === el) activeMp3Ringtone = null; };
    el.onerror = () => {
      if (activeMp3Ringtone === el) activeMp3Ringtone = null;
      if (myGen === ringPlayGen) playFallbackWav(!isPreview);
    };
    activeMp3Ringtone = el;
    el.play().catch(() => {
      if (activeMp3Ringtone === el) activeMp3Ringtone = null;
      if (myGen === ringPlayGen) playFallbackWav(!isPreview);
    });
    if (isPreview) {
      ringPreviewStopTimer = setTimeout(stopActiveMp3, 4500);
    }
    return;
  }

  const playSynthOrFallback = () => {
    if (myGen !== ringPlayGen) return;
    if (audioCtx.state !== 'running') {
      if (!activeMp3Ringtone || isPreview) {
        playFallbackWav(false);
        if (isPreview) ringPreviewStopTimer = setTimeout(stopActiveMp3, 4500);
      }
      return;
    }

    // Ensure fallback WAV is stopped if WebAudio is now running so two ringtones never overlap
    stopActiveMp3();

    const now = audioCtx.currentTime;
    if (safeTone === 'uk-phone') [0, 0.55].forEach(o => { playNote(400, now + o, 0.35, 'square', 0.45, vol); playNote(450, now + o, 0.35, 'square', 0.45, vol); });
    else if (safeTone === 'westminster') [[329.63,0,0.35],[415.3,0.35,0.35],[369.99,0.7,0.35],[246.94,1.05,0.65]].forEach(([f,o,d]) => playNote(f, now + o, d, 'triangle', 0.8, vol));
    else if (safeTone === 'marimba') [[523.25,0,0.25],[659.25,0.22,0.25],[783.99,0.44,0.25],[1046.5,0.66,0.55]].forEach(([f,o,d]) => playNote(f, now + o, d, 'sine', 0.8, vol));
    else if (safeTone === 'bell') [0, 0.35, 0.7].forEach(o => { playNote(880, now + o, 0.28, 'sine', 0.75, vol); playNote(1760, now + o, 0.28, 'triangle', 0.5, vol); });
  };

  if (audioCtx.state === 'suspended') {
    Promise.race([audioCtx.resume().catch(() => {}), new Promise(r => setTimeout(r, 120))]).then(playSynthOrFallback);
  } else {
    playSynthOrFallback();
  }
}

window.previewAndSetTone = async (tone) => {
  settings.ringtone = tone;
  playSelectedRingtoneAudio(tone, settings.ringVolume || 85, true);
  await window.updateSetting('ringtone', tone);
};

let telegramBurstToken = 0;
let telegramBurstRunning = false;

async function sendSingleTelegramRing(member, step, max, burstToken) {
  const answerUrl = `${window.location.origin + window.location.pathname}?role=family&id=${encodeURIComponent(member.id)}&key=${encodeURIComponent(SERVICE_TOKEN)}&answer=true`;
  try {
    if (step === 4 && $('outbound-sub')) $('outbound-sub').innerText = 'Still ringing. Please keep waiting.';
    const res = await fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: SERVICE_TOKEN, portalNode: PORTAL_NODE_ID, action: "ring",
        memberId: member.id, answerUrl, ringCount: step, maxRings: max, previousMessageId: lastTelegramMsgId
      })
    });
    const data = await res.json();
    if (data.ok && data.messageId) {
      if (!telegramBurstRunning || burstToken !== telegramBurstToken) {
        fetch(CONFIG.googleScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ secret: SERVICE_TOKEN, portalNode: PORTAL_NODE_ID, action: "clear_rings", memberId: member.id, messageId: data.messageId })
        }).catch(() => {});
      } else {
        lastTelegramMsgId = data.messageId;
      }
    }
  } catch (_) {}
}

// The ringing sound Nana hears while she waits for someone to answer, softer than an incoming call
let ringbackTimer = null;
let ringbackGain = null;
function startRingback() {
  stopRingback();
  const vol = Math.min(1, Math.max(0.2, (Number(settings.ringVolume) || 85) / 100)) * 0.3;
  const ring = () => {
    if (state.currentState !== 'calling_family') return stopRingback();
    if (audioCtx.state !== 'running') {
      audioCtx.resume().catch(() => {});
      return;
    }
    ringbackGain?.disconnect();
    ringbackGain = audioCtx.createGain();
    ringbackGain.gain.value = vol;
    ringbackGain.connect(audioCtx.destination);
    const now = audioCtx.currentTime + 0.02;
    [0, 0.6].forEach(offset => [400, 450].forEach(freq => {
      const osc = audioCtx.createOscillator();
      osc.frequency.value = freq;
      osc.connect(ringbackGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.4);
    }));
  };
  // Let "Ringing Phil now, please wait" finish first
  ringbackTimer = setTimeout(() => {
    ring();
    ringbackTimer = setInterval(ring, 3000);
  }, settings.voicePrompts ? 4500 : 300);
}
function stopRingback() {
  clearTimeout(ringbackTimer);
  clearInterval(ringbackTimer);
  ringbackTimer = null;
  ringbackGain?.disconnect();
  ringbackGain = null;
}

function startTelegramRingBurst(member) {
  stopTelegramRingBurst();
  const burstToken = ++telegramBurstToken;
  telegramBurstRunning = true;
  currentDialedMember = member;
  lastTelegramMsgId = null;
  let step = 1;
  sendSingleTelegramRing(member, step, 6, burstToken);
  telegramBurstInterval = setInterval(() => {
    if (!telegramBurstRunning || burstToken !== telegramBurstToken || state.currentState !== 'calling_family' || step >= 6) {
      clearInterval(telegramBurstInterval);
      telegramBurstInterval = null;
      return;
    }
    sendSingleTelegramRing(member, ++step, 6, burstToken);
  }, 8500);
}

function stopTelegramRingBurst() {
  stopRingback();
  telegramBurstRunning = false;
  telegramBurstToken++;
  clearInterval(telegramBurstInterval);
  telegramBurstInterval = null;
  if (currentDialedMember && lastTelegramMsgId) {
    const memberId = currentDialedMember.id, messageId = lastTelegramMsgId;
    lastTelegramMsgId = null;
    fetch(CONFIG.googleScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: SERVICE_TOKEN, portalNode: PORTAL_NODE_ID, action: "clear_rings", memberId, messageId })
    }).catch(() => {});
  }
}

// --- 6. DAILY.CO WEBRTC VIDEO ENGINE (WITH NATIVE AEC, KRISP & AMPLIFIER) ---
window.switchFamilyCamera = async () => {
  if (!callObject) return;
  try {
    currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';
    if (typeof callObject.cycleCamera === 'function') await callObject.cycleCamera();
    else await callObject.setInputDevicesAsync({ videoSource: { facingMode: currentFacingMode } });
    if ($('local-video')) $('local-video').style.transform = currentFacingMode === 'environment' ? 'scaleX(1)' : 'scaleX(-1)';
  } catch (_) {
    try { await callObject.setInputDevicesAsync({ videoSource: { facingMode: currentFacingMode } }); } catch (__) {}
  }
};

// ---------------------------------------------------------------------------
// CALL RELIABILITY HELPERS
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([Promise.resolve(p), sleep(ms).then(() => '__timeout__')]);
let rejoinAttempts = 0;
let callBeatTimer = null;
let teardownPromise = Promise.resolve();

// Last 30 call events per device, saved to Firebase (callDiag/<nana|member>) so sporadic failures can be diagnosed
const diagKey = role === 'nana' ? 'nana' : activeFamilyMember.id;
const diagEvents = [];
let diagTimer = null;
// One sound-quality summary per call from each device (callQuality), so poor sound can be traced to a cause
let callQuality = null;
let callQualityTimer = null;
let finishSoundMeter = null;
const CALL_QUALITY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const QUALITY_STATS = { sendLoss: 'audioSendPacketLoss', recvLoss: 'audioRecvPacketLoss', rtt: 'networkRoundTripTime', jitter: 'audioRecvJitter', audioBps: 'audioSendBitsPerSecond' };

function startCallQuality(co) {
  // Still recorded while status updates are paused, because that is when test calls are made
  if (!callQuality) {
    const d = state.callSnap || {};
    callQuality = {
      startedAt: Date.now(),
      member: role === 'family' ? activeFamilyMember.id : ((d.callerId === 'nana' ? d.targetId : d.callerId) || 'family'),
      drops: 0, wobbles: 0, ncFailed: 0, samples: 0, ncOn: 0, vfOn: 0,
      stats: {}, micSum: 0, micCount: 0, micPeak: 0, micQuiet: 0
    };
  }
  if (!finishSoundMeter && settings.callSoundAnalysis !== false && NanaCore.audioCtx && !NanaCore.isLowPowerMode?.()) {
    // Looks up the live call each time, so it carries on across a reconnect
    finishSoundMeter = startCallSoundMeter(NanaCore.audioCtx, () => ({
      sent: callObject?.participants()?.local?.tracks?.audio?.persistentTrack || callObject?.participants()?.local?.tracks?.audio?.track || null,
      heard: $('remote-audio')?.srcObject?.getAudioTracks?.()[0] || null,
      filtered: isVoiceFilterPlaying() ? remoteVoiceFilterNodes.gain : null
    }), () => lastAppliedCallNoiseCancel ? 'ncOn' : 'ncOff');
  }
  clearInterval(callQualityTimer);
  callQualityTimer = setInterval(() => sampleCallQuality(co), 10000);
  co.on('local-audio-level', e => {
    const lvl = Number(e?.audioLevel);
    if (!callQuality || callObject !== co || !Number.isFinite(lvl)) return;
    callQuality.micSum += lvl;
    callQuality.micCount++;
    callQuality.micPeak = Math.max(callQuality.micPeak, lvl);
    if (lvl < 0.01) callQuality.micQuiet++;
  });
  try { Promise.resolve(co.startLocalAudioLevelObserver?.(1000)).catch(() => {}); } catch (_) {}
}

async function sampleCallQuality(co) {
  let latest;
  try { latest = (await co.getNetworkStats())?.stats?.latest; } catch (_) {}
  const q = callQuality;
  if (!q || callObject !== co) return;
  q.samples++;
  if (lastAppliedCallNoiseCancel) q.ncOn++;
  if (role === 'family' ? isVoiceFilterPlaying() : settings.callVoiceFilter !== false) q.vfOn++;
  Object.entries(QUALITY_STATS).forEach(([key, field]) => {
    const v = latest?.[field];
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const s = q.stats[key] ??= { sum: 0, n: 0, max: 0 };
    s.sum += v;
    s.n++;
    s.max = Math.max(s.max, v);
  });
}

// Each finished call clears out the oldest summaries, so nothing depends on anyone opening Controls
function purgeOldCallQuality() {
  onValue(query(refs.callQuality, limitToFirst(20)), snap => {
    const cutoff = Date.now() - CALL_QUALITY_KEEP_MS;
    const old = Object.entries(snap.val() || {}).filter(([, v]) => !(Number(v?.ts) >= cutoff));
    if (old.length) update(refs.callQuality, Object.fromEntries(old.map(([k]) => [k, null]))).catch(() => {});
  }, { onlyOnce: true });
}

function finishCallQuality() {
  clearInterval(callQualityTimer);
  const sound = finishSoundMeter?.() || null;
  finishSoundMeter = null;
  const q = callQuality;
  callQuality = null;
  if (!q) return;
  const durSec = Math.round((Date.now() - q.startedAt) / 1000);
  if (durSec < 10) return;
  const avg = key => { const s = q.stats[key]; return s ? Number((s.sum / s.n).toFixed(5)) : null; };
  const max = key => q.stats[key] ? Number(q.stats[key].max.toFixed(5)) : null;
  const share = (n, total) => total ? Math.round((n / total) * 100) : null;
  push(refs.callQuality, {
    ts: Date.now(), ver: CONFIG.appVersion, device: role, member: q.member, durSec,
    drops: q.drops, wobbles: q.wobbles, ncFailed: q.ncFailed,
    sendLoss: avg('sendLoss'), sendLossMax: max('sendLoss'), recvLoss: avg('recvLoss'), recvLossMax: max('recvLoss'),
    rtt: avg('rtt'), jitter: avg('jitter'), audioBps: avg('audioBps'),
    micAvg: q.micCount ? Number((q.micSum / q.micCount).toFixed(4)) : null,
    micPeak: q.micCount ? Number(q.micPeak.toFixed(4)) : null,
    micQuietPct: share(q.micQuiet, q.micCount),
    ncPct: share(q.ncOn, q.samples), vfPct: share(q.vfOn, q.samples),
    sound
  }).then(() => purgeOldCallQuality()).catch(() => {});
}

function logCall(evt, detail = '') {
  if (callQuality) {
    if (evt === 'recover') callQuality.drops++;
    if (evt === 'network' && detail === 'interrupted') callQuality.wobbles++;
    if (evt === 'audio-proc-err' || evt === 'noise-cancel-fallback') callQuality.ncFailed++;
  }
  diagEvents.push(`${new Date().toISOString().slice(11, 19)} ${evt}${detail ? ' ' + String(detail).slice(0, 140) : ''}`);
  if (diagEvents.length > 60) diagEvents.shift();
  clearTimeout(diagTimer);
  diagTimer = setTimeout(() => {
    set(ref(db, `${basePath}/callDiag/${diagKey}`), {
      events: diagEvents.slice(), ua: navigator.userAgent.slice(0, 100), updatedAt: Date.now()
    }).catch(() => {});
  }, 3000);
}

onValue(refs.callBeat, snap => { state.callBeatMs = Number(snap.val()) || 0; });

function thisTabShouldBeInCall() {
  const d = state.callSnap || {};
  if (role === 'nana') {
    return d.status === 'connected' && (isRealAndroidTablet || TEST_MODE || didManuallyInitiateOrAnswerOnThisTab);
  }
  return (d.status === 'connected' || d.status === 'ringing_nana') &&
    didManuallyInitiateOrAnswerOnThisTab &&
    (!d.familyTabId || d.familyTabId === CLIENT_TAB_ID);
}

function teardownCallObject() {
  clearInterval(activeCamWatchdog);
  activeCamWatchdog = null;
  teardownRemoteVoiceFilter();
  lastAppliedCallNoiseCancel = null;
  if (!callObject) return teardownPromise;
  const co = callObject;
  callObject = null;
  logCall('leave');
  const run = async () => {
    try {
      const t = co.participants()?.local?.tracks;
      [t?.video, t?.audio].forEach(x => { try { (x?.persistentTrack || x?.track)?.stop(); } catch (_) {} });
    } catch (_) {}
    try { co.setLocalVideo(false); co.setLocalAudio(false); } catch (_) {}
    try { await withTimeout(co.leave(), 4000); } catch (_) {}
    try { await withTimeout(co.destroy(), 3000); } catch (_) {}
  };
  teardownPromise = teardownPromise.then(run, run);
  return teardownPromise;
}

// Recover browsers that blocked audio autoplay: any touch during a call retries playback
document.addEventListener('pointerdown', () => {
  if (!callObject) return;
  if (audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
  ['remote-audio', 'remote-video'].forEach(id => {
    const el = $(id);
    if (el?.srcObject && el.paused) {
      el.play().then(() => {
        if (id === 'remote-audio') {
          const b = $('call-connecting-banner');
          if (b && b.innerText.includes('Touch the screen to hear')) b.style.display = 'none';
        }
      }).catch(() => {});
    }
  });
}, { passive: true });

window.addEventListener('online', () => {
  logCall('network-online');
  if (!callObject && !isJoiningOrInRoom && thisTabShouldBeInCall()) joinDailyRoom();
});
window.addEventListener('offline', () => logCall('network-offline'));
window.addEventListener('pagehide', () => { try { callObject?.leave(); } catch (_) {} });

async function joinDailyRoom() {
  if (isJoiningOrInRoom || callObject) return;
  isJoiningOrInRoom = true;
  await teardownPromise;
  if (!thisTabShouldBeInCall() || callObject) {
    isJoiningOrInRoom = false;
    return;
  }
  currentFacingMode = 'user';
  window.wakeInCallControls();
  const banner = $('call-connecting-banner');
  banner.style.display = 'block';
  banner.innerText = '📹 Connecting video...';
  if (!window.DailyIframe) {
    banner.innerText = '⚠️ Video library failed to load';
    isJoiningOrInRoom = false;
    return;
  }

  // Silence any background radio, video, ringtone, or TTS once before joining the call
  if (role === 'nana') {
    silenceAllBackgroundMediaOnTablet();
  }

  // Release any lingering local preview tracks from a previous call
  const lvPrev = $('local-video');
  if (lvPrev?.srcObject) {
    lvPrev.srcObject.getTracks().forEach(t => t.stop());
    lvPrev.srcObject = null;
  }

  logCall('join-start');

  let co;
  try {
    // Direct native WebRTC audio and video — lets Android/iOS hardware handle Echo Cancellation, Noise Suppression, and Auto Gain Control with zero buffer lag
    co = window.DailyIframe.createCallObject({
      audioSource: true,
      videoSource: true,
      dailyConfig: {
        avoidEval: true,
        userMediaAudioConstraints: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        userMediaVideoConstraints: {
          facingMode: 'user',
          width: { ideal: 640, max: 640 },
          height: { ideal: 480, max: 480 },
          frameRate: { ideal: 24, max: 30 }
        }
      }
    });
  } catch (createErr) {
    logCall('create-fail', createErr?.message || createErr);
    banner.innerText = '⚠️ Could not start video call';
    isJoiningOrInRoom = false;
    return;
  }
  callObject = co;
  let hadRemote = false, emptyTimer = null;
  let boundVideoTrack = null;
  const targetVol = () => role === 'nana' ? Math.min(1.0, Math.max(0.2, (Number(settings.callVolume) || 85) / 100)) : 1.0;
  const showProblem = (t) => {
    banner.style.display = 'block';
    banner.innerText = t;
    setCallStatusPill(t);
  };
  let audioBlocked = false;
  let joinedOk = false;
  const hideBannerIfOk = () => {
    if (!audioBlocked) {
      banner.style.display = 'none';
      setCallStatusPill('🟢 Connected — Speak Normally');
    }
  };
  const playEl = (el) => el.play().then(() => { if (el.id === 'remote-audio') audioBlocked = false; }).catch(() => {
    if (el.id === 'remote-audio') { audioBlocked = true; showProblem('🔇 Touch the screen to hear'); }
  });

  const tryRecover = (why) => {
    if (callObject !== co) return;
    if (!joinedOk) { logCall('error-before-join', why); return; }
    logCall('recover', why);
    if (thisTabShouldBeInCall() && rejoinAttempts < 2) {
      rejoinAttempts++;
      showProblem('🔄 Reconnecting video...');
      setTimeout(async () => {
        if (callObject !== co || !thisTabShouldBeInCall()) return;
        await teardownCallObject();
        isJoiningOrInRoom = false;
        joinDailyRoom();
      }, 1500);
    } else {
      showProblem('⚠️ Video connection lost');
      setTimeout(() => { if (callObject === co) window.endCall(true); }, 3000);
    }
  };

  const pickBestRemoteParticipant = (remotes) => {
    if (!remotes.length) return null;
    const scoreParticipant = (p) => {
      let score = 0;
      const vState = p.tracks?.video?.state;
      const aState = p.tracks?.audio?.state;
      if (vState === 'playable') score += 100;
      else if (vState === 'loading' || vState === 'sendable') score += 40;
      if (aState === 'playable') score += 50;
      if (role === 'family' && (p.user_name || '').startsWith('Nana')) score += 25;
      if (role === 'nana' && (p.user_name || '').startsWith('Family_')) score += 25;
      if (p.joined_at) score += (new Date(p.joined_at).getTime() / 1e13);
      return score;
    };
    return [...remotes].sort((a, b) => scoreParticipant(b) - scoreParticipant(a))[0];
  };

  const attachTracks = () => {
    if (callObject !== co) return;
    const parts = co.participants();
    const localTrack = parts.local?.tracks?.video?.persistentTrack || parts.local?.tracks?.video?.track;
    const lv = $('local-video');
    if (localTrack && lv && lv.srcObject?.getVideoTracks()[0] !== localTrack) {
      lv.srcObject = new MediaStream([localTrack]);
      lv.play().catch(() => {});
    }

    const remotes = Object.values(parts).filter(p => !p.local);
    const target = pickBestRemoteParticipant(remotes);
    if (!target) return;
    hadRemote = true;
    hadRemoteMediaInCurrentCall = true;
    rejoinAttempts = 0;
    clearTimeout(emptyTimer);

    const vTrack = target.tracks?.video?.persistentTrack || target.tracks?.video?.track;
    const aTrack = target.tracks?.audio?.persistentTrack || target.tracks?.audio?.track;
    const rv = $('remote-video'), ra = $('remote-audio');

    if (vTrack && vTrack !== boundVideoTrack) {
      boundVideoTrack = vTrack;
      vTrack.onunmute = () => {
        if (callObject !== co || boundVideoTrack !== vTrack) return;
        if (rv) {
          rv.muted = true;
          rv.volume = 0;
          rv.srcObject = new MediaStream([vTrack]);
          rv.play().catch(() => {});
          clearTimeout(jitterHoldTimer);
          hideBannerIfOk();
        }
      };
    }

    if (vTrack && rv && vTrack.readyState === 'live') {
      clearTimeout(jitterHoldTimer);
      hideBannerIfOk();
      if (rv.srcObject?.getVideoTracks()[0] !== vTrack) {
        rv.muted = true;
        rv.volume = 0;
        rv.srcObject = new MediaStream([vTrack]);
        rv.play().catch(() => {});
      } else if (rv.paused) {
        rv.muted = true;
        rv.volume = 0;
        rv.play().catch(() => {});
      }
    } else if (role === 'family' && (!vTrack || target.tracks?.video?.state === 'loading' || target.tracks?.video?.state === 'interrupted')) {
      showProblem('📹 Waiting for Nana\'s camera video...');
    }

    if (aTrack && aTrack.readyState === 'live' && ra) {
      if (ra.srcObject?.getAudioTracks()[0] !== aTrack) {
        ra.loop = false;
        ra.removeAttribute('src');
        ra.srcObject = new MediaStream([aTrack]);
        ra.muted = false;
        ra.volume = targetVol();
        playEl(ra);
      } else {
        ra.volume = targetVol();
        if (ra.paused) playEl(ra);
      }
      syncRemoteVoiceFilter(aTrack, ra);
      scheduleInCallSoundTip(co);
    } else if (ra) {
      syncRemoteVoiceFilter(null, ra);
    }
  };

  ['joined-meeting', 'participant-joined', 'participant-updated', 'track-started', 'track-stopped'].forEach(ev => co.on(ev, attachTracks));

  clearInterval(activeCamWatchdog);
  const camWatchdog = setInterval(() => {
    if (callObject !== co) { clearInterval(camWatchdog); return; }
    if (role === 'nana') {
      const localV = co.participants()?.local?.tracks?.video;
      if (localV && (localV.state === 'off' || localV.state === 'blocked')) {
        co.setLocalVideo(true);
      }
    }
    attachTracks();
  }, 4000);
  activeCamWatchdog = camWatchdog;

  co.on('participant-left', () => {
    if (callObject !== co) return;
    attachTracks();
    clearTimeout(emptyTimer);
    emptyTimer = setTimeout(() => {
      if (callObject === co && hadRemote && !Object.values(co.participants()).some(p => !p.local)) window.endCall();
    }, 10000);
  });
  co.on('camera-error', e => {
    logCall('camera-error', e?.errorMsg?.errorMsg || e?.errorMsg || '');
    showProblem('⚠️ Camera/mic error: ' + (e?.errorMsg?.errorMsg || 'check permissions'));
  });
  co.on('audio-processor-error', e => {
    logCall('audio-proc-err', e?.errorMsg || e?.type || '');
    lastAppliedCallNoiseCancel = false;
    if (role === 'nana') {
      NanaCore.logDiagEvent?.('call', 'noise_cancel_err', String(e?.errorMsg || 'overload').slice(0, 80));
    }
    try { co.updateInputSettings({ audio: { processor: { type: 'none' } } }).catch(() => {}); } catch (_) {}
    try { co.setLocalAudio(true); } catch (_) {}
  });
  co.on('nonfatal-error', e => logCall('nonfatal-error', e?.errorMsg || e?.type || ''));
  co.on('network-connection', e => {
    logCall('network', e?.event || '');
    if (callObject === co && e?.event === 'interrupted') showProblem('📡 Connection wobble - please hold on...');
  });
  co.on('error', e => tryRecover('error ' + (e?.errorMsg || '')));

  try {
    let joined = false;
    for (let attempt = 1; attempt <= 3 && callObject === co; attempt++) {
      try {
        if (attempt > 1) {
          showProblem(`📹 Connecting video... (try ${attempt})`);
          try { await withTimeout(co.leave(), 2000); } catch (_) {}
        }
        await co.join({
          url: CONFIG.dailyRoomUrl,
          userName: role === 'nana' ? (isRealAndroidTablet ? 'Nana_Tablet' : 'Nana_Browser') : `Family_${activeFamilyMember.id}`,
          startVideoOff: false,
          startAudioOff: false,
          sendSettings: { video: 'bandwidth-optimized' }
        });
        joined = true;
        break;
      } catch (e) {
        logCall('join-fail', `try${attempt} ${e?.errorMsg || e?.message || e}`);
        await sleep(attempt * 1500);
      }
    }
    if (!joined) throw new Error('join failed');
    if (callObject !== co) return;
    joinedOk = true;
    logCall('joined');
    co.setLocalVideo(true);
    co.setLocalAudio(true);
    applyDailyNoiseCancellationSetting(co);
    startCallQuality(co);

    clearInterval(callBeatTimer);
    const beat = () => set(refs.callBeat, Date.now()).catch(() => {});
    beat();
    callBeatTimer = setInterval(beat, 25000);

    setTimeout(() => { if (callObject === co && !hadRemote) window.endCall(true); }, 90000);
  } catch (_) {
    clearInterval(camWatchdog);
    if (callObject !== co) return;
    showProblem('⚠️ Could not join video room');
    setTimeout(() => { if (callObject === co) window.endCall(true); }, 4000);
  }
}

async function destroyDailyRoom() {
  finishCallQuality();
  isJoiningOrInRoom = false;
  didManuallyInitiateOrAnswerOnThisTab = false;
  rejoinAttempts = 0;
  clearInterval(callBeatTimer);
  callBeatTimer = null;
  resetInCallSoundTip();
  teardownRemoteVoiceFilter();
  lastAppliedCallNoiseCancel = null;
  await teardownCallObject();
  if (callObject || isJoiningOrInRoom) return;
  ['remote-video', 'remote-audio', 'local-video'].forEach(id => {
    const el = $(id);
    if (el) {
      el.loop = false;
      try { el.pause(); } catch (_) {}
      if (el.srcObject && typeof el.srcObject.getTracks === 'function') {
        el.srcObject.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
      }
      el.srcObject = null;
      if (el.hasAttribute('src')) {
        el.removeAttribute('src');
        try { el.load(); } catch (_) {}
      }
    }
  });
}

function stopRingingUI() {
  ringPlayGen++;
  clearInterval(ringInterval);
  ringInterval = null;
  clearTimeout(ringPreviewStopTimer);
  ringPreviewStopTimer = null;
  window.speechSynthesis?.cancel();
  if (ringSynthGain) {
    try { ringSynthGain.disconnect(); } catch (_) {}
    ringSynthGain = null;
  }
  if (activeMp3Ringtone) {
    activeMp3Ringtone.onended = null;
    activeMp3Ringtone.onerror = null;
    activeMp3Ringtone.pause();
    activeMp3Ringtone.currentTime = 0;
    activeMp3Ringtone = null;
  }
}

// --- 7. CALL SIGNALING, ACCIDENTAL END-CALL MODAL & SIGNAL-DIP JITTER GUARD ---
let pendingOutboundCall = null;

// How each of Nana's unanswered calls ended: kept per member (last 30) until they next speak, and logged for the 48h report
const ATTEMPT_OUTCOME_TEXT = { no_answer: 'no answer', declined: 'declined', cancelled: 'Nana cancelled' };
function recordUnansweredNanaCall(call, outcome) {
  const rangSec = Math.max(0, Math.round((Date.now() - call.startedAt) / 1000));
  NanaCore.logDiagEvent?.('call', `out_${outcome}`, `${call.targetName}: ${ATTEMPT_OUTCOME_TEXT[outcome]} after ${rangSec}s`, { dur: rangSec });
  if (!call.targetId || outcome === 'cancelled' || NanaCore.isTelemetryPaused?.()) return;
  runTransaction(ref(db, `${basePath}/nanaCallAttempts/${call.targetId}`), cur => {
    const next = { ...(cur || {}), [call.startedAt]: { at: call.startedAt, outcome, rangSec } };
    Object.keys(next).sort().slice(0, -30).forEach(k => delete next[k]);
    return next;
  }).catch(() => {});
}

function formatCallMoment(ms) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(' ', '');
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === new Date().toDateString()) return `Today ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

const ATTEMPTS_DISMISSED_KEY = `nana_attempts_dismissed_${PORTAL_NODE_ID}_${activeFamilyMember.id}`;
window.dismissNanaCallAttempts = () => {
  try { localStorage.setItem(ATTEMPTS_DISMISSED_KEY, String(Date.now())); } catch (_) {}
  renderNanaCallAttempts();
};

let myNanaCallAttempts = {};
function renderNanaCallAttempts() {
  const card = $('nana-attempts-card');
  if (role !== 'family' || !card) return;
  let dismissedAt = 0;
  try { dismissedAt = Number(localStorage.getItem(ATTEMPTS_DISMISSED_KEY) || 0); } catch (_) {}
  const lastSpokeMs = Object.values(state.callHistorySnap || {})
    .filter(c => c?.partnerId === activeFamilyMember.id && c.connected)
    .reduce((max, c) => Math.max(max, Number(c.endedAt) || 0), 0);
  const cutoffMs = Math.max(lastSpokeMs, dismissedAt);
  const tries = Object.values(myNanaCallAttempts)
    .filter(a => Number(a?.at) > cutoffMs && a?.outcome !== 'cancelled')
    .sort((a, b) => b.at - a.at);
  card.style.display = tries.length ? 'block' : 'none';
  if (!tries.length) return;
  const row = a => `<li>${formatCallMoment(a.at)} <span>• ${a.outcome === 'declined' ? 'you were busy' : `rang for ${Number(a.rangSec) || 0}s`}</span></li>`;
  const wasOpen = !!card.querySelector('details')?.open; // Collapsed until tapped, and stays as left when a new call comes in
  card.innerHTML = `
    <details${wasOpen ? ' open' : ''}>
      <summary>
        <span class="nana-attempts-title">📞 Nana tried to call you ${tries.length === 1 ? 'once' : `${tries.length} times`}</span>
        <span class="nana-attempts-sub">Latest: ${formatCallMoment(tries[0].at)}</span>
      </summary>
      <ul>${tries.map(row).join('')}</ul>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;flex-wrap:wrap;">
        <div class="nana-attempts-sub">${lastSpokeMs ? `Since you last spoke: ${formatCallMoment(lastSpokeMs)}` : 'Since you last spoke'}</div>
        <button type="button" class="fam-q-mini-btn" style="background:#334155;border-color:#94a3b8;padding:4px 10px;" onclick="dismissNanaCallAttempts()">✔ Dismiss</button>
      </div>
    </details>`;
}
hooks.renderNanaCallAttempts = renderNanaCallAttempts;
if (role === 'family') {
  onValue(ref(db, `${basePath}/nanaCallAttempts/${activeFamilyMember.id}`), snap => {
    myNanaCallAttempts = snap.val() || {};
    renderNanaCallAttempts();
  });
}

let recentNanaOutgoingMs = [];
let nanaCallConnectedAtMs = 0;

function flushNanaCallEndedDiag() {
  if (role !== 'nana' || nanaCallConnectedAtMs <= 0) return;
  const durSec = Math.round((Date.now() - nanaCallConnectedAtMs) / 1000);
  nanaCallConnectedAtMs = 0;
  if (durSec > 0 && durSec <= 14400) {
    NanaCore.logDiagEvent?.('call', 'ended', `Call ended (${durSec}s)`, { dur: durSec });
  }
}

function closeAllNanaChatAndPopupOverlays() {
  window.cancelNanaVoiceRecording?.(true);
  window.closeReplyChooser?.();
  window.stopChatVoiceAudio?.();
  window.dismissCallConfirm?.();
  window.hideImportantMessageForCall?.();
  window.closeChatPhotoBrowser?.();
  window.closeSeniorKeyboard?.(false);
  if ($('bulletin-modal')) $('bulletin-modal').style.display = 'none';
  if ($('nana-question-modal')) $('nana-question-modal').style.display = 'none';
  if ($('care-home-staff-modal')) window.closeCareHomeStaffModal?.(false);
}

let isStartingOutgoingCall = false;
async function startCallFromNana(member) {
  if (isStartingOutgoingCall || state.currentState === 'ringing_nana' || state.currentState === 'connected') return;
  if (!settings.callingEnabled || isHiddenFromNana(member.id)) return;
  isStartingOutgoingCall = true;
  hideNoAnswerScreen();
  nanaCallConnectedAtMs = 0;
  const nowMs = Date.now();
  recentNanaOutgoingMs = recentNanaOutgoingMs.filter(t => (nowMs - t) < 120000);
  recentNanaOutgoingMs.push(nowMs);
  NanaCore.markDiagMeaningfulAction?.();
  NanaCore.logDiagEvent?.('call', 'outgoing', member.name || member.id);
  if (recentNanaOutgoingMs.length >= 2) {
    NanaCore.logDiagEvent?.('struggle', 'rapid_retry_call', `${recentNanaOutgoingMs.length} outgoing calls in <2m (last: ${member.name || member.id})`);
  }
  unlockCallAudioImmediate();
  didManuallyInitiateOrAnswerOnThisTab = true;
  closeAllNanaChatAndPopupOverlays();
  state.currentState = 'calling_family';
  window.wakeScreenAndResetDimTimer?.();

  const img = $('outbound-photo');
  img.onerror = () => { img.src = member.fallback; };
  img.src = member.photo;
  $('outbound-title').innerText = `Ringing ${member.name}…`;
  $('outbound-sub').innerText = 'Please wait. It can take a minute for them to answer.';
  showScreen('outbound-screen');
  showCancelButtonAfterDelay();
  speakMsg(`Ringing ${member.spokenName} now. Please wait, it can take a minute.`);

  try {
    await window.stopRadioAndSync(true);
    silenceAllBackgroundMediaOnTablet();
    await clearMissedCallsForMember(member.id);
    const tx = await runTransaction(refs.callState, cur => {
      if (cur && (cur.status === 'ringing_nana' || cur.status === 'connected')) return;
      return {
        status: 'calling_family',
        callerId: 'nana',
        targetId: member.id,
        nanaTabId: CLIENT_TAB_ID,
        timestamp: Date.now()
      };
    });
    if (!tx?.committed) {
      clearTimeout(cancelAppearsTimer);
      didManuallyInitiateOrAnswerOnThisTab = false;
      window.speechSynthesis?.cancel();
      if (state.currentState === 'calling_family') {
        state.currentState = 'idle';
        showScreen('grid-screen');
      }
      return;
    }
    touchMemberLastCallAt(member.id);
    pendingOutboundCall = { targetId: member.id, targetName: member.name, startedAt: Date.now() };
  } catch (_) {
    clearTimeout(cancelAppearsTimer);
    didManuallyInitiateOrAnswerOnThisTab = false;
    window.speechSynthesis?.cancel();
    state.currentState = 'idle';
    showScreen('grid-screen');
    return;
  } finally {
    isStartingOutgoingCall = false;
  }
  startTelegramRingBurst(member);
  startRingback();
  clearTimeout(outboundTimeout);
  outboundTimeout = setTimeout(async () => {
    if (state.currentState === 'calling_family') {
      const unanswered = pendingOutboundCall;
      pendingOutboundCall = null;
      if (unanswered) {
        recordUnansweredNanaCall(unanswered, 'no_answer');
        hooks.reportNanaRestlessnessEvent?.('call', unanswered.targetName);
      }
      await executeEndCallCleanup();
      setTimeout(() => {
        if (!['ringing_nana', 'connected'].includes(state.currentState)) {
          speakMsg(`Sorry, ${member.spokenName} could not answer right now.`);
          showNoAnswerScreen(member);
        }
      }, 180);
    }
  }, (Number(settings.ringDurationSec) || 60) * 1000);
}

let isConfirmingFamilyPickup = false;
window.confirmFamilyPickupFromTelegram = async () => {
  if (isConfirmingFamilyPickup) return;
  isConfirmingFamilyPickup = true;
  const pickupBtn = document.querySelector('#family-pickup-screen .giant-btn');
  if (pickupBtn) pickupBtn.disabled = true;
  unlockCallAudioImmediate();
  let res = null;
  try {
    res = await runTransaction(refs.callState, cur => {
      if (cur === null) return cur;
      if (cur.status !== 'calling_family' || cur.targetId !== activeFamilyMember.id) return;
      return {
        status: 'connected',
        callerId: 'nana',
        targetId: activeFamilyMember.id,
        familyTabId: CLIENT_TAB_ID,
        nanaTabId: cur.nanaTabId || null,
        timestamp: Date.now()
      };
    });
  } catch (_) {
  } finally {
    isConfirmingFamilyPickup = false;
    if (pickupBtn) pickupBtn.disabled = false;
  }
  if (!res?.committed || res.snapshot?.val()?.status !== 'connected') {
    showScreen('family-screen');
    alert("Nana's call has already finished. You can ring her from here whenever you like.");
    return;
  }
  state.callSnap = res.snapshot.val();
  touchMemberLastCallAt(activeFamilyMember.id);
  didManuallyInitiateOrAnswerOnThisTab = true;
  showScreen('call-screen');
  setCallStatusPill('📹 Connecting...');
  joinDailyRoom();
  clearMissedCallsForMember(activeFamilyMember.id);
};

window.startCallFromFamily = async () => {
  if (role === 'family' && !NanaCore.hasPortalFeature?.('call')) return alert("Calling is not enabled for your account.");
  if (!settings.callingEnabled) return alert("Video calling is currently switched off.");
  if (!NanaCore.hasRequiredCallerProfile?.()) {
    window.openMyProfileEditorModal?.(true);
    return;
  }
  if (!confirm("Ring Nana's tablet now?")) return;
  // Unlock audio AFTER confirm() returns so Android Chrome keeps the user gesture active!
  unlockCallAudioImmediate();
  didManuallyInitiateOrAnswerOnThisTab = true;
  const btn = $('family-ring-btn');
  if (btn) btn.disabled = true;
  try {
    const lastBeat = Math.max(Number(state.callBeatMs) || 0, Number(state.callSnap?.timestamp) || 0);
    if (state.callSnap?.status === 'connected' && Date.now() - lastBeat > 120000) {
      try { await withTimeout(set(refs.callState, { status: 'idle', timestamp: Date.now() }), 4000); } catch (_) {}
    }
    const res = await runTransaction(refs.callState, cur => {
      if (cur && cur.status !== 'idle') {
        if (cur.status === 'connected') return;
        if (!(cur.timestamp && Date.now() - cur.timestamp > 90000)) return;
      }
      return {
        status: 'ringing_nana',
        callerId: activeFamilyMember.id,
        callerName: activeFamilyMember.name,
        targetId: 'nana',
        familyTabId: CLIENT_TAB_ID,
        nanaRingingConfirmedAt: null,
        timestamp: Date.now()
      };
    });
    if (!res.committed) {
      didManuallyInitiateOrAnswerOnThisTab = false;
      alert("Nana's tablet is currently busy on another call.");
      if (btn) btn.disabled = false;
      return;
    }
    touchMemberLastCallAt(activeFamilyMember.id);
    showScreen('call-screen');
    joinDailyRoom(); // Pre-warm camera, mic & WebRTC room while ringing Nana for instant connection
    const b = $('call-connecting-banner');
    if (b) { b.style.display = 'block'; b.innerText = '🔔 Calling Nana\'s tablet...'; }
    clearTimeout(outboundTimeout);
    outboundTimeout = setTimeout(async () => {
      if (state.currentState === 'ringing_nana' && didManuallyInitiateOrAnswerOnThisTab) {
        await executeEndCallCleanup();
        alert("Nana didn't answer. Her tablet may be switched off or offline, so please try again later.");
      }
    }, ((Number(settings.ringDurationSec) || 60) + 15) * 1000);
  } catch (_) {
    didManuallyInitiateOrAnswerOnThisTab = false;
    if (btn) btn.disabled = !settings.callingEnabled;
  }
};

let isAnsweringCall = false;
window.answerCallAsNana = async (isAuto = false) => {
  if (isAnsweringCall || state.currentState !== 'ringing_nana') return;
  if (!isAuto && (Date.now() - ringingScreenShownAtMs < 500)) return;
  isAnsweringCall = true;
  activeIncomingRingSig = null;
  unlockCallAudioImmediate();
  didManuallyInitiateOrAnswerOnThisTab = true;
  clearTimeout(autoAnswerTimeout);
  silenceAllBackgroundMediaOnTablet();
  const cId = state.callSnap?.callerId;
  let tx = null;
  try {
    tx = await runTransaction(refs.callState, cur => {
      if (!cur || cur.status !== 'ringing_nana') return;
      return {
        status: 'connected',
        callerId: cur.callerId || cId || 'family',
        targetId: 'nana',
        familyTabId: cur.familyTabId || null,
        nanaTabId: CLIENT_TAB_ID,
        timestamp: Date.now()
      };
    });
  } catch (_) {
  } finally {
    isAnsweringCall = false;
  }
  if (!tx?.committed || tx.snapshot?.val()?.status !== 'connected') {
    didManuallyInitiateOrAnswerOnThisTab = false;
    return;
  }
  state.callSnap = tx.snapshot.val();
  nanaCallConnectedAtMs = Date.now();
  NanaCore.markDiagMeaningfulAction?.();
  NanaCore.logDiagEvent?.('call', 'answered', isAuto ? 'Auto-answered' : 'Manual answer');
  showScreen('call-screen');
  setCallStatusPill('📹 Connecting...');
  joinDailyRoom();
  const resolvedCallerId = state.callSnap?.callerId || cId;
  if (resolvedCallerId && resolvedCallerId !== 'nana') {
    touchMemberLastCallAt(resolvedCallerId);
    await clearMissedCallsForMember(resolvedCallerId);
  }
};

let nanaCancelledOwnCallAtMs = 0;
let familyEndedOwnCallAtMs = 0;
let lastNightBlockedRingSig = null;

async function executeEndCallCleanup() {
  clearTimeout(outboundTimeout);
  clearTimeout(incomingRingTimeout);
  clearTimeout(autoAnswerTimeout);
  clearTimeout(jitterHoldTimer);
  if ($('end-call-confirm-modal')) $('end-call-confirm-modal').style.display = 'none';
  stopTelegramRingBurst();
  stopRingingUI();
  if ($('family-ring-btn')) $('family-ring-btn').disabled = !settings.callingEnabled;
  if (role === 'nana' && state.currentState === 'calling_family') {
    nanaCancelledOwnCallAtMs = Date.now();
  }
  if (role === 'family') {
    familyEndedOwnCallAtMs = Date.now();
  }
  set(refs.callState, { status: 'idle', timestamp: Date.now() }).catch(() => {});
  await destroyDailyRoom();
  logCall('ended');
  flushNanaCallEndedDiag();
  if (role === 'family') {
    showScreen('family-screen');
    return;
  }
  state.screenClosedAtMs = Date.now();
  if (state.returnToVideoAfterCall) {
    state.returnToVideoAfterCall = false;
    showScreen('video-screen');
    hooks.openVideoScreen?.();
  } else if (state.returnToPatienceAfterCall) {
    state.returnToPatienceAfterCall = false;
    hooks.openPatienceScreen?.();
  } else if (!state.isRadioPlaying && !$('video-screen')?.classList.contains('active') && !$('patience-screen')?.classList.contains('active')) {
    showScreen('grid-screen');
  }
}

window.declineIncomingNanaCall = async () => {
  if (role !== 'family') return window.endCall(true);
  try {
    await runTransaction(refs.callState, cur => {
      if (cur && cur.status === 'calling_family' && cur.targetId === activeFamilyMember.id) {
        return { status: 'idle', declinedBy: activeFamilyMember.id, timestamp: Date.now() };
      }
      return; // Abort transaction if call already ended or belongs to someone else
    });
  } catch (_) {}
  showScreen('family-screen');
};

window.promptEndCallConfirmation = () => {
  const m = $('end-call-confirm-modal');
  if (!m) return window.confirmFamilyEndCallNow();
  m.style.display = 'flex';
  clearTimeout(endCallModalTimer);
  endCallModalTimer = setTimeout(() => { m.style.display = 'none'; }, 8000);
};

window.dismissEndCallConfirm = () => {
  clearTimeout(endCallModalTimer);
  if ($('end-call-confirm-modal')) $('end-call-confirm-modal').style.display = 'none';
};

window.confirmFamilyEndCallNow = async () => {
  clearTimeout(endCallModalTimer);
  clearTimeout(jitterHoldTimer);
  if ($('end-call-confirm-modal')) $('end-call-confirm-modal').style.display = 'none';
  endCallConfirmedByUser = true;
  await executeEndCallCleanup();
  setTimeout(() => { endCallConfirmedByUser = false; }, 2000);
};

window.endCall = async (forceImmediate = false) => {
  if (role === 'family') {
    const isConnectedCall = state.callSnap?.status === 'connected' && $('call-screen')?.classList.contains('active');
    if (!forceImmediate && !endCallConfirmedByUser && isConnectedCall) {
      const banner = $('call-connecting-banner');
      if (banner) {
        banner.style.display = 'block';
        banner.innerText = '📡 Signal dip — holding call for 35s to reconnect...';
      }
      clearTimeout(jitterHoldTimer);
      jitterHoldTimer = setTimeout(async () => {
        const rv = $('remote-video');
        const vTrack = rv?.srcObject?.getVideoTracks?.()[0];
        const hasRemotePeer = !!(callObject && Object.values(callObject.participants() || {}).some(p => !p.local));
        const videoRecovered = !!(hasRemotePeer && vTrack?.readyState === 'live' && !rv.paused && rv.readyState >= 2);
        if (!videoRecovered && state.callSnap?.status === 'connected') {
          await executeEndCallCleanup();
        } else if (banner) {
          banner.style.display = 'none';
        }
      }, 35000);
      return;
    }
  }
  await executeEndCallCleanup();
};

// --- REMOTE RELOAD, 4AM QUIET MAINTENANCE RELOAD & FAMILY UPDATE PROMPT ---
const PAGE_BOOT_MS = Date.now();
const MIN_UPTIME_FOR_NIGHTLY_RELOAD_MS = 24 * 60 * 60 * 1000; // 24 hours

window.forceCacheBustReload = () => {
  if (window.AndroidBridge?.clearCacheAndReload) {
    window.AndroidBridge.clearCacheAndReload();
    return;
  }
  const u = new URL(window.location.href);
  u.searchParams.set('u', String(Date.now()));
  window.location.replace(u.toString());
};

function showFamilyUpdatePromptModal() {
  if ($('family-update-banner-modal')) {
    $('family-update-banner-modal').style.display = 'flex';
    return;
  }
  const modal = document.createElement('div');
  modal.id = 'family-update-banner-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(9,13,22,0.95);z-index:10050;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;';
  modal.innerHTML = `
    <div style="background:#1e293b;border:4px solid #38bdf8;border-radius:28px;padding:28px 24px;max-width:460px;width:92vw;box-shadow:0 16px 40px rgba(0,0,0,0.85);display:flex;flex-direction:column;align-items:center;gap:16px;">
      <div style="font-size:3.2rem;line-height:1;">🔄</div>
      <div style="font-size:1.5rem;font-weight:900;color:#fef08a;">New Update Available</div>
      <div style="font-size:1.05rem;font-weight:700;color:#e2e8f0;line-height:1.4;">
        NanaPhone has been updated with the latest call and audio fixes. Tap below to refresh your page so you're on the newest version.
      </div>
      <button onclick="forceCacheBustReload()" style="width:100%;background:#22c55e;color:#000;border:3px solid #fff;border-radius:18px;padding:14px 20px;font-size:1.25rem;font-weight:900;cursor:pointer;box-shadow:0 6px 16px rgba(0,0,0,0.5);">
        🔄 Refresh & Update Now
      </button>
    </div>
  `;
  document.body.appendChild(modal);
}

{
  let reloadPending = false;
  const tryReload = () => {
    if (!reloadPending || (state.currentState && state.currentState !== 'idle')) return;
    if (role === 'nana') {
      window.forceCacheBustReload();
    } else {
      showFamilyUpdatePromptModal();
    }
  };

  const watchReloadRef = (targetRef, storagePrefix) => {
    onValue(targetRef, snap => {
      const val = Number(snap.val() || 0);
      if (!val) return;
      const storageKey = `${storagePrefix}_${role}`;
      const last = localStorage.getItem(storageKey);
      localStorage.setItem(storageKey, String(val));

      if (last !== null && val > Number(last)) {
        reloadPending = true;
        tryReload();
      } else if (last === null && (Date.now() - val < 3600 * 1000)) {
        const lastBust = Number(new URLSearchParams(window.location.search).get('u') || 0);
        if (val > lastBust + 10000) {
          reloadPending = true;
          tryReload();
        }
      }
    });
  };

  watchReloadRef(role === 'nana' ? refs.reloadNanaCmd : refs.reloadFamilyCmd, role === 'nana' ? 'nana_last_reload_nana' : 'nana_last_reload_family');
  watchReloadRef(refs.reloadCmd, 'nana_last_reload_cmd');
  setInterval(tryReload, 5000);

  if (role === 'nana') {
    onValue(refs.apkUpdateCmd, (snap) => {
      const val = snap.val();
      const url = String(val?.url || '').trim();
      const ts = Number(val?.requestedAt) || 0;
      if (!ts || !/^https?:\/\/\S+/i.test(url)) return;
      if (!NanaCore.isTrustedApkUrl(url)) {
        NanaCore.logDiagEvent?.('system', 'apk_update_blocked', url.slice(0, 120));
        return;
      }
      const lastHandled = Number(localStorage.getItem('nana_last_apk_update_at') || 0);
      if (ts <= lastHandled || (Date.now() - ts) > 10 * 60 * 1000) return;
      localStorage.setItem('nana_last_apk_update_at', String(ts));
      if (window.AndroidBridge?.downloadAndInstallApk) {
        window.AndroidBridge.downloadAndInstallApk(url);
      } else {
        window.location.href = url;
      }
    });
  }

  // Quiet nightly maintenance reload around 4:00 AM on Nana's tablet
  // Runs only when idle and up for >24 hours to clear memory build-up and pick up new code
  if (role === 'nana') {
    setInterval(() => {
      const now = Date.now();
      if (now - PAGE_BOOT_MS < MIN_UPTIME_FOR_NIGHTLY_RELOAD_MS) return;
      if (new Date(now).getHours() !== 4) return;
      const isIdle = state.currentState === 'idle'
        && !callObject
        && !isJoiningOrInRoom
        && !state.isRadioPlaying
        && !NanaCore.isNanaVideoActivelyPlaying?.()
        && !$('bulletin-modal')?.classList.contains('kb-fullscreen')
        && (now - state.lastActivityOrCallMs > 30 * 60 * 1000);
      if (isIdle) {
        window.forceCacheBustReload();
      }
    }, 5 * 60 * 1000);
  }
}

// Unified Call State Listener
onValue(refs.callState, snap => {
  const data = snap.val();
  if (!data) return;

  // Self-heal abandoned/stale ringing states (e.g. caller closed browser or tablet ran out of battery mid-ring)
  if (data.status === 'ringing_nana' || data.status === 'calling_family') {
    const maxRingMs = Math.max(90000, ((Number(settings.ringDurationSec) || 60) + 30) * 1000);
    const ts = Number(data.timestamp || 0);
    if (!ts || (Date.now() - ts) > maxRingMs) {
      runTransaction(refs.callState, cur => {
        if (!cur || cur.status === 'idle') return cur;
        if (Number(cur.timestamp || 0) !== ts) return;
        return { status: 'idle', timestamp: Date.now() };
      }).catch(() => {});
      return;
    }
  }

  const prevStatus = state.currentState;
  const prevTargetId = state.callSnap?.targetId;
  state.callSnap = data;
  state.currentState = data.status;
  state.lastActivityOrCallMs = Date.now();
  if (role === 'nana') hooks.syncBatteryUI?.();

  if (role === 'nana' && state.settingsLoaded && !settings.callingEnabled && data.status !== 'idle') {
    stopRingingUI();
    set(refs.callState, { status: 'idle', timestamp: Date.now() });
    return;
  }

  if (role === 'family') hooks.refreshFamilyPresence?.();

  const isActiveNanaTab = role === 'nana' && (isRealAndroidTablet || TEST_MODE || didManuallyInitiateOrAnswerOnThisTab);
  const isActiveFamilyTab = role === 'family' && didManuallyInitiateOrAnswerOnThisTab && (!data.familyTabId || data.familyTabId === CLIENT_TAB_ID);

  if (data.status === 'idle') {
    clearTimeout(jitterHoldTimer);
    if ($('end-call-confirm-modal')) $('end-call-confirm-modal').style.display = 'none';
    flushNanaCallEndedDiag();
  } else if (isActiveNanaTab || isActiveFamilyTab) {
    closeAllNanaChatAndPopupOverlays();
    if (role === 'nana') {
      if (state.isRadioPlaying) window.stopRadioAndSync(true);
      if ($('video-screen')?.classList.contains('active')) {
        state.returnToVideoAfterCall = true;
      }
      if ($('patience-screen')?.classList.contains('active')) {
        state.returnToPatienceAfterCall = true;
        hooks.cancelPatienceInteraction?.();
      }
      hooks.pauseVideo?.('incoming_call');
      if (data.status === 'connected') {
        silenceAllBackgroundMediaOnTablet();
      }
    }
  }

  if (role === 'nana') {
    if (data.status && data.status !== 'idle') hideNoAnswerScreen();
    if (data.status === 'connected') {
      pendingOutboundCall = null;
      if (!nanaCallConnectedAtMs) nanaCallConnectedAtMs = Date.now();
      hooks.resetNanaRestlessnessCalls?.();
      if (!activeCallConnectedAtMs) {
        activeCallConnectedAtMs = Date.now();
        activeCallPartnerId = data.callerId === 'nana' ? data.targetId : data.callerId;
      }
    } else if (data.status === 'idle') {
      if (pendingOutboundCall) {
        const unanswered = pendingOutboundCall;
        pendingOutboundCall = null;
        recordUnansweredNanaCall(unanswered, data.declinedBy ? 'declined' : (Date.now() - nanaCancelledOwnCallAtMs < 2500 ? 'cancelled' : 'no_answer'));
        if (data.declinedBy || (Date.now() - unanswered.startedAt >= 5000)) {
          hooks.reportNanaRestlessnessEvent?.('call', unanswered.targetName);
        }
      }
      if (activeCallConnectedAtMs) {
        const endedAt = Date.now();
        const durationSec = Math.round((endedAt - activeCallConnectedAtMs) / 1000);
        const partnerId = activeCallPartnerId || 'family';
        const startedAt = activeCallConnectedAtMs;
        const wasMediaConnected = hadRemoteMediaInCurrentCall;
        activeCallConnectedAtMs = null;
        activeCallPartnerId = null;
        hadRemoteMediaInCurrentCall = false;
        if (wasMediaConnected && durationSec >= 15) {
          const partnerName = FAMILY_NAMES[partnerId] || resolveMemberById(partnerId).name || 'Family';
          if (partnerId && partnerId !== 'nana' && partnerId !== 'family') {
            touchMemberLastCallAt(partnerId);
            remove(ref(db, `${basePath}/nanaCallAttempts/${partnerId}`)).catch(() => {});
          }
          push(refs.callHistory, {
            partnerId,
            partnerName,
            connected: true,
            startedAt,
            endedAt,
            durationSec
          }).catch(() => {});
        }
      }
    }

    const act = isActiveNanaTab;
    if (data.status === 'ringing_nana') {
      const caller = resolveMemberById(data.callerId, data.callerName);
      const ringSig = `${data.callerId || ''}_${data.timestamp || ''}`;
      if (isRealAndroidTablet && isCurrentlyInNightWindow() && settings.nightBlockCalls) {
        if (lastNightBlockedRingSig !== ringSig) {
          lastNightBlockedRingSig = ringSig;
          incrementMissedCallForMember(caller.id);
        }
        executeEndCallCleanup();
        return;
      }
      if (!act) return;

      // Report back to the caller's phone that Nana's tablet is awake and ringing out loud!
      if (!data.nanaRingingConfirmedAt) {
        update(refs.callState, { nanaRingingConfirmedAt: Date.now() }).catch(() => {});
      }

      // Avoid restarting ringtone/TTS/timers when nanaRingingConfirmedAt echoes back on the same call
      if (activeIncomingRingSig === ringSig && $('ringing-screen')?.classList.contains('active')) {
        return;
      }
      activeIncomingRingSig = ringSig;
      ringingScreenShownAtMs = Date.now();

      // Silence any radio or video before playing the ringtone
      silenceAllBackgroundMediaOnTablet();

      // 1. Force Night Dimmer & Brightness Overlay completely out of the way so 1st tap ALWAYS answers
      if ($('night-dimmer')) $('night-dimmer').style.display = 'none';
      if ($('brightness-overlay')) {
        $('brightness-overlay').style.opacity = '0';
        $('brightness-overlay').style.pointerEvents = 'none';
      }
      window.wakeFromNightMode?.();
      window.wakeScreenAndResetDimTimer?.();

      const rVol = Number(settings.ringVolume) || 85;

      const img = $('caller-photo');
      img.onerror = () => { img.src = caller.fallback; };
      img.src = caller.photo;
      $('caller-title').innerText = `${caller.name} is calling!`;
      showScreen('ringing-screen');
      stopRingingUI();
      playSelectedRingtoneAudio(settings.ringtone, rVol);

      if (settings.autoAnswer === true) {
        speakMsg(`${caller.spokenName} is calling you. Connecting automatically.`, false, rVol / 100);
        clearTimeout(autoAnswerTimeout);
        autoAnswerTimeout = setTimeout(() => { if (state.currentState === 'ringing_nana') window.answerCallAsNana(true); }, 10000);
      } else {
        speakMsg(`${caller.spokenName} is calling you. Touch anywhere on the screen to answer.`, false, rVol / 100);
      }
      ringInterval = setInterval(() => {
        playSelectedRingtoneAudio(settings.ringtone, rVol);
        if (settings.autoAnswer === true) {
          speakMsg(`${caller.spokenName} is calling you. Connecting automatically.`, false, rVol / 100);
        } else {
          speakMsg(`${caller.spokenName} is calling you. Touch anywhere on the screen to answer.`, false, rVol / 100);
        }
      }, 6000);
      clearTimeout(incomingRingTimeout);
      incomingRingTimeout = setTimeout(async () => {
        if (state.currentState === 'ringing_nana') {
          await incrementMissedCallForMember(caller.id);
          await executeEndCallCleanup();
        }
      }, (Number(settings.ringDurationSec) || 60) * 1000);
    } else if (data.status === 'connected') {
      activeIncomingRingSig = null;
      if ($('night-dimmer')) $('night-dimmer').style.display = 'none';
      if ($('brightness-overlay')) {
        $('brightness-overlay').style.opacity = '0';
        $('brightness-overlay').style.pointerEvents = 'none';
      }
      window.wakeScreenAndResetDimTimer?.();
      clearTimeout(outboundTimeout);
      clearTimeout(incomingRingTimeout);
      clearTimeout(autoAnswerTimeout);
      stopTelegramRingBurst();
      silenceAllBackgroundMediaOnTablet();
      const partnerId = data.callerId === 'nana' ? data.targetId : data.callerId;
      if (partnerId && act) clearMissedCallsForMember(partnerId);
      if (act) { showScreen('call-screen'); joinDailyRoom(); }
      else showScreen('grid-screen');
    } else if (data.status === 'idle') {
      activeIncomingRingSig = null;
      clearTimeout(outboundTimeout);
      clearTimeout(incomingRingTimeout);
      clearTimeout(autoAnswerTimeout);
      stopTelegramRingBurst();
      stopRingingUI();
      destroyDailyRoom();
      if (prevStatus === 'calling_family' && data.declinedBy && (Date.now() - nanaCancelledOwnCallAtMs > 2500)) {
        const targetMember = resolveMemberById(prevTargetId || data.declinedBy);
        speakMsg(`Sorry, ${targetMember.spokenName} is busy right now.`);
        showNoAnswerScreen(targetMember, true);
      }
      if (state.returnToVideoAfterCall) {
        state.returnToVideoAfterCall = false;
        showScreen('video-screen');
        hooks.openVideoScreen?.();
      } else if (state.returnToPatienceAfterCall) {
        state.returnToPatienceAfterCall = false;
        hooks.openPatienceScreen?.();
      } else if (!state.isRadioPlaying && !$('video-screen')?.classList.contains('active') && !$('patience-screen')?.classList.contains('active')) {
        showScreen('grid-screen');
      }
      window.wakeScreenAndResetDimTimer?.();
      updateClock();
      window.refreshNanaQuestionPopup?.();
    }
  } else {
    const isMyCall = (data.callerId === activeFamilyMember.id || data.targetId === activeFamilyMember.id);
    if (data.status === 'calling_family' && data.targetId === activeFamilyMember.id) {
      showScreen('family-pickup-screen');
    } else if (data.status === 'connected' && isMyCall && isActiveFamilyTab) {
      showScreen('call-screen');
      joinDailyRoom();
    } else if (data.status === 'ringing_nana' && isMyCall && isActiveFamilyTab) {
      showScreen('call-screen');
      setCallStatusPill(data.nanaRingingConfirmedAt ? '🔊 Ringing Nana...' : '🔔 Calling Nana...');
      joinDailyRoom();
      const b = $('call-connecting-banner');
      if (b) {
        b.style.display = 'block';
        b.innerText = data.nanaRingingConfirmedAt
          ? '🔊 Ringing out loud on Nana\'s tablet! Waiting for her to answer...'
          : '🔔 Calling Nana\'s tablet...';
      }
    } else {
      const missedRing = (prevStatus === 'ringing_nana' && data.status === 'idle' && isActiveFamilyTab && (Date.now() - familyEndedOwnCallAtMs > 2500));
      if (callObject || isJoiningOrInRoom) destroyDailyRoom();
      showScreen('family-screen');
      if (missedRing) {
        setTimeout(() => {
          alert("Nana didn't answer this time. You can try again later or leave a message in Family Chat.");
        }, 120);
      }
    }
  }
});

// --- 8. INITIALIZATION ---
if (role === 'family') {
  if ($('family-greeting')) $('family-greeting').innerText = `Call Nana (as ${activeFamilyMember.name})`;
  const img = $('family-self-photo');
  if (img) {
    img.onerror = () => { img.src = activeFamilyMember.fallback; };
    img.src = activeFamilyMember.photo;
  }
  if ($('telegram-link-btn')) $('telegram-link-btn').href = `https://t.me/${CONFIG.telegramBotUsername}?start=${activeFamilyMember.id}_${SERVICE_TOKEN}`;
  if ($('family-controls-btn')) $('family-controls-btn').style.display = isAdminFamilyMember ? 'inline-block' : 'none';
  if ($('in-call-settings-btn')) $('in-call-settings-btn').style.display = isAdminFamilyMember ? 'inline-block' : 'none';
  window.syncConnectedFamilyFromTelegram();
  showScreen(autoAnswerFromTelegram ? 'family-pickup-screen' : 'family-screen');
} else {
  renderContacts(state.connectedMemberIds);
  window.syncConnectedFamilyFromTelegram();
  showScreen('grid-screen');
  let clockTickCount = 0;
  setInterval(() => {
    clockTickCount++;
    const isDimmedIdle = document.body.classList.contains('screen-dimmed') && $('night-dimmer')?.style.display !== 'flex';
    if ((NanaCore.isLowPowerMode() || isDimmedIdle) && clockTickCount % 3 !== 0) return;
    updateClock();
  }, 10000);
  updateClock();
  window.wakeScreenAndResetDimTimer?.();

  // Bind instant feather-touch (pointerdown) onto Nana's primary nav pills and confirmation buttons
  document.querySelectorAll('.nav-pill-btn[onclick], #confirm-modal .confirm-btn, #no-answer-modal .confirm-btn, #nana-question-modal .q-giant-choice, #radio-screen button[onclick], #message-ticker-bar, #ringing-screen[onclick], #outbound-cancel-btn[onclick], #night-dimmer[onclick]').forEach(btn => {
    const orig = btn.onclick;
    if (typeof orig !== 'function') return;
    btn.onclick = null;
    btn.removeAttribute('onclick');
    NanaCore.bindFeatherTap(btn, (ev) => orig.call(btn, ev), { instant: true });
  });
  NanaCore.bindFeatherTap($('confirm-photo'), () => window.executeConfirmedCall(), { instant: false, maxMovePx: 36 });
}

if (!document.querySelector('.screen.active')) {
  showScreen(role === 'family' ? 'family-screen' : 'grid-screen');
}