# Safari (iOS/iPadOS & macOS)

Inference Bridge is available for iOS and iPadOS Safari on the [App Store](https://apps.apple.com/us/app/inference-bridge/id6836825154) and includes packaging and an Xcode companion wrapper for macOS Safari (targeting the same universal App Store listing). User-facing setup guides and browser compatibility notes are published at [inference-bridge.vercel.app](https://inference-bridge.vercel.app/). Both platforms share a single HTTPS-only extension package (`build/safari/`) with the same page injection, relay, and background worker as Chrome. On iOS/iPadOS, website requests that require approval open a Safari tab; on macOS, approvals open a desktop popup window (falling back to a tab if popup creation fails).

The manifest floor is Safari 18 on macOS and iOS/iPadOS 18, based on support for static content scripts in the page's `MAIN` world. Initial iOS verification covered Safari 27.2 on macOS 27.2.1, iOS 27.2 Simulator, and TestFlight/App Store iPhone builds; physical iPad hardware and packaged macOS App Store/TestFlight builds should be verified on device. [Content script compatibility data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/content_scripts.json)

## Build

```bash
npm ci
npm run package:safari
```

The unpacked Safari extension is staged in `build/safari/` and shared by both iOS/iPadOS and macOS wrappers. The deterministic ZIP is `dist/inference-bridge-safari-<version>.zip`. `npm run package:all` builds Chrome, Firefox, and Safari together.

## Install on an iPhone or iPad

Use full Xcode with an SDK and device support for the OS you are testing. After installing the npm dependencies, run this from the repository root. Set `DEVELOPER_DIR` to your Xcode developer directory to use a specific installation. [Apple’s packager reference](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)

```bash
npm run prepare:safari:ios
```

The command builds the Safari extension, creates the local Xcode project in `build/safari-xcode/` the first time, and refreshes the setup screen and app icon. Open the Xcode project at the path the command prints.

1. Select the project in Xcode’s navigator, then open **Signing & Capabilities** for each target. Set **Bundle Identifier** to `io.github.samsamskies.inferencebridge.safaritest` for **Inference Bridge** and `io.github.samsamskies.inferencebridge.safaritest.Extension` for **Inference Bridge Extension**. The packager can derive a different ID for the app, so check both fields.
2. If **Team** shows **Add Account…**, sign in to your Apple Account. Select the same development team for both targets and keep **Automatically manage signing** enabled. Confirm both deployment targets (`IPHONEOS_DEPLOYMENT_TARGET`) are set to `18.0` (which `prepare:safari:ios` applies on fresh wrappers to match Safari 18) and allow the device’s iOS/iPadOS version. [Apple’s device signing guide](https://developer.apple.com/documentation/xcode/building-and-running-an-app)
3. Select the iOS app scheme and the attached device. Enable Developer Mode if prompted, then run the app from Xcode. You can use an iOS simulator for an initial check.
4. On the device, open **Settings → Apps → Safari → Extensions → Inference Bridge** and enable it. Check the active Safari profile if you use profiles. [Apple’s run and install guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)

To opt in to access across sites on iOS, choose **Permissions → Other Websites → Allow** on the same Settings screen. Safari applies this as the default for sites with no specific setting. Each new site still needs approval in Bridge before making inference requests. For the per-site smoke test below, leave **Other Websites** set to **Ask**. [Apple’s Safari permissions guide](https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions)

For later builds, rerun `npm run prepare:safari:ios`. That rebuilds `build/safari/`, syncs any **copied** extension `Resources` folders inside the existing Xcode wrapper (when the packager used `--copy-resources` or left a local manifest tree), and refreshes the setup screen and its `ViewController.swift` from `safari/ios-app/`. If the project only **references** `build/safari/` (packager default without `--copy-resources`), Xcode already picks up the rebuilt package with no extra copy. The command **does not** re-run `safari-web-extension-packager` when `build/safari-xcode/` already exists, so signing and project settings are preserved. To regenerate the Xcode wrapper from scratch (new packager defaults, broken project, or a clean tree), delete `build/safari-xcode/` and run `npm run prepare:safari:ios` again.

With an Apple Developer Program membership, App Store Connect’s Safari Web Extension Packager can build the extension ZIP for TestFlight without local Xcode. Use `io.github.samsamskies.inferencebridge` as the bundle ID for the TestFlight and App Store app record. In **Users and Access → Xcode Cloud → Safari Web Extension Packager**, upload the ZIP to that app record with iOS enabled. The custom setup screen is part of the generated app, so a build that includes it uses the Xcode project. [App Store Connect packager guide](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect)

For the Xcode archive workflow used to ship the custom setup screen through TestFlight and submit to the App Store, see [ship-safari-ios-release](../.agents/skills/ship-safari-ios-release/SKILL.md).

## Build and install on macOS (Xcode app)

Use full Xcode with the macOS SDK. After installing npm dependencies, run:

```bash
npm run prepare:safari:macos
```

The command builds `build/safari/`, generates the macOS Xcode project in `build/safari-macos-xcode/` the first time (`safari-web-extension-packager --macos-only`), and refreshes the macOS setup screen (`safari/macos-app/`) and app icon without overwriting signing settings.

1. Open the Xcode project printed by the command (`build/safari-macos-xcode/Inference Bridge/Inference Bridge.xcodeproj`).
2. Under **Signing & Capabilities** for both **Inference Bridge** and **Inference Bridge Extension**, select your Apple Developer team and keep **Automatically manage signing** enabled.
   - For local testing, `prepare:safari:macos` aligns both targets to `io.github.samsamskies.inferencebridge.safaritest` and `io.github.samsamskies.inferencebridge.safaritest.Extension`.
   - For universal App Store / TestFlight distribution alongside iOS, use `io.github.samsamskies.inferencebridge` and `io.github.samsamskies.inferencebridge.Extension` (matching the existing App Store Connect app record). `ViewController.swift` discovers the embedded `.appex` bundle identifier dynamically, so no Swift code edit is needed when changing bundle IDs.
   - Confirm **Deployment Target** (`MACOSX_DEPLOYMENT_TARGET`) is `15.0` on both targets before archiving (`prepare:safari:macos` aligns fresh wrappers from the packager's current-SDK default to match Safari 18).
3. Build and run the **Inference Bridge** scheme for **My Mac**. If the extension does not appear in Safari yet, enable **Allow Unsigned Extensions** under **Safari → Settings → Developer** (for unsigned/development builds) or sign with your Apple Development certificate.
4. In the companion window, click **Quit and Open Safari Settings…** and enable **Inference Bridge** under **Safari → Settings → Extensions**.

For later builds, rerun `npm run prepare:safari:macos` to rebuild `build/safari/` and refresh embedded resources, setup files, and icons without losing signing configuration. Delete `build/safari-macos-xcode/` to regenerate the Xcode project from scratch.

For TestFlight and Mac App Store archiving and submission into the universal app record, see [ship-safari-macos-release](../.agents/skills/ship-safari-macos-release/SKILL.md).

## Install temporarily on macOS (developer folder)

1. Run `npm run package:safari`.
2. In **Safari → Settings → Advanced**, enable **Show features for web developers** if needed.
3. In **Safari → Settings → Developer**, choose **Add Temporary Extension…**, authenticate if prompted, and select `build/safari/`.
4. In **Extensions**, confirm Inference Bridge is enabled. Safari’s **Settings** button in that pane opens the extension’s Options page. Use **Reload** after rebuilding and **Uninstall** when finished. [Apple’s temporary installation guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension#Temporarily-install-a-web-extension-folder-in-macOS-Safari)

Use **Open Chat** in Bridge Options to open the extension’s chat in a Safari tab.

## Smoke-test page access and the worker

1. Open `https://example.com/` in Safari. In the page’s Web Inspector console, `typeof window.inference` should be `"undefined"` before site access is granted. For iPhone or iPad, enable **Web Inspector** in Safari’s Advanced settings and open the device’s page from the Mac Safari **Develop** menu. [Apple’s Web Inspector guide](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension)
2. On iPhone or iPad, tap the **Page Menu** beside the address bar and choose **Inference Bridge**. If needed, turn it on under **Manage Extensions** first. Grant access to example.com only and reload the page. Safari site access allows injection. Bridge approval for inference is a separate step. On macOS, grant site access from the extension’s toolbar button. [Apple’s Safari permissions guide](https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions)
3. In the page’s Web Inspector console, run the probe. It exercises both content scripts and the background port without using a provider or API key.

```js
(async () => {
  console.log(typeof window.inference?.request, typeof window.inference?.getFeatures);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    for await (const chunk of window.inference.request({
      method: "chat",
      messages: [],
      signal: controller.signal,
    })) {
      console.log("Unexpected chunk", chunk);
    }
  } catch (error) {
    console.log(error.code, error.message);
  } finally {
    clearTimeout(timeout);
  }
})();
```

Expect `function function` followed by `invalid_request messages must be a non-empty array.` Report the device, OS version, and console output if either check differs. To verify revocation, deny website access in Safari and reload. The page API should disappear.

## Smoke-test a website approval

1. Configure a hosted provider in Bridge Options. Open a chat example from the [IPA examples gallery](https://samsamskies.github.io/inference-provider-api/) and grant it site access in Safari.
2. Send a short message. The approval tab should show the requesting site, the provider and model selectors, and the request preview within a few seconds (not a lasting “expired” state). Choose **Allow** with **Remember for this site** unchecked to approve only this request. Safari should close the approval tab and return to the chat with the response.
3. Send another message and choose **Deny**. The approval tab should close and the chat should report `permission_denied`. Closing the approval tab without a decision, navigating that tab away from the approval page, or letting the two-minute Safari timeout fire also denies with `permission_denied` and closes the approval tab. If instead the **requesting** site tab navigates or closes while approval is open, the page should see `aborted` (for example “Tab navigated” / “Tab closed”), not `permission_denied` — that path cancels the request, it is not a user Deny.
4. Try **Remember for this site** with **Allow**, then send another message from the same site. Confirm the saved route is used. Revoke the grant in **Options → Site access** and confirm the next request opens an approval tab again.

## Compatibility checks

| Area | Status and release QA checks |
| --- | --- |
| MV3, static injection, and runtime ports | Verified on macOS Safari 27.2, iOS 27.2 Simulator, and iPhone builds: the API appears only after a site grant and reload, and requests round-trip to the worker. Recheck site revocation on releases and verify on physical iPad hardware when available. |
| Storage and Web Locks | Verified in the worker on macOS Safari 27.2 and iOS builds. Recheck cross-context locking, settings persistence, and quota behavior after storage changes. |
| Mobile & desktop approvals | iOS Safari uses an approval tab because iOS lacks window creation, update, and removal; macOS Safari opens a desktop popup window (`chrome.windows.create`) and falls back to an approval tab if popup creation fails. Verified on iOS 27.2 Simulator and iPhone builds (Allow/Deny, closing the approval tab, and `permission_denied`). On macOS releases, verify popup focus, sizing, close-on-Allow/Deny, closing the popup window (`permission_denied`), and the tab fallback. The approval page polls for the pending request for the full two-minute prompt window while `tabId` binds. If the UI stays on “expired” for the whole window, WebKit may be omitting `sender.tab` on extension-page messages (approval trust requires `tab.id`). That is a device/WebKit gate, not something to weaken in unit tests. Also verify remembered grants, revocation, operation-specific approvals, and physical iPad layouts when available. [Apple’s extension compatibility guide](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility) |
| Streaming and lifecycle | Check chunk delivery, cancellation, navigation, tab close, app switching, and worker suspension on device. Opening the worker inspector can affect its lifetime, so repeat with it closed. Error-code split: dismissing or navigating the **approval** tab/popup → `permission_denied`; navigating or closing the **requesting** tab during approval → `aborted`. A requesting-tab `status: "loading"` aborts the stream on purpose (content-script teardown); if an SPA soft navigation reports `loading` without destroying the relay, the stream can false-abort — confirm on device with in-page routing if that matters for a site under test. |
| Hosted providers | Check configured hosted providers (OpenAI, Anthropic, Google Gemini, OpenRouter, PayPerQ, Ollama Cloud) and an HTTPS custom endpoint, including Safari host grants (and the **Grant host access** button in Options when Safari has not yet granted a built-in provider's host), provider CORS behavior, and revocation. Revoking any optional host origin in Safari Settings aborts **all** in-flight Bridge streams (every tab), not only streams for that provider — intentional fail-closed behavior shared with Firefox. |
| Local and browser-specific features | Both iOS/iPadOS and macOS Safari share the HTTPS-only `build/safari/` manifest, omitting the Chrome side panel, offscreen permission, `declarativeNetRequestWithHostAccess`, and localhost/loopback HTTP hosts. Testing on macOS Safari 27.2 confirmed WebKit does not strip `Origin: safari-web-extension://...` via `declarativeNetRequest` `modifyHeaders` on extension `fetch()` requests, so local Ollama (`http://localhost:11434`) returns HTTP 403 unless users manually set `OLLAMA_ORIGINS`. To keep Safari setup zero-config, local Ollama and HTTP/loopback custom OpenAI-compatible servers remain omitted across Safari (`optional_host_permissions: ["https://*/*"]`, portless host-scoped match patterns). Use Ollama Cloud or an HTTPS OpenAI-compatible server instead. |
| Settings and distribution | The iOS/iPadOS app is published on the App Store (see [ship-safari-ios-release](../.agents/skills/ship-safari-ios-release/SKILL.md)), and macOS packaging (`prepare:safari:macos`) targets the same universal App Store Connect app record (see [ship-safari-macos-release](../.agents/skills/ship-safari-macos-release/SKILL.md)). For releases, verify first-time setup, toolbar access, Grant host access UX, touch/desktop layouts, keyboard, and dark mode on device, update the live App Store Connect Marketing URL (`https://inference-bridge.vercel.app/`) and Support URL as needed, and keep App Store privacy disclosures aligned with [PRIVACY.md](../PRIVACY.md). |
