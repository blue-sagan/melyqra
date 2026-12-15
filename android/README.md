# SmartPremises Android app

Native Kotlin and Jetpack Compose Android client for the SmartPremises CCTV operations API.

Open this android directory in Android Studio. Install Android SDK Platform 36, Build Tools 36.x, Platform Tools, and an Android 36 emulator image from Tools > SDK Manager. Android Studio will download the Gradle distribution and sync dependencies.

Build with .\gradlew.bat test and .\gradlew.bat assembleDebug after Gradle sync.

The Android emulator uses http://10.0.2.2:8080 to reach an API running on the host PC. For remote servers, enter the HTTPS API base URL on the sign-in screen.

The tenant administrator API key is encrypted with Android Keystore AES-GCM. The current backend only authorizes the admin role; dedicated operator identities and granular role-based permissions are a production prerequisite.

The app requests Android notification permission after sign-in and displays local notifications for newly detected incidents while connected and polling. Delivery when the app is force-stopped or offline requires Firebase Cloud Messaging registration, a server-side sender, and production Firebase configuration; that integration is not enabled yet.
