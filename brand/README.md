# MyraCall brand kit

Traced from the original Nana drawing, using the version with the "how they stay in touch" icons
(💬 messages, 📞 calls, ❤️ photos & love). Not wired into the app yet. See "Using it" below.
`brand-kit-preview.png` shows everything at real sizes.

Colours: teal `#0f5866` · gold `#e8a93a` · cream `#fbf6ec`. Wordmark: Inter ExtraBold, converted to shapes.

| Folder | Files | Use |
|---|---|---|
| `logo/` | `myracall-logo.svg` (stacked), `myracall-logo-horizontal.svg`, `myracall-logo-horizontal-on-dark.svg`, `myracall-mark.svg` (picture only), plus PNGs | Website, boot screen, printouts, documents |
| `pwa/` | `icon-192/512.png` (any), `icon-maskable-192/512.png` (Android shapes; art inside the safe zone), `apple-touch-icon.png` (180, iPhone/iPad), `manifest-icons.json` | Home-screen / installed app icon |
| `notification/` | `android/drawable-*/ic_stat_myracall.png` (white-only status-bar icon, mdpi–xxxhdpi), `badge-96.png` (web-push badge), `notification-icon-192.png` (colour icon inside the notification), `notification-small-icon.svg` | Android APK notifications and web push |
| `favicon/` | `favicon.ico` (16/32/48), `favicon.svg`, `favicon-16/32/48.png` | Browser tab |

## Using it (later)
- **Favicon:** in `index.html` replace `<link rel="icon" href="data:,">` with
  `<link rel="icon" href="brand/favicon/favicon.svg" type="image/svg+xml">` and `<link rel="alternate icon" href="brand/favicon/favicon.ico">`.
- **iPhone/iPad:** `<link rel="apple-touch-icon" href="brand/pwa/apple-touch-icon.png">`.
- **PWA:** add the `icons` block from `pwa/manifest-icons.json` to a `manifest.webmanifest` and link it from `index.html`.
- **APK:** copy the `notification/android/drawable-*` folders into `app/src/main/res/` and use `R.drawable.ic_stat_myracall` as the notification small icon. Use the maskable icon art as the adaptive launcher icon's foreground on a cream background.
