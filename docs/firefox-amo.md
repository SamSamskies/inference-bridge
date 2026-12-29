# Firefox (Desktop & Android) and AMO release checklist

The Firefox artifact targets desktop Firefox 140+ and Firefox for Android 142+ (`gecko_android.strict_min_version: "142.0"`, the minimum Android release supporting Mozilla's `data_collection_permissions`), and is listed on AMO as [Inference Bridge](https://addons.mozilla.org/en-US/firefox/addon/inference-bridge/) (`inference-bridge@samsamskies.github.io`). The Chrome manifest and Chrome Web Store package stay separate.

## Build and inspect

Use Node 20 and the pinned dependency versions in `package-lock.json`:

```bash
npm ci
npm test
npm run package:all
npm run lint:firefox
unzip -l "dist/inference-bridge-firefox-$(node -p 'require("./manifest.json").version').zip"
```

On a `vX.Y.Z`-tagged commit, also build the AMO reviewer source archive:

```bash
npm run package:firefox-source
# → dist/inference-bridge-firefox-source-vX.Y.Z.zip
```

`build/firefox/` is the exact staged extension root. The Firefox ZIP has the manifest at its root, the Firefox event-page background, portless localhost host patterns, an explicit CSP without `upgrade-insecure-requests`, and no `offscreen` permission or document. The packaging test verifies the allowlist, versions, and repeat-build checksums. `npm run package` still produces the Chrome ZIP.

`npm run lint:firefox` invokes `web-ext lint --warnings-as-errors` on the staged root. Only the verified upstream DOMPurify `innerHTML` warning in `ui/vendor/purify.js` is ignored; any other notice, warning, or error fails the job.

`npm run dev:firefox` builds and launches a temporary desktop development install. To test on an Android device or emulator running Firefox 142+, run:

```bash
npm run package:firefox
npx web-ext run --source-dir build/firefox --target firefox-android
```

For a test build that survives Firefox restarts, use an AMO-signed unlisted XPI. Neither a temporary install nor mocked transport tests verify signed-install prompts or live provider behavior; run the acceptance checks below for each release.

The `v*` tag workflow uploads a Chrome ZIP, an unsigned Firefox ZIP, and a reviewer source ZIP made with `git archive HEAD`. The source ZIP contains the source, lockfile, packaging/lint scripts, this document, CI configuration, and `firefox-build-info.txt` with the runner's tool versions. Run the commands above from that archive with the recorded Node, npm, and Info-ZIP versions before comparing the Firefox ZIP byte-for-byte. AMO signing/submission is manual; the tag workflow has no AMO credentials.

## Firefox privacy declaration

The Firefox manifest declares these required Mozilla data types for the supported chat, typed decisions, and speech flows:

| Type | Reason |
| --- | --- |
| `authenticationInfo` | A selected cloud provider or custom endpoint receives its saved API key. |
| `personalCommunications` | Chat prompts, replies, and speech content can be personal messages. |
| `personallyIdentifyingInfo` | Separately approved transcription can send voice/video recordings to the selected provider. |
| `websiteContent` | A requesting page can provide text, images, or decisions state and questions for the selected provider. |
| `searchTerms` | Hosted web search can transmit search queries to the selected provider or ollama.com. |

Firefox supports the same transcription and speech synthesis as Chrome. Speech uses separate per-origin, per-operation approval and provider/model/voice defaults; recordings, transcripts, and generated audio stay in memory for the active request. Chrome's On-device Prompt API remains unavailable. The page-level approval dialog identifies the website and selected provider. **Always allow** grants permit future requests from that origin without a new popup; users can revoke them in **Options → Site access**. API keys and grants live in unencrypted local extension storage, isolated from page scripts. Cloud APIs and remote custom endpoints use HTTPS; only loopback custom endpoints and local Ollama can use HTTP. See [PRIVACY.md](../PRIVACY.md) for the full provider-by-provider disclosure.

Before submission, compare this declaration against the actual packaged build, Firefox's install prompt, the AMO listing, and Mozilla's [data taxonomy](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). Obtain AMO guidance if a classification remains unclear.

## AMO listing copy

- **Name:** Inference Bridge — BYOK AI & Web API *(or `Inference Bridge`; AMO allows up to 50 chars independently of `manifest.json`)*
- **Summary:** Bring your own AI API keys or local Ollama models to Firefox (desktop and Android). Grant websites per-site AI access through `window.inference`, or chat privately in the built-in UI — keys stay in your browser with no middleman server.
- **Description:**

```text
Inference Bridge connects your own AI providers to Firefox on desktop and Android — with no middleman backend. Use your own API keys for supported cloud providers (OpenAI, Anthropic, Google Gemini, OpenRouter, PayPerQ, Ollama Cloud), run local Ollama, or add any custom OpenAI-compatible server.

Use it to grant websites per-site AI access through window.inference (the Inference Provider API), or open the built-in AI chat (in the desktop sidebar or an Android tab) to talk to your configured models yourself.

Privacy & Control
• API keys stay inside the add-on; page scripts never see them
• Per-site Allow once, Always allow, and Deny prompts, revocable in Options
• Separate per-site approvals for speech and typed decisions
• Built-in chat does not read the current page and does not grant websites access
• No Inference Bridge server (remote providers may charge separately)

Built-in AI Chat
• Chat with your cloud or local models directly in the Firefox desktop sidebar or an Android tab
• Local conversation history, image attachments, and provider-hosted web search

Web AI API (window.inference)
• Streaming chat, function tools, hosted web search, and image input/output
• Speech-to-text transcription and MP3/WAV text-to-speech (configured in Options)
• Typed decisions over JSON state
• Local loopback servers work without extra CORS configuration
• On Android, local Ollama requires a local server on the device (e.g. Termux or port forwarding); otherwise use Ollama Cloud or an HTTPS server
• Note: Firefox does not include Chrome's On-device Prompt API

Website & setup guides:
https://inference-bridge.vercel.app/

Open-source (MIT) reference implementation of the Inference Provider API:
https://inferenceproviderapi.com
```
- **License:** MIT
- **Homepage:** `https://inference-bridge.vercel.app/`
- **Privacy policy:** `https://github.com/SamSamskies/inference-bridge/blob/main/PRIVACY.md` (or `https://inference-bridge.vercel.app/privacy/`)
- **Support site:** `https://github.com/SamSamskies/inference-bridge/issues`
- **Categories, support contact, screenshots, experimental status, and pricing disclosure:** review in AMO Developer Hub before each submission.

## Reviewer notes

The add-on's single purpose is to expose `window.inference` on top-level HTTPS and loopback pages, then route only user-approved requests to the selected provider. An optional first-party chat UI (sidebar on desktop Firefox, extension tab on Firefox for Android) reuses the same providers and keys without granting websites access or reading the page. On Firefox for Android (where popup windows and `sidebarAction` are unavailable), approval prompts open in a foreground tab and return focus to the opener tab on Allow/Deny, and **Open Chat** in Options opens chat in a tab. The all-sites content-script match is needed for this API to be available to web apps; code checks secure contexts. The add-on does not read page content automatically. `storage` holds local settings, keys, and grants. Built-in host permissions connect to the provider selected by the user; optional host permissions are requested during a user gesture when saving a custom server. Firefox host grants are portless because match patterns do not accept ports; requests remain bound to the saved URL/port. `declarativeNetRequestWithHostAccess` removes `Origin` and `Referer` only for loopback inference endpoints that reject extension origins. It does not strip headers for remote HTTPS APIs. The CSP permits packaged scripts and preserves loopback HTTP. Private browsing is disabled in the Firefox build.

To exercise without an account, start local Ollama at `http://localhost:11434`, pull a chat model, select Ollama in Options, then open an HTTPS page and run a paste-ready request from the README in DevTools. Test Allow once, Always allow, Deny, and Site access revocation. Cloud provider paths require the reviewer's own key or separately supplied test credentials; no credentials are in the source/archive. The source archive from the same release tag reproduces the package using the commands above.

## Manual acceptance before listed submission

- [ ] Install the exact staged artifact in the current Firefox desktop release and verify `window.inference` appears at `document_start` only on eligible top-level pages. Older versions down to the declared minimum are not part of pre-release QA; address compatibility reports as they arise.
- [ ] Test streaming, abort, errors, tools, hosted search, images, approvals, grants, Options, and toolbar action.
- [ ] Run the [decisions checks](manual-checks.md#decisions) in Firefox, including immediate discovery, separate approval/grants/catalogs, cloud/local typed answers, cancellation, and host revocation.
- [ ] Run the [speech checks](manual-checks.md#speech) in Firefox: immediate speech discovery, transcription upload, MP3/WAV synthesis/playback, separate approvals/defaults/grants, cancellation, host revocation, and event-page loss.
- [ ] Test OpenAI, Anthropic, Google Gemini (including revoked host access, search, file transcription, and WAV synthesis), OpenRouter, PayPerQ (including revoked host access), local Ollama, one HTTPS custom server, and one loopback HTTP custom server. Verify remote HTTP cannot be saved.
- [ ] Revoke built-in and custom host grants in `about:addons`; affected calls fail with a clear error and never switch providers.
- [ ] Terminate the event page during approval and streaming; the iterator settles and no approval popup remains.
- [ ] Restart Firefox with a packaged/signed install and verify storage, DNR rules, grants, and Options. Temporary installs do not prove install-time prompts or restart behavior.
- [ ] Check install-time data and host permission wording, private-window exclusion, and the current Chrome manual checklist from its own ZIP.
- [ ] On Firefox for Android 142+ (device or emulator via `web-ext run --source-dir build/firefox --target firefox-android`):
  - [ ] Verify `options_ui` (`open_in_tab: true`), **Open Chat** opening `ui/chat.html` in a tab, and `chrome.permissions.request` when saving a custom OpenAI-compatible server.
  - [ ] Verify tab-based approvals (Allow once, Always allow, Deny, closing/navigating approval tab), return-to-opener tab focus after Allow/Deny, and event-page suspension during approval/streaming.
  - [ ] Verify local Ollama (`http://localhost:11434`) shows the Android local-server / hosted-provider hint when unreachable and works if a local server is running.
  - [ ] Audit touch and narrow-screen mobile layout of `ui/options.html`, `ui/approval.html`, and `ui/chat.html`.
- [ ] Confirm Mozilla developer account and distribution agreement, listing metadata/screenshots (including updating the live AMO listing Homepage and Description to link `https://inference-bridge.vercel.app/`), policy classification, reviewer notes, and a source archive that reproduces the submitted ZIP.
- [ ] Upload the new version to the existing AMO listing and verify the signed build after approval.

For limited beta testing, use a separately signed unlisted XPI. To restore prior code, publish it at a higher version.
