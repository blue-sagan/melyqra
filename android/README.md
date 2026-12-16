# SmartPremises Android app

Native Kotlin and Jetpack Compose Android client for the SmartPremises CCTV operations API.

Open this android directory in Android Studio. Install Android SDK Platform 36, Build Tools 36.x, Platform Tools, and an Android 36 emulator image from Tools > SDK Manager. Android Studio will download the Gradle distribution and sync dependencies.

Build with .\gradlew.bat test and .\gradlew.bat assembleDebug after Gradle sync.

The Android emulator uses http://10.0.2.2:8080 to reach an API running on the host PC. For remote servers, enter the HTTPS API base URL on the sign-in screen.

The tenant administrator API key is encrypted with Android Keystore AES-GCM. The current backend only authorizes the admin role; dedicated operator identities and granular role-based permissions are a production prerequisite.

The app requests Android notification permission after sign-in and displays local notifications for newly detected incidents while connected and polling. It also schedules a network-constrained WorkManager fallback with a 15-minute minimum interval; this is best-effort and is not immediate push delivery. The foreground poller and background worker share a persisted incident-ID baseline to prevent duplicate alerts. WorkManager does not run while the app is force-stopped and cannot guarantee delivery while Android restricts background work. Native Android background delivery is integrated with Firebase Cloud Messaging (FCM). Add the Firebase project configuration file at android/app/google-services.json locally (never commit it), enable the Android app using application ID com.melyqra.smartpremises, and configure FCM_PROJECT_ID and FCM_SENDER_ENABLED=true for the API, and FCM_PROJECT_ID, FCM_SENDER_ENABLED=true, plus FCM_SERVICE_ACCOUNT_JSON for the escalator only. In the app's Native Android push settings, choose a site and an enabled escalation contact with push opt-in from the API-backed dropdowns. The API stores FCM tokens encrypted and tenant-scoped; the escalator uses the service account to obtain short-lived Google OAuth tokens and send FCM HTTP v1 notifications. Without the Firebase app file and server-side credentials, FCM remains disabled and WorkManager is the best-effort fallback.


### GitHub Actions Firebase configuration (optional)

For CI-generated APKs to include Firebase Messaging configuration, add a repository Actions secret named `FIREBASE_GOOGLE_SERVICES_JSON_BASE64`. Its value must be the base64 encoding of the Firebase project's `google-services.json` for application ID `com.melyqra.smartpremises`. The workflow decodes it only during the Android build and does not print or commit the file. Without this secret, the app still builds, but Firebase Messaging remains unavailable until a Firebase configuration is supplied locally or in CI.
