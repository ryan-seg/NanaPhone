# MyraCall brand kit

Traced from the original Nana drawing, using the version with the "how they stay in touch" icons
(💬 messages, 📞 calls, ❤️ photos & love). In use from v2.9.33: favicon, iPhone icon, install-app icons (`manifest.webmanifest`), and the logo on the family portal, lock screen and offline page.
`brand-kit-preview.png` shows everything at real sizes.

Colours: teal `#0f5866` · gold `#e8a93a` · cream `#fbf6ec`. Wordmark: Inter ExtraBold, converted to shapes.

| Folder | Files | Use |
|---|---|---|
| `logo/` | `myracall-logo.svg` (stacked), `myracall-logo-horizontal.svg`, `myracall-logo-horizontal-on-dark.svg`, `myracall-mark.svg` (picture only), plus PNGs | Website, boot screen, printouts, documents |
| `pwa/` | `icon-192/512.png` (any), `icon-maskable-192/512.png` (Android shapes; art inside the safe zone), `apple-touch-icon.png` (180, iPhone/iPad), `manifest-icons.json` | Home-screen / installed app icon |
| `notification/` | `android/drawable-*/ic_stat_myracall.png` (white-only status-bar icon, mdpi–xxxhdpi), `badge-96.png` (web-push badge), `notification-icon-192.png` (colour icon inside the notification), `notification-small-icon.svg` | Android APK notifications and web push |
| `favicon/` | `favicon.ico` (16/32/48), `favicon.svg`, `favicon-16/32/48.png` | Browser tab |

## Where it's used / still to do
- ✅ **Favicon, iPhone icon, PWA manifest:** linked in `index.html` (manifest at the site root).
- ✅ **Logos:** family portal header, lock screen, offline page, iPhone install steps.
- ⏳ **APK (needs a rebuild):** copy the `notification/android/drawable-*` folders into `app/src/main/res/` and use `R.drawable.ic_stat_myracall` as the notification small icon. Use the maskable icon art as the adaptive launcher icon's foreground on a cream background.
