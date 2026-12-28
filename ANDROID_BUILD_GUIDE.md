# JBC Miner — Android Release APK Build Guide

This project is fully configured with **Capacitor 7** for Android:
- **App Name:** `JBC Miner`
- **Package ID:** `com.jbcminer.app`
- **Icons & Splash Screens:** Generated for all Android densities using JBC Miner forest green (`#0E3B2E`) and gold (`#C89B2E`) branding.
- **Backend & Database:** Remain securely hosted online over HTTPS. No database credentials or server secrets are bundled inside the APK.
- **PDF Reports, Receipts & Signatures:** Configured with Android `FileProvider` and native save/share support (`@capacitor/filesystem` + `@capacitor/share`).
- **Permissions & Security:** `INTERNET`, `ACCESS_NETWORK_STATE`, `usesCleartextTraffic="false"`, persistent WebView cookies, and `adjustResize` keyboard handling.

## Why the APK isn't pre-compiled inside this cloud preview
This build sandbox does not include Java (JDK) or the Android SDK, so the final `.apk` binary must be compiled on a computer with Android Studio or the Android command-line SDK. All project files, assets, icons, splash screens, and web bundle sync are already prepared.

## Option A — Build the Signed Release APK in Android Studio (Recommended)
1. Download/export this project folder to your computer.
2. Open a terminal in the project root and run:
   ```bash
   npm install
   npm run cap:sync
   npm run cap:open
   ```
3. In **Android Studio**, wait for Gradle Sync to finish.
4. Click **Build → Generate Signed App Bundle / APK…**
5. Choose **APK** → **Next**.
6. Click **Create new…** to generate your release keystore (save it somewhere safe — you need the same file for future updates).
7. Select build variant **release** → **Create**.
8. Android Studio saves the installable APK at:
   `android/app/release/app-release.apk`

## Option B — Build the Signed Release APK via Command Line
Requirements: **Node.js 20/22**, **JDK 17 or 21**, and **Android SDK** (`ANDROID_HOME` set).

1. Generate your signing keystore once:
   ```bash
   keytool -genkey -v -keystore android/jbc-miner-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias jbcminer
   ```
2. Copy `android/keystore.properties.example` to `android/keystore.properties` and enter your keystore filename, alias, and passwords (this file stays local and is never committed).
3. Sync the web build and compile the release APK:
   ```bash
   npm install
   npm run cap:sync
   cd android
   ./gradlew assembleRelease
   ```
   *(On Windows PowerShell use `.\gradlew.bat assembleRelease`.)*
4. Find the installable release APK at:
   `android/app/build/outputs/apk/release/app-release.apk`

## Connecting to Your Production Server URL
By default, the Android app connects over HTTPS to:
`https://ais-pre-doiuyjd76isgbxycpzbdxd-601863345609.europe-west2.run.app`

To point the APK to a different HTTPS server URL before building:
```bash
VITE_API_BASE_URL=https://your-production-domain.com npm run cap:sync
```
Ensure that domain serves the existing Express backend (`server.ts`) and database securely over HTTPS, and add any extra web origins to `ALLOWED_CORS_ORIGINS` if needed.

## Installing on an Android Phone
1. Copy `app-release.apk` to the Android phone (USB, Drive, or direct file transfer).
2. Tap the APK file on the phone.
3. If prompted, allow **Install unknown apps** for your file manager/browser.
4. Tap **Install**, then open **JBC Miner**.
