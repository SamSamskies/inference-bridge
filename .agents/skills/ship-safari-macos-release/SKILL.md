---
name: ship-safari-macos-release
description: >-
  Prepare, archive, and ship Inference Bridge for macOS Safari through
  TestFlight or the Mac App Store (universal listing alongside iOS). Use for
  macOS Safari beta uploads, App Store submissions, and replacement builds. For
  local macOS builds or temporary installs, use docs/safari.md.
---

# Ship Inference Bridge for macOS Safari

Use the existing [Inference Bridge app in App Store Connect](https://appstoreconnect.apple.com/apps/6836825154/testflight) (universal app record sharing `io.github.samsamskies.inferencebridge` with iOS/iPadOS). Refer to the [Safari guide](../../../docs/safari.md) for local installation and macOS verification.

## Choose the build and destination

1. Record the clean source commit to ship. Use the intended release revision for App Review or the requested branch revision for a beta.
2. Read the Apple marketing version and latest uploaded macOS build number in App Store Connect. For a new archive, choose the intended `MARKETING_VERSION` and an unused, higher `CURRENT_PROJECT_VERSION` in that version train. Keep both values aligned across the app and extension targets.
3. Match the requested destination (TestFlight internal group, external beta review, or public macOS App Review on the existing universal app record).

## Prepare and archive

1. Run `npm ci`, `npm test`, and `npm run prepare:safari:macos` from the selected source revision. The prepare command builds `build/safari-macos/` and `dist/inference-bridge-safari-macos-<version>.zip`, refreshes the macOS setup screen and icon in `build/safari-macos-xcode/Inference Bridge/`, and preserves signing and project settings.
2. Open `build/safari-macos-xcode/Inference Bridge/Inference Bridge.xcodeproj` and verify both targets (**Inference Bridge** and **Inference Bridge Extension**):
   - **Signing & Capabilities:** Use the Apple Developer Program team that owns the app record and automatic signing. Set the production bundle IDs to `io.github.samsamskies.inferencebridge` for the app and `io.github.samsamskies.inferencebridge.Extension` for the embedded extension (a freshly generated wrapper starts with `.safaritest` IDs).
   - **Deployment target:** `safari-web-extension-packager` defaults `MACOSX_DEPLOYMENT_TARGET` to the current SDK version; set a supported minimum macOS deployment target (consistent across both targets) before archiving for distribution.
   - **Sandbox & Hardened Runtime:** Confirm both targets keep **App Sandbox** (`ENABLE_APP_SANDBOX = YES`) and **Hardened Runtime** (`ENABLE_HARDENED_RUNTIME = YES`) enabled, and the app/extension allow **Outgoing Connections (Client)** (`com.apple.security.network.client` / `ENABLE_OUTGOING_NETWORK_CONNECTIONS = YES`) for provider requests and local loopback inference servers.
   - **Export compliance:** Confirm `ITSAppUsesNonExemptEncryption=false` is set in the app's `Info.plist` when encryption usage matches the existing App Store Connect declaration.
3. Archive the **Inference Bridge** scheme for macOS:

   ```bash
   app_version='1.0'
   build_number='1'
   archive_dir='build/safari-macos-xcode/testflight'
   archive_path="$archive_dir/InferenceBridge-macOS-$app_version-$build_number.xcarchive"
   mkdir -p "$archive_dir"
   xcodebuild -project 'build/safari-macos-xcode/Inference Bridge/Inference Bridge.xcodeproj' \
     -scheme 'Inference Bridge' -destination 'generic/platform=macOS' \
     -archivePath "$archive_path" -allowProvisioningUpdates \
     MARKETING_VERSION="$app_version" CURRENT_PROJECT_VERSION="$build_number" archive
   ```

4. Inspect the archive before upload. Under `Products/Applications/Inference Bridge.app`:
   - Check `Contents/Info.plist` (`CFBundleIdentifier`, `CFBundleShortVersionString`, `CFBundleVersion`, `ITSAppUsesNonExemptEncryption`) and the companion setup assets (`Contents/Resources/Base.lproj/Main.html`, `Script.js`, `Style.css`, `Icon.png`).
   - Check `Contents/PlugIns/Inference Bridge Extension.appex/Contents/Info.plist` and `Contents/PlugIns/Inference Bridge Extension.appex/Contents/Resources/manifest.json` (confirm `http://localhost/*` in `host_permissions`, `declarativeNetRequestWithHostAccess` in `permissions`, loopback + HTTPS `optional_host_permissions`, and matching browser extension version).
   - Verify the extension bundle ID resolves cleanly from `ViewController.swift` (it inspects `Bundle.main.builtInPlugInsURL`).

## Upload and verify TestFlight

1. Upload the verified archive through Xcode Organizer (or `xcodebuild -exportArchive` with `method=app-store-connect`, `destination=upload`, `signingStyle=automatic`, the owning `teamID`, and `manageAppVersionAndBuildNumber=false`).
2. Wait for Apple to process the macOS build in App Store Connect under the `Inference Bridge` universal app record.
3. Add the processed build to your macOS TestFlight testing group and install it via TestFlight on macOS.
4. Run the macOS verification checks in [docs/safari.md](../../../docs/safari.md):
   - Companion app launches, shows extension state, and opens Safari Settings → Extensions.
   - Toolbar button opens Options; **Open Chat** opens chat in a Safari tab.
   - Website approval opens a desktop popup window (`chrome.windows.create`), resolves Allow/Deny, and closes cleanly (and verify tab fallback if popup creation is blocked).
   - Local Ollama (`http://localhost:11434`) works with `declarativeNetRequestWithHostAccess` Origin stripping (repeat with `OLLAMA_ORIGINS` unset to confirm whether DNR strips `Origin` on Safari background fetches; document any WebKit requirement if `OLLAMA_ORIGINS` is needed).
   - Loopback OpenAI-compatible servers (`http://127.0.0.1:<port>`, `http://localhost:<port>`) prompt for portless host access and stream responses.

## Submit for public review

1. Prepare the macOS platform version in the existing App Store Connect app record (`6836825154`). Keep App Privacy disclosures aligned with [PRIVACY.md](../../../PRIVACY.md).
2. Capture macOS screenshots (companion setup screen, Safari toolbar/approval popup, streaming reply, and Bridge Options) matching App Store Connect macOS screenshot specifications.
3. Add App Review notes explaining how to enable the extension in **Safari → Settings → Extensions**, grant site access, configure a provider (hosted API key or local Ollama), and trigger a website approval popup.
4. Select the verified build and submit for App Review when authorized.
