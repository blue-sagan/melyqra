# Melyqra Pay apps (Android, iOS, Windows)

The apps are thin native shells around the live dashboard at
`https://melyqra.melyqratech.site/app`. Every website deploy updates the apps
at the same time; there is no separate app code to keep in sync.

| Platform | Tech | Source | Output |
|---|---|---|---|
| Android 7+ | Capacitor 8 | `apps/mobile/android` | `MelyqraPay-android.apk` (sideload), `MelyqraPay-android.aab` (Google Play) |
| iPhone / iPad | Capacitor 8 | `apps/mobile/ios` | Simulator build in CI; device/App Store builds need an Apple Developer account |
| Windows 10/11 | Tauri 2 | `apps/desktop` | `MelyqraPay-Setup.exe` (NSIS, per-user), `MelyqraPay.msi` |

## Security model

- No secrets ship in the apps. The only Supabase values the web app uses are
  the public URL and publishable key (`src/lib/public-config.ts`).
- Payment data is never stored on the device. The sign-in session lives in the
  WebView, like in a browser. Android backups and device transfer are switched
  off (`allowBackup="false"`, `data_extraction_rules.xml`).
- The mobile WebView only navigates to `melyqra.melyqratech.site`, the
  Supabase project (sign-in) and `github.com` (GitHub sign-in). Every other
  link opens in the system browser.
- The Windows app exposes no Tauri commands to web content (no capabilities
  are granted). Its bundled launcher page has a strict CSP and only checks the
  connection before opening the dashboard.
- WebView debugging is off in release builds.

## Building

Everything builds in GitHub Actions: `.github/workflows/apps.yml`.

- Every pull request or push to `main` that touches `apps/**` builds all three
  platforms as a check, and the files are attached to the run as artifacts.
- **To publish:** Actions → **Apps** → **Run workflow**, enter a version
  (e.g. `1.0.1`) and tick **publish**. This creates the release `app-v1.0.1`
  with stable file names. The website's "Get the app" buttons link to
  `releases/latest/download/…`, so they serve the new version immediately.

Local builds (optional):

```bash
cd apps/mobile && npm ci && npx cap sync && npx cap open android   # Android Studio
cd apps/mobile && npm ci && npx cap sync ios && npx cap open ios   # Xcode (macOS)
cd apps/desktop && npm ci && npx tauri build                        # needs Rust + VS Build Tools (Windows)
```

Icons and splash screens come from `apps/mobile/assets/` (`npm run assets` in
`apps/mobile`, `npm run icons` in `apps/desktop` to regenerate them).

## Signing (add these once)

### Android: permanent signing key

Until these secrets exist, CI signs each APK with a **temporary** key. Those
APKs install fine, but an update signed with a different key must be
uninstalled first. Create one key, keep a backup somewhere safe (a password
manager), and add it as repository secrets: GitHub → Settings → Secrets and
variables → Actions.

```bash
keytool -genkeypair -keystore melyqra-upload.p12 -storetype PKCS12 \
  -alias melyqra-upload -keyalg RSA -keysize 4096 -validity 10950 \
  -dname "CN=Melyqra Pay, O=Melyqra Tech, C=KE"
base64 -w0 melyqra-upload.p12   # macOS: base64 -i melyqra-upload.p12
```

| Secret | Value |
|---|---|
| `MELYQRA_ANDROID_KEYSTORE_BASE64` | the base64 output |
| `MELYQRA_ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `MELYQRA_ANDROID_KEY_ALIAS` | `melyqra-upload` |
| `MELYQRA_ANDROID_KEY_PASSWORD` | the key password (same as the keystore password for PKCS12) |

For Google Play, enrol in **Play App Signing** and upload the `.aab`. The key
above then becomes the *upload* key, and Google can reset it if it is ever lost.

### Windows: code-signing certificate

Without one, the installer works but SmartScreen shows "Windows protected your
PC" (More info → Run anyway). With an OV/EV code-signing certificate exported
as `.pfx`:

| Secret | Value |
|---|---|
| `WINDOWS_CERTIFICATE` | `base64` of the `.pfx` file |
| `WINDOWS_CERTIFICATE_PASSWORD` | the `.pfx` password |

The workflow imports it and Tauri signs the `.exe` and `.msi` (SHA-256,
DigiCert timestamp). Cloud HSM certificates (e.g. Azure Trusted Signing) need a
`signCommand` in `apps/desktop/src-tauri/tauri.conf.json` instead.

### iOS: Apple Developer account

1. Join the Apple Developer Program ($99/year).
2. In Xcode, open `apps/mobile/ios/App/App.xcodeproj`, choose your team under
   Signing & Capabilities (bundle id `site.melyqratech.pay`) and Archive, then
   upload to App Store Connect / TestFlight.
3. Apple reviews apps that mainly show a website closely (guideline 4.2), so
   the listing should present it as the Melyqra Pay merchant app with real
   screenshots. Until then, iPhone users can use Safari → Share → Add to Home
   Screen, which the website explains in its "Get the app" section.

## Configuration reference

- `apps/mobile/capacitor.config.json`: app id `site.melyqratech.pay`, the start URL,
  allowed navigation, the offline page (`www/offline.html`), splash and status bar
  (navy, light icons), and the `MelyqraPayApp/1.0` user-agent suffix. The website
  uses that suffix to hide its download section inside the app.
- `apps/desktop/src-tauri/tauri.conf.json`: window size, installer metadata,
  the WebView2 bootstrapper and the CSP for the launcher page.
- Version numbers come from the workflow input (`versionName` / `MARKETING_VERSION` /
  Tauri `version`). The Android `versionCode` is the Actions run number, so it always increases.
