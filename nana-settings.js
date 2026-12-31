import {
  $, NanaCore, EXPECTED_PIN_HASH, sha256Hex,
  ref, set, update, onValue, remove
} from "./nana-core.js?v=2.9.54";

const {
  CONFIG, SERVICE_TOKEN, role, callerId, activeFamilyMember, isAdminFamilyMember,
  basePath, db, refs, settings, state, hooks, speakMsg, isBatteryVoiceCurrentlyMuted
} = NanaCore;

let enteredPin = "";
let idleDimTimer = null;
let nightDismissedUntilMs = 0;
let lastBatterySpokenMs = 0;
const HIDE_FOREVER = 4102444800000;

function parseHoursArray(val, fallback) {
  if (Array.isArray(val)) return val.map(Number).filter(n => !isNaN(n));
  if (val && typeof val === 'object') return Object.values(val).map(Number).filter(n => !isNaN(n));
  if (val === 'none') return [];
  return fallback;
}

export function formatPromptSlotLabel(slot) {
  const num = Number(slot);
  const hr = Math.floor(num);
  const mins = Math.round((num - hr) * 60) === 30 ? '30' : '00';
  return `${String(hr).padStart(2, '0')}:${mins}`;
}

const fmtDelay = (sec) => {
  const s = Number(sec ?? 120);
  return s === 0 ? "Never" : (s < 60 ? `${s}s` : `${Math.round(s / 60)}m`);
};

// --- 1. SINGLE-PASS DYNAMIC CONTROLS & SETTINGS BUILDER ---
(function buildAllSettingsControls() {
  const kp = $('pin-keypad-grid');
  if (kp) {
    ['1','2','3','4','5','6','7','8','9','CLR','0','✖'].forEach(k => {
      const b = document.createElement('button');
      b.className = 'key-btn';
      if (k === 'CLR') { b.style.background = '#7f1d1d'; b.onclick = () => window.clearPinDigits(); }
      else if (k === '✖') { b.style.background = '#334155'; b.onclick = () => window.closeAdminPinModal(); }
      else b.onclick = () => window.pressPinDigit(k);
      b.textContent = k;
      kp.appendChild(b);
    });
  }

  const startSel = $('sched-start-hour'), endSel = $('sched-end-hour');
  if (startSel && endSel) {
    for (let h = 0; h < 24; h++) {
      const label = `${String(h).padStart(2, '0')}:00`;
      startSel.add(new Option(label, String(h)));
      endSel.add(new Option(label, String(h)));
    }
    startSel.value = "8";
    endSel.value = "21";
  }

  const sc = $('shared-settings-cards');
  if (!sc) return;

  const optBtns = (key, pairs, fn = 'updateSetting') => pairs.map(([val, lbl]) =>
    `<button class="opt-btn" data-skey="${key}" data-sval="${val}" onclick="${fn}('${key}', ${typeof val === 'string' ? `'${val}'` : val})">${lbl}</button>`
  ).join('');

  const hourToggles = (listKey, slots) => slots.map(slot =>
    `<button class="opt-btn" style="min-width:62px;padding:7px 6px;font-size:0.86rem;" data-pphourlist="${listKey}" data-pphour="${slot}" onclick="toggleScheduledPromptHour('${listKey}', ${slot})">${formatPromptSlotLabel(slot)}</button>`
  ).join('');

  const radioTimeSlots = [9, 9.5, 10, 10.5, 11, 11.5, 13, 13.5, 14, 14.5, 15, 15.5, 16, 16.5, 19, 19.5];
  const videoTimeSlots = [11, 11.5, 14, 14.5, 16, 16.5, 17, 17.5, 18, 18.5, 19, 19.5, 20, 20.5];

  let activeControlsTab = 'calls';

  window.applyControlsTabVisibility = () => {
    const filterEl = $('controls-filter-input');
    const hasQuery = !!(filterEl && String(filterEl.value || '').trim());
    document.querySelectorAll('.controls-cat-btn').forEach(btn => {
      btn.classList.toggle('active', !hasQuery && btn.dataset.ctrlTabBtn === activeControlsTab);
    });
    if (hasQuery) return;
    document.querySelectorAll('#shared-settings-cards details.controls-accordion, #family-settings-mount details.controls-accordion, #gear-settings-mount details.controls-accordion').forEach(acc => {
      const tab = acc.dataset.ctrlTab || 'tools';
      acc.style.display = (tab === activeControlsTab) ? '' : 'none';
      acc.querySelectorAll('.settings-card').forEach(c => { c.style.display = ''; });
    });
  };

  window.selectControlsTab = (tabName) => {
    activeControlsTab = tabName || 'calls';
    const filterEl = $('controls-filter-input');
    if (filterEl && filterEl.value) filterEl.value = '';
    window.applyControlsTabVisibility();
    const visible = Array.from(document.querySelectorAll('#shared-settings-cards details.controls-accordion, #family-settings-mount details.controls-accordion, #gear-settings-mount details.controls-accordion'))
      .filter(acc => acc.style.display !== 'none');
    if (visible.length && !visible.some(acc => acc.open)) {
      visible[0].open = true;
    }
  };

  window.toggleAllControlsSections = (expand) => {
    document.querySelectorAll('#shared-settings-cards details.controls-accordion, #family-settings-mount details.controls-accordion, #gear-settings-mount details.controls-accordion').forEach(d => {
      if (d.style.display !== 'none') d.open = !!expand;
    });
  };

  window.filterControlsSections = (query) => {
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      window.applyControlsTabVisibility();
      return;
    }
    document.querySelectorAll('.controls-cat-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('#shared-settings-cards details.controls-accordion, #family-settings-mount details.controls-accordion, #gear-settings-mount details.controls-accordion').forEach(acc => {
      const sumMatch = (acc.querySelector('summary')?.textContent || '').toLowerCase().includes(q);
      let anyCardMatch = false;
      acc.querySelectorAll('.settings-card').forEach(c => {
        const hit = sumMatch || (c.textContent || '').toLowerCase().includes(q);
        c.style.display = hit ? '' : 'none';
        if (hit) anyCardMatch = true;
      });
      acc.style.display = (sumMatch || anyCardMatch) ? '' : 'none';
      if (sumMatch || anyCardMatch) acc.open = true;
    });
  };

  window.setRemoteTelemetryPause = async (minutes) => {
    const mins = Math.max(0, Number(minutes) || 0);
    const untilMs = mins > 0 ? (Date.now() + mins * 60000) : 0;
    await window.updateSetting('telemetryPauseUntilMs', untilMs);
  };

  sc.innerHTML = `
    <div class="controls-toolbar">
      <input id="controls-filter-input" type="search" placeholder="🔍 Search all controls..." oninput="filterControlsSections(this.value)" style="flex:1 1 180px;min-width:0;padding:8px 12px;border-radius:10px;border:1.5px solid #475569;background:#0f172a;color:#fff;font-size:0.9rem;user-select:text;-webkit-user-select:text;">
      <div class="controls-toolbar-actions">
        <button type="button" class="opt-btn controls-action-btn" onclick="toggleAllControlsSections(true)">➕ Expand All</button>
        <button type="button" class="opt-btn controls-action-btn" onclick="toggleAllControlsSections(false)">➖ Collapse All</button>
      </div>
    </div>

    <div class="controls-cat-tabs" role="tablist" aria-label="Controls sections">
      <button type="button" class="controls-cat-btn active" data-ctrl-tab-btn="calls" onclick="selectControlsTab('calls')">📞 Calls &amp; Sound</button>
      <button type="button" class="controls-cat-btn" data-ctrl-tab-btn="chat" onclick="selectControlsTab('chat')">💬 Chat &amp; Voice</button>
      <button type="button" class="controls-cat-btn" data-ctrl-tab-btn="screen" onclick="selectControlsTab('screen')">🔆 Screen &amp; Calm</button>
      <button type="button" class="controls-cat-btn" data-ctrl-tab-btn="power" onclick="selectControlsTab('power')">🔋 Power &amp; Alerts</button>
      <button type="button" class="controls-cat-btn" data-ctrl-tab-btn="prompts" onclick="selectControlsTab('prompts')">📅 Prompts &amp; Games</button>
      <button type="button" class="controls-cat-btn" data-ctrl-tab-btn="tools" onclick="selectControlsTab('tools')">🛠️ Tools &amp; Logs</button>
    </div>

    <details class="controls-accordion" data-ctrl-tab="calls" open>
      <summary><span>📞 Calling &amp; Call Audio Clarity</span><span class="controls-acc-meta calling-status-lbl"></span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>🎙️ Call Audio Clarity (TV / Radio Background)</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Helps family hear Nana clearly when a TV or radio is on in the room.</div>
          <div class="settings-sub" style="margin-bottom:4px;">Daily AI Noise Cancellation (safe fallback if tablet is busy):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('callNoiseCancellation', [[true,'✨ Daily AI Noise Cancel ON'],[false,'Off']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Voice-Focused Sound Filter (on family callers' side):</div>
          <div class="opt-row">${optBtns('callVoiceFilter', [[true,'🎙️ Voice-Focused Filter ON'],[false,'Off']])}</div>
          <div class="settings-sub" style="margin:8px 0 4px;">Measure call sound for the 48-hour report (numbers only, nothing is recorded; kept 7 days):</div>
          <div class="opt-row">${optBtns('callSoundAnalysis', [[true,'📊 Measuring ON'],[false,'Off']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>📞 Video Calling on Nana's Tablet</span><span class="calling-status-lbl" style="font-size:0.9rem;"></span></div>
          <div class="opt-row" style="margin-bottom:6px;">
            <button class="opt-btn calling-off-btn" onclick="setCallingEnabled(false)">📵 Turn OFF (hide)</button>
            <button class="opt-btn calling-on-btn" onclick="setCallingEnabled(true)">✅ Turn ON</button>
          </div>
          <div class="opt-row">
            <button class="opt-btn" style="background:#dc2626;border-color:#fff;color:#fff;" onclick="clearAllMissedCalls()">🧹 Clear Missed Calls</button>
          </div>
        </div>
        ${isAdminFamilyMember ? `<div class="settings-card">
          <div class="settings-label"><span>👥 Family Members &amp; Call Grid</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Add new family members, edit names &amp; face-cropped photos, and copy personal links (top 8 recent Telegram-connected appear on Nana's grid alongside Patience).</div>
          <button class="opt-btn" style="width:100%;background:#0f766e;border-color:#5eead4;color:#fff;" onclick="closeSettingsModal(); openFamilyMembersModal();">👥 Add / Manage Family Members</button>
        </div>` : ''}
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="calls">
      <summary><span>🔊 Volumes, Ringtone &amp; Auto-Answer</span><span class="controls-acc-meta lbl-vol-summary"></span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>🔊 Tablet Volumes</span><span class="lbl-vol-summary" style="color:#38bdf8;font-size:0.9rem;"></span></div>
          <div class="settings-sub" style="margin-bottom:4px;">📹 Video Call Voice Volume (On Nana's Tablet Speaker):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('callVolume', [[30,'30%'],[50,'50%'],[70,'70%'],[85,'85%'],[100,'100%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🎻 Classic FM Radio Volume:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('radioVolume', [[5,'5%'],[10,'10%'],[15,'15%'],[25,'25%'],[45,'45%'],[60,'60%'],[75,'75%'],[90,'90%'],[100,'100%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🎬 Video Player Volume:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('videoVolume', [[25,'25%'],[50,'50%'],[75,'75%'],[100,'100%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🔔 Incoming Call Ringing Volume:</div>
          <div class="opt-row">${optBtns('ringVolume', [[30,'30%'],[50,'50%'],[70,'70%'],[85,'85%'],[100,'100%']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🎵 Nana's Ringtone, Auto-Answer &amp; Duration</span></div>
          <div class="opt-row" style="margin-bottom:8px;">
            ${[['uk-phone','☎️ Phone'],['westminster','🕰️ Chime'],['marimba','🎵 Marimba'],['bell','🔔 Bell'],['nana_song1.mp3','🎶 Song 1']].map(([t,l]) => `<button class="opt-btn" data-skey="ringtone" data-sval="${t}" onclick="previewAndSetTone('${t}')">${l}</button>`).join('')}
          </div>
          <div class="opt-row" style="margin-bottom:8px;">
            ${optBtns('autoAnswer', [[false,'👆 Tap to Answer'],[true,'⚡ Auto-Answer (10s)']])}
            ${optBtns('voicePrompts', [[true,'🗣️ Voice ID On'],[false,'🔇 Voice ID Off']])}
          </div>
          <div class="opt-row">${optBtns('ringDurationSec', [[30,'30s'],[45,'45s'],[60,'60s'],[90,'90s'],[120,'2m']])}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="chat">
      <summary><span>💬 Family Chat &amp; Voice Messages</span><span class="controls-acc-meta"></span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>💬 Family Notes Alert Bar &amp; Read Aloud</span></div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('showBulletinBar', [[true,'💬 Show Alert Bar'],[false,'🙈 Hide Alert Bar']])}
            <button class="opt-btn" style="background:#0284c7;border-color:#fff;color:#fff;" onclick="dismissCurrentBulletinBar(true)">🧹 Mark All Read</button>
          </div>
          <div class="opt-row">${optBtns('showReadAloud', [[false,'🙈 Hide "Read Aloud"'],[true,'🔊 Show "Read Aloud"']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🎙️ Voice Messages</span></div>
          <div class="settings-sub" style="margin-bottom:4px;">Voice Messaging (Listen to Telegram voice notes &amp; let Nana speak replies):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceMessagingEnabled', [[true,'🎙️ Voice Messaging ON'],[false,'🚫 Off (Text Only)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">💬 Tapping Message Box on Nana's Tablet Opens:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('nanaMessageEntryMode', [['choice','💬 Choice Screen'],['keyboard','⌨️ Keyboard'],['voice','🎙️ Voice Message']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🗣️ Tablet Quietly Says &quot;I'm listening. Just start talking&quot; When Recording:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceRecordingPrompt', [[true,'🗣️ Voice Prompt ON'],[false,'🔇 Off (Silent)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">⏱️ Voice Recording Base Time:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceMessageMaxSec', [[15,'15s'],[20,'20s'],[30,'30s'],[45,'45s'],[60,'60s']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">➕ Auto-Extend While Nana Is Still Talking (+15s automatically):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceAutoExtendEnabled', [[true,'✅ Auto-Extend ON'],[false,'🚫 Off (Hard Stop at Base)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🛑 Hard Safety Limit (maximum recording length when Auto-Extend is ON):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceHardCapSec', [[60,'1m'],[90,'1m 30s'],[120,'2m'],[180,'3m']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🤫 Auto-Send Once Nana Stops Talking (silence timeout):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceAutoSendSilenceSec', [[0,'Off (Tap Done)'],[3,'3s'],[4,'4s'],[5,'5s'],[6,'6s'],[8,'8s']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🔇 Auto-Cancel If No Voice Heard (prevents silent messages):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceNoSpeechCancelSec', [[0,'Off'],[10,'10s'],[15,'15s'],[20,'20s']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🛡️ Mic Noise Suppression &amp; Echo Cancel (reduces TV/radio on voice notes):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('voiceNoiseSuppression', [[true,'🛡️ ON (Reduces TV/Radio)'],[false,'🎤 Off (Raw Mic)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">📺 TV / Radio Background Guard (voice detector sensitivity &amp; anti-runaway):</div>
          <div class="opt-row">${optBtns('voiceTvGuardMode', [['off','🔓 Off (Simple)'],['normal','📺 Normal'],['strict','🛡️ Strict (Loud TV)']])}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="chat">
      <summary><span>⌨️ Keyboard &amp; Tap Guard</span><span class="controls-acc-meta lbl-kb-summary">QWERTY • 1m</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>⌨️ Nana's Keyboard Layout &amp; Auto-Hide</span><span class="lbl-kb-summary" style="color:#38bdf8;font-size:0.9rem;">QWERTY • 1m</span></div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('keyboardLayout', [['qwerty','⌨️ QWERTY Layout'],['abcdef','🔤 ABCDEF Layout']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Hide Keyboard After Inactivity:</div>
          <div class="opt-row">${optBtns('keyboardTimeoutSec', [[30,'30s'],[60,'1m'],[120,'2m'],[180,'3m']])}</div>
          <div class="settings-sub" style="margin:8px 0 4px 0;">🖐️ Same-Key Repeat Guard (ignores accidental double-taps on the same letter):</div>
          <div class="opt-row">${optBtns('keyGuardMs', [[0,'Off'],[160,'Light (160ms)'],[350,'Normal'],[600,'Strong'],[900,'Max']])}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="screen">
      <summary><span>🎨 Theme, Brightness &amp; Night Mode</span><span class="controls-acc-meta lbl-bright-summary">85% ➔ 15%</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>🎨 High-Contrast Visibility Theme</span></div>
          <div class="opt-row">${optBtns('colorTheme', [['classic-dark','🌙 Classic Dark'],['yellow-black','👁️ Yellow on Black'],['white-black','🤍 White on Black'],['black-cream','☀️ Black on Cream']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🔆 Screen Brightness &amp; Idle Dimming</span><span class="lbl-bright-summary" style="color:#38bdf8;font-size:0.9rem;">85% ➔ 15% (2m)</span></div>
          <div class="settings-sub" style="margin-bottom:4px;">Normal (Awake) Brightness:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('awakeBrightness', [[40,'40%'],[60,'60%'],[85,'85%'],[100,'100%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Dimmed Brightness Level (Idle on Home, Chat &amp; Radio):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('dimBrightness', [[5,'5% (Dark)'],[15,'15% (Soft)'],[30,'30% (Low)'],[50,'50% (Med)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Time Until Dimming Happens:</div>
          <div class="opt-row">${optBtns('dimDelaySec', [[30,'30s'],[60,'1m'],[120,'2m'],[300,'5m'],[600,'10m'],[0,'Never']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🌙 Do Not Disturb (Night Mode)</span><span class="lbl-night-window" style="color:#38bdf8;">21:00 – 08:00</span></div>
          <div class="opt-row" style="margin-bottom:8px;">
            ${optBtns('nightModeEnabled', [[true,'🌙 Night Mode ON'],[false,'☀️ Always Awake']])}
            <button class="opt-btn" data-skey="nightBlockCalls" data-sval="true" onclick="toggleSetting('nightBlockCalls')">🔕 Block Night Rings</button>
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">Evening Start Time:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('nightStartHour', [[20,'20:00'],[21,'21:00'],[22,'22:00'],[23,'23:00']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Morning Wake Time:</div>
          <div class="opt-row">${optBtns('nightEndHour', [[6,'06:00'],[7,'07:00'],[8,'08:00'],[9,'09:00']])}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="screen">
      <summary><span>🖼️ Photo Frame &amp; Evening Calm</span><span class="controls-acc-meta lbl-screensaver-summary">Plugged In Only</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>🖼️ Family Photo Frame Screensaver</span><span class="lbl-screensaver-summary" style="color:#38bdf8;font-size:0.9rem;">Plugged In Only</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Cycles Family Chat photos and/or Google Photos Shared Albums with burn-in protection. Only runs when plugged in and battery is not dropping.</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverEnabled', [[true,'🖼️ Photo Frame ON'],[false,'🚫 Off (Normal Dim)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Which Photos to Show:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverSource', [['both','🖼️ Chat + Albums'],['chat_only','💬 Chat Only'],['albums_only','📚 Albums Only']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Order &amp; Mixing Style:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverOrder', [['recent_plus_shuffle','⭐ Recent + Mix Albums'],['shuffle_all','🔀 Shuffle All'],['newest_first','🕒 In Order']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Start After Inactivity:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverDelaySec', [[60,'1m'],[120,'2m'],[180,'3m'],[300,'5m']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Change Photo Every:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverIntervalSec', [[15,'15s'],[30,'30s'],[60,'1m'],[120,'2m'],[300,'5m']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Screensaver Max Brightness (auto-reduces if battery drops; burn-in safe):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('photoScreensaverBrightness', [[45,'45%'],[55,'55%'],[65,'65%'],[75,'75%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Captions, Album Labels &amp; Recent Chat Pool:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('photoScreensaverShowCaption', [[true,'💬 Show Captions'],[false,'🙈 Picture Only']])}
            <button type="button" class="opt-btn" data-skey="photoScreensaverShowAlbumName" data-sval="true" onclick="toggleSetting('photoScreensaverShowAlbumName')">📚 Album Name</button>
          </div>
          <div class="opt-row">${optBtns('photoScreensaverMaxPhotos', [[10,'Last 10'],[20,'Last 20'],[30,'Last 30'],[40,'Last 40']])}</div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🌅 Evening Calm Mode (Sundowning Support)</span><span class="lbl-evening-calm-summary" style="color:#fbbf24;font-size:0.9rem;">16:00 – 21:00</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Softens evening visuals, stops flashing badges, and favors familiar Google Photos albums in the photo frame during late afternoon &amp; evening.</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('eveningCalmEnabled', [[true,'🌅 Calm Mode ON'],[false,'🚫 Off']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Evening Window:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            <button type="button" class="opt-btn" data-skey="eveningCalmStartHour" data-sval="15" onclick="updateSetting('eveningCalmStartHour', 15)">From 3pm</button>
            <button type="button" class="opt-btn" data-skey="eveningCalmStartHour" data-sval="16" onclick="updateSetting('eveningCalmStartHour', 16)">From 4pm</button>
            <button type="button" class="opt-btn" data-skey="eveningCalmStartHour" data-sval="17" onclick="updateSetting('eveningCalmStartHour', 17)">From 5pm</button>
          </div>
          <div class="opt-row">
            <button type="button" class="opt-btn" data-skey="eveningCalmWarmTint" data-sval="true" onclick="toggleSetting('eveningCalmWarmTint')">🕯️ Warm Screen Tint</button>
            <button type="button" class="opt-btn" data-skey="eveningCalmAlbumsBias" data-sval="true" onclick="toggleSetting('eveningCalmAlbumsBias')">📚 Favor Memory Albums</button>
          </div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="power">
      <summary><span>⚡ Low Power Mode</span><span class="controls-acc-meta lbl-lowpower-summary">Auto</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>⚡ Nana's Low Power Mode Controls</span><span class="lbl-lowpower-summary" style="color:#38bdf8;font-size:0.9rem;">Auto</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Lowers brightness, dims sooner, reduces background updates, and skips Radio/Video prompts (Unread Family Chat prompts stay active).</div>
          <div class="settings-sub" style="margin-bottom:4px;">Activation Mode:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('lowPowerModeSetting', [['auto','🔋 Auto (Unplugged)'],['on','⚡ Force ON'],['off','🔌 Off']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🔌 Auto Battery Saver If Dropping While Plugged In (kicks in at or below):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('lowPowerPluggedThresholdPct', [[0,'Off'],[30,'30%'],[40,'40%'],[50,'50%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Video Playback in Low Power Mode:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('lowPowerBlockVideo', [[true,'🚫 Block Videos'],[false,'🎬 Allow Videos']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Max Awake Brightness in Low Power Mode:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('lowPowerMaxBrightness', [[30,'30%'],[40,'40%'],[50,'50%'],[70,'70%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Dim Screen After Inactivity in Low Power Mode:</div>
          <div class="opt-row">${optBtns('lowPowerDimDelaySec', [[20,'20s'],[30,'30s'],[45,'45s'],[60,'1m']])}</div>
        </div>
        <div id="ryan-battery-diag-mount"></div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="power">
      <summary><span>🔋 Battery &amp; Telegram Status Alerts</span><span class="controls-acc-meta lbl-battery-summary"></span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>🔋 Battery Unplugged Banner &amp; Voice Alerts</span><span class="lbl-battery-summary" style="color:#38bdf8;font-size:0.9rem;"></span></div>
          <div class="settings-sub lbl-battery-mute">Top banner always shows when unplugged. Voice alerts stay silent during Night Mode.</div>
          <div class="settings-sub" style="margin-bottom:4px;">🗣️ Speak Voice Alert When Unplugged At or Below:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('batteryVoiceThresholdPct', [[0,'Off'],[15,'15%'],[25,'25%'],[30,'30%'],[50,'50%'],[80,'80%'],[99,'Whenever Unplugged']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">⏱️ Voice Alert Frequency (Dynamic speeds up as battery drops: &gt;50%=20m, 31-50%=10m, 16-30%=5m, ≤15%=2m):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('batteryVoiceIntervalMin', [[0,'⚡ Dynamic'],[3,'3m'],[5,'5m'],[10,'10m'],[15,'15m'],[30,'30m']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🔊 Unplugged Voice Alert Volume:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('batteryVoiceVolume', [[30,'30%'],[50,'50%'],[70,'70%'],[85,'85%'],[100,'100%']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">💬 Telegram Group Tablet Status Alerts (Hidden from Nana's Chat):</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('batteryChatAlertsEnabled', [[true,'🔋 Telegram Alerts ON'],[false,'🔕 Off']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">Additional Telegram-Only Status Messages (Tap to Toggle ON/OFF):</div>
          <div class="opt-row" style="margin-bottom:8px;">
            <button type="button" class="opt-btn" data-skey="tgAlertUnplugged" data-sval="true" onclick="toggleSetting('tgAlertUnplugged')">⚠️ Unplugged</button>
            <button type="button" class="opt-btn" data-skey="tgAlertPluggedIn" data-sval="true" onclick="toggleSetting('tgAlertPluggedIn')">🔌 Plugged Back In</button>
            <button type="button" class="opt-btn" data-skey="tgAlertBattery50" data-sval="true" onclick="toggleSetting('tgAlertBattery50')">🔋 Battery at 50%</button>
            <button type="button" class="opt-btn" data-skey="tgAlertPluggedDrainEnabled" data-sval="true" onclick="toggleSetting('tgAlertPluggedDrainEnabled')">📉 Plugged-In Drain</button>
          </div>
          <div class="opt-row" style="margin-bottom:8px;">
            <button class="opt-btn" onclick="muteBatteryVoiceForHours(0)">🔊 Unmute Battery Voice</button>
          </div>
          <div class="opt-row">
            ${[1,4,12,24].map(h => `<button class="opt-btn" onclick="muteBatteryVoiceForHours(${h})">🔇 Mute ${h}h</button>`).join('')}
          </div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>👋 Return &amp; Repeated Calls Telegram Alerts</span><span class="lbl-restlessness-summary" style="font-size:0.86rem;"></span></div>
          <div class="settings-sub" style="margin-bottom:4px;">Alert family Telegram group (hidden from Nana):</div>
          <div class="opt-row" style="margin-bottom:8px;">
            <button type="button" class="opt-btn" data-skey="tgAlertReturnAfterIdleEnabled" data-sval="true" onclick="toggleSetting('tgAlertReturnAfterIdleEnabled')">👋 Back After Idle</button>
            <button type="button" class="opt-btn" data-skey="restlessnessAlertsEnabled" data-sval="true" onclick="toggleSetting('restlessnessAlertsEnabled')">💛 Repeated Unanswered Calls</button>
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">👋 "Back After Idle" — alert family only after not using tablet for:</div>
          <div class="opt-row" style="margin-bottom:6px;">${optBtns('tgAlertReturnAfterIdleHours', [[2,'2h'],[3,'3h'],[4,'4h'],[6,'6h'],[8,'8h']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🌅 Exclude morning use before:</div>
          <div class="opt-row">${optBtns('tgAlertReturnExcludeMorningUntilHour', [[0,'No Exclusion'],[9,'9am'],[10,'10am'],[11,'11am'],[12,'12pm']])}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="prompts">
      <summary><span>💚 Today's Calls &amp; Scheduled Prompts</span><span class="controls-acc-meta" id="lbl-periodic-summary">Active</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>💚 Today's Calls Memory Banner &amp; Scheduled Prompts</span></div>
          <div class="settings-sub">Reassures Nana with a summary of who she has spoken to today, and offers scheduled entertainment prompts (in Low Power Mode, Radio &amp; Video prompts stay off while Unread Chat reminders remain active).</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('showTodaysCallsBanner', [[true,"💚 Show Today's Calls Banner"],[false,"🙈 Hide Today's Calls Banner"]])}</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('periodicPopupsEnabled', [[true,'✅ Scheduled Pop-Ups ON'],[false,'🔕 Scheduled Pop-Ups OFF']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🎻 Classic FM Radio Prompt Times (Tap times to toggle on/off):</div>
          <div class="opt-row" style="margin-bottom:8px;">
            ${hourToggles('radioPromptHours', radioTimeSlots)}
            <button class="opt-btn" style="background:#7f1d1d;color:#fff;min-width:62px;" onclick="clearScheduledPromptHours('radioPromptHours')">Off</button>
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">🎬 Judge John Deed Video Prompt Times (Tap times to toggle on/off):</div>
          <div class="opt-row" style="margin-bottom:8px;">
            ${hourToggles('videoPromptHours', videoTimeSlots)}
            <button class="opt-btn" style="background:#7f1d1d;color:#fff;min-width:62px;" onclick="clearScheduledPromptHours('videoPromptHours')">Off</button>
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">💬 Unread Family Chat Reminder ("You have unread messages, would you like to read them?"):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('unreadChatPopupMin', [[0,'Off'],[15,'15m'],[30,'30m'],[60,'1h'],[120,'2h']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🗣️ Pop-Up Question &amp; Prompt Voice:</div>
          <div class="opt-row">${optBtns('speakQuestions', [[true,'🔊 Read Prompts Aloud'],[false,'🔇 Silent Pop-Ups Only']], 'setGlobalQuestionSpeak')}</div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="prompts">
      <summary><span>⭐ Guided Star &amp; 🕷️ Patience</span><span class="controls-acc-meta lbl-star-summary">ON • Normal</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>⭐ Guided Navigation Star (Pop-Up Demo)</span><span class="lbl-star-summary" style="color:#4ade80;font-size:0.9rem;">ON • Normal</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">When Nana taps YES on an action pop-up, a glowing star glides from YES to the button(s) to show her how to navigate there herself, enlarging with sparkles on each click.</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('guidedStarEnabled', [[true,'⭐ Guided Star ON'],[false,'🚫 Off (Open Instantly)']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">⏱️ Star Movement Speed:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('guidedStarSpeed', [['very_slow','🐢 Very Slow'],['slow','🚶 Slow'],['normal','✨ Normal'],['fast','⚡ Fast']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">📏 Star Size:</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('guidedStarSize', [['small','Small'],['medium','Medium'],['large','Large'],['xl','XL']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🎇 Engagement (Glow, Trail, Sparkles &amp; Click Pulse):</div>
          <div class="opt-row" style="margin-bottom:8px;">${optBtns('guidedStarEngagement', [['gentle','✨ Gentle'],['normal','🌟 Normal'],['lively','🎇 Lively']])}</div>
          <div class="settings-sub" style="margin-bottom:4px;">🎯 Features Using the Guided Star (Tap to Toggle):</div>
          <div class="opt-row">
            <button type="button" class="opt-btn" data-skey="guidedStarChat" data-sval="true" onclick="toggleSetting('guidedStarChat')">✈️ Family Chat</button>
            <button type="button" class="opt-btn" data-skey="guidedStarRadio" data-sval="true" onclick="toggleSetting('guidedStarRadio')">🎻 Classic FM</button>
            <button type="button" class="opt-btn" data-skey="guidedStarVideo" data-sval="true" onclick="toggleSetting('guidedStarVideo')">🎬 Video</button>
            <button type="button" class="opt-btn" data-skey="guidedStarPatience" data-sval="true" onclick="toggleSetting('guidedStarPatience')">🕷️ Patience</button>
          </div>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🕷️ Patience (Spider Solitaire) Controls</span><span class="lbl-patience-summary" style="color:#4ade80;font-size:0.9rem;">1 Suit</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Nana always plays the easy 1 Suit game, and every new deal is checked first so it can be finished.</div>
          <div class="settings-sub" style="margin-bottom:4px;">Dealing &amp; Hint Assistance:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('patienceRelaxedDeal', [[true,'🃏 Easy Dealing ON'],[false,'🏛️ Classic Deal']])}
            ${optBtns('patienceAutoHint', [[true,'💡 Auto-Hint ON'],[false,'🚫 Auto-Hint Off']])}
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">Hint Display Mode:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('patienceHintBehavior', [['stay','📌 Stay Until Next Move'],['auto_move','✨ Auto-Move After Repeats']])}
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">Auto-Move After Same Hint Appears:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('patienceHintAutoMoveCount', [[2,'2×'],[3,'3×'],[4,'4×']])}
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">Hold Card to Highlight Valid Destinations:</div>
          <div class="opt-row" style="margin-bottom:6px;">
            ${optBtns('patienceHighlightDrops', [[true,'✨ Highlight Targets ON'],[false,'🚫 Off']])}
          </div>
          <div class="settings-sub" style="margin-bottom:4px;">Inactive / Locked Card Darkness (Cards Behind Active Stack):</div>
          <div class="opt-row">
            ${optBtns('patienceLockedCardDarkness', [['light','Light'],['medium','Medium'],['dark','Dark'],['very_dark','Very Dark']])}
          </div>
        </div>
      </div>
    </details>

    <details class="controls-accordion" data-ctrl-tab="tools">
      <summary><span>🧪 Testing, Refresh &amp; APK Updates</span><span class="controls-acc-meta lbl-telemetry-pause-summary">Live</span></summary>
      <div class="controls-acc-body">
        <div class="settings-card">
          <div class="settings-label"><span>⏸️ Pause Nana Status Updates (Test Mode)</span><span class="lbl-telemetry-pause-summary" style="font-size:0.9rem;">Live</span></div>
          <div class="settings-sub" style="margin-bottom:8px;">Freezes Nana's "Last Touched", online status &amp; daily stats <b>before</b> you touch the tablet. Automatically resumes when the timer ends or when you tap Resume.</div>
          <div class="opt-row" style="margin-bottom:6px;">
            <button type="button" class="opt-btn" onclick="setRemoteTelemetryPause(30)">⏸️ 30m</button>
            <button type="button" class="opt-btn" onclick="setRemoteTelemetryPause(60)">⏸️ 1h</button>
            <button type="button" class="opt-btn" onclick="setRemoteTelemetryPause(120)">⏸️ 2h</button>
            <button type="button" class="opt-btn" onclick="setRemoteTelemetryPause(240)">⏸️ 4h</button>
          </div>
          <button type="button" id="btn-resume-telemetry-remote" class="opt-btn" style="width:100%;display:none;background:#16a34a;border-color:#86efac;color:#fff;" onclick="setRemoteTelemetryPause(0)">▶️ Resume Status Updates Now</button>
        </div>
        <div class="settings-card">
          <div class="settings-label"><span>🔄 Refresh Tablet &amp; Family Browsers</span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Refresh Nana's tablet or prompt family members' browsers independently.</div>
          <div class="opt-row">
            <button class="opt-btn" id="remote-refresh-nana-btn" onclick="requestNanaReload()">🔄 Refresh Nana's Tablet</button>
            <button class="opt-btn" id="remote-refresh-family-btn" onclick="requestFamilyReload()">📱 Prompt Family Update</button>
          </div>
        </div>
        ${isAdminFamilyMember ? `<div class="settings-card">
          <div class="settings-label"><span>📦 Push APK Update to Nana's Tablet</span><span id="lbl-apk-push-status" style="font-size:0.85rem;color:#38bdf8;"></span></div>
          <div class="settings-sub" style="margin-bottom:6px;">Paste a direct <code>.apk</code> download link to download &amp; prompt install on Nana's tablet.</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <input id="remote-apk-url-input" type="url" placeholder="https://.../nanaphone.apk" style="flex:1 1 180px;min-width:0;padding:8px 12px;border-radius:10px;border:1.5px solid #475569;background:#0f172a;color:#fff;font-size:0.9rem;user-select:text;-webkit-user-select:text;" />
            <button type="button" class="opt-btn controls-action-btn" id="remote-push-apk-btn" style="background:#059669;border-color:#6ee7b7;color:#fff;" onclick="pushApkUpdateToTablet()">📲 Push APK</button>
          </div>
        </div>` : ''}
        ${role !== 'nana' ? `<div class="settings-card" id="test-links-card">
          <div class="settings-label"><span>🧪 Test Calls Without Nana</span></div>
          <div class="settings-sub">Practice calls in a private sandbox without ringing Nana's tablet.</div>
          <div class="opt-row">
            <button class="opt-btn" onclick="copyTestLink('nana')">📋 Copy "Pretend Nana" link</button>
            <button class="opt-btn" onclick="copyTestLink('family')">📋 Copy "Me" link</button>
          </div>
        </div>` : ''}
        <div class="settings-card">
          <div class="settings-label"><span>🔧 Telegram Bot Sync &amp; Webhook</span><span id="lbl-sync-status" style="font-size:0.9rem;color:#38bdf8;"></span></div>
          <button class="opt-btn" style="width:100%;background:#0284c7;border-color:#38bdf8;color:#fff;" onclick="forceWebhookAndMemberSync()">🔄 Flush Telegram Queue &amp; Sync Contacts Now</button>
        </div>
        <div id="ryan-48h-diag-mount"></div>
      </div>
    </details>
  `;
  window.applyControlsTabVisibility();
})();

// --- 2. BRIGHTNESS, NIGHT MODE & CLOCK ---
let lastAppliedBrightnessPct = null;
let lastAppliedInCallState = null;
let lastAppliedDimDelaySec = null;
let isScreenDimmed = false;

function getEffectiveDimDelaySec() {
  const raw = Number(settings.dimDelaySec ?? 120);
  if (NanaCore.isLowPowerMode?.()) {
    const lpCap = Number(settings.lowPowerDimDelaySec ?? 45);
    return raw > 0 ? Math.min(raw, lpCap) : lpCap;
  }
  return raw;
}

export function applyScreenBrightness(targetPercent, dimmed = false) {
  if (role !== 'nana') return;
  const inCallOrRinging = !!(state.currentState && state.currentState !== 'idle');
  const isLP = !!NanaCore.isLowPowerMode?.();
  isScreenDimmed = !inCallOrRinging && !!dimmed;

  let effectiveTarget = Number(targetPercent);
  if (!Number.isFinite(effectiveTarget)) effectiveTarget = dimmed ? 15 : 85;
  if (!inCallOrRinging && isLP) {
    const lpMaxAwake = Math.max(20, Math.min(100, Number(settings.lowPowerMaxBrightness ?? 50)));
    effectiveTarget = dimmed ? Math.min(effectiveTarget, 5) : Math.min(effectiveTarget, lpMaxAwake);
  }
  const pct = inCallOrRinging ? 100 : Math.max(5, Math.min(100, effectiveTarget));
  state.currentBrightnessPct = pct;

  document.body.classList.toggle('screen-dimmed', isScreenDimmed);
  const overlay = $('brightness-overlay');
  if (overlay) {
    const divisor = state.isPhotoScreensaverActive ? 180 : 105;
    overlay.style.opacity = inCallOrRinging ? '0' : Math.max(0, Math.min(0.90, (100 - pct) / divisor)).toFixed(2);
    overlay.style.pointerEvents = 'none';
  }

  const effectiveDelay = getEffectiveDimDelaySec();
  if (pct !== lastAppliedBrightnessPct || inCallOrRinging !== lastAppliedInCallState || effectiveDelay !== lastAppliedDimDelaySec) {
    lastAppliedBrightnessPct = pct;
    lastAppliedInCallState = inCallOrRinging;
    lastAppliedDimDelaySec = effectiveDelay;
    // MainActivity.AndroidBridge.updateTabletHardwareSettings(volumePct, brightnessPct, dimDelaySec, speechRate)
    window.AndroidBridge?.updateTabletHardwareSettings?.(
      100,
      pct,
      effectiveDelay,
      Number(settings.speechRate ?? 0.9)
    );
  }
}
NanaCore.applyScreenBrightness = applyScreenBrightness;

window.wakeScreenAndResetDimTimer = function () {
  if (role !== 'nana') return;
  hooks.stopPhotoScreensaver?.('wake');
  if (state.currentState === 'ringing_nana' || (state.currentState && state.currentState !== 'idle')) {
    applyScreenBrightness(100, false);
    clearTimeout(idleDimTimer);
    return;
  }
  applyScreenBrightness(settings.awakeBrightness ?? 85, false);
  clearTimeout(idleDimTimer);
  const usePhotoDelay = settings.photoScreensaverEnabled !== false && state.isCharging === true && !NanaCore.isLowPowerMode?.();
  const delaySec = usePhotoDelay
    ? Math.max(30, Number(settings.photoScreensaverDelaySec ?? 120) || 120)
    : getEffectiveDimDelaySec();
  const anyVideoPlaying = () => !!(NanaCore.isNanaVideoActivelyPlaying?.() || NanaCore.isChatVideoActivelyPlaying?.());
  if (delaySec > 0 && state.currentState === 'idle' && !anyVideoPlaying()) {
    idleDimTimer = setTimeout(() => {
      if (state.currentState === 'idle' && !anyVideoPlaying()) {
        window.closeSeniorKeyboard?.(true);
        if (hooks.tryStartPhotoScreensaver?.()) return;
        if (getEffectiveDimDelaySec() > 0) {
          const dimTarget = NanaCore.isLowPowerMode?.() ? 5 : (settings.dimBrightness ?? 15);
          applyScreenBrightness(dimTarget, true);
        }
      }
    }, delaySec * 1000);
  }
};

hooks.onPowerModeChanged.push(() => {
  if (role === 'nana') {
    if ($('night-dimmer')?.style.display === 'flex') {
      applyScreenBrightness(5, true);
      return;
    }
    window.wakeScreenAndResetDimTimer?.();
  }
});

export function isCurrentlyInNightWindow() {
  if (!settings.nightModeEnabled) return false;
  const h = new Date().getHours();
  const s = Number(settings.nightStartHour ?? 21), e = Number(settings.nightEndHour ?? 8);
  return s > e ? (h >= s || h < e) : (h >= s && h < e);
}
NanaCore.isCurrentlyInNightWindow = isCurrentlyInNightWindow;

export function isCurrentlyInEveningCalmWindow() {
  if (settings.eveningCalmEnabled === false) return false;
  if (isCurrentlyInNightWindow()) return false;
  const h = new Date().getHours();
  const s = Number(settings.eveningCalmStartHour ?? 16);
  const e = Number(settings.eveningCalmEndHour ?? settings.nightStartHour ?? 21);
  return s > e ? (h >= s || h < e) : (h >= s && h < e);
}
NanaCore.isCurrentlyInEveningCalmWindow = isCurrentlyInEveningCalmWindow;

let lastClockText = '';
export function updateClock() {
  const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (t !== lastClockText) {
    lastClockText = t;
    if ($('night-clock')) $('night-clock').innerText = t;
  }
  if (role === 'nana') {
    const inCalm = isCurrentlyInEveningCalmWindow();
    const useTint = inCalm && settings.eveningCalmWarmTint !== false;
    if (useTint && !$('evening-calm-tint')) {
      const tint = document.createElement('div');
      tint.id = 'evening-calm-tint';
      document.body.appendChild(tint);
    }
    document.body.classList.toggle('evening-calm-mode', inCalm);
    document.body.classList.toggle('evening-warm-tint', useTint);
  }
  const nightEl = $('night-dimmer');
  if (nightEl && role === 'nana') {
    const anyVideoPlaying = !!(NanaCore.isNanaVideoActivelyPlaying?.() || NanaCore.isChatVideoActivelyPlaying?.());
    const showNight = isCurrentlyInNightWindow() && state.currentState === 'idle' && !anyVideoPlaying && Date.now() > nightDismissedUntilMs;
    if (showNight) {
      hooks.stopPhotoScreensaver?.('night_mode');
      clearTimeout(idleDimTimer);
      applyScreenBrightness(5, true);
    }
    const disp = showNight ? 'flex' : 'none';
    const prevDisp = nightEl.style.display || 'none';
    if (disp !== prevDisp) {
      nightEl.style.display = disp;
      if (!showNight && prevDisp === 'flex') {
        window.wakeScreenAndResetDimTimer?.();
      }
    }
  }
}

window.wakeFromNightMode = () => {
  nightDismissedUntilMs = Date.now() + 15 * 60 * 1000;
  if ($('night-dimmer')) $('night-dimmer').style.display = 'none';
  if (state.currentState === 'ringing_nana') {
    applyScreenBrightness(100, false);
    return;
  }
  window.wakeScreenAndResetDimTimer();
};

// --- 3. BATTERY VOICE WARNINGS & MUTE (DYNAMIC OR FIXED INTERVAL, QUIET HOURS RESPECTED, NO SCREEN WAKE) ---
function getDynamicBatteryAlertPlan(levelPct) {
  const lvl = (typeof levelPct === 'number' && !Number.isNaN(levelPct)) ? Math.round(levelPct) : 30;
  const baseVol = Math.min(100, Math.max(25, Number(settings.batteryVoiceVolume) || 85));
  const fixedMin = Number(settings.batteryVoiceIntervalMin ?? 0);

  let dynamicMin = 20;
  if (lvl <= 15) dynamicMin = 2;
  else if (lvl <= 30) dynamicMin = 5;
  else if (lvl <= 50) dynamicMin = 10;

  const intervalMin = fixedMin > 0 ? fixedMin : dynamicMin;
  const volumePct = lvl <= 15 ? 100 : (lvl <= 30 ? Math.max(baseVol, 85) : baseVol);
  const message = lvl <= 30
    ? `Please plug in the tablet charger. The battery is at ${lvl} percent.`
    : `Please plug in the tablet charger when you can. The battery is at ${lvl} percent.`;

  return { intervalMin, volumePct, message };
}

window.muteBatteryVoiceForHours = async (hours) => {
  const mutedUntil = hours > 0 ? (Date.now() + hours * 3600 * 1000) : 0;
  settings.batteryVoiceMutedUntil = mutedUntil;
  window.speechSynthesis?.cancel();
  window.AndroidBridge?.muteBatteryVoiceForMinutes?.(hours * 60);
  refreshSettingsUI();
  hooks.syncBatteryUI?.();
  await update(refs.settings, { batteryVoiceMutedUntil: mutedUntil });
};

window.announceBatteryWarning = (levelOrText) => {
  if (state.currentState && state.currentState !== 'idle') return;
  if (isBatteryVoiceCurrentlyMuted() || isCurrentlyInNightWindow()) return;

  const isNumericLevel = typeof levelOrText === 'number' && !Number.isNaN(levelOrText);
  const plan = getDynamicBatteryAlertPlan(isNumericLevel ? levelOrText : 30);
  const intervalMs = plan.intervalMin * 60000;

  if (Date.now() - lastBatterySpokenMs < intervalMs) return;
  lastBatterySpokenMs = Date.now();

  const spokenText = isNumericLevel ? plan.message : String(levelOrText || plan.message);
  const volNorm = plan.volumePct / 100;

  // Do NOT wake the screen here so battery is preserved while dimmed/asleep
  try { window.speechSynthesis?.cancel(); } catch (_) {}
  speakMsg(spokenText, true, volNorm);
};

// --- 4. SUPERVISOR PIN, ANDROID ADMIN & PHONE GUIDE MODALS ---
window.openPhoneGuideModal = () => {
  window.switchGuideTab(/iPad|iPhone|iPod/.test(navigator.userAgent) ? 'ios' : 'android');
  $('phone-guide-modal').style.display = 'flex';
};
window.closePhoneGuideModal = () => { $('phone-guide-modal').style.display = 'none'; };
window.switchGuideTab = (os) => {
  $('tab-btn-ios')?.classList.toggle('active', os === 'ios');
  $('tab-btn-android')?.classList.toggle('active', os === 'android');
  if ($('guide-content-ios')) $('guide-content-ios').style.display = os === 'ios' ? 'block' : 'none';
  if ($('guide-content-android')) $('guide-content-android').style.display = os === 'ios' ? 'none' : 'block';
};

let adminPinCountdownTimer = null;
let adminPinSecondsLeft = 5;

function clearAdminPinTimer() {
  clearInterval(adminPinCountdownTimer);
  adminPinCountdownTimer = null;
}

window.openAdminPinModal = () => {
  clearAdminPinTimer();
  enteredPin = "";
  adminPinSecondsLeft = 5;
  if ($('pin-dots-display')) $('pin-dots-display').innerText = "";
  if ($('admin-modal-title')) $('admin-modal-title').innerText = `⚙️ Supervisor & Controls (v${CONFIG.appVersion})`;
  if ($('admin-modal-sub')) $('admin-modal-sub').innerText = `Enter 4-digit Supervisor PIN — closes in ${adminPinSecondsLeft}s`;
  if ($('pin-keypad-section')) $('pin-keypad-section').style.display = 'flex';
  if ($('admin-actions-section')) $('admin-actions-section').style.display = 'none';
  $('admin-pin-modal').style.display = 'flex';

  adminPinCountdownTimer = setInterval(() => {
    adminPinSecondsLeft -= 1;
    if (adminPinSecondsLeft <= 0) {
      window.closeAdminPinModal();
      return;
    }
    if ($('admin-modal-sub')) {
      $('admin-modal-sub').innerText = `Enter 4-digit Supervisor PIN — closes in ${adminPinSecondsLeft}s`;
    }
  }, 1000);
};
window.closeAdminPinModal = () => {
  clearAdminPinTimer();
  enteredPin = "";
  $('admin-pin-modal').style.display = 'none';
};
window.clearPinDigits = () => { enteredPin = ""; if ($('pin-dots-display')) $('pin-dots-display').innerText = ""; };

function showUnlockedAdminModal() {
  clearAdminPinTimer();
  window.AndroidBridge?.unlockAdminForFiveMinutes?.();
  const cards = $('shared-settings-cards'), mount = $('gear-settings-mount');
  if (cards && mount && cards.parentElement !== mount) mount.appendChild(cards);
  if ($('admin-modal-title')) $('admin-modal-title').innerText = `🔓 Unlocked (v${CONFIG.appVersion})`;
  if ($('admin-modal-sub')) $('admin-modal-sub').innerText = 'Supervisor controls unlocked';
  if ($('pin-keypad-section')) $('pin-keypad-section').style.display = 'none';
  if ($('admin-actions-section')) $('admin-actions-section').style.display = 'flex';
  if ($('admin-pin-modal')) $('admin-pin-modal').style.display = 'flex';
  window.syncTelemetryPauseUI?.();
  refreshSettingsUI();
}

window.openAdminSettingsUnlocked = () => {
  enteredPin = "";
  showUnlockedAdminModal();
};

window.pressPinDigit = async (d) => {
  if (enteredPin.length >= 4) return;
  enteredPin += d;
  adminPinSecondsLeft = 5;
  if ($('admin-modal-sub') && $('pin-keypad-section')?.style.display !== 'none') {
    $('admin-modal-sub').innerText = `Enter 4-digit Supervisor PIN — closes in ${adminPinSecondsLeft}s`;
  }
  if ($('pin-dots-display')) $('pin-dots-display').innerText = "●".repeat(enteredPin.length);
  if (enteredPin.length === 4) {
    const pinSnapshot = enteredPin;
    const candidateHash = await sha256Hex("nana-pin-salt:" + pinSnapshot);
    if ($('admin-pin-modal')?.style.display !== 'flex') return;
    if (candidateHash === EXPECTED_PIN_HASH) {
      showUnlockedAdminModal();
    } else {
      if ($('pin-dots-display')) $('pin-dots-display').innerText = "❌";
      setTimeout(window.clearPinDigits, 700);
    }
  }
};

window.adminExecuteAction = (action) => {
  const apkUrl = `${window.location.origin + window.location.pathname.replace(/\/[^\/]*$/, '/')}${CONFIG.apkFileName}?t=${Date.now()}`;
  if (action === 'update_apk') {
    window.AndroidBridge?.downloadAndInstallApk ? window.AndroidBridge.downloadAndInstallApk(apkUrl) : (window.location.href = apkUrl);
  } else if (action === 'update_web') {
    if (window.AndroidBridge?.clearCacheAndReload) window.AndroidBridge.clearCacheAndReload();
    else if (window.forceCacheBustReload) window.forceCacheBustReload();
    else window.location.reload();
  } else {
    const map = { pin_screen: 'enableScreenPinning', settings: 'openAndroidSettings', wifi: 'openWifiSettings', launcher: 'openLenovoLauncher', relock: 'relockKioskNow' };
    window.AndroidBridge?.[map[action]]?.();
  }
  window.closeAdminPinModal();
};

// --- 5. REMOTE SETTINGS MODAL & UPDATERS ---
let settingsPauseTickTimer = null;
window.openSettingsModal = () => {
  if (role === 'family' && !isAdminFamilyMember) return;
  const cards = $('shared-settings-cards'), mount = $('family-settings-mount');
  if (cards && mount && cards.parentElement !== mount) mount.appendChild(cards);
  refreshSettingsUI();
  $('settings-modal').style.display = 'flex';
  clearInterval(settingsPauseTickTimer);
  settingsPauseTickTimer = setInterval(() => {
    if ($('settings-modal')?.style.display === 'flex') refreshSettingsUI();
    else { clearInterval(settingsPauseTickTimer); settingsPauseTickTimer = null; }
  }, 15000);
};
window.closeSettingsModal = () => {
  $('settings-modal').style.display = 'none';
  clearInterval(settingsPauseTickTimer);
  settingsPauseTickTimer = null;
};

window.updateSetting = async (key, value) => {
  settings[key] = value;
  refreshSettingsUI();
  updateClock();
  hooks.updateBulletinTicker?.();
  window.wakeScreenAndResetDimTimer();
  await update(refs.settings, { [key]: value });
};

window.toggleSetting = (key) => window.updateSetting(key, !settings[key]);
window.setCallingEnabled = (on) => window.updateSetting('callingEnabled', !!on);
window.stepNanaCallVolume = (delta) => window.updateSetting('callVolume', Math.max(25, Math.min(100, (Number(settings.callVolume) || 85) + delta)));
window.adjustNanaRadioVolume = (delta) => {
  const cur = Number(settings.radioVolume ?? 75);
  const safeCur = Number.isFinite(cur) ? cur : 75;
  return window.updateSetting('radioVolume', Math.max(2, Math.min(100, safeCur + (Number(delta) || 0))));
};

window.setFamilyQuestionSilentMode = (silent) => {
  state.familyComposerSilent = !!silent;
  $('btn-q-voice-loud')?.classList.toggle('selected', !state.familyComposerSilent);
  $('btn-q-voice-silent')?.classList.toggle('selected', state.familyComposerSilent);
};

window.setGlobalQuestionSpeak = async (_key, speakOn) => {
  const val = typeof _key === 'boolean' ? _key : !!speakOn;
  settings.speakQuestions = val;
  window.setFamilyQuestionSilentMode(!val);
  refreshSettingsUI();
  await update(refs.settings, { speakQuestions: val });
};

window.toggleScheduledPromptHour = async (listKey, slot) => {
  const numSlot = Number(slot);
  const cur = [...(settings[listKey] || [])].map(Number);
  const idx = cur.indexOf(numSlot);
  if (idx >= 0) cur.splice(idx, 1);
  else cur.push(numSlot);
  cur.sort((a, b) => a - b);
  settings[listKey] = cur;
  refreshSettingsUI();
  await update(refs.settings, { [listKey]: cur.length ? cur : 'none' });
};

window.clearScheduledPromptHours = async (listKey) => {
  settings[listKey] = [];
  refreshSettingsUI();
  await update(refs.settings, { [listKey]: 'none' });
};

window.copyTestLink = async (kind) => {
  const base = window.location.origin + window.location.pathname;
  const link = kind === 'nana'
    ? `${base}?role=nana&key=${encodeURIComponent(SERVICE_TOKEN)}&test=1`
    : `${base}?role=family&id=${encodeURIComponent(callerId)}&key=${encodeURIComponent(SERVICE_TOKEN)}&test=1`;
  try { await navigator.clipboard.writeText(link); alert('Copied:\n' + link); }
  catch (_) { window.prompt('Copy link:', link); }
};

window.requestNanaReload = async () => {
  const b = $('remote-refresh-nana-btn');
  try {
    await set(refs.callState, { status: 'idle', timestamp: Date.now() });
    await set(refs.reloadNanaCmd, Date.now());
    if (b) { b.innerText = '✅ Refreshed Nana!'; setTimeout(() => { b.innerText = "🔄 Refresh Nana's Tablet"; }, 3000); }
  } catch (_) {}
};

window.requestFamilyReload = async () => {
  const b = $('remote-refresh-family-btn');
  try {
    await set(refs.reloadFamilyCmd, Date.now());
    if (b) { b.innerText = '✅ Prompted Family!'; setTimeout(() => { b.innerText = '📱 Prompt Family Update'; }, 3000); }
  } catch (_) {}
};

window.requestTabletReload = window.requestNanaReload;

window.pushApkUpdateToTablet = async () => {
  const inp = $('remote-apk-url-input');
  const btn = $('remote-push-apk-btn');
  const st = $('lbl-apk-push-status');
  const url = String(inp?.value || '').trim();
  if (!/^https?:\/\/\S+/i.test(url)) {
    if (st) { st.style.color = '#f87171'; st.innerText = '⚠️ Enter a valid http(s):// APK URL'; }
    return;
  }
  if (!NanaCore.isTrustedApkUrl(url)) {
    if (st) { st.style.color = '#f87171'; st.innerText = '⚠️ For safety the tablet only installs https APKs from this site or github.com/ryan-seg'; }
    return;
  }
  try {
    if (btn) btn.disabled = true;
    if (st) { st.style.color = '#38bdf8'; st.innerText = '⏳ Sending...'; }
    settings.lastApkUrl = url;
    await update(refs.settings, { lastApkUrl: url });
    await set(refs.apkUpdateCmd, { url, requestedAt: Date.now(), requestedBy: callerId || 'ryan' });
    if (st) { st.style.color = '#4ade80'; st.innerText = '✅ Pushed to tablet!'; }
    if (btn) {
      btn.innerText = '✅ Pushed!';
      setTimeout(() => { btn.innerText = '📲 Push APK'; }, 4000);
    }
  } catch (_) {
    if (st) { st.style.color = '#f87171'; st.innerText = '⚠️ Failed to send'; }
  } finally {
    if (btn) btn.disabled = false;
  }
};

export function refreshSettingsUI() {
  const callingOn = !!settings.callingEnabled;
  document.body.classList.toggle('calling-off', !callingOn);
  document.querySelectorAll('.calling-on-btn').forEach(b => b.classList.toggle('selected', callingOn));
  document.querySelectorAll('.calling-off-btn').forEach(b => b.classList.toggle('selected', !callingOn));
  document.querySelectorAll('.calling-status-lbl').forEach(l => {
    l.innerText = callingOn ? '✅ Calling is ON' : '📵 Calling is OFF';
    l.style.color = callingOn ? '#4ade80' : '#fca5a5';
  });

  const ringBtn = $('family-ring-btn');
  if (ringBtn) {
    ringBtn.innerText = callingOn ? '📹 Ring Nana Now' : '📵 Calling is switched off';
    const busyOtherCall = !!(state.callSnap?.status && state.callSnap.status !== 'idle');
    ringBtn.disabled = !callingOn || busyOtherCall;
  }

  const theme = settings.colorTheme || 'classic-dark';
  document.body.classList.remove('theme-yellow-black', 'theme-white-black', 'theme-black-cream');
  if (theme !== 'classic-dark') document.body.classList.add(`theme-${theme}`);

  const callVol = Number(settings.callVolume ?? 85), radVol = Number(settings.radioVolume ?? 75), ringVol = Number(settings.ringVolume ?? 85);
  const awakeB = Number(settings.awakeBrightness ?? 85), dimB = Number(settings.dimBrightness ?? 15), dimSec = Number(settings.dimDelaySec ?? 120);
  const nStart = Number(settings.nightStartHour ?? 21), nEnd = Number(settings.nightEndHour ?? 8);
  const kbLayout = settings.keyboardLayout || 'qwerty', kbHideSec = Number(settings.keyboardTimeoutSec ?? 60);
  const battVol = Number(settings.batteryVoiceVolume ?? 85);
  const battThresh = Number(settings.batteryVoiceThresholdPct ?? 30);
  const battInterval = Number(settings.batteryVoiceIntervalMin ?? 0);
  const battThreshLabel = battThresh >= 99 ? 'Always' : `≤${battThresh}%`;
  const battFreqLabel = battInterval > 0 ? `Every ${battInterval}m` : '⚡ Dynamic';

  if ($('in-call-vol-label')) $('in-call-vol-label').innerText = `${callVol}%`;
  if ($('nana-vol-display')) $('nana-vol-display').innerText = `${radVol}%`;
  const apkInp = $('remote-apk-url-input');
  if (apkInp && document.activeElement !== apkInp && typeof settings.lastApkUrl === 'string' && !apkInp.value) {
    apkInp.value = settings.lastApkUrl;
  }

  document.querySelectorAll('.lbl-bright-summary').forEach(e => { e.innerText = `${awakeB}% ➔ ${dimB}% (${fmtDelay(dimSec)})`; });
  const ssOn = settings.photoScreensaverEnabled !== false;
  const ssDelay = Number(settings.photoScreensaverDelaySec ?? 120);
  const ssInt = Number(settings.photoScreensaverIntervalSec ?? 30);
  const ssBright = Math.max(25, Math.min(75, Number(settings.photoScreensaverBrightness ?? 65)));
  const ssSrcMap = { both: 'Chat+Albums', chat_only: 'Chat', albums_only: 'Albums' };
  const ssSrcTxt = ssSrcMap[settings.photoScreensaverSource || 'both'] || 'Chat+Albums';
  document.querySelectorAll('.lbl-screensaver-summary').forEach(e => {
    e.innerText = ssOn ? `ON • ${ssSrcTxt} • ${fmtDelay(ssDelay)} / ${fmtDelay(ssInt)} • ${ssBright}%` : 'Off';
    e.style.color = ssOn ? '#4ade80' : '#94a3b8';
  });
  const starOn = settings.guidedStarEnabled !== false;
  const starSpdMap = { very_slow: 'Very Slow', slow: 'Slow', normal: 'Normal', fast: 'Fast' };
  const starSzMap = { small: 'S', medium: 'M', large: 'L', xl: 'XL' };
  const starEngMap = { gentle: 'Gentle', normal: 'Normal', lively: 'Lively' };
  const starFeatCount = ['guidedStarChat', 'guidedStarRadio', 'guidedStarVideo', 'guidedStarPatience']
    .filter(k => settings[k] !== false).length;
  document.querySelectorAll('.lbl-star-summary').forEach(e => {
    e.innerText = starOn
      ? `ON • ${starSpdMap[settings.guidedStarSpeed] || 'Normal'} • ${starSzMap[settings.guidedStarSize] || 'L'} • ${starEngMap[settings.guidedStarEngagement] || 'Lively'} (${starFeatCount}/4)`
      : 'Off';
    e.style.color = starOn ? '#4ade80' : '#94a3b8';
  });
  document.querySelectorAll('.lbl-kb-summary').forEach(e => { e.innerText = `${kbLayout.toUpperCase()} • ${fmtDelay(kbHideSec)}`; });
  document.querySelectorAll('.lbl-vol-summary').forEach(e => {
    e.innerText = `Call ${callVol}% • Radio ${radVol}% • Ring ${ringVol}%`;
  });
  const lpMode = settings.lowPowerModeSetting || 'auto';
  const lpModeTxt = lpMode === 'on' ? 'Forced ON' : (lpMode === 'off' ? 'Off' : 'Auto');
  const lpVidTxt = settings.lowPowerBlockVideo !== false ? 'Videos Blocked' : 'Videos Allowed';
  const lpActiveNow = role === 'nana'
    ? !!NanaCore.isLowPowerMode?.()
    : (lpMode === 'on' || (lpMode === 'auto' && (state.presenceSnap?.lowPowerMode || state.presenceSnap?.isCharging === false)));
  document.querySelectorAll('.lbl-lowpower-summary').forEach(e => {
    e.innerText = `${lpModeTxt}${lpActiveNow ? ' (Active now)' : ''} • ${lpVidTxt}`;
    e.style.color = lpActiveNow ? '#fbbf24' : '#38bdf8';
  });
  document.querySelectorAll('.lbl-battery-summary').forEach(e => {
    e.innerText = battThresh <= 0 ? 'Off' : `${battThreshLabel} • ${battFreqLabel} • Vol ${battVol}%`;
  });
  document.querySelectorAll('.lbl-night-window').forEach(e => {
    e.innerText = settings.nightModeEnabled ? `${String(nStart).padStart(2,'0')}:00 – ${String(nEnd).padStart(2,'0')}:00` : "Disabled";
  });
  const calmOn = settings.eveningCalmEnabled !== false;
  const calmStart = Number(settings.eveningCalmStartHour ?? 16);
  const calmEnd = Number(settings.eveningCalmEndHour ?? nStart ?? 21);
  document.querySelectorAll('.lbl-evening-calm-summary').forEach(e => {
    e.innerText = calmOn
      ? `${String(calmStart).padStart(2,'0')}:00 – ${String(calmEnd).padStart(2,'0')}:00${isCurrentlyInEveningCalmWindow() ? ' (Active now)' : ''}`
      : 'Off';
    e.style.color = calmOn ? '#fbbf24' : '#94a3b8';
  });
  const restOn = settings.restlessnessAlertsEnabled !== false;
  const restWhen = settings.restlessnessEveningOnly === true ? 'Evening' : 'Anytime';
  const restThr = Number(settings.restlessnessThreshold ?? 3);
  const restWin = Number(settings.restlessnessWindowMin ?? 15);
  document.querySelectorAll('.lbl-restlessness-summary').forEach(e => {
    e.innerText = restOn ? `ON • ${restWhen} • ${restThr}×/${restWin}m` : 'Off';
    e.style.color = restOn ? '#4ade80' : '#94a3b8';
  });
  const patDealTxt = settings.patienceRelaxedDeal !== false ? 'Easy Deal' : 'Classic Deal';
  const patHintTxt = settings.patienceAutoHint !== false ? 'Auto-Hint ON' : 'Hint Manual';
  document.querySelectorAll('.lbl-patience-summary').forEach(e => {
    e.innerText = `1 Suit • ${patDealTxt} • ${patHintTxt}`;
    e.style.color = '#4ade80';
  });

  const mutedUntil = Number(settings.batteryVoiceMutedUntil) || 0;
  const muteTxt = mutedUntil > Date.now()
    ? `🔇 Muted until ${new Date(mutedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : (battThresh <= 0 ? '🔕 Unplugged voice alerts switched OFF' : `🔊 Alerts ${battThresh >= 99 ? 'whenever unplugged' : `when unplugged at ≤${battThresh}%`} (${battFreqLabel})`);
  document.querySelectorAll('.lbl-battery-mute').forEach(e => { e.innerText = muteTxt; });

  const pauseUntil = Number(settings.telemetryPauseUntilMs || 0);
  const pauseRemMs = pauseUntil > Date.now() ? (pauseUntil - Date.now()) : 0;
  const pauseRemMin = Math.max(1, Math.ceil(pauseRemMs / 60000));
  document.querySelectorAll('.lbl-telemetry-pause-summary').forEach(e => {
    e.innerText = pauseRemMs > 0 ? `⏸️ Paused (${pauseRemMin}m left)` : '🟢 Live';
    e.style.color = pauseRemMs > 0 ? '#fde047' : '#4ade80';
  });
  const resumeRemoteBtn = $('btn-resume-telemetry-remote');
  if (resumeRemoteBtn) {
    resumeRemoteBtn.style.display = pauseRemMs > 0 ? 'block' : 'none';
    if (pauseRemMs > 0) {
      resumeRemoteBtn.textContent = `▶️ Resume Status Updates Now (${pauseRemMin}m left)`;
    }
  }

  const sCall = Math.min(1.0, Math.max(0.2, callVol / 100)), sRad = Math.min(1.0, Math.max(0.02, radVol / 100));
  if ($('remote-audio')) $('remote-audio').volume = role === 'nana' ? sCall : 1.0;
  if ($('remote-video') && role === 'nana') $('remote-video').volume = 0;
  if ($('nana-radio-stream') && role === 'nana') $('nana-radio-stream').volume = sRad;

  document.querySelectorAll('[data-skey]').forEach(btn => {
    btn.classList.toggle('selected', String(settings[btn.dataset.skey]) === String(btn.dataset.sval));
  });

  ['radioPromptHours', 'videoPromptHours'].forEach(listKey => {
    const arr = (settings[listKey] || []).map(Number);
    document.querySelectorAll(`[data-pphourlist="${listKey}"]`).forEach(btn => {
      btn.classList.toggle('selected', arr.includes(Number(btn.dataset.pphour)));
    });
  });

  const sumEl = $('lbl-periodic-summary');
  if (sumEl) {
    if (!settings.periodicPopupsEnabled) {
      sumEl.innerText = '🔕 Pop-Ups Off';
      sumEl.style.color = '#fca5a5';
    } else {
      const rHrs = (settings.radioPromptHours || []).map(formatPromptSlotLabel).join(', ') || 'Off';
      const vHrs = (settings.videoPromptHours || []).map(formatPromptSlotLabel).join(', ') || 'Off';
      sumEl.innerText = `Radio [${rHrs}] • Video [${vHrs}]`;
      sumEl.style.color = '#38bdf8';
    }
  }

  hooks.syncBatteryUI?.();
  hooks.renderTodaysCallsBanner?.();
  hooks.onSettingsChanged.forEach(fn => fn(settings));
}

let prevRemoteSpeakQuestions = undefined;
onValue(refs.settings, snap => {
  const wasLoaded = !!state.settingsLoaded;
  const remote = snap.val();
  if (remote) {
    Object.assign(settings, remote);
    // Migrate legacy 100% battery threshold to 30% while preserving 99% ("Whenever Unplugged")
    if (Number(remote.batteryVoiceThresholdPct) >= 100) {
      settings.batteryVoiceThresholdPct = 30;
    }
    if (remote.radioPromptHours !== undefined) settings.radioPromptHours = parseHoursArray(remote.radioPromptHours, [10, 15]);
    if (remote.videoPromptHours !== undefined) settings.videoPromptHours = parseHoursArray(remote.videoPromptHours, [14, 19]);
    if (remote.speakQuestions !== undefined && (!wasLoaded || remote.speakQuestions !== prevRemoteSpeakQuestions)) {
      prevRemoteSpeakQuestions = remote.speakQuestions;
      window.setFamilyQuestionSilentMode(!settings.speakQuestions);
    }
  }
  state.settingsLoaded = true;
  refreshSettingsUI();
  updateClock();
  hooks.updateBulletinTicker?.();
  if (role === 'nana') {
    if (state.isPhotoScreensaverActive) {
      // Keep active Photo Screensaver running; hooks.onSettingsChanged updates its interval/brightness/pool live
    } else if ($('night-dimmer')?.style.display === 'flex') {
      applyScreenBrightness(5, true);
    } else if (wasLoaded && isScreenDimmed && getEffectiveDimDelaySec() > 0) {
      if (hooks.tryStartPhotoScreensaver?.()) return;
      const dimTarget = NanaCore.isLowPowerMode?.() ? 5 : (settings.dimBrightness ?? 15);
      applyScreenBrightness(dimTarget, true);
    } else {
      window.wakeScreenAndResetDimTimer();
    }
  }
  hooks.refreshFamilyPresence?.();
});

// --- 6. HIDE-ME & TIMEZONE-AWARE CALLING SCHEDULES ---
function getCurrentHourInTimezone(tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Europe/London', hour: 'numeric', hour12: false }).formatToParts(new Date());
    const hrVal = Number(parts.find(p => p.type === 'hour')?.value ?? new Date().getHours());
    return hrVal === 24 ? 0 : hrVal;
  } catch (_) {
    return new Date().getHours();
  }
}

export function isMemberWithinAllowedCallHours(id) {
  const sched = state.callSchedulesSnap[id];
  if (!sched || !sched.enabled) return true;
  const h = getCurrentHourInTimezone(sched.timezone || 'Europe/London');
  const s = Number(sched.startHour ?? 8), e = Number(sched.endHour ?? 21);
  if (s === e) return true;
  return s < e ? (h >= s && h < e) : (h >= s || h < e);
}

export const isHiddenFromNana = (id) => (Number(state.hiddenSnap[id] || 0) > Date.now()) || !isMemberWithinAllowedCallHours(id);
NanaCore.isHiddenFromNana = isHiddenFromNana;

window.hideMeFromNana = async (choice) => {
  if (role !== 'family' || !activeFamilyMember) return;
  const mins = { '30m': 30, '1h': 60, '2h': 120, '5h': 300, '10h': 600 };
  let until = HIDE_FOREVER;
  if (mins[choice]) until = Date.now() + mins[choice] * 60000;
  else if (choice === 'tomorrow') {
    const d = new Date(); d.setHours(7,0,0,0);
    if (d <= Date.now()) d.setDate(d.getDate() + 1);
    until = d.getTime();
  }
  await set(ref(db, `${basePath}/hiddenContacts/${activeFamilyMember.id}`), until);
};

window.showMeToNana = () => (role === 'family' && activeFamilyMember)
  ? remove(ref(db, `${basePath}/hiddenContacts/${activeFamilyMember.id}`))
  : null;

window.setMyCallScheduleMode = async (enabled) => {
  if (role !== 'family' || !activeFamilyMember) return;
  const myTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  const cur = state.callSchedulesSnap[activeFamilyMember.id] || {};
  const startHour = Number($('sched-start-hour')?.value ?? cur.startHour ?? 8);
  const endHour = Number($('sched-end-hour')?.value ?? cur.endHour ?? 21);
  await set(ref(db, `${basePath}/callSchedules/${activeFamilyMember.id}`), {
    enabled: !!enabled, startHour, endHour, timezone: myTz, updatedAt: Date.now()
  });
};

window.saveMyCallScheduleHours = async () => {
  if (role !== 'family' || !activeFamilyMember) return;
  const myTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  const startHour = Number($('sched-start-hour')?.value ?? 8);
  const endHour = Number($('sched-end-hour')?.value ?? 21);
  await set(ref(db, `${basePath}/callSchedules/${activeFamilyMember.id}`), {
    enabled: true, startHour, endHour, timezone: myTz, updatedAt: Date.now()
  });
};

export function refreshCallScheduleUI() {
  if (role !== 'family' || !activeFamilyMember) return;
  const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  const sched = state.callSchedulesSnap[activeFamilyMember.id] || { enabled: false, startHour: 8, endHour: 21, timezone: detectedTz };
  const tz = sched.timezone || detectedTz;
  if ($('call-hours-tz-badge')) $('call-hours-tz-badge').innerText = `🌍 ${tz.replace(/_/g, ' ')}`;
  if ($('sched-start-hour')) $('sched-start-hour').value = String(sched.startHour ?? 8);
  if ($('sched-end-hour')) $('sched-end-hour').value = String(sched.endHour ?? 21);
  $('btn-sched-anytime')?.classList.toggle('selected', !sched.enabled);
  $('btn-sched-custom')?.classList.toggle('selected', !!sched.enabled);
  if ($('call-hours-pickers')) $('call-hours-pickers').style.display = sched.enabled ? 'flex' : 'none';

  const stLbl = $('call-hours-status-lbl');
  if (stLbl) {
    if (!sched.enabled) {
      stLbl.innerText = "🌐 Nana can call you anytime (unless hidden above)";
      stLbl.style.color = "#4ade80";
    } else {
      const openNow = isMemberWithinAllowedCallHours(activeFamilyMember.id);
      const sStr = `${String(sched.startHour ?? 8).padStart(2, '0')}:00`;
      const eStr = `${String(sched.endHour ?? 21).padStart(2, '0')}:00`;
      stLbl.innerText = openNow
        ? `✅ Within your calling hours (${sStr}–${eStr} your time)`
        : `🌙 Outside your hours (${sStr}–${eStr}) — Hidden on Nana's tablet now`;
      stLbl.style.color = openNow ? "#4ade80" : "#fbbf24";
    }
  }
}

export function refreshHideUI() {
  if (role !== 'family' || !activeFamilyMember) return;
  const until = Number(state.hiddenSnap[activeFamilyMember.id] || 0), hidden = until > Date.now();
  const d = new Date(until), tStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmt = until >= HIDE_FOREVER
    ? 'until you turn it back on'
    : 'until ' + (d.toDateString() === new Date().toDateString() ? tStr : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + tStr);
  document.querySelectorAll('.hide-status-lbl').forEach(e => {
    e.innerText = hidden ? `🙈 Hidden from Nana ${fmt}` : `👁️ Visible on Nana's tablet`;
    e.style.color = hidden ? '#fbbf24' : '#4ade80';
  });
  refreshCallScheduleUI();
}

onValue(refs.hiddenContacts, snap => {
  state.hiddenSnap = snap.val() || {};
  if (role === 'nana') hooks.renderContacts?.(state.connectedMemberIds);
  else refreshHideUI();
});

onValue(refs.callSchedules, snap => {
  state.callSchedulesSnap = snap.val() || {};
  if (role === 'nana') hooks.renderContacts?.(state.connectedMemberIds);
  else refreshCallScheduleUI();
});

setInterval(() => {
  if (role === 'nana') {
    hooks.renderContacts?.(state.connectedMemberIds);
  } else {
    refreshHideUI();
  }
}, 30000);

if (role === 'nana') updateClock();
else refreshCallScheduleUI();