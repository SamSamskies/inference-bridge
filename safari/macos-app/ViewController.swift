import Cocoa
import SafariServices
import WebKit

private func resolveExtensionBundleIdentifier() -> String {
    if let pluginsURL = Bundle.main.builtInPlugInsURL,
       let entries = try? FileManager.default.contentsOfDirectory(
           at: pluginsURL,
           includingPropertiesForKeys: nil
       ) {
        for url in entries where url.pathExtension == "appex" {
            if let identifier = Bundle(url: url)?.bundleIdentifier, !identifier.isEmpty {
                return identifier
            }
        }
    }
    if let appBundleID = Bundle.main.bundleIdentifier, !appBundleID.isEmpty {
        return "\(appBundleID).Extension"
    }
    return "io.github.samsamskies.inferencebridge.Extension"
}

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
    @IBOutlet var webView: WKWebView!
    private var didSizeWindow = false

    override func viewDidLoad() {
        super.viewDidLoad()

        webView.navigationDelegate = self
        webView.configuration.userContentController.add(self, name: "controller")
        webView.loadFileURL(
            Bundle.main.url(forResource: "Main", withExtension: "html")!,
            allowingReadAccessTo: Bundle.main.resourceURL!
        )
    }

    override func viewWillAppear() {
        super.viewWillAppear()

        if !didSizeWindow, let window = view.window {
            didSizeWindow = true
            window.setContentSize(NSSize(width: 540, height: 540))
            window.center()
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let bundleID = resolveExtensionBundleIdentifier()
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: bundleID) { state, error in
            guard let state = state, error == nil else {
                return
            }

            let isEnabled = state.isEnabled
            DispatchQueue.main.async {
                if #available(macOS 13, *) {
                    webView.evaluateJavaScript("show(\(isEnabled), true)")
                } else {
                    webView.evaluateJavaScript("show(\(isEnabled), false)")
                }
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard navigationAction.navigationType == .linkActivated,
              let url = navigationAction.request.url,
              url.scheme == "https" else {
            decisionHandler(.allow)
            return
        }

        decisionHandler(.cancel)
        NSWorkspace.shared.open(url)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? String, body == "open-preferences" else {
            return
        }

        let bundleID = resolveExtensionBundleIdentifier()
        SFSafariApplication.showPreferencesForExtension(withIdentifier: bundleID) { _ in
            DispatchQueue.main.async {
                NSApplication.shared.terminate(nil)
            }
        }
    }
}
