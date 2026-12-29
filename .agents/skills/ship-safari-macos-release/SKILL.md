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
2. Read the Apple marketing version and latest uploaded macOS build number in App Store Connect (and check `build/safari-macos-xcode/testflight/` for existing local `.xcarchive` builds). Unlike iOS, macOS requires `CFBundleVersion` (`CURRENT_PROJECT_VERSION`) to increase **globally across all marketing versions** — never reset it to `1` when bumping `MARKETING_VERSION` (for example, `1.2.1` had to use build `4` after earlier builds `2`/`3`). Choose the intended `MARKETING_VERSION` and a `CURRENT_PROJECT_VERSION` strictly higher than both the latest uploaded macOS build in App Store Connect and any local macOS archive build. Keep both values aligned across the app and extension targets.
3. Match the requested destination (TestFlight internal group, external beta review, or public macOS App Review on the existing universal app record).

## Prepare and archive

1. Run `npm ci`, `npm test`, and `npm run prepare:safari:macos` from the selected source revision. The prepare command builds the shared Safari extension (`build/safari/` and `dist/inference-bridge-safari-<version>.zip`), refreshes the macOS setup screen and icon in `build/safari-macos-xcode/Inference Bridge/`, and preserves signing and project settings.
2. Open `build/safari-macos-xcode/Inference Bridge/Inference Bridge.xcodeproj` and verify both targets (**Inference Bridge** and **Inference Bridge Extension**):
   - **Signing & Capabilities:** Use the Apple Developer Program team that owns the app record and automatic signing. Set the production bundle IDs to `io.github.samsamskies.inferencebridge` for the app and `io.github.samsamskies.inferencebridge.Extension` for the embedded extension (a freshly generated wrapper starts with `.safaritest` IDs).
   - **Deployment target:** Confirm `MACOSX_DEPLOYMENT_TARGET` is `15.0` (consistent across both targets, matching macOS 15 / Safari 18's `MAIN`-world floor) before archiving for distribution (`prepare:safari:macos` sets this on fresh wrappers).
   - **Sandbox & Hardened Runtime:** Confirm both targets keep **App Sandbox** (`ENABLE_APP_SANDBOX = YES`) and **Hardened Runtime** (`ENABLE_HARDENED_RUNTIME = YES`) enabled, and the app/extension allow **Outgoing Connections (Client)** (`com.apple.security.network.client` / `ENABLE_OUTGOING_NETWORK_CONNECTIONS = YES`) for hosted provider and HTTPS OpenAI-compatible requests.
   - **Export compliance:** Confirm `ITSAppUsesNonExemptEncryption=false` is set in the app's `Info.plist` when encryption usage matches the existing App Store Connect declaration.
3. Archive the **Inference Bridge** scheme for macOS using `npm run archive:safari:macos`, which inspects existing archives in `build/safari-macos-xcode/testflight/` and `project.xcproj` to pick the next globally monotonic `CURRENT_PROJECT_VERSION` (or fails fast if an explicit `--build` is not strictly higher than the floor), archives with `MACOSX_DEPLOYMENT_TARGET=15.0`, and persists the new version/build into `project.xcproj`:

   ```bash
   # Pass --min-build <latest_asc_build> if App Store Connect has a higher build than local archives:
   npm run archive:safari:macos -- --version 1.2.2 --skip-prepare
   # Preview without building:
   npm run archive:safari:macos -- --version 1.2.2 --dry-run
   ```

   (`--build <N>` overrides the auto-incremented number while still enforcing `N > max(local, min-build)`.)

4. Inspect the archive before upload. Under `Products/Applications/Inference Bridge.app`:
   - Check `Contents/Info.plist` (`CFBundleIdentifier`, `CFBundleShortVersionString`, `CFBundleVersion`, `LSMinimumSystemVersion = 15.0`, `ITSAppUsesNonExemptEncryption`) and the companion setup assets (`Contents/Resources/Base.lproj/Main.html`, `Script.js`, `Style.css`, `Icon.png`).
   - Check `Contents/PlugIns/Inference Bridge Extension.appex/Contents/Info.plist` (confirm `CFBundleIdentifier`, version fields, and `LSMinimumSystemVersion = 15.0`) and `Contents/PlugIns/Inference Bridge Extension.appex/Contents/Resources/manifest.json` (confirm `permissions: ["storage"]`, HTTPS `host_permissions` and `["https://*/*"]` `optional_host_permissions`, and matching browser extension version).
   - Verify the extension bundle ID resolves cleanly from `ViewController.swift` (it inspects `Bundle.main.builtInPlugInsURL`).

## Upload and verify TestFlight

1. Upload the verified archive through Xcode Organizer (or `xcodebuild -exportArchive` with `method=app-store-connect`, `destination=upload`, `signingStyle=automatic`, the owning `teamID`, and `manageAppVersionAndBuildNumber=false`). Save the CLI log to `build/safari-macos-xcode/testflight/upload-<version>-<build>.log` so local state records which builds were uploaded.
2. Wait for Apple to process the macOS build in App Store Connect under the `Inference Bridge` universal app record.
3. Add the processed build to your macOS TestFlight testing group and install it via TestFlight on macOS.
4. Run the macOS verification checks in [docs/safari.md](../../../docs/safari.md):
   - Companion app launches, shows extension state, and opens Safari Settings → Extensions.
   - Toolbar button opens Options; **Grant host access** prompts and restores access cleanly when a built-in provider host is ungranted; **Open Chat** opens chat in a Safari tab.
   - Website approval opens a desktop popup window (`chrome.windows.create`), resolves Allow/Deny, and closes cleanly (and verify tab fallback if popup creation is blocked).
   - Hosted providers (including Ollama Cloud) and HTTPS OpenAI-compatible servers stream responses and handle host-access revocation cleanly.

## Submit for public review

1. Prepare the macOS platform version in the existing App Store Connect app record (`6836825154`). Keep App Privacy disclosures aligned with [PRIVACY.md](../../../PRIVACY.md).
2. Capture macOS screenshots (companion setup screen, Safari toolbar/approval popup, streaming reply, and Bridge Options) matching App Store Connect macOS screenshot specifications.
3. Add App Review notes explaining how to enable the extension in **Safari → Settings → Extensions**, grant site access, configure a hosted provider (and click **Grant host access** if prompted), and trigger a website approval popup.
4. Select the verified build and submit for App Review when authorized. Once approved and live, sync `inferencebridge.app` using [ship-website](../ship-website/SKILL.md) if website docs or version metadata changed.
