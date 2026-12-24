import { $, NanaCore } from "./nana-core.js?v=2.9.33";

// --- Installable home-screen app (PWA) for family phones: Android + iPhone/iPad ---
// Nana's tablet runs inside the APK (AndroidBridge) and is never offered an install or a service worker.
const { role, SERVICE_TOKEN, TEST_MODE, IS_STANDALONE_APP, APP_VERSION } = NanaCore;

const isNanaTabletApp = !!window.AndroidBridge || role === 'nana';
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// 1. Service worker (offline page only, never caches app code). Not used on Nana's tablet.
if ('serviceWorker' in navigator && !isNanaTabletApp && window.isSecureContext) {
  const registerSW = () => navigator.serviceWorker.register(`sw.js?v=${APP_VERSION}`, { scope: './' }).catch(() => {});
  if (document.readyState === 'complete') registerSW();
  else window.addEventListener('load', registerSW, { once: true });
}

// 2. Install button (family portal only, hidden once installed)
let deferredPrompt = window.__myraInstallPrompt || null;
const installBtn = $('family-install-app-btn');

function refreshInstallButton() {
  if (!installBtn) return;
  const canOffer = role === 'family' && !isNanaTabletApp && !IS_STANDALONE_APP && (deferredPrompt || isIOS);
  installBtn.style.display = canOffer ? '' : 'none';
}

window.addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  deferredPrompt = ev;
  refreshInstallButton();
});
window.addEventListener('myra-install-available', () => {
  deferredPrompt = window.__myraInstallPrompt || deferredPrompt;
  refreshInstallButton();
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  if (installBtn) installBtn.style.display = 'none';
});

// On iPhone the installed app keeps the address it was added from, and has its own storage,
// so put this person's link (role, id and key) back into the address before they tap Share.
function preparePersonalAddressForIOS() {
  try {
    const u = new URL(window.location.href);
    u.searchParams.set('role', 'family');
    if (NanaCore.callerId) u.searchParams.set('id', NanaCore.callerId);
    if (SERVICE_TOKEN) u.searchParams.set('key', SERVICE_TOKEN);
    if (TEST_MODE) u.searchParams.set('test', '1');
    ['answer', 'r', 'u', 'source'].forEach(k => u.searchParams.delete(k));
    window.history.replaceState({}, document.title, u.pathname + u.search);
  } catch (_) {}
}

function ensureIOSInstallModal() {
  let m = $('ios-install-modal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'ios-install-modal';
  m.style.cssText = 'display:none;position:fixed;inset:0;z-index:10050;background:rgba(2,6,23,0.92);align-items:center;justify-content:center;padding:18px;';
  m.innerHTML = `
    <div style="background:#0f172a;border:3px solid #38bdf8;border-radius:22px;max-width:440px;width:100%;padding:22px;text-align:center;color:#f8fafc;">
      <img src="brand/logo/myracall-mark.svg" alt="" style="width:120px;height:auto;margin-bottom:6px;">
      <h2 style="margin:0 0 10px;font-size:1.45rem;">📲 Add MyraCall to your Home Screen</h2>
      <div style="text-align:left;font-size:1.05rem;line-height:1.5;display:flex;flex-direction:column;gap:10px;">
        <div><b>1.</b> Tap the <b>Share</b> button <span style="display:inline-block;border:2px solid #93c5fd;border-radius:6px;padding:0 6px;">⬆︎</span> at the bottom (or top) of Safari.</div>
        <div><b>2.</b> Scroll down and tap <b>Add to Home Screen</b> ➕.</div>
        <div><b>3.</b> Tap <b>Add</b>. MyraCall will appear on your Home Screen with Nana's picture.</div>
      </div>
      <p style="font-size:0.88rem;color:#94a3b8;margin:12px 0 0;">This must be done in <b>Safari</b>. The app opens straight into your own portal.</p>
      <button type="button" id="ios-install-close-btn" class="confirm-btn" style="margin-top:14px;background:#22c55e;color:#000;font-size:1.15rem;padding:10px 26px;">👍 Got it</button>
    </div>`;
  document.body.appendChild(m);
  $('ios-install-close-btn').onclick = () => { m.style.display = 'none'; };
  m.addEventListener('click', (ev) => { if (ev.target === m) m.style.display = 'none'; });
  return m;
}

window.installMyraCallApp = async () => {
  if (deferredPrompt) {
    const p = deferredPrompt;
    deferredPrompt = null;
    try {
      await p.prompt();
      await p.userChoice;
    } catch (_) {}
    refreshInstallButton();
    return;
  }
  if (isIOS) {
    preparePersonalAddressForIOS();
    ensureIOSInstallModal().style.display = 'flex';
    return;
  }
  alert("To install: open your browser's menu (⋮) and choose \"Install app\" or \"Add to Home screen\".");
};

refreshInstallButton();
