import {
  $, NanaCore, esc, EXPECTED_PIN_HASH, sha256Hex,
  set, update, remove, push, onValue, runTransaction, serverTimestamp, onDisconnect, query, limitToLast, goOffline, goOnline
} from "./nana-core.js?v=2.9.55";

const {
  CONFIG, SERVICE_TOKEN, PORTAL_NODE_ID,
  role, activeFamilyMember, isAdminFamilyMember, FAMILY_NAMES, db, refs, settings, state, hooks, isBatteryVoiceCurrentlyMuted
} = NanaCore;

const PAGE_LOAD_MS = Date.now();
const getNowMs = () => (typeof NanaCore.serverNow === 'function' ? NanaCore.serverNow() : Date.now());
let lastTouchWriteMs = 0;
let webBatteryObj = null;
let cachedBatteryLevel = null;
let cachedIsCharging = null;
let alertsLoaded = false;
let firebaseConnected = false;
let prevPresenceReady = (role !== 'nana');
let bootPrevPresence = null;
let bootAbruptDeathChecked = false;
let batteryAlertTxInFlight = false;
// Family pages only (see setFamilyStatusFresh)
let familyConnected = false;
let familyStatusFresh = false;
let familyCannotConnect = false;
let familyFreshTimer = null;
let familyConnectTimer = null;

const STAFF_BTN_HTML = '🏥 Staff <small>(HOLD)</small>';

async function postSystemFamilyChatAlert(text) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return false;
  // Telegram group only — never clutter Nana's Family Chat feed with technical tablet status messages
  if (CONFIG?.googleScriptUrl && SERVICE_TOKEN) {
    try {
      const res = await fetch(CONFIG.googleScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          secret: SERVICE_TOKEN,
          portalNode: PORTAL_NODE_ID,
          action: 'system_alert',
          text: cleanText
        })
      });
      return !!res?.ok;
    } catch (_) {
      return false;
    }
  }
  return false;
}

let prevTgAlertCharging = null;
let prevTgAlertBatteryLevel = null;
let lastObservedUnpluggedAtMs = 0;

function evaluateExtraTelegramBatteryAlerts(level, charging) {
  if (role !== 'nana' || NanaCore.isTelemetryPaused?.()) return;
  if (!firebaseConnected || !state.settingsLoaded || !alertsLoaded || !prevPresenceReady) return;
  if (settings.batteryChatAlertsEnabled === false) {
    prevTgAlertCharging = charging;
    prevTgAlertBatteryLevel = level;
    return;
  }

  const prevCh = prevTgAlertCharging;
  const prevLvl = prevTgAlertBatteryLevel;
  prevTgAlertCharging = charging;
  prevTgAlertBatteryLevel = level;
  if (charging === false && prevCh !== false) {
    lastObservedUnpluggedAtMs = Date.now();
  }

  // Skip first observation on boot so restarting doesn't fire false transition alerts
  if (prevCh === null || prevLvl === null) return;

  const fireWithCooldown = (alertKey, cooldownMs, msgText) => {
    let shouldPost = false;
    runTransaction(refs.alerts, current => {
      shouldPost = false;
      const cur = (current && typeof current === 'object') ? { ...current } : {};
      if (Date.now() - (Number(cur[alertKey]) || 0) < cooldownMs) return;
      shouldPost = true;
      return { ...cur, [alertKey]: Date.now() };
    }).then(txRes => {
      if (txRes.committed && shouldPost) {
        return postSystemFamilyChatAlert(msgText);
      }
    }).catch(() => {});
  };

  // Optional plug/unplug alerts (OFF by default; ignore 90%+ trickle-charge top-off flickers)
  if (prevCh === true && charging === false && settings.tgAlertUnplugged === true && level < 95) {
    fireWithCooldown('lastUnpluggedAlertAt', 180000, `🔌⚠️ Nana's tablet was unplugged (Battery: ${level}%)`);
  } else if (
    prevCh === false &&
    charging === true &&
    settings.tgAlertPluggedIn === true &&
    level < 90 &&
    (Date.now() - lastObservedUnpluggedAtMs >= 60000)
  ) {
    fireWithCooldown('lastPluggedInAlertAt', 180000, `🔌✅ Nana's tablet is plugged back in and charging (Battery: ${level}%)`);
  }

  const crossed50Down = prevLvl > 50 && level <= 50;
  const crossed50Up = prevLvl < 50 && level >= 50;
  if ((crossed50Down || crossed50Up) && settings.tgAlertBattery50 !== false) {
    const chTxt = charging ? '🔌 Charging' : '⚠️ Unplugged';
    fireWithCooldown('lastBatt50AlertAt', 900000, `🔋 Nana's tablet battery is at ${level}% (${chTxt})`);
  }

  if (charging === true && settings.tgAlertPluggedDrainEnabled !== false) {
    const pluggedThresh = Math.max(0, Number(settings.lowPowerPluggedThresholdPct ?? 40) || 0);
    if (pluggedThresh > 0 && prevLvl > pluggedThresh && level <= pluggedThresh) {
      fireWithCooldown(
        'lastPluggedDrainAlertAt',
        4 * 60 * 60 * 1000,
        `⚠️🔋 Nana's tablet is plugged in, but battery has dropped to ${level}% — automatic Battery Saver is now ON. The charger or cable may need checking.`
      );
    }
  }
}

function evaluateNanaBatteryChatAlerts() {
  if (role !== 'nana' || batteryAlertTxInFlight) return;
  if (NanaCore.isTelemetryPaused?.()) return;
  if (!firebaseConnected || !state.settingsLoaded || !alertsLoaded || !prevPresenceReady) return;
  if (settings.batteryChatAlertsEnabled === false) {
    bootAbruptDeathChecked = true;
    return;
  }
  if (cachedBatteryLevel === null || typeof cachedIsCharging !== 'boolean') return;

  const level = Math.round(cachedBatteryLevel);
  const charging = !!cachedIsCharging;
  evaluateExtraTelegramBatteryAlerts(level, charging);
  const alerts = state.alertsSnap || {};
  const now = Date.now();

  let abruptCandidate = false;
  if (!bootAbruptDeathChecked) {
    const prevLastPing = Number(bootPrevPresence?.lastPing || 0);
    const prevBatt = bootPrevPresence?.batteryLevel != null ? Number(bootPrevPresence.batteryLevel) : null;
    const prevCharging = bootPrevPresence?.isCharging;
    const offlineGapMs = prevLastPing > 0 ? (PAGE_LOAD_MS - prevLastPing) : 0;
    const isAbruptLowBatteryDeath = !alerts.batteryOutActive
      && prevCharging === false
      && prevBatt !== null
      && prevBatt <= 15
      && offlineGapMs > 180000
      && (now - (Number(alerts.backOnlineSentAt) || 0) > 300000);
    if (isAbruptLowBatteryDeath) {
      abruptCandidate = (charging || level > 6);
    } else {
      bootAbruptDeathChecked = true;
    }
  }

  // 1. Back online notification (after battery-out or abrupt low-battery shutdown)
  if ((alerts.batteryOutActive === true || abruptCandidate) && (charging || level > 6)) {
    batteryAlertTxInFlight = true;
    let postKind = null;
    runTransaction(refs.alerts, current => {
      postKind = null;
      const cur = (current && typeof current === 'object') ? { ...current } : {};
      const curOut = !!cur.batteryOutActive;
      const lastBack = Number(cur.backOnlineSentAt || 0);
      if (!curOut && !abruptCandidate) return;
      if (!curOut && (Date.now() - lastBack < 300000)) return;
      postKind = curOut ? 'marked' : 'abrupt';
      return {
        ...cur,
        batteryOutActive: false,
        backOnlineSentAt: Date.now(),
        backOnlineSource: 'tablet',
        backOnlineLevel: level,
        backOnlineCharging: charging
      };
    }).then(txRes => {
      bootAbruptDeathChecked = true;
      if (txRes.committed && postKind) {
        const chTxt = charging ? '🔌 Charging' : '⚠️ Unplugged';
        const msgText = postKind === 'marked'
          ? `✅🔋 Nana's tablet is back online! (Battery: ${level}% • ${chTxt})`
          : `✅🔋 Nana's tablet is back online after running out of battery! (Battery: ${level}% • ${chTxt})`;
        return postSystemFamilyChatAlert(msgText);
      }
    }).catch(() => {}).finally(() => {
      batteryAlertTxInFlight = false;
    });
    return;
  }

  // 2. Critically low battery alert before tablet powers off (<= 5% and unplugged)
  if (!charging && level <= 5 && !alerts.batteryOutActive && (now - (Number(alerts.backOnlineSentAt) || 0) > 120000)) {
    batteryAlertTxInFlight = true;
    let shouldPost = false;
    runTransaction(refs.alerts, current => {
      shouldPost = false;
      const cur = (current && typeof current === 'object') ? { ...current } : {};
      if (cur.batteryOutActive) return;
      if (Date.now() - (Number(cur.backOnlineSentAt) || 0) < 120000) return;
      shouldPost = true;
      return {
        ...cur,
        batteryOutActive: true,
        batteryOutSentAt: Date.now(),
        batteryOutSource: 'tablet',
        batteryOutLevel: level
      };
    }).then(txRes => {
      if (txRes.committed && shouldPost) {
        return postSystemFamilyChatAlert(`🪫 Nana's tablet battery has nearly run out (${level}%) and may switch off — please plug in the charger.`);
      }
    }).catch(() => {}).finally(() => {
      batteryAlertTxInFlight = false;
    });
  }
}

function evaluateFamilyBatteryChatAlerts() {
  if (role !== 'family' || batteryAlertTxInFlight || !familyStatusFresh) return;
  if (NanaCore.isTelemetryPaused?.()) return;
  if (!state.settingsLoaded || !alertsLoaded) return;
  if (settings.batteryChatAlertsEnabled === false) return;

  const p = state.presenceSnap || {};
  const lastPing = Number(p.lastPing || 0);
  if (!lastPing) return;

  const now = Date.now();
  const lastSeenMs = Math.max(lastPing, Number(p.lastConnectedAt || 0));
  const silenceSec = Math.floor((now - lastSeenMs) / 1000);
  const isOffline = (p.online === false) || (silenceSec > 75);
  const sustainedDeadOffline = silenceSec >= 180 && (p.online === false || silenceSec >= 300);
  const batt = p.batteryLevel != null ? Number(p.batteryLevel) : null;
  const charging = !!p.isCharging;
  const alerts = state.alertsSnap || {};

  // 1. Tablet is sustainably offline with dead/critically low unplugged battery
  // Must have been seen AFTER the last back-online alert so a stale/frozen 0% presence never re-fires
  if (isOffline && sustainedDeadOffline && lastSeenMs > Number(alerts.backOnlineSentAt || 0) && batt !== null && !charging && (batt <= 6 || (batt <= 14 && silenceSec > 600))) {
    if (!alerts.batteryOutActive && (now - (Number(alerts.backOnlineSentAt) || 0) > 300000)) {
      batteryAlertTxInFlight = true;
      let shouldPost = false;
      runTransaction(refs.alerts, current => {
        shouldPost = false;
        const cur = (current && typeof current === 'object') ? { ...current } : {};
        if (cur.batteryOutActive) return;
        if (Date.now() - (Number(cur.backOnlineSentAt) || 0) < 300000) return;
        shouldPost = true;
        return {
          ...cur,
          batteryOutActive: true,
          batteryOutSentAt: Date.now(),
          batteryOutSource: 'family',
          batteryOutLevel: batt
        };
      }).then(txRes => {
        if (txRes.committed && shouldPost) {
          return postSystemFamilyChatAlert(`🪫 Nana's tablet appears to have run out of battery (last seen at ${batt}%) and is offline.`);
        }
      }).catch(() => {}).finally(() => {
        batteryAlertTxInFlight = false;
      });
    }
    return;
  }

  // 2. Fallback back-online alert if tablet came back online >45s ago and alerts.batteryOutActive is still set
  if (!isOffline && silenceSec < 60 && alerts.batteryOutActive === true && (charging || (batt !== null && batt > 6))) {
    const connAgeMs = p.lastConnectedAt ? (now - Number(p.lastConnectedAt)) : 999999;
    const outAgeMs = now - (Number(alerts.batteryOutSentAt) || 0);
    if (connAgeMs > 45000 && outAgeMs > 45000) {
      batteryAlertTxInFlight = true;
      let shouldPost = false;
      runTransaction(refs.alerts, current => {
        shouldPost = false;
        const cur = (current && typeof current === 'object') ? { ...current } : {};
        if (!cur.batteryOutActive) return;
        shouldPost = true;
        return {
          ...cur,
          batteryOutActive: false,
          backOnlineSentAt: Date.now(),
          backOnlineSource: 'family',
          backOnlineLevel: batt,
          backOnlineCharging: charging
        };
      }).then(txRes => {
        if (txRes.committed && shouldPost) {
          const chTxt = charging ? '🔌 Charging' : '⚠️ Unplugged';
          const battPart = batt != null ? `${batt}% • ` : '';
          return postSystemFamilyChatAlert(`✅🔋 Nana's tablet is back online! (Battery: ${battPart}${chTxt})`);
        }
      }).catch(() => {}).finally(() => {
        batteryAlertTxInFlight = false;
      });
    }
  }
}

// --- 1B. REPEAT UNANSWERED-CALL GENTLE FAMILY HEADS-UP ---
const restlessnessEvents = { call: [] };
function reportNanaRestlessnessEvent(kind, detail = '') {
  if (kind !== 'call') return; // Only alert on unanswered call attempts (chat messages are already visible in Telegram)
  if (role !== 'nana' || NanaCore.isTelemetryPaused?.()) return;
  if (settings.restlessnessAlertsEnabled === false) return;
  if (!firebaseConnected || !state.settingsLoaded) return;

  const now = Date.now();
  const hr = new Date(now).getHours();
  if (settings.restlessnessEveningOnly === true) {
    const startHr = Number(settings.eveningCalmStartHour ?? 16);
    if (hr < startHr || hr >= 22) return;
  }

  const bucket = restlessnessEvents.call;
  const windowMin = Math.max(5, Number(settings.restlessnessWindowMin ?? 15) || 15);
  const windowMs = windowMin * 60000;
  const threshold = Math.max(2, Number(settings.restlessnessThreshold ?? 3) || 3);
  const cooldownMs = Math.max(15, Number(settings.restlessnessCooldownMin ?? 45) || 45) * 60000;

  bucket.push({ ts: now, name: String(detail || '').trim() });
  while (bucket.length && (now - bucket[0].ts > windowMs)) bucket.shift();
  if (bucket.length < threshold) return;

  const count = bucket.length;
  const triedNames = Array.from(new Set(bucket.map(e => e.name).filter(Boolean)));
  const triedNote = triedNames.length ? ` (tried ${triedNames.join(', ')})` : '';
  let shouldPost = false;
  runTransaction(refs.alerts, current => {
    shouldPost = false;
    const cur = (current && typeof current === 'object') ? { ...current } : {};
    const lastSent = Number(cur.lastRestlessnessAlertAt || 0);
    if (Date.now() - lastSent < cooldownMs) return;
    shouldPost = true;
    return { ...cur, lastRestlessnessAlertAt: Date.now(), lastRestlessnessKind: 'call' };
  }).then(txRes => {
    if (txRes.committed && shouldPost) {
      const msg = `💛 Gentle heads-up: Nana has tried calling ${count} times in the last ${windowMin} mins without getting through${triedNote}. A quick call back or voice note could really help.`;
      bucket.length = 0;
      return postSystemFamilyChatAlert(msg);
    }
  }).catch(() => {});
}
hooks.reportNanaRestlessnessEvent = reportNanaRestlessnessEvent;
hooks.resetNanaRestlessnessCalls = () => { restlessnessEvents.call.length = 0; };

onValue(refs.alerts, snap => {
  state.alertsSnap = snap.val() || {};
  alertsLoaded = true;
  if (role === 'nana') evaluateNanaBatteryChatAlerts();
  else evaluateFamilyBatteryChatAlerts();
});
hooks.onSettingsChanged.push(() => {
  if (role === 'nana') {
    syncUnpluggedBannerAndVoice(cachedBatteryLevel, cachedIsCharging);
    evaluateNanaBatteryChatAlerts();
  } else {
    updateFamilyPresenceBanner();
    evaluateFamilyBatteryChatAlerts();
  }
});

// --- 1. TOP 62PX NO-TOUCH ORIENTATION BANNER & DISCREET STAFF BUTTON ---
if (role === 'nana') {
  let lastOrientationBannerText = '';
  let lastOrientationTickMs = 0;
  const updateTopOrientationBanner = (force = false) => {
    const nowMs = Date.now();
    if (!force && NanaCore.isLowPowerMode?.() && (nowMs - lastOrientationTickMs < 29000)) return;
    lastOrientationTickMs = nowMs;

    const topBar = $('nana-top-orientation-bar');
    if (!topBar) return;
    const now = new Date();
    const hr = now.getHours();
    let period = '🌙 Night';
    if (hr >= 5 && hr < 12) period = '☀️ Morning';
    else if (hr >= 12 && hr < 17) period = '🌤️ Afternoon';
    else if (hr >= 17 && hr < 21) period = '🌆 Evening';

    const dayName = now.toLocaleDateString('en-GB', { weekday: 'long' });
    const dateStr = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
    const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();

    const nextText = `${period} • ${dayName} ${dateStr} • ${timeStr}`;
    if (nextText !== lastOrientationBannerText) {
      lastOrientationBannerText = nextText;
      topBar.textContent = nextText;
    }
    ensureCornerStaffAccessBtn();
  };

  updateTopOrientationBanner(true);
  setInterval(() => {
    if ($('night-dimmer')?.style.display === 'flex') return;
    updateTopOrientationBanner(false);
  }, 10000);
}

function attachStaffHoldHandler(btn) {
  if (!btn || btn.dataset.holdWired === '1') return;
  btn.dataset.holdWired = '1';
  btn.title = 'Hold for 2 seconds for Care Home Staff Controls';
  let holdTimer = null;
  let activePointerId = null;
  const cancelHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (activePointerId !== null) {
      try {
        if (btn.hasPointerCapture?.(activePointerId)) btn.releasePointerCapture(activePointerId);
      } catch (_) {}
      activePointerId = null;
    }
    btn.classList.remove('is-holding');
  };
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener('pointerdown', (e) => {
    if (e.isPrimary === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    cancelHold();
    activePointerId = e.pointerId;
    try { btn.setPointerCapture?.(e.pointerId); } catch (_) {}
    // Force reflow so the 2s CSS fill animation restarts cleanly on every hold
    void btn.offsetWidth;
    btn.classList.add('is-holding');
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (activePointerId !== null) {
        try {
          if (btn.hasPointerCapture?.(activePointerId)) btn.releasePointerCapture(activePointerId);
        } catch (_) {}
        activePointerId = null;
      }
      btn.classList.remove('is-holding');
      window.openCareHomeStaffGate?.();
    }, 2000);
  });
  ['pointerup', 'pointercancel'].forEach(evt => {
    btn.addEventListener(evt, (e) => {
      if (activePointerId !== null && e.pointerId !== activePointerId) return;
      cancelHold();
    });
  });
  btn.addEventListener('pointerleave', (e) => {
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    try {
      if (btn.hasPointerCapture?.(e.pointerId)) return;
    } catch (_) {}
    cancelHold();
  });
}

// Discreet "🏥 Staff" button placed inside the tappable header bar (below the top 52px/62px kiosk touch-blocker)
function ensureCornerStaffAccessBtn() {
  if (role !== 'nana') return;

  // Remove any legacy fixed button that was inside the top 0..52px untappable blocker
  const existing = $('nana-corner-staff-btn');
  if (existing && existing.parentElement === document.body) {
    existing.remove();
  }

  const headerPills = document.querySelector('#grid-screen .header-pills');
  if (headerPills) {
    let homeStaffBtn = $('nana-corner-staff-btn');
    if (!homeStaffBtn) {
      homeStaffBtn = document.createElement('button');
      homeStaffBtn.id = 'nana-corner-staff-btn';
      homeStaffBtn.type = 'button';
      homeStaffBtn.className = 'staff-pill';
      homeStaffBtn.innerHTML = STAFF_BTN_HTML;
      const gear = headerPills.querySelector('.gear-pill');
      headerPills.insertBefore(homeStaffBtn, gear || null);
    }
    attachStaffHoldHandler(homeStaffBtn);
  }

  // Also ensure a 2s-hold "🏥 Staff" pill is available on Radio, Video, Patience, and Family Chat headers (all >= 68px from top)
  ['#radio-screen .nana-top-nav', '#video-screen .nana-top-nav', '#patience-screen .nana-top-nav', '#bulletin-modal .tg-header'].forEach(sel => {
    const nav = document.querySelector(sel);
    if (!nav) return;
    let b = nav.querySelector('.staff-pill');
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.className = 'staff-pill';
      b.innerHTML = STAFF_BTN_HTML;
      nav.appendChild(b);
    }
    attachStaffHoldHandler(b);
  });
}

// --- 2. TAPPABLE "PLEASE PLUG IN" BANNER (BELOW TOP 62PX BLOCKER) & CARE HOME ("CANFORD") GATE ---
function positionUnpluggedBannerOverRadioAndVideo() {
  if (role !== 'nana') return;
  const banner = $('nana-unplugged-warning-banner');
  if (!banner || banner.style.display === 'none') return;

  let navSel = '#grid-screen .header-bar';
  if ($('bulletin-modal')?.style.display === 'flex') navSel = '#bulletin-modal .tg-header';
  else if ($('radio-screen')?.classList.contains('active')) navSel = '#radio-screen .nana-top-nav';
  else if ($('video-screen')?.classList.contains('active')) navSel = '#video-screen .nana-top-nav';
  else if ($('patience-screen')?.classList.contains('active')) navSel = '#patience-screen .nana-top-nav';

  const nav = document.querySelector(navSel);
  const chatBtn = nav?.querySelector('.chat-pill-x');
  const radioBtn = nav?.querySelector('.radio-pill-x');
  const videoBtn = nav?.querySelector('.video-pill-x');
  const staffOrGearBtn = nav?.querySelector('.staff-pill') || nav?.querySelector('.gear-pill');

  const vw = window.innerWidth || 1024;
  const chatRect = chatBtn?.getBoundingClientRect();
  const radioRect = radioBtn?.getBoundingClientRect();
  const videoRect = videoBtn?.getBoundingClientRect();
  const rightBtnRect = staffOrGearBtn?.getBoundingClientRect();
  if (!nav || (!(chatRect?.width > 0) && !(radioRect?.width > 0) && !(videoRect?.width > 0))) return;

  const afterChatLeft = (chatRect && chatRect.width > 0) ? Math.ceil(chatRect.right + 8) : Math.round(vw * 0.45);
  let leftPx = (radioRect && radioRect.width > 0)
    ? Math.max(afterChatLeft, Math.floor(radioRect.left))
    : afterChatLeft;

  let rightEdgePx = vw - 10;
  if (navSel === '#grid-screen .header-bar' && rightBtnRect && rightBtnRect.width > 0) {
    const beforeRightBtn = Math.floor(rightBtnRect.left - 8);
    if (beforeRightBtn - leftPx >= 240) rightEdgePx = beforeRightBtn;
  } else if (videoRect && videoRect.width > 0) {
    rightEdgePx = Math.max(rightEdgePx, Math.ceil(videoRect.right));
  }

  rightEdgePx = Math.min(vw - 8, Math.max(leftPx + 180, rightEdgePx));
  const rightPx = Math.max(8, vw - rightEdgePx);

  const refRect = (radioRect && radioRect.height > 0) ? radioRect : videoRect;
  const topPx = (refRect && refRect.height > 0) ? Math.max(64, Math.floor(refRect.top - 2)) : 64;
  const minH = (refRect && refRect.height > 0) ? Math.max(44, Math.ceil(refRect.height + 4)) : 48;

  banner.style.top = `${topPx}px`;
  banner.style.left = `${leftPx}px`;
  banner.style.right = `${rightPx}px`;
  banner.style.transform = 'none';
  banner.style.width = 'auto';
  banner.style.maxWidth = 'none';
  banner.style.minHeight = `${minH}px`;
}

function ensureUnpluggedWarningBanner() {
  let banner = $('nana-unplugged-warning-banner');
  if (banner) return banner;

  banner = document.createElement('div');
  banner.id = 'nana-unplugged-warning-banner';
  banner.style.cssText = [
    'position:fixed',
    'top:64px',
    'left:50%',
    'right:10px',
    'min-height:46px',
    'z-index:138',
    'background:#991b1b',
    'color:#fef08a',
    'border:3px solid #fde047',
    'border-radius:14px',
    'padding:4px 8px 4px 10px',
    'font-size:clamp(0.78rem, 1.18vw, 1.02rem)',
    'font-weight:900',
    'line-height:1.15',
    'box-shadow:0 6px 20px rgba(0,0,0,0.85)',
    'display:none',
    'align-items:center',
    'justify-content:center',
    'gap:6px',
    'text-align:center',
    'flex-wrap:wrap',
    'pointer-events:auto'
  ].join(';');
  banner.innerHTML = `
    <span style="font-size:1.15rem;line-height:1;">🔌</span>
    <span id="nana-unplugged-warning-text">LOW POWER • PLUG IN CHARGER</span>
    <button id="nana-banner-staff-btn" type="button" style="pointer-events:auto;background:#1e293b;color:#fff;border:2px solid #fde047;border-radius:10px;padding:4px 8px;font-size:0.84rem;font-weight:900;white-space:nowrap;cursor:pointer;margin-left:2px;">
      🏥 Care Home
    </button>
  `;
  document.body.appendChild(banner);
  $('nana-banner-staff-btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    window.openCareHomeStaffGate();
  });
  window.addEventListener('resize', positionUnpluggedBannerOverRadioAndVideo);
  return banner;
}

// --- CARE HOME STAFF MODAL (10s "CANFORD" CONFIRMATION -> MUTE & ANDROID SETTINGS) ---
let careHomeCountdownTimer = null;
let careHomeUnlockedIdleTimer = null;
let careHomeTypedText = "";
let careHomeSecondsLeft = 10;

function resetCareHomeUnlockedIdleTimer() {
  clearTimeout(careHomeUnlockedIdleTimer);
  careHomeUnlockedIdleTimer = null;
  if ($('care-home-staff-modal')?.style.display === 'flex' && $('care-home-actions-step')?.style.display === 'flex') {
    careHomeUnlockedIdleTimer = setTimeout(() => {
      window.closeCareHomeStaffModal(false);
    }, 60000);
  }
}

function ensureCareHomeModal() {
  let modal = $('care-home-staff-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'care-home-staff-modal';
  modal.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:10060', 'background:rgba(9,13,22,0.94)',
    'display:none', 'flex-direction:column', 'align-items:center', 'justify-content:flex-start',
    'overflow-y:auto', 'padding:68px 20px 24px 20px', 'text-align:center', 'user-select:none'
  ].join(';');

  const rows = [
    ['1','2','3','4','5','6','7','8','9','0'],
    ['Q','W','E','R','T','Y','U','I','O','P'],
    ['A','S','D','F','G','H','J','K','L'],
    ['Z','X','C','V','B','N','M','⌫','CLR']
  ];

  const kbHtml = rows.map(row => `
    <div style="display:flex;gap:8px;justify-content:center;width:100%;">
      ${row.map(k => {
        const isAction = k === '⌫' || k === 'CLR';
        const bg = k === 'CLR' ? '#7f1d1d' : (k === '⌫' ? '#475569' : '#1e293b');
        const w = isAction ? 'flex:1.35;max-width:86px;' : 'flex:1;max-width:64px;';
        return `<button type="button" class="ch-key-btn" data-chkey="${k}" style="${w}min-width:0;height:50px;background:${bg};color:#fff;border:2px solid #94a3b8;border-radius:14px;font-size:clamp(1.05rem,3.6vw,1.4rem);font-weight:900;cursor:pointer;box-shadow:0 4px 10px rgba(0,0,0,0.45);padding:0;">${k}</button>`;
      }).join('')}
    </div>
  `).join('');

  modal.innerHTML = `
    <div style="background:#0f172a;border:4px solid #38bdf8;border-radius:26px;padding:22px 26px;max-width:800px;width:95vw;margin:auto;box-shadow:0 16px 45px rgba(0,0,0,0.9);">
      <!-- STEP 1: 10-SECOND "CANFORD" ANTI-TAMPER CONFIRMATION -->
      <div id="care-home-gate-step">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <div style="font-size:1.6rem;font-weight:900;color:#fef08a;">🏥 Care Home Staff Gate</div>
          <div id="care-home-timer-pill" style="background:#7f1d1d;color:#fef08a;border:2px solid #f87171;border-radius:12px;padding:6px 14px;font-size:1.2rem;font-weight:900;">
            ⏱️ 10s
          </div>
        </div>
        
        <div style="background:#1e293b;border:2px dashed #38bdf8;border-radius:16px;padding:12px 16px;margin-bottom:14px;">
          <div style="font-size:1.15rem;font-weight:800;color:#e2e8f0;margin-bottom:4px;">
            To confirm you are a staff member, simply type:
          </div>
          <div style="font-size:2.4rem;font-weight:900;color:#38bdf8;letter-spacing:4px;">
            CANFORD
          </div>
          <div style="font-size:0.92rem;font-weight:600;color:#94a3b8;">
            (Case does not matter — prevents Nana from accidentally accessing device settings)
          </div>
        </div>

        <div id="care-home-typed-box" style="height:56px;background:#020617;border:3px solid #38bdf8;border-radius:16px;display:flex;align-items:center;justify-content:center;font-size:2.1rem;font-weight:900;letter-spacing:6px;color:#4ade80;margin-bottom:14px;">
          _
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px;">
          ${kbHtml}
        </div>
        <button type="button" id="care-home-cancel-btn" style="background:#334155;color:#fff;border:2px solid #94a3b8;border-radius:14px;padding:12px 28px;font-size:1.15rem;font-weight:800;cursor:pointer;">
          ✖ Cancel & Return
        </button>
      </div>

      <!-- STEP 2: UNLOCKED CARE HOME CONTROLS (THANK YOU MESSAGE, MUTE & ANDROID SETTINGS) -->
      <div id="care-home-actions-step" style="display:none;flex-direction:column;gap:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div style="font-size:1.55rem;font-weight:900;color:#4ade80;">✅ Care Home Staff Controls</div>
          <div id="care-home-batt-pill" style="font-size:1.05rem;font-weight:800;color:#fef08a;"></div>
        </div>

        <!-- THANK YOU NOTE TO STAFF -->
        <div style="background:linear-gradient(135deg, rgba(22,101,52,0.4) 0%, rgba(30,58,138,0.4) 100%);border:3px solid #4ade80;border-radius:18px;padding:16px 20px;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,0.5);">
          <div style="font-size:1.35rem;font-weight:900;color:#fef08a;line-height:1.4;">
            "Thank you so much for everything you do, you're amazing. I hope you have a great day"
          </div>
        </div>

        <div style="background:#1e293b;border:2px solid #475569;border-radius:18px;padding:16px;text-align:left;">
          <div style="font-size:1.15rem;font-weight:900;color:#fef08a;margin-bottom:4px;">
            🔕 Mute "Please Plug In" Voice Alerts
          </div>
          <div id="care-home-mute-status" style="font-size:0.98rem;font-weight:700;color:#38bdf8;margin-bottom:12px;">
            Voice alerts are currently active
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            <button type="button" class="ch-mute-btn" data-mins="30" style="flex:1;min-width:120px;background:#0284c7;color:#fff;border:2px solid #7dd3fc;border-radius:14px;padding:14px 10px;font-size:1.1rem;font-weight:900;cursor:pointer;">🔇 Mute 30m</button>
            <button type="button" class="ch-mute-btn" data-mins="60" style="flex:1;min-width:120px;background:#0284c7;color:#fff;border:2px solid #7dd3fc;border-radius:14px;padding:14px 10px;font-size:1.1rem;font-weight:900;cursor:pointer;">🔇 Mute 1 Hour</button>
            <button type="button" class="ch-mute-btn" data-mins="120" style="flex:1;min-width:120px;background:#0284c7;color:#fff;border:2px solid #7dd3fc;border-radius:14px;padding:14px 10px;font-size:1.1rem;font-weight:900;cursor:pointer;">🔇 Mute 2 Hours</button>
            <button type="button" class="ch-mute-btn" data-mins="240" style="flex:1;min-width:120px;background:#0284c7;color:#fff;border:2px solid #7dd3fc;border-radius:14px;padding:14px 10px;font-size:1.1rem;font-weight:900;cursor:pointer;">🔇 Mute 4 Hours</button>
            <button type="button" class="ch-mute-btn" data-mins="0" style="flex:1;min-width:140px;background:#059669;color:#fff;border:2px solid #4ade80;border-radius:14px;padding:14px 10px;font-size:1.1rem;font-weight:900;cursor:pointer;">🔊 Unmute Now</button>
          </div>
        </div>

        <div style="background:#1e293b;border:2px solid #475569;border-radius:18px;padding:16px;text-align:left;">
          <div style="font-size:1.15rem;font-weight:900;color:#fef08a;margin-bottom:10px;">
            ⚙️ Tablet System & Wi-Fi Settings (Unlocks Kiosk for 5 Minutes)
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;">
            <button type="button" id="ch-open-wifi-btn" style="flex:1;min-width:200px;background:#0f766e;color:#fff;border:2px solid #5eead4;border-radius:14px;padding:14px 16px;font-size:1.15rem;font-weight:900;cursor:pointer;">
              📶 Open Wi-Fi Settings
            </button>
            <button type="button" id="ch-open-settings-btn" style="flex:1;min-width:200px;background:#4338ca;color:#fff;border:2px solid #a5b4fc;border-radius:14px;padding:14px 16px;font-size:1.15rem;font-weight:900;cursor:pointer;">
              ⚙️ Open Android Settings
            </button>
          </div>
        </div>

        <button type="button" id="care-home-close-btn" style="background:#dc2626;color:#fff;border:3px solid #fde047;border-radius:16px;padding:14px 24px;font-size:1.25rem;font-weight:900;cursor:pointer;">
          🔒 Re-Lock & Return to NanaPhone
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.addEventListener('pointerdown', resetCareHomeUnlockedIdleTimer, { passive: true });
  modal.querySelectorAll('.ch-key-btn').forEach(btn => {
    NanaCore.bindFeatherTap(btn, (ev) => {
      ev.stopPropagation();
      handleCareHomeKeyPress(btn.dataset.chkey);
    }, { instant: true });
  });

  // Respond on first touch: a slightly sliding finger counts as a scroll here and loses the click
  if ($('care-home-cancel-btn')) NanaCore.bindFeatherTap($('care-home-cancel-btn'), () => { NanaCore.swallowGhostClick(); window.closeCareHomeStaffModal(false); }, { instant: true });
  if ($('care-home-close-btn')) NanaCore.bindFeatherTap($('care-home-close-btn'), () => { NanaCore.swallowGhostClick(); window.closeCareHomeStaffModal(true); }, { instant: true });

  modal.querySelectorAll('.ch-mute-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      resetCareHomeUnlockedIdleTimer();
      const mins = Number(btn.dataset.mins) || 0;
      await window.muteBatteryVoiceForMinutesCareHome(mins);
      refreshCareHomeUnlockedUI();
    });
  });

  $('ch-open-wifi-btn')?.addEventListener('click', () => {
    window.closeCareHomeStaffModal(false);
    window.AndroidBridge?.unlockAdminForFiveMinutes?.();
    window.AndroidBridge?.openWifiSettings?.();
  });

  $('ch-open-settings-btn')?.addEventListener('click', () => {
    window.closeCareHomeStaffModal(false);
    window.AndroidBridge?.unlockAdminForFiveMinutes?.();
    window.AndroidBridge?.openAndroidSettings?.();
  });

  return modal;
}

function refreshCareHomeUnlockedUI() {
  const mutedUntil = Number(settings.batteryVoiceMutedUntil) || 0;
  const stEl = $('care-home-mute-status');
  if (stEl) {
    if (mutedUntil > Date.now()) {
      const timeStr = new Date(mutedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      stEl.textContent = `🔇 Muted until ${timeStr}`;
      stEl.style.color = '#fbbf24';
    } else {
      stEl.textContent = `🔊 Voice alerts are active (dynamic urgency timing)`;
      stEl.style.color = '#4ade80';
    }
  }
  const bp = $('care-home-batt-pill');
  if (bp) {
    bp.textContent = cachedBatteryLevel != null
      ? `${cachedIsCharging ? '⚡ Charging' : '🔌 Unplugged'} (${cachedBatteryLevel}%)`
      : '';
  }
}

async function handleCareHomeKeyPress(key) {
  if (!key) return;
  careHomeSecondsLeft = 10;
  if ($('care-home-timer-pill') && $('care-home-gate-step')?.style.display !== 'none') {
    $('care-home-timer-pill').textContent = `⏱️ ${careHomeSecondsLeft}s`;
  }
  if (key === 'CLR') {
    careHomeTypedText = "";
  } else if (key === '⌫' || key === 'BACKSPACE') {
    careHomeTypedText = careHomeTypedText.slice(0, -1);
  } else if (/^[A-Za-z0-9]$/.test(key) && careHomeTypedText.length < 10) {
    careHomeTypedText += key.toUpperCase();
  }

  const box = $('care-home-typed-box');
  if (box) {
    box.textContent = /^\d+$/.test(careHomeTypedText)
      ? "●".repeat(careHomeTypedText.length)
      : (careHomeTypedText || "_");
  }

  if (careHomeTypedText.trim().toLowerCase() === 'canford') {
    clearInterval(careHomeCountdownTimer);
    careHomeCountdownTimer = null;
    if ($('care-home-gate-step')) $('care-home-gate-step').style.display = 'none';
    if ($('care-home-actions-step')) $('care-home-actions-step').style.display = 'flex';
    refreshCareHomeUnlockedUI();
    resetCareHomeUnlockedIdleTimer();
  } else if (/^\d{4}$/.test(careHomeTypedText)) {
    const candidate = careHomeTypedText;
    const h = await sha256Hex("nana-pin-salt:" + candidate);
    if ($('care-home-staff-modal')?.style.display !== 'flex' || careHomeTypedText !== candidate) return;
    if (h === EXPECTED_PIN_HASH) {
      window.closeCareHomeStaffModal(false);
      window.openAdminSettingsUnlocked?.();
    } else {
      const disp = $('care-home-typed-display');
      if (disp) {
        disp.innerText = 'Incorrect PIN';
        disp.style.color = '#f87171';
      }
      setTimeout(() => {
        careHomeTypedText = '';
        if (disp) {
          disp.innerText = '';
          disp.style.color = '#fef08a';
        }
      }, 650);
    }
  }
}

// Physical keyboard support while the Care Home modal is open (case-insensitive)
window.addEventListener('keydown', (ev) => {
  const modal = $('care-home-staff-modal');
  if (!modal || modal.style.display !== 'flex') return;
  if (ev.key === 'Escape') {
    window.closeCareHomeStaffModal(false);
    return;
  }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const gate = $('care-home-gate-step');
  if (!gate || gate.style.display === 'none') return;
  if (ev.key === 'Backspace') {
    ev.preventDefault();
    handleCareHomeKeyPress('⌫');
  } else if (/^[a-zA-Z0-9]$/.test(ev.key)) {
    handleCareHomeKeyPress(ev.key);
  }
});

window.openCareHomeStaffGate = () => {
  const modal = ensureCareHomeModal();
  clearTimeout(careHomeUnlockedIdleTimer);
  careHomeUnlockedIdleTimer = null;
  careHomeTypedText = "";
  careHomeSecondsLeft = 10;
  if ($('care-home-typed-box')) $('care-home-typed-box').textContent = "_";
  if ($('care-home-gate-step')) $('care-home-gate-step').style.display = 'block';
  if ($('care-home-actions-step')) $('care-home-actions-step').style.display = 'none';
  if ($('care-home-timer-pill')) $('care-home-timer-pill').textContent = `⏱️ ${careHomeSecondsLeft}s`;
  modal.style.display = 'flex';

  clearInterval(careHomeCountdownTimer);
  careHomeCountdownTimer = setInterval(() => {
    careHomeSecondsLeft -= 1;
    if ($('care-home-timer-pill')) {
      $('care-home-timer-pill').textContent = `⏱️ ${Math.max(0, careHomeSecondsLeft)}s`;
    }
    if (careHomeSecondsLeft <= 0) {
      window.closeCareHomeStaffModal(false);
    }
  }, 1000);
};

window.closeCareHomeStaffModal = (relockKiosk = false) => {
  clearInterval(careHomeCountdownTimer);
  careHomeCountdownTimer = null;
  clearTimeout(careHomeUnlockedIdleTimer);
  careHomeUnlockedIdleTimer = null;
  careHomeTypedText = "";
  const modal = $('care-home-staff-modal');
  if (modal) modal.style.display = 'none';
  if (relockKiosk) {
    window.AndroidBridge?.relockKioskNow?.();
  }
};

window.muteBatteryVoiceForMinutesCareHome = async (minutes) => {
  const mins = Math.max(0, Number(minutes) || 0);
  const mutedUntil = mins > 0 ? (Date.now() + mins * 60 * 1000) : 0;
  settings.batteryVoiceMutedUntil = mutedUntil;
  window.speechSynthesis?.cancel();
  window.AndroidBridge?.muteBatteryVoiceForMinutes?.(mins);
  syncUnpluggedBannerAndVoice(cachedBatteryLevel, cachedIsCharging);
  await update(refs.settings, { batteryVoiceMutedUntil: mutedUntil }).catch(() => {});
};

let lastEffectiveLowPowerNotified = null;
let lastVideoBlockedNotified = null;
let prevObservedCharging = null;
let unplugVoicePending = false;

function applyPowerModeFromChargingState(isCharging, level) {
  if (role !== 'nana') return;
  state.isTabletUnplugged = (isCharging === false);
  const effectiveLP = !!NanaCore.isLowPowerMode?.();
  const videoBlocked = !!NanaCore.isVideoBlockedByLowPower?.();
  document.body.classList.toggle('low-power-mode', effectiveLP);
  const changed = (lastEffectiveLowPowerNotified !== effectiveLP) || (lastVideoBlockedNotified !== videoBlocked);
  if (changed) {
    lastEffectiveLowPowerNotified = effectiveLP;
    lastVideoBlockedNotified = videoBlocked;
    hooks.onPowerModeChanged.forEach(fn => {
      try { fn(effectiveLP, level, videoBlocked); } catch (_) {}
    });
  }
}

let pluggedPeakBatteryLevel = (() => {
  try {
    const v = Number(localStorage.getItem('nana_plugged_peak_batt'));
    return (Number.isFinite(v) && v > 0 && v <= 100) ? v : null;
  } catch (_) {
    return null;
  }
})();

function syncUnpluggedBannerAndVoice(level, isCharging) {
  if (role !== 'nana') return;
  if (typeof level === 'number' && !Number.isNaN(level)) state.batteryLevel = level;
  if (typeof isCharging === 'boolean') {
    const prevCharging = state.isCharging;
    state.isCharging = isCharging;
    if (isCharging) {
      unplugVoicePending = false;
      if (typeof level === 'number' && !Number.isNaN(level)) {
        const prevReduction = Number(state.screensaverPowerReductionPct || 0);
        if (pluggedPeakBatteryLevel === null || level >= pluggedPeakBatteryLevel) {
          pluggedPeakBatteryLevel = level;
          try { localStorage.setItem('nana_plugged_peak_batt', String(level)); } catch (_) {}
          state.isBatteryDecreasingWhilePlugged = false;
          state.screensaverPowerReductionPct = 0;
        } else {
          const drop = pluggedPeakBatteryLevel - level;
          if (level >= 45 && level <= 62) {
            if (window._flatProtLvl == null || Math.abs(level - window._flatProtLvl) > 2) {
              window._flatProtLvl = level;
              window._flatProtSinceMs = Date.now();
            } else if (Date.now() - (window._flatProtSinceMs || Date.now()) >= 4 * 60 * 60 * 1000) {
              pluggedPeakBatteryLevel = level;
              try { localStorage.setItem('nana_plugged_peak_batt', String(level)); } catch (_) {}
              state.isBatteryDecreasingWhilePlugged = false;
              state.screensaverPowerReductionPct = 0;
            }
          } else {
            window._flatProtLvl = null;
          }
          if (level >= 98 || pluggedPeakBatteryLevel <= level) {
            state.isBatteryDecreasingWhilePlugged = false;
            state.screensaverPowerReductionPct = 0;
          } else if (drop === 1) {
            state.isBatteryDecreasingWhilePlugged = false;
            state.screensaverPowerReductionPct = 10;
          } else if (drop === 2) {
            state.isBatteryDecreasingWhilePlugged = false;
            state.screensaverPowerReductionPct = 20;
          } else if (level < 97 && drop >= 3) {
            state.isBatteryDecreasingWhilePlugged = true;
            state.screensaverPowerReductionPct = 35;
            hooks.stopPhotoScreensaver?.('battery_decreasing');
          }
        }
        if (state.screensaverPowerReductionPct !== prevReduction && state.isPhotoScreensaverActive) {
          hooks.updateScreensaverBrightness?.();
        }
        const prevPluggedLp = !!state.pluggedLowPowerActive;
        const pluggedThresh = Math.max(0, Number(settings.lowPowerPluggedThresholdPct ?? 40) || 0);
        if (pluggedThresh > 0) {
          if (level <= pluggedThresh) state.pluggedLowPowerActive = true;
          else if (level >= Math.min(95, pluggedThresh + 10)) state.pluggedLowPowerActive = false;
        } else {
          state.pluggedLowPowerActive = false;
        }
        if (!prevPluggedLp && state.pluggedLowPowerActive) {
          hooks.stopPhotoScreensaver?.('plugged_low_power');
          if ($('night-dimmer')?.style.display === 'flex') {
            NanaCore.applyScreenBrightness?.(5, true);
          } else {
            const isDim = document.body.classList.contains('screen-dimmed');
            NanaCore.applyScreenBrightness?.(isDim ? 5 : Number(settings.lowPowerMaxBrightness ?? 50), isDim);
          }
        }
      }
    } else {
      state.pluggedLowPowerActive = false;
      pluggedPeakBatteryLevel = null;
      try { localStorage.removeItem('nana_plugged_peak_batt'); } catch (_) {}
      state.isBatteryDecreasingWhilePlugged = false;
      state.screensaverPowerReductionPct = 0;
      hooks.stopPhotoScreensaver?.('unplugged');
      if (prevObservedCharging === true) {
        unplugVoicePending = true;
      }
    }
    prevObservedCharging = isCharging;
    if (prevCharging !== true && isCharging === true && !state.pluggedLowPowerActive) {
      if (document.body.classList.contains('screen-dimmed') && !state.isPhotoScreensaverActive) {
        hooks.tryStartPhotoScreensaver?.();
      } else if (!state.isPhotoScreensaverActive) {
        window.wakeScreenAndResetDimTimer?.();
      }
    }
  }

  applyPowerModeFromChargingState(isCharging, level);
  const banner = ensureUnpluggedWarningBanner();
  const txtEl = $('nana-unplugged-warning-text');
  const rawThresh = Number(settings.batteryVoiceThresholdPct ?? 30);
  const battThresh = rawThresh >= 100 ? 30 : rawThresh;
  const inCall = !!state.currentState && state.currentState !== 'idle';

  if (isCharging !== false || level === null || inCall) {
    banner.style.display = 'none';
    return;
  }

  const muted = isBatteryVoiceCurrentlyMuted();
  const inNight = !!NanaCore.isCurrentlyInNightWindow?.();
  let spokeUnplugJustNow = false;
  if (unplugVoicePending) {
    unplugVoicePending = false;
    if (!muted && !inNight) {
      const battVol = Math.min(1.0, Math.max(0.2, (Number(settings.batteryVoiceVolume ?? 85)) / 100));
      NanaCore.speakMsg?.('Please keep tablet cable connected, thank you.', true, battVol);
      spokeUnplugJustNow = true;
    }
  }

  const lpPrefix = NanaCore.isLowPowerMode?.() ? 'LOW POWER' : 'UNPLUGGED';
  if (txtEl) {
    txtEl.textContent = muted
      ? `${lpPrefix} (${level}%) • UNPLUGGED • 🔇 MUTED`
      : `${lpPrefix} (${level}%) • PLUG IN CHARGER`;
  }
  banner.style.display = 'flex';
  positionUnpluggedBannerOverRadioAndVideo();
  requestAnimationFrame(positionUnpluggedBannerOverRadioAndVideo);

  const shouldSpeak = battThresh > 0 && level <= battThresh && !muted && !inNight;
  if (!spokeUnplugJustNow && shouldSpeak) {
    window.announceBatteryWarning?.(level);
  }
}
hooks.syncBatteryUI = () => syncUnpluggedBannerAndVoice(cachedBatteryLevel, cachedIsCharging);

function refreshCachedBatteryValues() {
  if (window.AndroidBridge?.getBatteryStatusJson) {
    try {
      const b = JSON.parse(window.AndroidBridge.getBatteryStatusJson());
      if (typeof b.level === 'number') {
        cachedBatteryLevel = b.level;
        cachedIsCharging = !!b.charging;
        return;
      }
    } catch (_) {}
  }
  if (webBatteryObj && typeof webBatteryObj.level === 'number' && !Number.isNaN(webBatteryObj.level)) {
    cachedBatteryLevel = Math.round(webBatteryObj.level * 100);
    cachedIsCharging = !!webBatteryObj.charging;
  }
}

let lastBattSampleLevel = null;
let lastBattSampleCharging = null;
let lastBattSampleMs = 0;

function recordBatteryDiagSampleIfNeeded(level, charging) {
  if (role !== 'nana' || NanaCore.isTelemetryPaused?.() || !prevPresenceReady || !state.settingsLoaded) return;
  if (typeof level !== 'number' || Number.isNaN(level) || typeof charging !== 'boolean') return;
  const now = Date.now();
  const changed = lastBattSampleLevel === null ||
    Math.abs(level - lastBattSampleLevel) >= 1 ||
    charging !== lastBattSampleCharging ||
    (now - lastBattSampleMs >= 15 * 60 * 1000);
  if (!changed) return;

  let ctxScr = 'home';
  if (state.currentState && state.currentState !== 'idle') ctxScr = 'call';
  else if ($('night-dimmer')?.style.display === 'flex') ctxScr = 'night';
  else if (state.isPhotoScreensaverActive) ctxScr = 'photo_frame';
  else if (document.body.classList.contains('screen-dimmed')) ctxScr = 'dimmed';
  else ctxScr = getNanaCurrentScreenState();

  const bri = Math.round(Number(state.currentBrightnessPct ?? 85));
  const lp = NanaCore.isLowPowerMode() ? 1 : 0;
  logDiagEvent('batt', 'sample', `${level}% ${charging ? 'plugged' : 'unplugged'} bri=${bri}% ctx=${ctxScr} lp=${lp}`);
  lastBattSampleLevel = level;
  lastBattSampleCharging = charging;
  lastBattSampleMs = now;
}

// Initialize Chromium's native navigator.getBattery() for instant hardware events & real readings
if (role === 'nana' && navigator.getBattery) {
  navigator.getBattery().then(bm => {
    webBatteryObj = bm;
    const onBattChange = () => {
      refreshCachedBatteryValues();
      syncUnpluggedBannerAndVoice(cachedBatteryLevel, cachedIsCharging);
      evaluateNanaBatteryChatAlerts();
      recordBatteryDiagSampleIfNeeded(cachedBatteryLevel, cachedIsCharging);
      if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
      update(refs.presence, {
        online: true,
        lastPing: Date.now(),
        batteryLevel: cachedBatteryLevel,
        isCharging: cachedIsCharging,
        lowPowerMode: NanaCore.isLowPowerMode()
      }).catch(() => {});
    };
    bm.addEventListener('chargingchange', onBattChange);
    bm.addEventListener('levelchange', onBattChange);
    onBattChange();
  }).catch(() => {});
}

export function readTabletBatteryStatus() {
  refreshCachedBatteryValues();
  syncUnpluggedBannerAndVoice(cachedBatteryLevel, cachedIsCharging);
  evaluateNanaBatteryChatAlerts();
  recordBatteryDiagSampleIfNeeded(cachedBatteryLevel, cachedIsCharging);
  return { batteryLevel: cachedBatteryLevel, isCharging: cachedIsCharging };
}
if (role === 'nana') readTabletBatteryStatus();

const pendingHourlyTouches = {};

function getNanaCurrentScreenState() {
  const bulletinEl = $('bulletin-modal');
  const isChatOpen = !!(bulletinEl && bulletinEl.style.display === 'flex' && getComputedStyle(bulletinEl).display !== 'none');
  if (isChatOpen) {
    return bulletinEl.classList.contains('kb-fullscreen') ? 'chat_typing' : 'chat';
  }
  const videoEl = $('nana-video-el');
  const isPlayingVideo = !!(
    $('video-screen')?.classList.contains('active') &&
    videoEl && !videoEl.paused && !videoEl.ended
  );
  if ($('video-screen')?.classList.contains('active')) {
    return isPlayingVideo ? 'video_playing' : 'video_paused';
  }
  if ($('radio-screen')?.classList.contains('active')) return 'radio';
  if ($('patience-screen')?.classList.contains('active')) return 'patience';
  return 'home';
}

const LAST_TOUCH_LOCAL_KEY = `nana_last_touch_ms_${PORTAL_NODE_ID}`;
let lastKnownTouchAtMs = (() => {
  try { return Number(localStorage.getItem(LAST_TOUCH_LOCAL_KEY) || 0); } catch (_) { return 0; }
})();

function formatIdleGapShort(gapMs) {
  const totalMin = Math.max(1, Math.round(gapMs / 60000));
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs <= 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

// A visitor has to touch the tablet to reach the Pause button. Touches in the few minutes before a pause are
// treated as theirs: the "using her tablet again" message waits this long, and "Last touched" is put back.
const PAUSE_GRACE_MS = 5 * 60 * 1000;
let returnAlertTimer = null;
let recentTouches = []; // { at, prev } for touches within the grace period

function noteTouchForPauseGrace(prev, at) {
  recentTouches = recentTouches.filter(t => at - t.at < PAUSE_GRACE_MS);
  recentTouches.push({ at, prev });
}

function undoTouchesBeforePause() {
  clearTimeout(returnAlertTimer);
  returnAlertTimer = null;
  const first = recentTouches.find(t => getNowMs() - t.at < PAUSE_GRACE_MS);
  recentTouches = [];
  if (!first || !(first.prev > 0)) return;
  lastKnownTouchAtMs = first.prev;
  try { localStorage.setItem(LAST_TOUCH_LOCAL_KEY, String(first.prev)); } catch (_) {}
  update(refs.presence, { lastTouched: first.prev, lastActive: first.prev }).catch(() => {});
}

function maybeSendReturnAfterIdleTelegramAlert(prevTouchTs, now) {
  if (role !== 'nana' || !prevPresenceReady || !state.settingsLoaded || NanaCore.isTelemetryPaused?.()) return;
  if (settings.tgAlertReturnAfterIdleEnabled !== true) return;
  if (!prevTouchTs || prevTouchTs <= 0) return;

  const idleHours = Math.max(1, Number(settings.tgAlertReturnAfterIdleHours ?? 4) || 4);
  const minGapMs = idleHours * 3600000;
  const gapMs = now - prevTouchTs;
  if (gapMs < minGapMs) return;

  const excludeUntilHour = Number(settings.tgAlertReturnExcludeMorningUntilHour ?? 11);
  if (excludeUntilHour > 0) {
    const localHour = new Date(now).getHours();
    if (localHour < excludeUntilHour) {
      NanaCore.logDiagEvent?.('alert', 'idle_skip_morning', `${formatIdleGapShort(gapMs)} away (hr=${localHour}<${excludeUntilHour})`);
      return;
    }
  }

  clearTimeout(returnAlertTimer);
  returnAlertTimer = setTimeout(() => {
    returnAlertTimer = null;
    if (!NanaCore.isTelemetryPaused?.()) sendReturnAfterIdleTelegramAlert(gapMs, minGapMs);
  }, PAUSE_GRACE_MS);
}

function sendReturnAfterIdleTelegramAlert(gapMs, minGapMs) {
  const now = getNowMs();
  const gapLabel = formatIdleGapShort(gapMs);
  const msgText = `👋 Nana is using her tablet again after ${gapLabel} away.`;
  const cooldownMs = Math.min(minGapMs, 3600000);
  let shouldPost = false;
  runTransaction(refs.alerts, current => {
    shouldPost = false;
    const cur = (current && typeof current === 'object') ? { ...current } : {};
    if (now - (Number(cur.lastReturnFromIdleAlertAt) || 0) < cooldownMs) return;
    shouldPost = true;
    return { ...cur, lastReturnFromIdleAlertAt: now };
  }).then(async txRes => {
    if (txRes.committed && shouldPost) {
      const ok = await postSystemFamilyChatAlert(msgText);
      if (ok) {
        NanaCore.logDiagEvent?.('alert', 'back_after_idle', `Sent (${gapLabel} away)`);
      } else {
        NanaCore.logDiagEvent?.('err', 'back_after_idle_fail', 'Telegram POST failed');
      }
      return;
    }
    NanaCore.logDiagEvent?.('alert', 'idle_skip_cooldown', `${gapLabel} away`);
  }).catch(() => {
    NanaCore.logDiagEvent?.('err', 'back_after_idle_fail', 'Telegram POST failed');
  });
}

export function recordTouchActivity(customActivity = null) {
  state.lastActivityOrCallMs = Date.now();
  if (role !== 'nana' || NanaCore.isTelemetryPaused?.()) return;
  const now = Date.now();
  const minGapMs = NanaCore.isLowPowerMode() ? 30000 : 15000;
  if (!customActivity && (now - lastTouchWriteMs < minGapMs)) return;
  window.syncTelemetryPauseUI?.(); // Notices a pause that has only just run out
  const hrKey = `h${new Date(now).getHours()}`;
  pendingHourlyTouches[hrKey] = (pendingHourlyTouches[hrKey] || 0) + 1;
  const { batteryLevel, isCharging } = readTabletBatteryStatus();
  if (!prevPresenceReady || !state.settingsLoaded) return;
  const sNow = getNowMs();
  const prevTouchTs = lastKnownTouchAtMs;
  lastKnownTouchAtMs = sNow;
  try { localStorage.setItem(LAST_TOUCH_LOCAL_KEY, String(sNow)); } catch (_) {}
  lastTouchWriteMs = now;
  noteTouchForPauseGrace(prevTouchTs, sNow);
  maybeSendReturnAfterIdleTelegramAlert(prevTouchTs, sNow);
  const payload = {
    online: true,
    appState: 'foreground',
    currentScreen: getNanaCurrentScreenState(),
    lastExitHint: 'active_in_app',
    lastTouched: sNow,
    lastActive: sNow,
    lastPing: sNow,
    batteryLevel,
    isCharging,
    lowPowerMode: NanaCore.isLowPowerMode()
  };
  if (customActivity) payload.lastActivity = customActivity;
  update(refs.presence, payload).catch(() => {});
}
NanaCore.recordTouchActivity = recordTouchActivity;

function isTabletIdleOrDimmed() {
  return (!state.currentState || state.currentState === 'idle') &&
    (document.body.classList.contains('screen-dimmed') || $('night-dimmer')?.style.display === 'flex');
}

let lastHeartbeatWriteMs = 0;
function recordBackgroundHeartbeat(force = false) {
  if (role !== 'nana' || NanaCore.isTelemetryPaused?.()) return;
  const { batteryLevel, isCharging } = readTabletBatteryStatus();
  if (!prevPresenceReady) return;
  const now = Date.now();
  // Checked every 20s, so 38s means every 40s in Low Power or dimmed/Night Mode, well under the 75s offline limit
  const minHeartbeatGapMs = (NanaCore.isLowPowerMode() || isTabletIdleOrDimmed()) ? 38000 : 18000;
  if (!force && (now - lastHeartbeatWriteMs < minHeartbeatGapMs)) return;
  lastHeartbeatWriteMs = now;

  const isHidden = document.visibilityState === 'hidden';
  const payload = {
    online: true,
    appState: isHidden ? 'backgrounded' : 'foreground',
    currentScreen: getNanaCurrentScreenState(),
    lastPing: getNowMs(),
    batteryLevel,
    isCharging,
    lowPowerMode: NanaCore.isLowPowerMode()
  };
  if (!isHidden) payload.lastExitHint = 'active_in_app';
  update(refs.presence, payload).catch(() => {});
}

window.resetIdleTimer = () => {
  window.wakeScreenAndResetDimTimer?.();
  recordTouchActivity();
};

window.addEventListener('pointerdown', () => {
  window.wakeScreenAndResetDimTimer?.();
  recordTouchActivity();
}, { capture: true, passive: true });

// --- 3. TABLET DISCONNECT, WIFI, BACKGROUND & SCREEN STATE TELEMETRY ---
let lastBroadcastScreenState = '';
export function broadcastNanaCurrentScreen() {
  if (role !== 'nana') return;
  positionUnpluggedBannerOverRadioAndVideo();
  requestAnimationFrame(positionUnpluggedBannerOverRadioAndVideo);
  if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
  const screenState = getNanaCurrentScreenState();
  const appState = document.visibilityState === 'hidden' ? 'backgrounded' : 'foreground';
  const sig = `${screenState}|${appState}`;
  if (sig === lastBroadcastScreenState) return;
  lastBroadcastScreenState = sig;
  if (appState === 'foreground') NanaCore._onDiagScreenChanged?.(screenState);

  const payload = {
    online: true,
    currentScreen: screenState,
    appState
  };
  if (appState === 'foreground') payload.lastExitHint = 'active_in_app';
  update(refs.presence, payload).catch(() => {
    if (lastBroadcastScreenState === sig) lastBroadcastScreenState = '';
  });
}
hooks.broadcastScreen = broadcastNanaCurrentScreen;

if (role === 'nana') {
  const writeConnectedPresence = () => {
    if (NanaCore.isTelemetryPaused?.()) return;
    const appState = document.visibilityState === 'hidden' ? 'backgrounded' : 'foreground';
    const payload = {
      online: true,
      appState,
      networkOnline: navigator.onLine !== false,
      lastConnectedAt: getNowMs()
    };
    if (appState === 'foreground') payload.lastExitHint = 'active_in_app';
    update(refs.presence, payload).catch(() => {});
  };

  const ensureTelemetryPausedPill = () => {
    let pill = $('nana-telemetry-paused-pill');
    if (pill) return pill;
    pill = document.createElement('button');
    pill.id = 'nana-telemetry-paused-pill';
    pill.type = 'button';
    pill.style.cssText = 'position:fixed;bottom:10px;left:10px;z-index:135;display:none;align-items:center;gap:6px;padding:7px 13px;border-radius:999px;border:2px solid #fde047;background:rgba(15,23,42,0.92);color:#fef08a;font-size:0.88rem;font-weight:900;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,0.5);touch-action:none;';
    let holdTimer = null;
    const cancelHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
    pill.addEventListener('pointerdown', () => {
      cancelHold();
      holdTimer = setTimeout(() => {
        holdTimer = null;
        window.toggleTelemetryPauseMode?.(false);
      }, 2000);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => pill.addEventListener(ev, cancelHold));
    pill.title = 'Hold for 2 seconds to resume status updates';
    document.body.appendChild(pill);
    return pill;
  };

  let lastObservedTelemetryPaused = null;
  window.syncTelemetryPauseUI = () => {
    const paused = !!NanaCore.isTelemetryPaused?.();
    const remMin = Math.max(1, Math.ceil((NanaCore.getTelemetryPauseRemainingMs?.() || 0) / 60000));
    const btn = $('admin-toggle-telemetry-btn');
    if (btn) {
      btn.textContent = paused
        ? `▶️ Resume Status Updates (${remMin}m left)`
        : '⏸️ Pause Status Updates (2h Test Mode)';
      btn.style.background = paused ? '#dc2626' : '#475569';
    }
    const pill = ensureTelemetryPausedPill();
    pill.style.display = paused ? 'inline-flex' : 'none';
    if (paused) {
      pill.textContent = `⏸️ Test Mode: Status Paused (${remMin}m) • Tap to Resume`;
    }
    if (lastObservedTelemetryPaused !== paused) {
      const wasPaused = lastObservedTelemetryPaused === true;
      const wasLive = lastObservedTelemetryPaused === false;
      lastObservedTelemetryPaused = paused;
      if (paused) {
        onDisconnect(refs.presence).cancel().catch(() => {});
        if (wasLive) undoTouchesBeforePause();
      } else if (wasPaused && prevPresenceReady) {
        // The visit itself isn't time away, so the next touch mustn't announce Nana's return
        lastKnownTouchAtMs = getNowMs();
        try { localStorage.setItem(LAST_TOUCH_LOCAL_KEY, String(lastKnownTouchAtMs)); } catch (_) {}
        if (firebaseConnected) {
          onDisconnect(refs.presence).update({ online: false, disconnectedAt: serverTimestamp() }).catch(() => {});
          writeConnectedPresence();
        }
        recordBackgroundHeartbeat(true);
        lastBroadcastScreenState = '';
        broadcastNanaCurrentScreen();
      }
    }
  };

  window.toggleTelemetryPauseMode = async (forceState = null, durationMin = 120) => {
    const currentlyPaused = !!NanaCore.isTelemetryPaused?.();
    const nextPaused = typeof forceState === 'boolean' ? forceState : !currentlyPaused;
    const untilMs = nextPaused ? (Date.now() + Math.max(1, Number(durationMin) || 120) * 60000) : 0;
    NanaCore.setTelemetryPaused?.(nextPaused, untilMs ? untilMs - Date.now() : 0);
    window.syncTelemetryPauseUI?.();
    await update(refs.settings, { telemetryPauseUntilMs: untilMs }).catch(() => {});
  };

  hooks.onSettingsChanged.push(() => {
    // Keep the saved copy in step with a pause or resume made from a phone, so it survives a reload
    if (state.settingsLoaded) NanaCore.saveTelemetryPause?.();
    window.syncTelemetryPauseUI?.();
  });

  const finalizePrevPresenceCapture = (val) => {
    const remoteLastTouch = Number(val?.lastTouched || val?.lastActive || 0);
    if (remoteLastTouch > lastKnownTouchAtMs) {
      lastKnownTouchAtMs = remoteLastTouch;
      try { localStorage.setItem(LAST_TOUCH_LOCAL_KEY, String(remoteLastTouch)); } catch (_) {}
    }
    if (prevPresenceReady) return;
    bootPrevPresence = val || {};
    prevPresenceReady = true;
    if (firebaseConnected && !NanaCore.isTelemetryPaused?.()) writeConnectedPresence();
    recordBackgroundHeartbeat(true);
    lastBroadcastScreenState = '';
    broadcastNanaCurrentScreen();
    evaluateNanaBatteryChatAlerts();
    window.syncTelemetryPauseUI?.();
  };
  onValue(refs.presence, snap => finalizePrevPresenceCapture(snap.val()), { onlyOnce: true });
  // After a Wi-Fi blip the server can mark the tablet offline for its old connection, after the new one is already
  // up. Correct that at once instead of at the next heartbeat. The delay means a page that is closing never does.
  let correctOfflineTimer = null;
  onValue(refs.presence, snap => {
    if (snap.val()?.online !== false || correctOfflineTimer) return;
    correctOfflineTimer = setTimeout(() => {
      correctOfflineTimer = null;
      if (firebaseConnected) recordBackgroundHeartbeat(true);
    }, 1500);
  });
  setTimeout(() => finalizePrevPresenceCapture({}), 3000);

  onValue(refs.connectedInfo, snap => {
    firebaseConnected = (snap.val() === true);
    if (firebaseConnected) {
      if (NanaCore.isTelemetryPaused?.()) {
        onDisconnect(refs.presence).cancel().catch(() => {});
        return;
      }
      onDisconnect(refs.presence).update({ online: false, disconnectedAt: serverTimestamp() }).catch(() => {});
      if (prevPresenceReady) {
        writeConnectedPresence();
        evaluateNanaBatteryChatAlerts();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
    const isHidden = document.visibilityState === 'hidden';
    update(refs.presence, {
      appState: isHidden ? 'backgrounded' : 'foreground',
      appStateChangedAt: Date.now(),
      lastExitHint: isHidden ? 'backed_out_or_notification' : 'active_in_app'
    }).catch(() => {});
  });

  window.addEventListener('blur', () => {
    if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
    if (document.visibilityState !== 'hidden') {
      update(refs.presence, {
        appState: 'shade_or_overlay',
        appStateChangedAt: Date.now(),
        lastExitHint: 'notification_shade_or_overlay'
      }).catch(() => {});
    }
  });

  window.addEventListener('focus', () => {
    if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
    update(refs.presence, {
      appState: 'foreground',
      appStateChangedAt: Date.now(),
      lastExitHint: 'active_in_app'
    }).catch(() => {});
  });

  window.addEventListener('offline', () => {
    if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
    update(refs.presence, {
      networkOnline: false,
      lastExitHint: 'wifi_turned_off',
      wifiDroppedAt: Date.now()
    }).catch(() => {});
  });

  window.addEventListener('online', () => {
    if (!prevPresenceReady || NanaCore.isTelemetryPaused?.()) return;
    update(refs.presence, {
      online: true,
      networkOnline: true,
      lastExitHint: 'active_in_app'
    }).catch(() => {});
  });

  window.addEventListener('pagehide', () => {
    if (NanaCore.isTelemetryPaused?.()) return;
    update(refs.presence, {
      online: false,
      appState: 'closed',
      lastExitHint: 'app_closed_or_backed_out',
      disconnectedAt: Date.now()
    }).catch(() => {});
  });

  setTimeout(() => {
    ensureCornerStaffAccessBtn();
    window.wakeScreenAndResetDimTimer?.();
    recordBackgroundHeartbeat(true);
    broadcastNanaCurrentScreen();
    window.syncTelemetryPauseUI?.();
  }, 2000);
  setInterval(() => {
    window.syncTelemetryPauseUI?.();
    recordBackgroundHeartbeat(false);
  }, 20000);
  let screenTickCount = 0;
  setInterval(() => {
    screenTickCount++;
    if ((NanaCore.isLowPowerMode() || isTabletIdleOrDimmed()) && screenTickCount % 3 !== 0) return;
    broadcastNanaCurrentScreen();
  }, 10000);
}

// --- 4. TODAY'S CONNECTED CALLS BANNER (NEVER SHOWS MISSED CALLS) ---
export function getTodaysCompletedCallsList() {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  return Object.values(state.callHistorySnap || {})
    .filter(c =>
      c &&
      c.status !== 'missed' &&
      c.connected !== false &&
      Number(c.durationSec) >= 15 &&
      Number(c.endedAt || c.startedAt) >= todayMs
    )
    .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
}

function getCondensedTodaysCallsSummary(callsToday = getTodaysCompletedCallsList()) {
  const byPerson = new Map();
  callsToday.forEach(c => {
    const key = c.partnerId || (c.partnerName || 'Family').toLowerCase();
    const name = FAMILY_NAMES[c.partnerId] || c.partnerName || 'Family';
    const durSec = Math.max(0, Number(c.durationSec) || 0);
    const startedAt = Number(c.startedAt || c.endedAt || 0);
    const prev = byPerson.get(key);
    if (!prev) {
      byPerson.set(key, { key, name, count: 1, totalSec: durSec, lastStartedAt: startedAt });
    } else {
      prev.count += 1;
      prev.totalSec += durSec;
      if (startedAt >= prev.lastStartedAt) {
        prev.lastStartedAt = startedAt;
        prev.name = name;
      }
    }
  });
  return Array.from(byPerson.values())
    .sort((a, b) => b.lastStartedAt - a.lastStartedAt)
    .map(g => ({ ...g, totalMin: Math.max(1, Math.round(g.totalSec / 60)) }));
}

let lastCallsRenderSig = null;
export function renderTodaysCallsBanner() {
  const banner = $('todays-calls-reassurance-banner');
  const chipsBox = $('todays-calls-chips-container');
  const labelEl = $('todays-calls-label');
  if (!banner || !chipsBox) return;

  if (settings.showTodaysCallsBanner === false) {
    lastCallsRenderSig = 'hidden';
    banner.style.display = 'none';
    return;
  }

  const callsToday = getTodaysCompletedCallsList();
  if (!callsToday.length) {
    lastCallsRenderSig = 'empty';
    banner.style.display = 'none';
    return;
  }

  const grouped = getCondensedTodaysCallsSummary(callsToday);
  const sig = `${callsToday.length}|` + grouped.map(g => `${g.key}_${g.count}_${g.lastStartedAt}_${g.totalMin}`).join('|');
  if (sig === lastCallsRenderSig && banner.style.display === 'flex') return;
  lastCallsRenderSig = sig;

  if (labelEl) {
    labelEl.textContent = callsToday.length > 1 ? `💚 Today (${callsToday.length}):` : '💚 Today:';
  }

  chipsBox.innerHTML = '';
  grouped.forEach(g => {
    const timeStr = g.lastStartedAt
      ? new Date(g.lastStartedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
      : '';
    const pill = document.createElement('span');
    pill.className = 'todays-call-pill';
    pill.textContent = g.count > 1
      ? `✓ ${g.name} ×${g.count} • ${timeStr} (${g.totalMin}m)`
      : `✓ ${g.name} ${timeStr} (${g.totalMin}m)`;
    chipsBox.appendChild(pill);
  });
  banner.style.display = 'flex';
}
hooks.renderTodaysCallsBanner = renderTodaysCallsBanner;

onValue(query(refs.callHistory, limitToLast(60)), snap => {
  state.callHistorySnap = snap.val() || {};
  hooks.renderNanaCallAttempts?.();
  renderTodaysCallsBanner();
  if (role === 'nana') hooks.renderContacts?.(state.connectedMemberIds);
  else updateFamilyPresenceBanner();
});
hooks.onFamilyMembersChanged.push(() => {
  lastCallsRenderSig = null;
  renderTodaysCallsBanner();
  if (role === 'family') updateFamilyPresenceBanner();
});
setInterval(renderTodaysCallsBanner, 60000);

// --- 5. UNIFIED FAMILY PRESENCE CARD RENDERER ---
function formatDurationAgo(timestampMs) {
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) return "No recent touch";
  const diffMins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const hrs = Math.floor(diffMins / 60), mins = diffMins % 60;
  if (hrs < 24) return mins > 0 ? `${hrs}h ${mins}m ago` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h ago`;
}

function isCallStateStale(callSnap, isOffline = false, silenceSec = 0) {
  const st = callSnap?.status || 'idle';
  if (st === 'idle') return true;
  const ts = Number(callSnap?.timestamp || 0);
  const ageMs = ts > 0 ? Math.max(0, Date.now() - ts) : Infinity;
  if (st === 'ringing_nana' || st === 'calling_family') {
    const maxRingMs = Math.max(90000, ((Number(settings.ringDurationSec) || 60) + 30) * 1000);
    if (ageMs > maxRingMs) return true;
    if (isOffline && ageMs > 20000) return true;
  } else if (st === 'connected') {
    if (ageMs > 4 * 60 * 60 * 1000) return true;
    if (isOffline && silenceSec > 180) return true;
  }
  return false;
}

// Family pages: is the tablet status we hold current? A phone that has been asleep still has the old one, which
// would look like "Offline" until it reconnects, so nothing is claimed until fresh data has arrived.
function setFamilyStatusFresh() {
  clearTimeout(familyFreshTimer);
  clearTimeout(familyConnectTimer);
  familyStatusFresh = true;
  familyCannotConnect = false;
}

function setFamilyStatusChecking() {
  clearTimeout(familyFreshTimer);
  clearTimeout(familyConnectTimer);
  familyStatusFresh = false;
  familyConnectTimer = setTimeout(() => {
    familyCannotConnect = true;
    updateFamilyPresenceBanner();
  }, 10000);
  updateFamilyPresenceBanner();
}

function getSimpleNanaStatusSummary() {
  if (!familyStatusFresh) {
    return familyCannotConnect
      ? { border: '#f59e0b', text: `📶 Can't check on Nana — your phone isn't connected` }
      : { border: '#38bdf8', text: `🔄 Checking on Nana…` };
  }
  const p = state.presenceSnap || {};
  const now = getNowMs();
  const lastAliveMs = Math.max(Number(p.lastPing || 0), Number(p.lastConnectedAt || 0));
  const lastSeenMs = Math.max(lastAliveMs, Number(p.disconnectedAt || 0), Number(p.appStateChangedAt || 0));
  const silenceSec = lastSeenMs ? Math.floor((now - (lastAliveMs || lastSeenMs)) / 1000) : 0;
  // A paused tablet goes quiet on purpose, so silence doesn't mean it is offline
  const isOffline = !NanaCore.isTelemetryPaused?.() && ((p.online === false) || (lastAliveMs > 0 && silenceSec > 75));
  const batt = p.batteryLevel != null ? Number(p.batteryLevel) : null;
  const charging = !!p.isCharging;

  const st = state.callSnap?.status || 'idle';
  if (st !== 'idle' && !isCallStateStale(state.callSnap, isOffline, silenceSec)) {
    const otherId = state.callSnap.callerId === 'nana' ? state.callSnap.targetId : state.callSnap.callerId;
    const fallbackName = state.callSnap.callerId === 'nana' ? 'Family' : (state.callSnap.callerName || 'Family');
    const withName = esc(FAMILY_NAMES[otherId] || fallbackName);
    if (st === 'connected') return { border: '#f87171', text: `🔴 In a call with ${withName}` };
    return {
      border: '#f87171',
      text: state.callSnap.callerId === 'nana'
        ? `🟡 Outgoing call: Nana is ringing ${withName}`
        : `🟡 Incoming call: ${withName} is ringing Nana`
    };
  }

  if (NanaCore.isTelemetryPaused?.()) {
    const minsLeft = Math.max(1, Math.ceil(NanaCore.getTelemetryPauseRemainingMs() / 60000));
    return { border: '#facc15', text: `⏸️ Status paused for a visit or testing (${minsLeft}m left)` };
  }

  if (!settings.callingEnabled) {
    return { border: '#f59e0b', text: `📵 Video calling is switched off` };
  }

  if (isOffline) {
    if (batt !== null && !charging && (batt <= 6 || (batt <= 14 && silenceSec > 600))) {
      return { border: '#ef4444', text: `🔴 Offline (Ran out of battery)` };
    }
    if (p.appState === 'backgrounded' || p.appState === 'closed' || p.lastExitHint === 'backed_out_or_notification' || p.lastExitHint === 'app_closed_or_backed_out') {
      return { border: '#ef4444', text: `🟠 Left the app` };
    }
    if (p.lastExitHint === 'wifi_turned_off' || p.appState === 'shade_or_overlay' || p.lastExitHint === 'notification_shade_or_overlay') {
      return { border: '#ef4444', text: `🔴 Offline (Wi-Fi turned off)` };
    }
    return { border: '#ef4444', text: `🔴 Offline (Disconnected from internet)` };
  }
  if (p.appState === 'backgrounded') {
    return { border: '#facc15', text: `🟠 Left the app` };
  }

  const curItem = NanaCore.getCurrentQueueItem?.();
  const scr = p.currentScreen || 'home';
  if (scr === 'video_playing') {
    return {
      border: '#a855f7',
      text: `🎬 Video is playing${curItem?.item?.title ? ` (${esc(curItem.item.title)})` : ''}`
    };
  }

  if (state.entSnap?.activeKey && state.entSnap.activeKey !== 'off') {
    return { border: '#22c55e', text: `🎻 Listening to the radio` };
  }

  if (scr === 'chat_typing') return { border: '#38bdf8', text: `⌨️ On the family chat (typing)` };
  if (scr === 'chat') return { border: '#38bdf8', text: `✈️ On the family chat (reading)` };
  if (scr === 'patience') return { border: '#22c55e', text: `🕷️ Playing Patience` };

  return { border: '#22c55e', text: `🟢 Not doing anything` };
}

export function updateFamilyPresenceBanner() {
  if (role !== 'family') return;
  const card = $('nana-presence-card'), ringBtn = $('family-ring-btn');
  if (!card) return;

  const p = state.presenceSnap || {};
  const summary = getSimpleNanaStatusSummary();
  card.style.borderColor = summary.border;

  const lastTouchTs = p.lastTouched || p.lastActive || null;
  const touchText = `👆 Last touched: ${formatDurationAgo(lastTouchTs)}`;
  const lpMode = settings.lowPowerModeSetting || 'auto';
  const isLpForFamily = lpMode === 'on' || (lpMode === 'auto' && (p.lowPowerMode || p.isCharging === false));
  const lpLabel = isLpForFamily ? ' • 🔋 Low Power Mode' : '';
  const battNum = (p.batteryLevel != null && Number.isFinite(Number(p.batteryLevel))) ? Math.round(Number(p.batteryLevel)) : null;
  const battText = battNum !== null
    ? ` • ${p.isCharging ? "🔌 Charging" : "⚠️ UNPLUGGED"} (${battNum}%)${lpLabel}`
    : "";

  const callsToday = getTodaysCompletedCallsList();
  let todayLineHtml = '';
  if (callsToday.length) {
    const grouped = getCondensedTodaysCallsSummary(callsToday);
    const summaryItems = grouped.map(g => {
      const name = esc(g.name);
      const t = g.lastStartedAt ? new Date(g.lastStartedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      return g.count > 1
        ? `${name} ×${g.count} (${t}, ${g.totalMin}m)`
        : `${name} (${t}, ${g.totalMin}m)`;
    }).join(' • ');
    const countTag = callsToday.length > 1 ? ` (${callsToday.length})` : '';
    todayLineHtml = `<br><span class="fam-today-calls-line" style="color:#86efac;font-size:0.84rem;font-weight:800;">💚 Today${countTag}: ${summaryItems}</span>`;
  }

  const tgConnected = state.connectedMemberIds.includes(activeFamilyMember.id);
  const tgStatus = tgConnected
    ? `<span class="fam-tg-status-line" style="color:#4ade80;font-size:0.88rem;">✅ Telegram connected — Nana can call you</span>`
    : `<span class="fam-tg-status-line" style="color:#93c5fd;font-size:0.86rem;">📞 You can call Nana anytime • Connect Telegram below to also receive calls</span>`;

  const battWarnObj = (role === 'family' && isAdminFamilyMember) ? analyzeBatteryDiagSamples(getFiltered48hEntries(state.diagLogSnap)) : null;
  const battWarnHtml = (battWarnObj && /⚠️|weak charger|Draining even while dimmed/.test(battWarnObj.diagnosis || ''))
    ? `<br><span style="color:#fbbf24;font-size:0.84rem;font-weight:800;">🔋 ${esc(battWarnObj.diagnosis)}</span>`
    : '';
  card.innerHTML = `<div style="font-size:1.05rem;font-weight:900;color:#fef08a;margin-bottom:2px;">${summary.text}</div><span class="fam-touch-batt-line" style="color:#cbd5e1;font-size:0.9rem;">${touchText}${battText}</span>${todayLineHtml}${battWarnHtml}<br>${tgStatus}`;

  const lastAliveMs = Math.max(Number(p.lastPing || 0), Number(p.lastConnectedAt || 0));
  const lastSeenMs = Math.max(lastAliveMs, Number(p.disconnectedAt || 0), Number(p.appStateChangedAt || 0));
  const silenceSec = lastSeenMs ? Math.floor((getNowMs() - (lastAliveMs || lastSeenMs)) / 1000) : 0;
  // A paused tablet goes quiet on purpose, so silence doesn't mean it is offline
  const isOffline = !NanaCore.isTelemetryPaused?.() && ((p.online === false) || (lastAliveMs > 0 && silenceSec > 75));
  const st = state.callSnap?.status || 'idle';
  const activeCall = st !== 'idle' && !isCallStateStale(state.callSnap, isOffline, silenceSec);
  if (ringBtn) {
    const otherId = activeCall
      ? (state.callSnap.callerId === 'nana' ? state.callSnap.targetId : state.callSnap.callerId)
      : null;
    const busyOtherCall = activeCall && (!otherId || otherId !== activeFamilyMember?.id);
    ringBtn.disabled = !settings.callingEnabled || busyOtherCall;
  }
  hooks.updateFamilyVideoStatus?.();
}
hooks.refreshFamilyPresence = updateFamilyPresenceBanner;

function getUsageDateKey() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: settings.tabletTimezone || 'Europe/London',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatMediaDurationNearest5m(totalSec) {
  const s = Math.max(0, Number(totalSec) || 0);
  const mins = Math.round(s / 300) * 5;
  if (mins <= 0) return '0m';
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return hrs > 0 ? `${hrs}h ${remM}m` : `${mins}m`;
}

function renderRyanControlsInsights() {
  if (role !== 'family' || !isAdminFamilyMember) return;
  const mount = $('family-settings-mount');
  if (!mount) return;

  let acc = $('ryan-insights-accordion');
  let card = $('ryan-media-insights-card');
  if (!acc) {
    acc = document.createElement('details');
    acc.id = 'ryan-insights-accordion';
    acc.className = 'controls-accordion';
    acc.dataset.ctrlTab = 'tools';
    acc.innerHTML = `
      <summary><span>📊 Usage Stats &amp; Video Alerts</span><span id="ryan-insights-acc-meta" class="controls-acc-meta"></span></summary>
      <div class="controls-acc-body"><div id="ryan-media-insights-card" class="settings-card"></div></div>
    `;
    const shared = $('shared-settings-cards');
    if (shared) {
      shared.appendChild(acc);
    } else {
      mount.appendChild(acc);
    }
    window.applyControlsTabVisibility?.();
    card = $('ryan-media-insights-card');
  }
  if (!card) return;

  const usage = state.dailyUsageSnap || {};
  const todayKey = getUsageDateKey();
  const todayRec = usage[todayKey] || { videoSec: 0, radioSec: 0, patienceSec: 0, patienceGames: 0 };
  const fmtPatienceMin = (sec) => {
    const s = Math.max(0, Number(sec) || 0);
    if (s < 30) return '0m';
    const mins = Math.max(1, Math.round(s / 60));
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return hrs > 0 ? `${hrs}h ${remM}m` : `${mins}m`;
  };
  const fmtGames = (n) => {
    const c = Math.max(0, Number(n) || 0);
    return c === 1 ? '1 game' : `${c} games`;
  };
  const dayKeys = Object.keys(usage).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().reverse().slice(0, 14);
  const historyRows = dayKeys.length
    ? dayKeys.map(k => {
        const d = usage[k] || {};
        return `<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;padding:4px 0;border-bottom:1px solid rgba(148,163,184,0.15);"><span>${esc(k)}</span><span>🎬 ${formatMediaDurationNearest5m(d.videoSec)} &nbsp;|&nbsp; 🎻 ${formatMediaDurationNearest5m(d.radioSec)} &nbsp;|&nbsp; 🕷️ ${fmtPatienceMin(d.patienceSec)} (${fmtGames(d.patienceGames)})</span></div>`;
      }).join('')
    : `<div style="color:#94a3b8;">No daily stats recorded yet.</div>`;

  const issuesObj = state.videoIssuesSnap || {};
  const issueList = Object.entries(issuesObj)
    .map(([id, v]) => ({ id, ...(v || {}) }))
    .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
    .slice(0, 15);
  const issuesHtml = issueList.length
    ? issueList.map(it => {
        const when = it.timestamp ? new Date(it.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        return `<div style="padding:4px 0;border-bottom:1px solid rgba(148,163,184,0.15);font-size:0.8rem;">
          <div style="color:#fca5a5;font-weight:700;">⚠️ ${esc(it.title || 'Unknown video')}</div>
          <div style="color:#94a3b8;">${esc(it.reason || 'failed')} ${when ? `• ${esc(when)}` : ''}</div>
          ${it.url ? `<div style="color:#64748b;word-break:break-all;font-size:0.75rem;">${esc(it.url)}</div>` : ''}
        </div>`;
      }).join('')
    : `<div style="color:#4ade80;font-size:0.82rem;">✅ No broken video alerts</div>`;

  const metaEl = $('ryan-insights-acc-meta');
  if (metaEl) {
    const warnPart = issueList.length ? ` • ⚠️ ${issueList.length}` : '';
    metaEl.innerText = `🎬 ${formatMediaDurationNearest5m(todayRec.videoSec)} • 🎻 ${formatMediaDurationNearest5m(todayRec.radioSec)} • 🕷️ ${fmtPatienceMin(todayRec.patienceSec)} (${Number(todayRec.patienceGames) || 0})${warnPart}`;
    metaEl.style.color = issueList.length ? '#fca5a5' : '#38bdf8';
  }

  // Build Time-of-Day & Evening (Sundowning) Activity Pattern (7-day rollup + today)
  const last7Keys = dayKeys.slice(0, 7);
  const aggHours = new Array(24).fill(0);
  const todayHours = new Array(24).fill(0);
  last7Keys.forEach(k => {
    const ht = usage[k]?.hourlyTouches || {};
    for (let h = 0; h < 24; h++) {
      const v = Number(ht[`h${h}`]) || 0;
      aggHours[h] += v;
      if (k === todayKey) todayHours[h] += v;
    }
  });
  const sumRange = (arr, start, end) => {
    let s = 0;
    for (let h = start; h < end; h++) s += arr[h] || 0;
    return s;
  };
  const total7d = aggHours.reduce((a, b) => a + b, 0);
  const morn7d = sumRange(aggHours, 6, 12);
  const aft7d = sumRange(aggHours, 12, 16);
  const eve7d = sumRange(aggHours, 16, 22);
  const night7d = total7d - morn7d - aft7d - eve7d;
  const evePct = total7d > 0 ? Math.round((eve7d / total7d) * 100) : 0;
  let peakEveHr = -1, peakEveVal = 0;
  for (let h = 16; h < 22; h++) {
    if (aggHours[h] > peakEveVal) { peakEveVal = aggHours[h]; peakEveHr = h; }
  }
  const maxBar = Math.max(1, ...aggHours.slice(6, 23));
  const barsHtml = Array.from({ length: 17 }, (_, idx) => {
    const h = idx + 6; // 06:00 .. 22:00
    const val = aggHours[h];
    const pctH = Math.max(4, Math.round((val / maxBar) * 100));
    const isEve = h >= 16 && h < 22;
    const col = isEve ? '#f59e0b' : '#38bdf8';
    const lbl = (h === 6 || h === 12 || h === 16 || h === 19 || h === 22) ? `${h}` : '';
    return `<div title="${String(h).padStart(2,'0')}:00 — ${val} touches (7d)" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:54px;gap:2px;">
      <div style="width:100%;height:${pctH}%;background:${col};opacity:${val > 0 ? '0.92' : '0.18'};border-radius:3px 3px 0 0;"></div>
      <span style="font-size:0.62rem;color:${isEve ? '#fcd34d' : '#94a3b8'};height:10px;line-height:10px;">${lbl}</span>
    </div>`;
  }).join('');
  const patternSummaryHtml = total7d > 0
    ? `<div style="font-size:0.8rem;color:#cbd5e1;margin-bottom:6px;">
         ☀️ Morn <b>${morn7d}</b> • 🌤️ Aft <b>${aft7d}</b> • <span style="color:#fcd34d;font-weight:800;">🌅 Eve (4–10pm) ${eve7d} (${evePct}%)</span>${night7d > 0 ? ` • 🌙 Night <b>${night7d}</b>` : ''}
         ${peakEveHr >= 0 ? `<br><span style="color:#fde68a;">Peak evening hour: <b>${String(peakEveHr).padStart(2,'0')}:00–${String(peakEveHr + 1).padStart(2,'0')}:00</b></span>` : ''}
       </div>
       <div style="display:flex;align-items:flex-end;gap:3px;padding:6px 6px 2px;background:rgba(15,23,42,0.75);border:1px solid #334155;border-radius:8px;margin-bottom:10px;">${barsHtml}</div>`
    : `<div style="font-size:0.8rem;color:#94a3b8;margin-bottom:10px;">Collecting time-of-day touch patterns (amber = 4pm–10pm evening window)...</div>`;

  const patToday = todayRec.patienceStats || {};
  const pat7d = { moves: 0, suits: 0, wins: 0, hints: 0, autoHints: 0, stuckTaps: 0, games: 0 };
  let patLatestSnap = null;
  last7Keys.forEach(k => {
    const d = usage[k] || {};
    const ps = d.patienceStats || {};
    pat7d.games += Number(d.patienceGames) || 0;
    pat7d.moves += Number(ps.moves) || 0;
    pat7d.suits += Number(ps.suits) || 0;
    pat7d.wins += Number(ps.wins) || 0;
    pat7d.hints += Number(ps.hints) || 0;
    pat7d.autoHints += Number(ps.autoHints) || 0;
    pat7d.stuckTaps += Number(ps.stuckTaps) || 0;
    if (!patLatestSnap && ps.lastBoard) patLatestSnap = ps.lastBoard;
  });
  const patStuckRate = pat7d.moves > 0 ? Math.round((pat7d.stuckTaps / (pat7d.moves + pat7d.stuckTaps)) * 100) : 0;
  const patSnapTxt = patLatestSnap
    ? `Latest board: <b>${patLatestSnap.suitsCount || 1}-Suit</b> • <b>${patLatestSnap.completed || 0}/8 suits</b> • ${patLatestSnap.moves || 0} moves • ${patLatestSnap.dealsLeft ?? '?'} deals left`
    : 'No recent Patience board recorded yet';
  const patTrackerHtml = `
    <div style="font-weight:900;color:#86efac;font-size:0.88rem;margin:8px 0 4px;">🕷️ Patience (Solitaire) Tracker (Today / ${Math.max(1, last7Keys.length)}d)</div>
    <div style="background:rgba(15,23,42,0.75);border:1px solid #334155;border-radius:8px;padding:7px 9px;font-size:0.8rem;color:#cbd5e1;margin-bottom:10px;line-height:1.45;">
      <div>${patSnapTxt}</div>
      <div>Today: <b>${Number(patToday.moves) || 0}</b> moves • <b>${Number(patToday.suits) || 0}</b> suits • <b>${Number(patToday.wins) || 0}</b> wins • 💡 ${Number(patToday.hints) || 0} hints (${Number(patToday.autoHints) || 0} auto) • ⚠️ ${Number(patToday.stuckTaps) || 0} stuck taps</div>
      <div style="color:#94a3b8;">7d Total: ${pat7d.games} games • ${pat7d.moves} moves • ${pat7d.suits} suits • ${pat7d.wins} wins • Stuck-tap rate: <b style="color:${patStuckRate > 35 ? '#fca5a5' : '#4ade80'};">${patStuckRate}%</b></div>
    </div>
  `;

  card.innerHTML = `
    <div style="font-weight:900;color:#fef08a;margin-bottom:6px;">📊 Nana's Daily Video, Radio &amp; Patience Use</div>
    <div style="font-size:0.9rem;color:#bae6fd;font-weight:800;margin-bottom:6px;">
      Today: 🎬 ${formatMediaDurationNearest5m(todayRec.videoSec)} &nbsp;•&nbsp; 🎻 ${formatMediaDurationNearest5m(todayRec.radioSec)} &nbsp;•&nbsp; 🕷️ ${fmtPatienceMin(todayRec.patienceSec)} (${fmtGames(todayRec.patienceGames)})
    </div>
    ${patTrackerHtml}
    <div style="font-weight:900;color:#fcd34d;font-size:0.88rem;margin:8px 0 4px;">🌅 Evening &amp; Time-of-Day Activity (Last ${Math.max(1, last7Keys.length)}d)</div>
    ${patternSummaryHtml}
    <details style="margin-bottom:10px;font-size:0.82rem;color:#cbd5e1;">
      <summary style="cursor:pointer;color:#93c5fd;font-weight:700;">📅 Daily History (${dayKeys.length}d)</summary>
      <div style="margin-top:4px;background:rgba(15,23,42,0.75);border:1px solid #334155;border-radius:8px;padding:6px 8px;max-height:150px;overflow-y:auto;">${historyRows}</div>
    </details>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
      <span style="font-weight:900;color:#fca5a5;font-size:0.9rem;">⚠️ Broken Video Alerts (${issueList.length})</span>
      ${issueList.length ? `<button type="button" id="btn-clear-video-issues" class="tone-btn" style="padding:3px 10px;font-size:0.75rem;background:#334155;">Clear</button>` : ''}
    </div>
    <div style="background:rgba(15,23,42,0.75);border:1px solid #334155;border-radius:8px;padding:6px 8px;max-height:150px;overflow-y:auto;">${issuesHtml}</div>
  `;

  const clearBtn = $('btn-clear-video-issues');
  if (clearBtn) {
    clearBtn.onclick = () => remove(refs.videoIssues).catch(() => {});
  }
}

if (role === 'nana') {
  onValue(refs.dailyUsage, snap => {
    state.dailyUsageSnap = snap.val() || {};
  });

  let pendingVideoSec = 0;
  let pendingRadioSec = 0;
  let pendingPatienceSec = 0;
  let pendingPatienceGames = 0;
  let pendingPatStats = { moves: 0, suits: 0, wins: 0, hints: 0, autoHints: 0, stuckTaps: 0 };
  let pendingPatLastBoard = null;
  const pendingIssues = {};
  NanaCore.countDailyIssue = (key) => { pendingIssues[key] = (pendingIssues[key] || 0) + 1; };
  let lastUsageTickMs = Date.now();
  let lastTrackedVideoTime = -1;
  let lastFlushMs = Date.now();
  let lpUsageTick = 0;

  const flushDailyUsage = () => {
    if (NanaCore.isTelemetryPaused?.()) {
      pendingVideoSec = 0;
      pendingRadioSec = 0;
      pendingPatienceSec = 0;
      pendingPatienceGames = 0;
      pendingPatStats = { moves: 0, suits: 0, wins: 0, hints: 0, autoHints: 0, stuckTaps: 0 };
      pendingPatLastBoard = null;
      Object.keys(pendingHourlyTouches).forEach(k => delete pendingHourlyTouches[k]);
      Object.keys(pendingIssues).forEach(k => delete pendingIssues[k]);
      return;
    }
    const addV = Math.floor(pendingVideoSec);
    const addR = Math.floor(pendingRadioSec);
    const addP = Math.floor(pendingPatienceSec);
    const addG = Math.floor(pendingPatienceGames);
    const touchEntries = Object.entries(pendingHourlyTouches).filter(([, v]) => v > 0);
    const patSnap = { ...pendingPatStats };
    const hasPatStats = Object.values(patSnap).some(v => v > 0) || !!pendingPatLastBoard;
    if (addV <= 0 && addR <= 0 && addP <= 0 && addG <= 0 && !touchEntries.length && !hasPatStats && !Object.keys(pendingIssues).length) return;
    pendingVideoSec -= addV;
    pendingRadioSec -= addR;
    pendingPatienceSec -= addP;
    pendingPatienceGames -= addG;
    const patBoardSnap = pendingPatLastBoard;
    pendingPatStats = { moves: 0, suits: 0, wins: 0, hints: 0, autoHints: 0, stuckTaps: 0 };
    pendingPatLastBoard = null;
    const touchSnapshot = Object.fromEntries(touchEntries);
    touchEntries.forEach(([k]) => delete pendingHourlyTouches[k]);
    const issueSnapshot = { ...pendingIssues };
    Object.keys(issueSnapshot).forEach(k => delete pendingIssues[k]);
    const dayKey = getUsageDateKey();
    runTransaction(refs.dailyUsage, current => {
      const next = (current && typeof current === 'object') ? { ...current } : {};
      const curDay = (next[dayKey] && typeof next[dayKey] === 'object') ? next[dayKey] : {};
      const mergedHourly = { ...(curDay.hourlyTouches || {}) };
      Object.entries(touchSnapshot).forEach(([k, v]) => {
        mergedHourly[k] = (Number(mergedHourly[k]) || 0) + v;
      });
      const curPs = (curDay.patienceStats && typeof curDay.patienceStats === 'object') ? curDay.patienceStats : {};
      const mergedPs = {
        moves: (Number(curPs.moves) || 0) + patSnap.moves,
        suits: (Number(curPs.suits) || 0) + patSnap.suits,
        wins: (Number(curPs.wins) || 0) + patSnap.wins,
        hints: (Number(curPs.hints) || 0) + patSnap.hints,
        autoHints: (Number(curPs.autoHints) || 0) + patSnap.autoHints,
        stuckTaps: (Number(curPs.stuckTaps) || 0) + patSnap.stuckTaps,
        lastBoard: patBoardSnap || curPs.lastBoard || null
      };
      next[dayKey] = {
        videoSec: (Number(curDay.videoSec) || 0) + addV,
        radioSec: (Number(curDay.radioSec) || 0) + addR,
        patienceSec: (Number(curDay.patienceSec) || 0) + addP,
        patienceGames: (Number(curDay.patienceGames) || 0) + addG,
        hourlyTouches: mergedHourly,
        patienceStats: mergedPs,
        // Always written, so a trouble-free day still counts as a recorded day in the weekly trend
        issues: Object.entries(issueSnapshot).reduce((acc, [k, v]) => ({ ...acc, [k]: (Number(acc[k]) || 0) + v }), { recorded: 1, ...(curDay.issues || {}) }),
        updatedAt: Date.now()
      };
      // Keep most recent 30 days
      const keys = Object.keys(next).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
      while (keys.length > 30) {
        delete next[keys.shift()];
      }
      return next;
    }).catch(() => {
      pendingVideoSec += addV;
      pendingRadioSec += addR;
      pendingPatienceSec += addP;
      pendingPatienceGames += addG;
      Object.keys(patSnap).forEach(k => { pendingPatStats[k] += patSnap[k]; });
      if (patBoardSnap && !pendingPatLastBoard) pendingPatLastBoard = patBoardSnap;
      Object.entries(issueSnapshot).forEach(([k, v]) => { pendingIssues[k] = (pendingIssues[k] || 0) + v; });
      Object.entries(touchSnapshot).forEach(([k, v]) => {
        pendingHourlyTouches[k] = (pendingHourlyTouches[k] || 0) + v;
      });
    });
  };

  hooks.onPatienceGameStarted = () => {
    pendingPatienceGames += 1;
    flushDailyUsage();
  };

  hooks.onPatienceStatsEvent = (type, meta = {}) => {
    if (NanaCore.isTelemetryPaused?.()) return;
    if (type === 'move') pendingPatStats.moves += 1;
    else if (type === 'suit_completed') pendingPatStats.suits += Math.max(1, Number(meta.count) || 1);
    else if (type === 'win') pendingPatStats.wins += 1;
    else if (type === 'hint') pendingPatStats.hints += 1;
    else if (type === 'auto_hint') pendingPatStats.autoHints += 1;
    else if (type === 'stuck_tap') pendingPatStats.stuckTaps += 1;
    else if (type === 'stuck_screen') logDiagEvent('game', 'pat_stuck', `${meta.completed || 0}/8 done after ${meta.moves || 0} moves`);
    if (meta && typeof meta === 'object') {
      pendingPatLastBoard = {
        suitsCount: Number(meta.suitsCount) || 1,
        completed: Number(meta.completed) || 0,
        moves: Number(meta.moves) || 0,
        dealsLeft: meta.dealsLeft != null ? Number(meta.dealsLeft) : null,
        at: Date.now()
      };
    }
    if (type === 'win' || type === 'suit_completed') flushDailyUsage();
  };

  setInterval(() => {
    const lowPower = NanaCore.isLowPowerMode();
    if (lowPower) {
      lpUsageTick++;
      if (lpUsageTick % 5 !== 0) return;
    } else {
      lpUsageTick = 0;
    }

    const now = Date.now();
    const dtSec = Math.min(lowPower ? 12 : 5, Math.max(0, (now - lastUsageTickMs) / 1000));
    lastUsageTickMs = now;
    const inCall = !!(state.currentState && state.currentState !== 'idle');

    const videoEl = $('nana-video-el');
    const videoPlaying = !!(
      !NanaCore.isVideoBlockedByLowPower() &&
      !inCall &&
      $('video-screen')?.classList.contains('active') &&
      videoEl && !videoEl.paused && !videoEl.ended && videoEl.readyState >= 2
    );
    if (videoPlaying) {
      const vt = Number(videoEl.currentTime) || 0;
      if (lastTrackedVideoTime >= 0 && vt > lastTrackedVideoTime + 0.1) {
        pendingVideoSec += dtSec;
      }
      lastTrackedVideoTime = vt;
    } else {
      lastTrackedVideoTime = -1;
    }

    const radioEl = $('nana-radio-stream');
    const radioPlaying = !!(
      !inCall &&
      radioEl && !radioEl.paused && !radioEl.ended && radioEl.readyState >= 2
    );
    if (radioPlaying) {
      pendingRadioSec += dtSec;
    }

    const patienceActive = !!(
      !inCall &&
      document.visibilityState === 'visible' &&
      !document.body.classList.contains('screen-dimmed') &&
      !state.isPhotoScreensaverActive &&
      $('patience-screen')?.classList.contains('active') &&
      $('bulletin-modal')?.style.display !== 'flex' &&
      (now - (Number(state.lastPatienceActivityMs) || 0) < 120000)
    );
    if (patienceActive) {
      pendingPatienceSec += dtSec;
    }

    const flushGapMs = lowPower ? 120000 : 30000;
    if (now - lastFlushMs >= flushGapMs) {
      lastFlushMs = now;
      flushDailyUsage();
    }
  }, 2000);

  window.addEventListener('pagehide', flushDailyUsage);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDailyUsage();
  });
}

// --- 6. PASSIVE UX FRICTION, GUARD-REJECTION LOGGER & REMOTE HELPER ACTIONS ---
const INTERACTIVE_UX_SEL = 'button, a, input, select, textarea, summary, [role="button"], #confirm-photo, .family-card, .nav-pill-btn, .staff-pill, .tg-text-display, .message-ticker-bar, .video-stage-box, .nana-chat-video-stage, .patience-card, #ringing-screen, #patience-board, .ch-key-btn, .nana-ss-overlay, .nana-predict-btn, .emoji-key-btn, .kb-letter-btn, .tg-send-btn, .chat-photos-btn, .cpb-close-btn, .cpb-nav-btn, .cpb-stage';
const UX_LOG_LIMIT = 150;
let lastUxWriteMs = 0;
let lastUxDedupKey = '';
let lastUxDedupMs = 0;
let lastGuardRejectMs = 0;

function stripUndefinedShallow(obj) {
  const out = {};
  Object.entries(obj || {}).forEach(([k, v]) => {
    if (v !== undefined) out[k] = v;
  });
  return out;
}

export function logUxFriction(kind, detail, extra = {}) {
  if (role !== 'nana') return;
  if (NanaCore.isTelemetryPaused?.()) return;
  const now = Date.now();
  const cleanKind = String(kind || 'info').slice(0, 32);
  if (cleanKind === 'guard_reject') lastGuardRejectMs = now;
  const cleanDetail = String(detail || '').trim().slice(0, 110);
  const dedupKey = `${cleanKind}|${cleanDetail}`;
  if (dedupKey === lastUxDedupKey && (now - lastUxDedupMs < 1200)) return;
  if (now - lastUxWriteMs < 350) return;
  lastUxWriteMs = now;
  lastUxDedupKey = dedupKey;
  lastUxDedupMs = now;
  if (['dead_tap', 'rage_tap', 'touch_cancel', 'guard_reject'].includes(cleanKind) && extra.worked !== true) NanaCore.countDailyIssue?.('missedTaps');
  if (cleanKind === 'call_friction') NanaCore.countDailyIssue?.('stuck');

  const payload = stripUndefinedShallow({
    ts: now,
    ver: CONFIG.appVersion || '',
    kind: cleanKind,
    detail: cleanDetail,
    screen: getNanaCurrentScreenState(),
    ...extra
  });
  try {
    push(refs.uxFriction, payload).catch(() => {});
  } catch (_) {}
}
NanaCore.logUxFriction = logUxFriction;

if (role === 'nana') {
  const describeElementBrief = (el) => {
    if (!el || !el.tagName) return '';
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => `.${c}`).join('')
      : '';
    return `${tag}${id || cls}`.slice(0, 36);
  };

  const getTopmostUxScopeRoot = () => {
    const modalIds = ['nana-voice-record-overlay', 'nana-reply-chooser-overlay', 'confirm-modal', 'no-answer-modal', 'nana-question-modal', 'chat-photo-browser-overlay', 'care-home-staff-modal', 'bulletin-modal'];
    for (const id of modalIds) {
      const m = $(id);
      if (m && getComputedStyle(m).display !== 'none') return m;
    }
    return document.querySelector('.screen.active') || document.body;
  };

  const findNearestControlInfo = (x, y) => {
    const scopeRoot = getTopmostUxScopeRoot();
    let best = null;
    let bestDist = 140;
    scopeRoot.querySelectorAll('button, .family-card, .nav-pill-btn, .staff-pill, .tg-text-display, .message-ticker-bar, .tg-send-btn, .chat-photos-btn').forEach(el => {
      if (!el.getClientRects().length) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') return;
      const r = el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return;
      const cx = Math.max(r.left, Math.min(x, r.right));
      const cy = Math.max(r.top, Math.min(y, r.bottom));
      const d = Math.hypot(x - cx, y - cy);
      if (d < bestDist) {
        const lbl = (el.innerText || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim();
        if (lbl) {
          bestDist = d;
          const midX = (r.left + r.right) / 2;
          const midY = (r.top + r.bottom) / 2;
          const dx = x - midX;
          const dy = y - midY;
          const dir = Math.abs(dy) >= Math.abs(dx)
            ? (dy < 0 ? 'above' : 'below')
            : (dx < 0 ? 'left of' : 'right of');
          best = { label: lbl.slice(0, 28), distPx: Math.round(d), dir };
        }
      }
    });
    return best;
  };

  // Plain onclick buttons: note that the tap did something (touch-bound controls note it themselves)
  window.addEventListener('click', (e) => {
    const el = e.target?.closest?.(INTERACTIVE_UX_SEL);
    if (el && !el._featherCleanup && !el.onpointerdown && !el.matches('.cpb-stage')) state.lastTapHandledMs = Date.now();
  }, { capture: true, passive: true });
  const didTapWork = (startTs) => state.lastTapHandledMs >= startTs && lastGuardRejectMs < startTs;

  let uxStart = null;
  const recentTaps = [];
  let lastRageLogMs = 0;

  window.addEventListener('pointerdown', (e) => {
    if (e.isPrimary === false) return;
    if (state.currentState && state.currentState !== 'idle') return;
    if (state.isWakeTap) return; // Logged as wake_tap
    uxStart = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      ts: Date.now(),
      target: e.target,
      pointerType: e.pointerType || 'touch'
    };
  }, { capture: true, passive: true });

  window.addEventListener('pointercancel', (e) => {
    if (!uxStart || e.pointerId !== uxStart.id) return;
    const start = uxStart;
    uxStart = null;
    if (state.currentState && state.currentState !== 'idle') return;
    if (state.isPhotoScreensaverActive || document.body.classList.contains('screen-dimmed')) return;
    const interactive = start.target?.closest?.(INTERACTIVE_UX_SEL);
    if (!interactive) return;
    if (interactive.closest('#bulletin-posts-container')) return;
    const lbl = (interactive.innerText || interactive.id || describeElementBrief(interactive)).replace(/\s+/g, ' ').trim().slice(0, 28);
    logUxFriction('touch_cancel', `Touch cancelled on "${lbl}"`, {
      worked: didTapWork(start.ts),
      touchMs: Date.now() - start.ts,
      targetEl: describeElementBrief(interactive),
      pointerType: start.pointerType
    });
  }, { capture: true, passive: true });

  window.addEventListener('pointerup', (e) => {
    if (!uxStart || e.pointerId !== uxStart.id) return;
    const start = uxStart;
    uxStart = null;
    if (state.currentState && state.currentState !== 'idle') return;
    if (state.isPhotoScreensaverActive || document.body.classList.contains('screen-dimmed')) return;

    const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    if (dist > 18) return; // Ignore scroll/drag gestures
    if (start.target?.closest?.('.nana-spider-root')) return; // Solitaire tracks its own stuck_tap events
    if (start.target?.closest?.('#nana-voice-record-overlay') && !start.target.closest('button')) return; // Counted once per recording

    const now = Date.now();
    const touchMs = Math.max(0, now - start.ts);
    const xPct = Math.round((e.clientX / Math.max(1, window.innerWidth || 1)) * 100);
    const yPct = Math.round((e.clientY / Math.max(1, window.innerHeight || 1)) * 100);
    // Ignore accidental tablet bezel/case brushes and prolonged resting-hand holds
    if ((xPct <= 1 || xPct >= 99) && touchMs < 40) return;
    if (touchMs > 3000) return;
    const interactive = start.target?.closest?.(INTERACTIVE_UX_SEL);

    // 1. Rage tap detection (3+ taps within 2s & 90px)
    const tap = { ts: now, x: e.clientX, y: e.clientY, worked: false };
    recentTaps.push(tap);
    setTimeout(() => { tap.worked = didTapWork(start.ts); }, 80); // after the button's own handlers have run
    while (recentTaps.length && (now - recentTaps[0].ts > 2000)) recentTaps.shift();
    const cluster = recentTaps.filter(t => Math.hypot(t.x - e.clientX, t.y - e.clientY) <= 90);
    if (cluster.length >= 3 && (now - lastRageLogMs > 3000)) {
      lastRageLogMs = now;
      const near = interactive ? null : findNearestControlInfo(e.clientX, e.clientY);
      const lbl = interactive
        ? (interactive.innerText || interactive.id || 'button').replace(/\s+/g, ' ').trim().slice(0, 28)
        : (near?.label || 'empty area');
      const isIntentionalRepeatKey = /^(⌫\s*(delete|word)|space\s*bar)$/i.test(lbl);
      if (isIntentionalRepeatKey) return;
      const afterGuardReject = (now - lastGuardRejectMs) <= 5000;
      const screen = getNanaCurrentScreenState();
      setTimeout(() => {
        const tapsWorked = cluster.filter(t => t.worked).length;
        logUxFriction('rage_tap', `${cluster.length} rapid taps on/near "${lbl}"${afterGuardReject ? ' [after guard]' : ''}`, {
          screen,
          count: cluster.length,
          tapsWorked,
          worked: tapsWorked === cluster.length,
          afterGuardReject,
          xPct,
          yPct,
          touchMs,
          targetEl: describeElementBrief(interactive || start.target),
          pointerType: start.pointerType
        });
      }, 120);
      return;
    }

    // 2. Dead-zone tap detection (tapped non-interactive text/background)
    if (!interactive) {
      if (start.target?.closest?.('#bulletin-posts-container')) return; // Reading/scrolling chat messages is normal
      const near = findNearestControlInfo(e.clientX, e.clientY);
      const detail = near
        ? `Tapped ${near.distPx}px ${near.dir} "${near.label}"`
        : 'Tapped non-button area';
      const extraPayload = {
        xPct,
        yPct,
        touchMs,
        targetEl: describeElementBrief(start.target),
        pointerType: start.pointerType
      };
      if (near) extraPayload.nearestDistPx = near.distPx;
      logUxFriction('dead_tap', detail, extraPayload);
    }
  }, { capture: true, passive: true });

  // 3. Abandoned screen detection (opened Chat/Video/Radio/Patience and left within 5s)
  let prevScreenTrack = { screen: getNanaCurrentScreenState(), enteredAt: Date.now() };
  setInterval(() => {
    const cur = getNanaCurrentScreenState();
    if (cur !== prevScreenTrack.screen) {
      const stayedMs = Date.now() - prevScreenTrack.enteredAt;
      const wasTrackable = ['chat', 'video_playing', 'video_paused', 'radio', 'patience'].includes(prevScreenTrack.screen);
      if (wasTrackable && stayedMs >= 300 && stayedMs < 5000 && (!state.currentState || state.currentState === 'idle')) {
        logUxFriction('abandoned_screen', `Left ${prevScreenTrack.screen} after ${(stayedMs / 1000).toFixed(1)}s`, { stayedMs });
      }
      prevScreenTrack = { screen: cur, enteredAt: Date.now() };
    }
  }, 1000);

  window.dismissNanaScreensaver = () => {
    hooks.stopPhotoScreensaver?.('remote_assist');
    window.wakeFromNightMode?.();
    window.wakeScreenAndResetDimTimer?.();
  };

  // 4. Remote Helper Actions listener
  onValue(refs.remoteAssistCmd, (snap) => {
    const val = snap.val();
    const action = String(val?.action || '').trim();
    const ts = Number(val?.requestedAt) || 0;
    if (!action || !ts) return;
    const lastHandled = Number(localStorage.getItem('nana_last_remote_assist_at') || 0);
    if (ts <= lastHandled || (Date.now() - ts) > 2 * 60 * 1000) return;
    localStorage.setItem('nana_last_remote_assist_at', String(ts));

    if (state.currentState && state.currentState !== 'idle') return; // Never disrupt an active call

    if (action === 'go_home') {
      window.closeSeniorKeyboard?.(false);
      window.closeChatPhotoBrowser?.();
      window.closeReplyChooser?.();
      window.dismissCallConfirm?.();
      window.hideImportantMessageForCall?.();
      if ($('nana-question-modal')) $('nana-question-modal').style.display = 'none';
      window.closeCareHomeStaffModal?.(false);
      window.switchNanaMainTab?.('calls', true);
      window.dismissNanaScreensaver?.();
    } else if (action === 'close_popups') {
      window.closeSeniorKeyboard?.(true);
      window.closeChatPhotoBrowser?.();
      window.closeReplyChooser?.();
      window.dismissCallConfirm?.();
      window.hideImportantMessageForCall?.();
      if ($('nana-question-modal')) $('nana-question-modal').style.display = 'none';
      window.closeCareHomeStaffModal?.(false);
      window.wakeScreenAndResetDimTimer?.();
    } else if (action === 'play_latest_voice') {
      window.dismissNanaScreensaver?.();
      if ($('bulletin-modal')?.style.display !== 'flex') window.openFamilyBulletin?.();
      const entries = Object.entries(state.bulletinSnap || {})
        .filter(([, m]) => m && (m.type === 'voice' || m.voiceUrl || m.audioUrl) && !m.fromNana && m.author?.toLowerCase() !== 'nana')
        .sort((a, b) => (Number(b[1]?.timestamp) || 0) - (Number(a[1]?.timestamp) || 0));
      if (entries.length) {
        setTimeout(() => window.toggleChatVoiceMessage?.(entries[0][0]), 250);
      }
    } else if (action === 'stop_media') {
      window.stopRadioAndSync?.(true);
      hooks.pauseVideo?.('remote_assist');
    } else if (action === 'wake_screen') {
      window.dismissNanaScreensaver?.();
    } else if (action === 'open_launcher') {
      window.dismissNanaScreensaver?.();
      window.AndroidBridge?.unlockAdminForFiveMinutes?.();
      window.AndroidBridge?.openLenovoLauncher?.();
    } else if (action === 'open_android_settings') {
      window.dismissNanaScreensaver?.();
      window.AndroidBridge?.unlockAdminForFiveMinutes?.();
      window.AndroidBridge?.openAndroidSettings?.();
    } else if (action === 'relock_kiosk') {
      window.AndroidBridge?.relockKioskNow?.();
    }
  });
}

let uxFilterMode = 'all';

function getSortedUxFrictionEntries() {
  return Object.entries(state.uxFrictionSnap || {})
    .filter(([, v]) => v && v.ts)
    .sort((a, b) => (Number(b[1].ts) || 0) - (Number(a[1].ts) || 0));
}

function describeTapOutcome(v) {
  if (v.tapsWorked != null) return `${v.tapsWorked} of ${v.count} taps worked`;
  if (v.worked != null) return v.worked ? 'tap still worked' : 'tap did nothing';
  return '';
}

function formatUxEventExtras(v) {
  const extras = [];
  const outcome = describeTapOutcome(v);
  if (outcome) extras.push(outcome);
  if (v.xPct != null && v.yPct != null) extras.push(`pos=${v.xPct}%,${v.yPct}%`);
  if (v.touchMs != null) extras.push(`hold=${v.touchMs}ms`);
  if (v.gapMs != null) extras.push(`gap=${v.gapMs}ms${v.minGapMs ? `<${v.minGapMs}ms` : ''}`);
  if (v.distPx != null) extras.push(`drift=${v.distPx}px${v.maxMovePx ? `>${v.maxMovePx}px` : ''}`);
  if (v.earlyTaps != null) extras.push(`taps=${v.earlyTaps}`, `prompt=${v.promptOff ? 'turned off' : (v.promptSpoken ? 'spoken' : 'not spoken')}`);
  if (v.speechMs != null) extras.push(`speech=${v.speechMs}ms`);
  if (v.peakRms != null) extras.push(`rms=${v.peakRms}`);
  if (v.elapsedSec != null) extras.push(`dur=${v.elapsedSec}s`);
  if (v.manualDone != null) extras.push(`manualDone=${v.manualDone}`);
  if (v.key) extras.push(`key="${v.key}"`);
  if (v.target) extras.push(`target="${v.target}"`);
  if (v.targetEl) extras.push(`el=${v.targetEl}`);
  if (v.stayedMs != null) extras.push(`stayed=${(v.stayedMs / 1000).toFixed(1)}s`);
  if (v.ver) extras.push(`v${v.ver}`);
  return extras;
}

function buildUxFrictionReviewReport(entries) {
  const nowStr = new Date().toLocaleString('en-GB', { hour12: false });
  const p = state.presenceSnap || {};
  const countsByKind = {};
  const hotspotMap = new Map();

  const normalizeHotspotDetail = (kind, detail) => {
    const raw = String(detail || '');
    if (kind === 'rage_tap') {
      return raw.replace(/^\d+\s+rapid taps on\/near\s+/i, 'rapid taps on/near ').replace(/\s*\[after guard\]\s*/i, '');
    }
    return raw;
  };

  entries.forEach(([, v]) => {
    const k = v.kind || 'other';
    countsByKind[k] = (countsByKind[k] || 0) + 1;
    if (v.worked === true) return;
    const hKey = `[${k}] (${v.screen || 'Unknown'}) ${normalizeHotspotDetail(k, v.detail)}`;
    hotspotMap.set(hKey, (hotspotMap.get(hKey) || 0) + 1);
  });

  const topHotspots = Array.from(hotspotMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  const lines = [
    `=== NanaPhone UX Friction Review Report ===`,
    `Generated: ${nowStr} | Portal Version: v${CONFIG.appVersion}`,
    `Tablet Status: ${p.online ? 'Online' : 'Offline'} | Screen: ${p.currentScreen || 'Unknown'} | Battery: ${p.batteryLevel != null ? `${p.batteryLevel}% (${p.isCharging ? 'Charging' : 'Unplugged'})` : 'Unknown'} | LowPower: ${p.lowPowerMode ? 'ON' : 'OFF'}`,
    `Key UX Settings: entryMode=${settings.nanaMessageEntryMode || 'choice'}, kbLayout=${settings.keyboardLayout || 'qwerty'}, kbTimeout=${settings.keyboardTimeoutSec ?? 60}s, keyGuard=${settings.keyGuardMs ?? 160}ms, voiceSilence=${settings.voiceAutoSendSilenceSec ?? 6}s, voiceNoSpeech=${settings.voiceNoSpeechCancelSec ?? 15}s, voiceTvGuard=${settings.voiceTvGuardMode || 'normal'}, noiseSupp=${settings.voiceNoiseSuppression !== false}`,
    ``
  ];

  const kindOrder = ['guard_reject', 'dead_tap', 'rage_tap', 'touch_cancel', 'voice_friction', 'kb_timeout', 'kb_backspace', 'abandoned_screen', 'call_friction', 'wake_tap'];
  const summaryParts = kindOrder
    .filter(k => countsByKind[k])
    .map(k => `${k}=${countsByKind[k]}`);
  Object.keys(countsByKind).forEach(k => {
    if (!kindOrder.includes(k)) summaryParts.push(`${k}=${countsByKind[k]}`);
  });
  lines.push(`Summary (${entries.length} events): ${summaryParts.length ? summaryParts.join(', ') : 'None'}`);

  if (topHotspots.length) {
    lines.push(``, `Top Recurring Friction Hotspots (taps that still worked are left out):`);
    topHotspots.forEach(([label, cnt], idx) => {
      lines.push(`  ${idx + 1}. (${cnt}x) ${label}`);
    });
  }

  const videoIssues = Object.values(state.videoIssuesSnap || {}).filter(Boolean);
  if (videoIssues.length) {
    lines.push(``, `Active Broken Video Alerts (${videoIssues.length}):`);
    videoIssues.slice(0, 8).forEach(vi => {
      lines.push(`  - ${vi.title || 'Video'}: ${vi.reason || 'error'}`);
    });
  }

  lines.push(``, `Timeline (newest first, ${entries.length} events):`);
  if (!entries.length) {
    lines.push(`  (No friction events logged yet)`);
  } else {
    entries.forEach(([, v]) => {
      const d = new Date(Number(v.ts));
      const dt = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
      const tm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      const extras = formatUxEventExtras(v);
      lines.push(`- [${dt} ${tm}] [${v.kind}] (${v.screen || '?'}) ${v.detail || ''}${extras.length ? ` | ${extras.join(' ; ')}` : ''}`);
    });
  }
  return lines.join('\n');
}

function showUxReportCopyModal(reportText) {
  let modal = $('ux-report-copy-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'ux-report-copy-modal';
    modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:10090;background:rgba(2,6,23,0.92);align-items:center;justify-content:center;padding:18px;';
    modal.innerHTML = `
      <div style="width:min(680px,95vw);background:#0f172a;border:3px solid #38bdf8;border-radius:20px;padding:18px;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div style="font-size:1.1rem;font-weight:900;color:#fef08a;">📋 UX Friction Review Report</div>
          <button type="button" class="opt-btn" style="flex:0;padding:5px 12px;background:#7f1d1d;color:#fff;" onclick="document.getElementById('ux-report-copy-modal').style.display='none'">✖ Close</button>
        </div>
        <div style="font-size:0.85rem;color:#cbd5e1;">Tap Select All &amp; Copy, then paste straight into chat for review:</div>
        <textarea id="ux-report-copy-ta" readonly style="width:100%;height:300px;background:#020617;color:#e2e8f0;border:2px solid #334155;border-radius:12px;padding:10px;font-family:monospace;font-size:0.8rem;user-select:text;-webkit-user-select:text;"></textarea>
      </div>
    `;
    document.body.appendChild(modal);
  }
  const ta = $('ux-report-copy-ta');
  if (ta) {
    ta.value = reportText;
    modal.style.display = 'flex';
    setTimeout(() => { ta.focus(); ta.select(); }, 50);
  }
}

window.copyUxFrictionReport = async () => {
  const entries = getSortedUxFrictionEntries();
  const report = buildUxFrictionReviewReport(entries);
  const st = $('lbl-ux-export-status');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(report);
      if (st) {
        st.style.color = '#4ade80';
        st.innerText = '✅ Copied! Ready to paste';
        setTimeout(() => { if ($('lbl-ux-export-status')) $('lbl-ux-export-status').innerText = ''; }, 3500);
      }
      return;
    }
  } catch (_) {}
  showUxReportCopyModal(report);
};

window.downloadUxFrictionReport = (format = 'txt') => {
  const entries = getSortedUxFrictionEntries();
  const dateStamp = new Date().toISOString().slice(0, 10);
  const isJson = format === 'json';
  const content = isJson
    ? JSON.stringify({
        generatedAt: new Date().toISOString(),
        appVersion: CONFIG.appVersion,
        presence: state.presenceSnap || {},
        uxSettings: {
          nanaMessageEntryMode: settings.nanaMessageEntryMode || 'choice',
          keyboardLayout: settings.keyboardLayout || 'qwerty',
          keyboardTimeoutSec: settings.keyboardTimeoutSec ?? 60,
          keyGuardMs: settings.keyGuardMs ?? 160,
          voiceAutoSendSilenceSec: settings.voiceAutoSendSilenceSec ?? 6,
          voiceNoSpeechCancelSec: settings.voiceNoSpeechCancelSec ?? 15,
          voiceTvGuardMode: settings.voiceTvGuardMode || 'normal',
          voiceNoiseSuppression: settings.voiceNoiseSuppression !== false
        },
        events: entries.map(([id, v]) => ({ id, ...v }))
      }, null, 2)
    : buildUxFrictionReviewReport(entries);

  const blob = new Blob([content], { type: isJson ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `nanaphone-ux-report-${dateStamp}.${isJson ? 'json' : 'txt'}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);

  const st = $('lbl-ux-export-status');
  if (st) {
    st.style.color = '#4ade80';
    st.innerText = `✅ Downloaded .${isJson ? 'json' : 'txt'}`;
    setTimeout(() => { if ($('lbl-ux-export-status')) $('lbl-ux-export-status').innerText = ''; }, 3500);
  }
};

window.setRyanUxFilter = (mode) => {
  uxFilterMode = mode || 'all';
  renderRyanUxFrictionAndHelper();
};

window.clearUxFrictionLog = async () => {
  try {
    await remove(refs.uxFriction);
    state.uxFrictionSnap = {};
    renderRyanUxFrictionAndHelper();
  } catch (_) {}
};

window.sendRemoteHelperAction = async (action, label) => {
  const st = $('lbl-remote-assist-status');
  try {
    if (st) { st.style.color = '#38bdf8'; st.innerText = `⏳ Sending "${label}"...`; }
    await set(refs.remoteAssistCmd, {
      action,
      requestedAt: Date.now(),
      requestedBy: activeFamilyMember?.id || 'ryan'
    });
    if (st) {
      st.style.color = '#4ade80';
      st.innerText = `✅ Sent: ${label}`;
      setTimeout(() => { if ($('lbl-remote-assist-status')) $('lbl-remote-assist-status').innerText = ''; }, 3500);
    }
  } catch (_) {
    if (st) { st.style.color = '#f87171'; st.innerText = '⚠️ Failed to send'; }
  }
};

function renderRyanUxFrictionAndHelper() {
  if (role !== 'family' || !isAdminFamilyMember) return;
  const mount = $('family-settings-mount');
  if (!mount) return;

  let acc = $('ryan-ux-accordion');
  let card = $('ryan-ux-card');
  if (!acc) {
    acc = document.createElement('details');
    acc.id = 'ryan-ux-accordion';
    acc.className = 'controls-accordion';
    acc.dataset.ctrlTab = 'tools';
    acc.innerHTML = `
      <summary><span>🛟 Remote Helper &amp; UX Friction Log</span><span id="ryan-ux-acc-meta" class="controls-acc-meta"></span></summary>
      <div class="controls-acc-body"><div id="ryan-ux-card" class="settings-card"></div></div>
    `;
    const insightsAcc = $('ryan-insights-accordion');
    const shared = $('shared-settings-cards');
    if (insightsAcc && insightsAcc.parentNode) {
      insightsAcc.before(acc);
    } else if (shared) {
      shared.appendChild(acc);
    } else {
      mount.appendChild(acc);
    }
    window.applyControlsTabVisibility?.();
    card = $('ryan-ux-card');
  }
  if (!card) return;

  const entries = getSortedUxFrictionEntries();
  const guardCount = entries.filter(([, v]) => v.kind === 'guard_reject').length;
  const tapCount = entries.filter(([, v]) => v.kind === 'dead_tap' || v.kind === 'rage_tap' || v.kind === 'touch_cancel').length;
  const voiceCount = entries.filter(([, v]) => v.kind === 'voice_friction').length;
  const meta = $('ryan-ux-acc-meta');
  if (meta) {
    meta.innerText = entries.length ? `${entries.length} events • ${guardCount} guard blocks` : 'No friction logged';
  }

  const filtered = entries.filter(([, v]) => {
    if (uxFilterMode === 'guards') return v.kind === 'guard_reject';
    if (uxFilterMode === 'taps') return v.kind === 'dead_tap' || v.kind === 'rage_tap' || v.kind === 'touch_cancel';
    if (uxFilterMode === 'voice') return v.kind === 'voice_friction';
    if (uxFilterMode === 'kb') return v.kind === 'kb_timeout' || v.kind === 'kb_backspace' || v.kind === 'abandoned_screen' || v.kind === 'call_friction';
    return true;
  }).slice(0, 80);

  const badgeFor = (k) => {
    if (k === 'guard_reject') return '<span style="background:#7c2d12;color:#fed7aa;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">🛡️ GUARD</span>';
    if (k === 'rage_tap') return '<span style="background:#7f1d1d;color:#fecaca;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">🔥 RAGE</span>';
    if (k === 'dead_tap') return '<span style="background:#1e3a8a;color:#bfdbfe;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">👆 MIS-TAP</span>';
    if (k === 'touch_cancel') return '<span style="background:#9a3412;color:#ffedd5;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">⚠️ CANCEL</span>';
    if (k === 'voice_friction') return '<span style="background:#065f46;color:#a7f3d0;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">🎙️ VOICE</span>';
    if (k === 'kb_timeout' || k === 'kb_backspace') return '<span style="background:#581c87;color:#e9d5ff;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">⌨️ KB</span>';
    if (k === 'call_friction') return '<span style="background:#831843;color:#fbcfe8;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">📞 CALL</span>';
    if (k === 'wake_tap') return '<span style="background:#713f12;color:#fef08a;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">☀️ WOKE</span>';
    if (k === 'abandoned_screen') return '<span style="background:#3f3f46;color:#e4e4e7;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">🚪 LEFT</span>';
    return `<span style="background:#334155;color:#cbd5e1;padding:1px 6px;border-radius:6px;font-size:0.75rem;font-weight:800;">${esc(k)}</span>`;
  };

  const rowsHtml = filtered.length
    ? filtered.map(([, v]) => {
        const d = new Date(Number(v.ts));
        const tStr = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const extras = [v.screen, ...formatUxEventExtras(v)].filter(Boolean);
        return `<div style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,0.16);font-size:0.84rem;line-height:1.35;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${badgeFor(v.kind)}
            <span style="color:#94a3b8;font-size:0.78rem;">${esc(tStr)}</span>
            <span style="color:#f8fafc;font-weight:700;">${esc(v.detail || '')}</span>
          </div>
          ${extras.length ? `<div style="color:#94a3b8;font-size:0.76rem;margin-top:2px;">${esc(extras.join(' • '))}</div>` : ''}
        </div>`;
      }).join('')
    : '<div style="color:#94a3b8;font-size:0.86rem;padding:8px 0;">No friction events in this view yet.</div>';

  const filterBtnStyle = (m) => uxFilterMode === m
    ? 'background:#0284c7;border-color:#38bdf8;color:#fff;padding:5px 10px;font-size:0.8rem;'
    : 'padding:5px 10px;font-size:0.8rem;';

  card.innerHTML = `
    <div class="settings-label"><span>🛟 Remote Helper Actions</span><span id="lbl-remote-assist-status" style="font-size:0.84rem;color:#38bdf8;"></span></div>
    <div class="settings-sub" style="margin-bottom:6px;">Safe one-tap assists if Nana gets stuck in a menu or needs a voice note played.</div>
    <div class="opt-row" style="margin-bottom:8px;">
      <button type="button" class="opt-btn" onclick="sendRemoteHelperAction('go_home', 'Go Home')">🏠 Go Home</button>
      <button type="button" class="opt-btn" onclick="sendRemoteHelperAction('close_popups', 'Close Keyboard/Popups')">⌨️ Close KB/Popups</button>
      <button type="button" class="opt-btn" onclick="sendRemoteHelperAction('play_latest_voice', 'Play Latest Voice Note')">🔊 Play Latest Voice</button>
      <button type="button" class="opt-btn" onclick="sendRemoteHelperAction('stop_media', 'Stop Radio/Video')">⏹️ Stop Media</button>
      <button type="button" class="opt-btn" onclick="sendRemoteHelperAction('wake_screen', 'Wake Screen')">💡 Wake Screen</button>
    </div>
    <div class="settings-sub" style="margin-bottom:5px;">🔧 Remote Tablet / Kiosk Controls (unlocks kiosk for 5 mins):</div>
    <div class="opt-row" style="margin-bottom:12px;">
      <button type="button" class="opt-btn" style="background:#d97706;border-color:#fde047;color:#000;font-weight:800;" onclick="if(confirm('Unlock kiosk for 5 mins and open Lenovo Launcher on Nana\\x27s tablet?')) sendRemoteHelperAction('open_launcher', 'Lenovo Launcher')">🏠 Launch Lenovo Launcher</button>
      <button type="button" class="opt-btn" style="background:#2563eb;border-color:#93c5fd;color:#fff;" onclick="if(confirm('Unlock kiosk for 5 mins and open Android Settings on Nana\\x27s tablet?')) sendRemoteHelperAction('open_android_settings', 'Android Settings')">⚙️ Android Settings</button>
      <button type="button" class="opt-btn" style="background:#16a34a;border-color:#86efac;color:#fff;" onclick="sendRemoteHelperAction('relock_kiosk', 'Re-Lock Kiosk')">🔒 Re-Lock Kiosk</button>
    </div>

    <div class="settings-label" style="margin-top:4px;"><span>🕵️ UX Friction &amp; Diagnostic Log (${entries.length})</span><span id="lbl-ux-export-status" style="font-size:0.82rem;color:#4ade80;"></span></div>
    <div class="settings-sub" style="margin-bottom:6px;">${guardCount} guard blocks • ${tapCount} tap issues • ${voiceCount} voice issues (last ${UX_LOG_LIMIT} kept).</div>
    <div class="opt-row" style="margin-bottom:8px;">
      <button type="button" class="opt-btn" style="background:#059669;border-color:#6ee7b7;color:#fff;font-weight:800;" onclick="copyUxFrictionReport()">📋 Copy Review Report</button>
      <button type="button" class="opt-btn controls-action-btn" onclick="downloadUxFrictionReport('txt')">⬇️ .txt</button>
      <button type="button" class="opt-btn controls-action-btn" onclick="downloadUxFrictionReport('json')">⬇️ .json</button>
      <button type="button" class="opt-btn controls-action-btn" style="background:#334155;" onclick="if(confirm('Clear all logged UX friction events?')) clearUxFrictionLog()">🧹 Clear</button>
    </div>
    <div class="opt-row" style="margin-bottom:8px;">
      <button type="button" class="opt-btn" style="${filterBtnStyle('all')}" onclick="setRyanUxFilter('all')">All</button>
      <button type="button" class="opt-btn" style="${filterBtnStyle('guards')}" onclick="setRyanUxFilter('guards')">🛡️ Guards</button>
      <button type="button" class="opt-btn" style="${filterBtnStyle('taps')}" onclick="setRyanUxFilter('taps')">👆 Taps</button>
      <button type="button" class="opt-btn" style="${filterBtnStyle('voice')}" onclick="setRyanUxFilter('voice')">🎙️ Voice</button>
      <button type="button" class="opt-btn" style="${filterBtnStyle('kb')}" onclick="setRyanUxFilter('kb')">⌨️ KB/Calls</button>
    </div>
    <div style="max-height:280px;overflow-y:auto;padding-right:4px;">${rowsHtml}</div>
  `;
}

// --- 7. LIGHTWEIGHT 48-HOUR DIAGNOSTIC & USAGE LOG (TABLET HEALTH + STRUGGLE SIGNALS) ---
const DIAG_LOG_LIMIT = 300;
const DIAG_WINDOW_MS = 48 * 60 * 60 * 1000;
let lastDiagWriteMs = 0;
let lastDiagNavWriteMs = 0;
let lastDiagDedupKey = '';
let lastDiagDedupMs = 0;

export function logDiagEvent(cat, ev, detail = '', extra = {}) {
  if (role !== 'nana') return;
  if (NanaCore.isTelemetryPaused?.()) return;
  const now = Date.now();
  const cCat = String(cat || 'info').slice(0, 16);
  const cEv = String(ev || 'event').slice(0, 28);
  const cDet = String(detail || '').trim().slice(0, 110);
  const dedupKey = `${cCat}|${cEv}|${cDet}`;
  const isNav = (cCat === 'nav' && cEv === 'screen');
  const dedupWindow = isNav ? 1500 : 15000;
  if (dedupKey === lastDiagDedupKey && (now - lastDiagDedupMs < dedupWindow)) return;
  if (isNav) {
    if (now - lastDiagNavWriteMs < 400) return;
    lastDiagNavWriteMs = now;
  } else {
    // Call and struggle events often come in pairs (e.g. a call plus "rapid retry"), so never drop the second one
    if (cCat !== 'call' && cCat !== 'struggle' && !cEv.startsWith('voice_') && now - lastDiagWriteMs < 250) return;
    lastDiagWriteMs = now;
  }

  if (cCat === 'call' && cEv.startsWith('out_')) NanaCore.countDailyIssue?.('unansweredCalls');
  if (cCat === 'struggle' || cEv === 'pat_stuck') NanaCore.countDailyIssue?.('stuck');
  if (cCat === 'chat' && /^voice_(blocked|unheard|failed)$/.test(cEv)) NanaCore.countDailyIssue?.('voiceProblems');

  lastDiagDedupKey = dedupKey;
  lastDiagDedupMs = now;

  const payload = stripUndefinedShallow({
    ts: now,
    ver: CONFIG.appVersion || '',
    cat: cCat,
    ev: cEv,
    scr: getNanaCurrentScreenState(),
    det: cDet
  });
  if (typeof extra.dur === 'number' && Number.isFinite(extra.dur)) {
    payload.dur = Math.max(0, Math.round(extra.dur));
  }
  try {
    push(refs.diagLog, payload).catch(() => {});
  } catch (_) {}
}
NanaCore.logDiagEvent = logDiagEvent;

// Struggle Signal Trackers (zero background loops)
let recentScreenNavs = [];
let lastPingPongLogMs = 0;
let lastMeaningfulActionMs = 0;
let wakeSessionStartMs = 0;
let wakeSessionHadAction = false;
let lastPrevScreenForWake = '';

NanaCore.markDiagMeaningfulAction = () => {
  lastMeaningfulActionMs = Date.now();
  wakeSessionHadAction = true;
  recentScreenNavs = [];
};

NanaCore._onDiagScreenChanged = (scr) => {
  if (role !== 'nana' || !scr) return;
  const now = Date.now();
  const isSleepScr = scr === 'Screensaver' || scr === 'Night Dimmer';
  const wasSleepScr = lastPrevScreenForWake === 'Screensaver' || lastPrevScreenForWake === 'Night Dimmer';

  if (wasSleepScr && !isSleepScr) {
    wakeSessionStartMs = now;
    wakeSessionHadAction = false;
  } else if (!wasSleepScr && isSleepScr && wakeSessionStartMs > 0) {
    const awakeSec = Math.round((now - wakeSessionStartMs) / 1000);
    if (!wakeSessionHadAction && awakeSec >= 4 && awakeSec <= 180) {
      logDiagEvent('struggle', 'wake_no_action', `Woke for ${awakeSec}s with no feature opened`, { dur: awakeSec });
    }
    wakeSessionStartMs = 0;
  }
  lastPrevScreenForWake = scr;

  if (isSleepScr) return;
  logDiagEvent('nav', 'screen', scr);

  // Detect menu ping-pong (4+ screen switches within 90s without a meaningful action)
  recentScreenNavs.push({ scr, ts: now });
  recentScreenNavs = recentScreenNavs.filter(x => (now - x.ts) <= 90000).slice(-10);
  if (recentScreenNavs.length >= 4 && (now - lastMeaningfulActionMs) > 15000 && (now - lastPingPongLogMs) > 180000) {
    const uniqueScreens = Array.from(new Set(recentScreenNavs.map(x => x.scr)));
    if (uniqueScreens.length >= 2) {
      lastPingPongLogMs = now;
      const spanSec = Math.round((now - recentScreenNavs[0].ts) / 1000);
      logDiagEvent('struggle', 'menu_ping_pong', `${uniqueScreens.slice(-3).join(' ↔ ')} (${recentScreenNavs.length} switches in ${spanSec}s)`, { dur: spanSec });
      recentScreenNavs = [];
    }
  }
};

if (role === 'nana') {
  window.addEventListener('error', (ev) => {
    const msg = ev?.message || ev?.error?.message || 'Script error';
    const src = ev?.filename ? String(ev.filename).split('/').pop()?.split('?')[0] : '';
    const loc = src ? `${src}:${ev.lineno || 0}` : '';
    logDiagEvent('err', 'js_error', `${msg}${loc ? ` (${loc})` : ''}`);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason?.message || String(ev?.reason || 'Promise rejected');
    logDiagEvent('err', 'promise_rej', reason);
  });
}

function getFiltered48hEntries(snapObj) {
  const cutoff = Date.now() - DIAG_WINDOW_MS;
  return Object.entries(snapObj || {})
    .filter(([, v]) => v && typeof v === 'object' && Number(v.ts || 0) >= cutoff)
    .sort((a, b) => Number(b[1].ts || 0) - Number(a[1].ts || 0));
}

function buildWeeklyTrendLines() {
  const usage = state.dailyUsageSnap || {};
  const shiftDay = (dayKey, n) => {
    const d = new Date(`${dayKey}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };
  const today = getUsageDateKey();
  // Whole days only: today is still filling up, so it would always look like an improvement
  const week = (from) => Array.from({ length: 7 }, (_, i) => usage[shiftDay(today, from + i)]?.issues).filter(Boolean);
  const thisWeek = week(1), lastWeek = week(8);
  if (!thisWeek.length) return ['  Not enough days recorded yet (the first full day appears tomorrow)'];
  const perDay = (days, key) => days.reduce((sum, d) => sum + (Number(d[key]) || 0), 0) / days.length;
  const lines = [['missedTaps', 'Missed taps'], ['unansweredCalls', "Nana's unanswered calls"], ['stuck', 'Stuck moments'], ['voiceProblems', 'Voice messages not sent']].map(([key, label]) => {
    const now = perDay(thisWeek, key);
    if (!lastWeek.length) return `  ${label}: ${now.toFixed(1)} a day`;
    const before = perDay(lastWeek, key);
    const verdict = Math.abs(now - before) < 0.05 ? 'same' : (now < before ? 'better' : 'worse');
    return `  ${label}: ${now.toFixed(1)} a day, was ${before.toFixed(1)} (${verdict})`;
  });
  lines.push(`  Based on ${thisWeek.length} of the last 7 full days${lastWeek.length ? ` and ${lastWeek.length} of the 7 before` : '; no earlier week to compare yet'}`);
  return lines;
}

// Frequency measurements in both directions. "Sent" on one device should match "heard" on the other.
function buildCallSoundLines(q) {
  if (!q.sound) return [];
  const nana = q.device === 'nana';
  const names = {
    sent: nana ? 'Nana, leaving the tablet' : `${q.member}, leaving their phone`,
    heard: nana ? `${q.member}, as it reaches Nana` : 'Nana, as it reaches the phone',
    filtered: 'Nana, after the voice filter'
  };
  const lines = [];
  Object.keys(names).forEach(point => {
    const p = q.sound.points?.[point];
    Object.entries(p?.states || {}).forEach(([key, s]) => {
      const b = s.bands;
      lines.push(`      ${names[point]} (noise cancel ${key === 'ncOn' ? 'on' : 'off'}, ${s.sec}s): ${b ? `deep ${b.deep}% voice ${b.voice}% harsh ${b.harsh}% crisp ${b.crisp}%` : 'no speech measured'} | level ${s.levelDb ?? '?'}dB, sound ${s.talkPct}% of the time | ${s.gapsPerMin} gaps/min | clipped ${s.clippedPct}% | ${s.whistleHz ? `whistle ${s.whistleHz}Hz (${s.whistleCount}x)` : 'no whistle'}`);
    });
    if (point !== 'filtered' && p?.shortSounds?.length) {
      const list = p.shortSounds.map(([sec, ms, hz, db]) => `${new Date(sec * 1000).toLocaleTimeString('en-GB', { hour12: false })} ${ms}ms ${hz}Hz ${db}dB`);
      lines.push(`      Short sounds, ${names[point]}: ${list.join(', ')}`);
    }
  });
  if (q.sound.stopped) lines.push(`      Sound measuring stopped early: ${q.sound.stopped}`);
  if (q.sound.msPerTick != null) lines.push(`      Measuring cost: ${q.sound.msPerTick}ms every 0.65s`);
  return lines;
}

function buildCallQualityLines() {
  const entries = getFiltered48hEntries(state.callQualitySnap);
  if (!entries.length) return ['  (No calls measured yet)'];
  const pct = v => v == null ? '?' : `${((v > 1 ? v / 100 : v) * 100).toFixed(1)}%`;
  const ms = v => v == null ? '?' : `${Math.round(v < 10 ? v * 1000 : v)}ms`;
  return entries.slice(0, 20).flatMap(([, q]) => {
    const t = new Date(Number(q.ts)).toLocaleString('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    const who = q.device === 'nana' ? `Nana's tablet (call with ${q.member})` : `${q.member}'s phone`;
    const mic = q.micAvg == null ? 'mic not measured' : `mic avg ${q.micAvg} peak ${q.micPeak}, quiet ${q.micQuietPct}%`;
    return [`  [${t}] ${who}, ${q.durSec}s: ${q.drops || 0} drops, ${q.wobbles || 0} wobbles | sound lost sending ${pct(q.sendLoss)} (worst ${pct(q.sendLossMax)}), receiving ${pct(q.recvLoss)} (worst ${pct(q.recvLossMax)}) | delay ${ms(q.rtt)}, jitter ${ms(q.jitter)}, sound ${q.audioBps == null ? '?' : Math.round(q.audioBps / 1000)}kbps | ${mic} | noise cancel on ${q.ncPct ?? '?'}%${q.ncFailed ? ` (failed ${q.ncFailed}x)` : ''}, voice filter on ${q.vfPct ?? '?'}%`, ...buildCallSoundLines(q)];
  });
}

function build48hDiagnosticReport() {
  const nowStr = new Date().toLocaleString('en-GB', { hour12: false });
  const p = state.presenceSnap || {};
  const diagEntries = getFiltered48hEntries(state.diagLogSnap);
  const uxEntries = getFiltered48hEntries(state.uxFrictionSnap);

  const countEv = (cat, ev) => diagEntries.filter(([, v]) => v.cat === cat && (!ev || v.ev === ev)).length;
  const callOut = countEv('call', 'outgoing');
  const callAns = countEv('call', 'answered');
  const callMiss = countEv('call', 'missed');
  const callEnds = diagEntries.filter(([, v]) => v.cat === 'call' && v.ev === 'ended' && Number(v.dur || 0) > 0 && Number(v.dur || 0) <= 14400);
  const avgCallSec = callEnds.length
    ? Math.round(callEnds.reduce((s, [, v]) => s + Number(v.dur || 0), 0) / callEnds.length)
    : 0;

  const chatOpens = diagEntries.filter(([, v]) => v.cat === 'nav' && (v.det === 'chat' || v.det === 'Family Chat')).length;
  const msgTextSent = countEv('chat', 'text_sent');
  const msgVoiceSent = countEv('chat', 'voice_sent');
  const photosOpened = countEv('chat', 'photos_open');

  const vidPlays = countEv('media', 'vid_play') || diagEntries.filter(([, v]) => v.cat === 'nav' && v.det === 'video_playing').length;
  const vidStops = countEv('media', 'vid_stop');
  const radioOns = countEv('media', 'radio_on') || diagEntries.filter(([, v]) => v.cat === 'nav' && v.det === 'radio').length;
  const patUsage = Object.keys(state.dailyUsageSnap || {}).sort().slice(-2).map(day => {
    const d = state.dailyUsageSnap[day] || {};
    const ps = d.patienceStats || {};
    const n = k => Number(ps[k]) || 0;
    const board = ps.lastBoard ? `, last board ${ps.lastBoard.completed || 0}/8 done after ${ps.lastBoard.moves || 0} moves` : '';
    return `  Patience ${day}: ${Math.round((Number(d.patienceSec) || 0) / 60)} min, ${Number(d.patienceGames) || 0} games, ${n('wins')} wins, ${n('moves')} moves, ${n('suits')} suits, ${n('hints')} hints asked + ${n('autoHints')} auto, ${n('stuckTaps')} covered-card taps${board}`;
  });
  const patStuck = countEv('game', 'pat_stuck');
  const callEndLine = ['no_answer', 'declined', 'cancelled'].map(k => {
    const evs = diagEntries.filter(([, v]) => v.cat === 'call' && v.ev === `out_${k}`);
    const avg = evs.length ? Math.round(evs.reduce((s, [, v]) => s + (Number(v.dur) || 0), 0) / evs.length) : 0;
    return `${evs.length} ${k === 'cancelled' ? 'cancelled by Nana' : k.replace('_', ' ')}${evs.length ? ` (avg ${avg}s)` : ''}`;
  }).join(', ');
  const patienceStarts = countEv('game', 'new_game') || diagEntries.filter(([, v]) => v.cat === 'nav' && v.det === 'patience').length;

  const lines = [
    `=== NanaPhone 48-Hour Tablet Diagnostic & Usage Report ===`,
    `Generated: ${nowStr} | Portal Version: v${CONFIG.appVersion}`,
    `Tablet Status: ${p.online ? 'Online' : 'Offline'} | Screen: ${p.currentScreen || 'Unknown'} | Battery: ${p.batteryLevel != null ? `${p.batteryLevel}% (${p.isCharging ? 'Charging' : 'Unplugged'})` : 'Unknown'} | LowPower: ${p.lowPowerMode ? 'ON' : 'OFF'}`,
    `Key UX Settings: entryMode=${settings.nanaMessageEntryMode || 'choice'}, kbLayout=${settings.keyboardLayout || 'qwerty'}, kbTimeout=${settings.keyboardTimeoutSec ?? 60}s, keyGuard=${settings.keyGuardMs ?? 160}ms, voiceSilence=${settings.voiceAutoSendSilenceSec ?? 6}s, voiceNoSpeech=${settings.voiceNoSpeechCancelSec ?? 15}s, voiceTvGuard=${settings.voiceTvGuardMode || 'normal'}, noiseSupp=${settings.voiceNoiseSuppression !== false}, callNoiseCancel=${settings.callNoiseCancellation !== false}, callVoiceFilter=${settings.callVoiceFilter !== false}`,
    ``,
    `--- 48h Usage Summary ---`,
    `  Calls: ${callOut} outgoing, ${callAns} answered, ${callMiss} missed${callEnds.length ? ` (avg ${avgCallSec}s)` : ''}`,
    `  Nana's unanswered calls: ${callEndLine}`,
    `  Family Chat: ${chatOpens} opens, ${msgTextSent} text sent, ${msgVoiceSent} voice sent, ${photosOpened} photo/video browser opens`,
    `  Voice messages: ${msgVoiceSent} sent, ${countEv('chat', 'voice_cancelled')} cancelled, ${countEv('chat', 'voice_unheard')} no voice heard, ${countEv('chat', 'voice_blocked')} blocked as too quiet or short, ${countEv('chat', 'voice_failed')} failed`,
    `  Entertainment: ${vidPlays} video starts (${vidStops} stops), ${radioOns} radio starts, ${patienceStarts} Patience games`,
    ...patUsage,
    ...(patStuck ? [`  Patience stuck screens shown: ${patStuck}`] : [])
  ];

  // Screen visits breakdown
  const screenCounts = {};
  diagEntries.filter(([, v]) => v.cat === 'nav' && v.ev === 'screen').forEach(([, v]) => {
    const s = v.det || 'Unknown';
    screenCounts[s] = (screenCounts[s] || 0) + 1;
  });
  const screenSummary = Object.entries(screenCounts).sort((a, b) => b[1] - a[1]).map(([s, c]) => `${s}=${c}`).join(', ');
  if (screenSummary) lines.push(`  Screens visited: ${screenSummary}`);

  lines.push(``, `--- Weekly Trend ---`, ...buildWeeklyTrendLines());
  lines.push(``, `--- Call Sound Quality (48h, one line per device per call) ---`, ...buildCallQualityLines());

  const batt = analyzeBatteryDiagSamples(diagEntries);
  lines.push(``, `--- 48h Battery & Charging Analysis ---`);
  if (batt.sampleCount >= 1) {
    const rateTxt = batt.ratePerHr != null ? `${batt.ratePerHr >= 0 ? '+' : ''}${batt.ratePerHr.toFixed(1)}%/hr` : 'n/a';
    const recTxt = batt.recentRatePerHr != null ? ` (last 2h: ${batt.recentRatePerHr >= 0 ? '+' : ''}${batt.recentRatePerHr.toFixed(1)}%/hr)` : '';
    lines.push(`  Samples: ${batt.sampleCount} | Range: ${batt.minLvl}%–${batt.maxLvl}% | Span: ${batt.spanHours.toFixed(1)}h | Rate: ${rateTxt}${recTxt}`);
    if (batt.ctxSummaryText) lines.push(`  By activity (plugged): ${batt.ctxSummaryText}`);
  } else {
    lines.push(`  Samples: 0 (no battery history recorded yet)`);
  }
  lines.push(`  Likely cause: ${batt.diagnosis}`);

  // Struggle signals
  const struggleEntries = diagEntries.filter(([, v]) => v.cat === 'struggle');
  const struggleCounts = {};
  struggleEntries.forEach(([, v]) => {
    struggleCounts[v.ev] = (struggleCounts[v.ev] || 0) + 1;
  });
  lines.push(``, `--- Struggle Signals (Last 48h: ${struggleEntries.length} + ${uxEntries.length} UX friction events) ---`);
  if (struggleEntries.length) {
    lines.push(`  Detected patterns: ${Object.entries(struggleCounts).map(([k, c]) => `${k}=${c}`).join(', ')}`);
  } else {
    lines.push(`  Detected patterns: None`);
  }

  // Top UX friction hotspots in last 48h
  const hotspotMap = new Map();
  uxEntries.forEach(([, v]) => {
    if (v.worked === true) return;
    const k = v.kind || 'other';
    const rawDet = String(v.detail || '');
    const normDet = k === 'rage_tap'
      ? rawDet.replace(/^\d+\s+rapid taps on\/near\s+/i, 'rapid taps on/near ').replace(/\s*\[after guard\]\s*/i, '')
      : rawDet;
    const hKey = `[${k}] (${v.screen || 'Unknown'}) ${normDet}`;
    hotspotMap.set(hKey, (hotspotMap.get(hKey) || 0) + 1);
  });
  const topHotspots = Array.from(hotspotMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (topHotspots.length) {
    lines.push(`  Top UX Friction Hotspots (48h, leaving out ${uxEntries.filter(([, v]) => v.worked === true).length} taps that still worked):`);
    topHotspots.forEach(([label, cnt], idx) => lines.push(`    ${idx + 1}. (${cnt}x) ${label}`));
  }

  // Broken features & errors
  const errEntries = diagEntries.filter(([, v]) => v.cat === 'err');
  const videoIssues = Object.values(state.videoIssuesSnap || {}).filter(Boolean);
  lines.push(``, `--- Broken Features & Errors (Last 48h: ${errEntries.length} errors, ${videoIssues.length} active video alerts) ---`);
  if (videoIssues.length) {
    videoIssues.slice(0, 10).forEach(vi => {
      const t = vi.timestamp ? new Date(Number(vi.timestamp)).toLocaleString('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      lines.push(`  [VIDEO ALERT${t ? ` ${t}` : ''}] ${vi.title || 'Video'}: ${vi.reason || 'error'}`);
    });
  }
  if (errEntries.length) {
    errEntries.slice(0, 25).forEach(([, v]) => {
      const d = new Date(Number(v.ts));
      const tStr = Number.isFinite(d.getTime()) ? d.toLocaleString('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--';
      lines.push(`  [${tStr}] [${v.ev}] (${v.scr || '?'}) ${v.det || ''}`);
    });
  } else if (!videoIssues.length) {
    lines.push(`  (No errors or broken features detected in last 48h)`);
  }

  // Unified 48h chronological timeline (newest first, capped at 180 lines)
  const combined = [
    ...diagEntries.map(([, v]) => ({
      ts: Number(v.ts || 0),
      tag: `${String(v.cat || '').toUpperCase()}:${v.ev || ''}`,
      scr: v.scr || '',
      det: v.det || '',
      dur: v.dur
    })),
    ...uxEntries.map(([, v]) => ({
      ts: Number(v.ts || 0),
      tag: `UX:${v.kind || 'info'}`,
      scr: v.screen || '',
      det: `${v.detail || ''}${describeTapOutcome(v) ? ` (${describeTapOutcome(v)})` : ''}`,
      dur: null
    }))
  ].sort((a, b) => b.ts - a.ts).slice(0, 180);

  lines.push(``, `--- Unified 48h Timeline (newest first, ${combined.length} events) ---`);
  if (!combined.length) {
    lines.push(`  (No events logged in the last 48 hours yet)`);
  } else {
    combined.forEach(item => {
      const d = new Date(item.ts);
      const tStr = Number.isFinite(d.getTime())
        ? d.toLocaleString('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
        : '--';
      const durTxt = (typeof item.dur === 'number') ? ` [${item.dur}s]` : '';
      lines.push(`  [${tStr}] [${item.tag}] (${item.scr}) ${item.det}${durTxt}`);
    });
  }

  return lines.join('\n');
}

window.copy48hDiagReport = async () => {
  const report = build48hDiagnosticReport();
  const st = $('lbl-48h-diag-status');
  try {
    await navigator.clipboard.writeText(report);
    if (st) {
      st.innerText = '✅ Copied 48h report!';
      setTimeout(() => { if ($('lbl-48h-diag-status')) $('lbl-48h-diag-status').innerText = ''; }, 3500);
    }
  } catch (_) {
    window.prompt('Copy the 48-hour diagnostic report below:', report);
  }
};

window.download48hDiagReport = (fmt = 'txt') => {
  const diagEntries = getFiltered48hEntries(state.diagLogSnap);
  const uxEntries = getFiltered48hEntries(state.uxFrictionSnap);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  let content = '';
  let mime = 'text/plain;charset=utf-8';
  let ext = 'txt';

  if (fmt === 'json') {
    ext = 'json';
    mime = 'application/json;charset=utf-8';
    content = JSON.stringify({
      generatedAt: new Date().toISOString(),
      windowHours: 48,
      portalVersion: CONFIG.appVersion,
      tabletStatus: state.presenceSnap || {},
      videoIssues: Object.values(state.videoIssuesSnap || {}),
      dailyUsage: state.dailyUsageSnap || {},
      callQuality: getFiltered48hEntries(state.callQualitySnap).map(([, v]) => v),
      diagEvents: diagEntries.map(([, v]) => v),
      uxFrictionEvents: uxEntries.map(([, v]) => v)
    }, null, 2);
  } else {
    content = build48hDiagnosticReport();
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `nanaphone-48h-report-${stamp}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const st = $('lbl-48h-diag-status');
  if (st) {
    st.innerText = `✅ Downloaded .${ext}`;
    setTimeout(() => { if ($('lbl-48h-diag-status')) $('lbl-48h-diag-status').innerText = ''; }, 3500);
  }
};

window.clear48hDiagLog = async () => {
  if (!isAdminFamilyMember) return;
  try {
    await Promise.all([remove(refs.diagLog), remove(refs.callQuality)]);
    state.callQualitySnap = {};
    state.diagLogSnap = {};
    renderRyan48hDiagCard();
  } catch (_) {}
};

function pruneOldCallQuality(snapObj) {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const old = Object.entries(snapObj).filter(([, v]) => !(Number(v?.ts) >= cutoff));
  if (old.length) update(refs.callQuality, Object.fromEntries(old.map(([k]) => [k, null]))).catch(() => {});
}

let lastPruneDiagMs = 0;
function pruneOldDiagEntriesIfNeeded(snapObj) {
  if (!isAdminFamilyMember) return;
  const now = Date.now();
  if (now - lastPruneDiagMs < 300000) return;
  const cutoff = now - DIAG_WINDOW_MS;
  const patch = {};
  let count = 0;
  Object.entries(snapObj || {}).forEach(([k, v]) => {
    if (!v || Number(v.ts || 0) < cutoff) {
      patch[k] = null;
      count++;
    }
  });
  if (count > 0) {
    lastPruneDiagMs = now;
    update(refs.diagLog, patch).catch(() => {});
  }
}

const UX_PRUNE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
let lastPruneUxMs = 0;
function pruneOldUxFrictionEntriesIfNeeded(snapObj) {
  if (!isAdminFamilyMember) return;
  const now = Date.now();
  if (now - lastPruneUxMs < 300000) return;
  const cutoff = now - UX_PRUNE_WINDOW_MS;
  const patch = {};
  let count = 0;
  Object.entries(snapObj || {}).forEach(([k, v]) => {
    if (!v || Number(v.ts || 0) < cutoff) {
      patch[k] = null;
      count++;
    }
  });
  if (count > 0) {
    lastPruneUxMs = now;
    update(refs.uxFriction, patch).catch(() => {});
  }
}

function renderRyan48hDiagCard() {
  if (role !== 'family' || !isAdminFamilyMember) return;
  const mount = $('ryan-48h-diag-mount');
  if (!mount) return;

  const diagEntries = getFiltered48hEntries(state.diagLogSnap);
  const uxEntries = getFiltered48hEntries(state.uxFrictionSnap);
  const errCount = diagEntries.filter(([, v]) => v.cat === 'err').length + Object.keys(state.videoIssuesSnap || {}).length;
  const struggleCount = diagEntries.filter(([, v]) => v.cat === 'struggle').length;
  const callCount = diagEntries.filter(([, v]) => v.cat === 'call' && (v.ev === 'outgoing' || v.ev === 'answered')).length;

  mount.innerHTML = `
    <div class="settings-card">
      <div class="settings-label"><span>📊 48-Hour Tablet Diagnostic &amp; Usage Log</span><span id="lbl-48h-diag-status" style="font-size:0.84rem;color:#4ade80;"></span></div>
      <div class="settings-sub" style="margin-bottom:8px;">
        Last 48h: <b>${diagEntries.length + uxEntries.length}</b> events • <b>${callCount}</b> calls • <b>${struggleCount}</b> struggle signals • <b style="color:${errCount ? '#fca5a5' : '#4ade80'};">${errCount}</b> errors/alerts
      </div>
      <div class="opt-row">
        <button type="button" class="opt-btn" style="background:#059669;border-color:#6ee7b7;color:#fff;font-weight:800;" onclick="copy48hDiagReport()">📋 Copy 48h Report</button>
        <button type="button" class="opt-btn controls-action-btn" onclick="download48hDiagReport('txt')">⬇️ .txt</button>
        <button type="button" class="opt-btn controls-action-btn" onclick="download48hDiagReport('json')">⬇️ .json</button>
        <button type="button" class="opt-btn controls-action-btn" style="background:#334155;" onclick="if(confirm('Clear the 48-hour diagnostic log?')) clear48hDiagLog()">🧹 Clear</button>
      </div>
    </div>
  `;
}

function analyzeBatteryDiagSamples(diagEntries) {
  const samples = (diagEntries || [])
    .filter(([, v]) => v && v.cat === 'batt')
    .map(([, v]) => {
      const m = String(v.det || '').match(/^(\d+)%\s+(plugged|unplugged)(?:\s+bri=(\d+)%)?(?:\s+ctx=([^\s]+))?(?:\s+lp=(\d))?/i);
      if (!m) return null;
      return {
        ts: Number(v.ts || 0),
        level: Number(m[1]),
        charging: m[2].toLowerCase() === 'plugged',
        bri: m[3] != null ? Number(m[3]) : null,
        ctx: m[4] || 'home',
        lp: m[5] === '1'
      };
    })
    .filter(s => s && s.ts > 0 && Number.isFinite(s.level))
    .sort((a, b) => a.ts - b.ts);

  if (!samples.length) {
    return {
      sampleCount: 0,
      minLvl: null,
      maxLvl: null,
      spanHours: 0,
      netDelta: 0,
      ratePerHr: null,
      recentRatePerHr: null,
      ctxSummaryText: '',
      diagnosis: 'Collecting battery history — check back after 30–60 mins.'
    };
  }

  const first = samples[0];
  const latest = samples[samples.length - 1];
  const spanHours = Math.max(0, (latest.ts - first.ts) / 3600000);
  const netDelta = latest.level - first.level;
  const minLvl = Math.min(...samples.map(s => s.level));
  const maxLvl = Math.max(...samples.map(s => s.level));
  const ratePerHr = spanHours >= 0.25 ? (netDelta / spanHours) : null;

  // Recent 2h rate
  const twoHrsAgo = latest.ts - 2 * 3600000;
  const recent = samples.filter(s => s.ts >= twoHrsAgo);
  let recentRatePerHr = null;
  if (recent.length >= 2) {
    const rSpan = (recent[recent.length - 1].ts - recent[0].ts) / 3600000;
    if (rSpan >= 0.25) recentRatePerHr = (recent[recent.length - 1].level - recent[0].level) / rSpan;
  }

  // Per-activity breakdown while plugged in (skip gaps > 2h)
  const ctxStats = {};
  let suddenBigDrop = false;
  let pluggedHours = 0;
  let pluggedDelta = 0;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const dtHrs = (cur.ts - prev.ts) / 3600000;
    if (dtHrs <= 0 || dtHrs > 2) continue;
    const dLvl = cur.level - prev.level;
    if (dtHrs <= 0.25 && dLvl <= -8) suddenBigDrop = true;
    if (prev.charging && cur.charging) {
      pluggedHours += dtHrs;
      pluggedDelta += dLvl;
      const key = prev.ctx || 'home';
      if (!ctxStats[key]) ctxStats[key] = { hrs: 0, delta: 0 };
      ctxStats[key].hrs += dtHrs;
      ctxStats[key].delta += dLvl;
    }
  }

  const labelForCtx = (k) => {
    if (k === 'video_playing') return 'Video';
    if (k === 'photo_frame') return 'Photo Frame';
    if (k === 'dimmed') return 'Dimmed';
    if (k === 'night') return 'Night';
    if (k === 'call') return 'Call';
    if (k === 'patience') return 'Patience';
    if (k === 'radio') return 'Radio';
    if (k === 'chat' || k === 'chat_typing') return 'Chat';
    return 'Home';
  };
  const ctxParts = Object.entries(ctxStats)
    .filter(([, st]) => st.hrs >= 0.1)
    .sort((a, b) => b[1].hrs - a[1].hrs)
    .slice(0, 4)
    .map(([k, st]) => {
      const r = st.delta / st.hrs;
      return `${labelForCtx(k)}: ${r >= 0 ? '+' : ''}${r.toFixed(1)}%/hr`;
    });
  const ctxSummaryText = ctxParts.join(' • ');

  const rateOfGroup = (keys) => {
    let hrs = 0, delta = 0;
    keys.forEach(k => {
      if (ctxStats[k]) { hrs += ctxStats[k].hrs; delta += ctxStats[k].delta; }
    });
    return hrs >= 0.25 ? (delta / hrs) : null;
  };
  const activeRate = rateOfGroup(['video_playing', 'call', 'photo_frame']);
  const idleRate = rateOfGroup(['night', 'dimmed']);
  const overallPluggedRate = pluggedHours >= 0.25 ? (pluggedDelta / pluggedHours) : ratePerHr;

  let diagnosis = 'Battery looks steady while plugged in.';
  if (samples.length < 2 || spanHours < 0.25) {
    diagnosis = 'Collecting battery history — check back after 30–60 mins.';
  } else if (suddenBigDrop) {
    diagnosis = 'Sudden big drop detected — battery health may be wearing out.';
  } else if (latest.charging && pluggedHours >= 12 && ((pluggedDelta <= -3 && maxLvl < 95) || pluggedDelta <= -5)) {
    // Lenovo's protection mode holds roughly 40-60%, so a slow fall inside that range may be normal
    const fell = `⚠️ Fell ${Math.round(-pluggedDelta)}% over ${Math.round(pluggedHours)}h while plugged in (now ${latest.level}%)`;
    diagnosis = (minLvl >= 40 && maxLvl <= 62)
      ? `${fell}. Normal if Battery Protection Mode is on; if it's off, check the charger and cable.`
      : `${fell} — the charger isn't keeping up. Check the plug, cable and charging port.`;
  } else if (latest.charging && pluggedHours >= 4 && minLvl >= 45 && maxLvl <= 65 && (maxLvl - minLvl) <= 3) {
    diagnosis = 'Holding flat around ~50–60% while plugged in — likely Lenovo Battery Protection Mode.';
  } else if (activeRate !== null && activeRate < -1.5 && (idleRate === null || idleRate >= -0.5)) {
    diagnosis = 'Drops mainly during video, calls, or bright screens — likely a weak charger/cable.';
  } else if (idleRate !== null && idleRate < -1.0) {
    diagnosis = 'Draining even while dimmed/idle — check cable, wall plug, or charging port.';
  } else if (overallPluggedRate !== null && overallPluggedRate < -0.5) {
    diagnosis = 'Slowly losing charge while plugged in — try a stronger wall charger or shorter USB cable.';
  }

  return { sampleCount: samples.length, minLvl, maxLvl, spanHours, netDelta, ratePerHr, recentRatePerHr, ctxSummaryText, diagnosis };
}

function renderRyanBatteryDiagCard() {
  if (role !== 'family' || !isAdminFamilyMember) return;
  const mount = $('ryan-battery-diag-mount');
  if (!mount) return;
  const p = state.presenceSnap || {};
  const diagEntries = getFiltered48hEntries(state.diagLogSnap);
  const batt = analyzeBatteryDiagSamples(diagEntries);
  const curBattTxt = p.batteryLevel != null ? `${p.batteryLevel}% (${p.isCharging ? '🔌 Plugged in' : '⚠️ Unplugged'})` : 'Unknown';
  const saverTxt = p.lowPowerMode ? '⚡ ON' : 'Off';
  const rateTxt = batt.ratePerHr != null ? `${batt.ratePerHr >= 0 ? '+' : ''}${batt.ratePerHr.toFixed(1)}%/hr` : 'Collecting…';
  const rangeTxt = batt.minLvl != null ? `${batt.minLvl}% – ${batt.maxLvl}%` : '—';

  mount.innerHTML = `
    <div class="settings-card">
      <div class="settings-label"><span>🔋 48-Hour Battery Drain Tracker</span><span style="font-size:0.86rem;color:#38bdf8;">${esc(curBattTxt)}</span></div>
      <div class="settings-sub" style="margin-bottom:6px;">
        Battery Saver: <b>${saverTxt}</b> • 48h range: <b>${rangeTxt}</b> • Rate: <b>${rateTxt}</b> (${batt.sampleCount} readings)
      </div>
      ${batt.ctxSummaryText ? `<div class="settings-sub" style="margin-bottom:6px;">By activity: ${esc(batt.ctxSummaryText)}</div>` : ''}
      <div style="font-size:0.88rem;font-weight:800;color:#fef08a;background:rgba(15,23,42,0.85);border:1.5px solid #475569;border-radius:10px;padding:8px 10px;">
        Likely cause: ${esc(batt.diagnosis)}
      </div>
    </div>
  `;
}

if (role === 'family') {
  onValue(refs.connectedInfo, snap => {
    familyConnected = (snap.val() === true);
    if (!familyConnected) {
      setFamilyStatusChecking();
      return;
    }
    // Fresh data normally follows at once; if nothing has changed there is no event, so accept what we have
    clearTimeout(familyFreshTimer);
    familyFreshTimer = setTimeout(() => {
      setFamilyStatusFresh();
      updateFamilyPresenceBanner();
    }, 3000);
  });
  let hiddenAtMs = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAtMs = Date.now();
      return;
    }
    const wasAsleep = hiddenAtMs && Date.now() - hiddenAtMs > 30000;
    hiddenAtMs = 0;
    if (!wasAsleep || (state.currentState && state.currentState !== 'idle' && !isCallStateStale(state.callSnap))) return;
    // The old connection is often dead without the phone noticing, so reconnect straight away
    setFamilyStatusChecking();
    goOffline(db);
    goOnline(db);
  });
  onValue(refs.presence, snap => {
    state.presenceSnap = snap.val() || {};
    if (familyConnected) setFamilyStatusFresh();
    updateFamilyPresenceBanner();
    evaluateFamilyBatteryChatAlerts();
    if (isAdminFamilyMember) renderRyanBatteryDiagCard();
  });
  if (isAdminFamilyMember) {
    hooks.onSettingsChanged.push(renderRyanControlsInsights);
    hooks.onSettingsChanged.push(renderRyanUxFrictionAndHelper);
    hooks.onSettingsChanged.push(renderRyan48hDiagCard);
    hooks.onSettingsChanged.push(renderRyanBatteryDiagCard);
    onValue(refs.dailyUsage, snap => {
      state.dailyUsageSnap = snap.val() || {};
      renderRyanControlsInsights();
    });
    onValue(refs.videoIssues, snap => {
      state.videoIssuesSnap = snap.val() || {};
      renderRyanControlsInsights();
      renderRyan48hDiagCard();
    });
    onValue(query(refs.uxFriction, limitToLast(UX_LOG_LIMIT)), snap => {
      state.uxFrictionSnap = snap.val() || {};
      pruneOldUxFrictionEntriesIfNeeded(state.uxFrictionSnap);
      renderRyanUxFrictionAndHelper();
      renderRyan48hDiagCard();
    });
    onValue(refs.callQuality, snap => {
      state.callQualitySnap = snap.val() || {};
      pruneOldCallQuality(state.callQualitySnap);
    });
    onValue(query(refs.diagLog, limitToLast(DIAG_LOG_LIMIT)), snap => {
      state.diagLogSnap = snap.val() || {};
      pruneOldDiagEntriesIfNeeded(state.diagLogSnap);
      renderRyan48hDiagCard();
      renderRyanBatteryDiagCard();
    });
  }
  setInterval(() => {
    updateFamilyPresenceBanner();
    evaluateFamilyBatteryChatAlerts();
  }, 15000);
}