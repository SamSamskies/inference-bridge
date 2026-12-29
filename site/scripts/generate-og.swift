import AppKit
import Foundation

// Deterministic 1200x630 Open Graph card generator for the Inference Bridge site.
// Matches the warm paper / forest green / deep pine design system in site/src/assets/styles.css.

struct CardSpec {
    let filename: String
    let eyebrow: String
    let title: String
    let subtitle: String
    let pathLabel: String
    let panelTitle: String
    let panelMode: PanelMode
}

enum PanelMode {
    case home
    case quickstart
    case providers
    case providerGoogleAIStudio
    case providerOpenAI
    case providerAnthropic
    case providerOpenRouter
    case providerOllama
    case providerOllamaCloud
    case providerPayPerQ
    case providerOnDevice
    case providerOpenAICompatible
    case privacy
    case faq
    case apps
}

let cards: [CardSpec] = [
    CardSpec(
        filename: "home.png",
        eyebrow: "BROWSER EXTENSION",
        title: "Your AI, on your terms.",
        subtitle: "Connect compatible web apps to local or cloud AI models. You pick the provider, approve each site, and keep API keys private.",
        pathLabel: "inferencebridge.app",
        panelTitle: "approval & routing",
        panelMode: .home
    ),
    CardSpec(
        filename: "quickstart.png",
        eyebrow: "QUICKSTART",
        title: "Install and connect in minutes.",
        subtitle: "Install in Chrome, Firefox, or Safari, configure a provider, and approve your first compatible web app.",
        pathLabel: "inferencebridge.app/quickstart/",
        panelTitle: "getting started",
        panelMode: .quickstart
    ),
    CardSpec(
        filename: "providers.png",
        eyebrow: "PROVIDERS DIRECTORY",
        title: "Local, cloud & custom providers.",
        subtitle: "Compare built-in providers, capabilities, auth options, and browser support before connecting an app.",
        pathLabel: "inferencebridge.app/providers/",
        panelTitle: "capability overview",
        panelMode: .providers
    ),
    CardSpec(
        filename: "provider-google-ai-studio.png",
        eyebrow: "PROVIDER SETUP",
        title: "Google AI Studio (Gemini)",
        subtitle: "Connect Gemini and Gemma models in Chrome, Firefox, and Safari using your Google AI Studio API key.",
        pathLabel: "inferencebridge.app/providers/google-ai-studio/",
        panelTitle: "gemini setup",
        panelMode: .providerGoogleAIStudio
    ),
    CardSpec(
        filename: "provider-openai.png",
        eyebrow: "PROVIDER SETUP",
        title: "OpenAI",
        subtitle: "Connect curated GPT models, image generation, typed decisions, and speech across Chrome, Firefox, and Safari.",
        pathLabel: "inferencebridge.app/providers/openai/",
        panelTitle: "openai setup",
        panelMode: .providerOpenAI
    ),
    CardSpec(
        filename: "provider-anthropic.png",
        eyebrow: "PROVIDER SETUP",
        title: "Anthropic",
        subtitle: "Connect curated Claude models via the native Anthropic Messages API with vision, tools, and web search.",
        pathLabel: "inferencebridge.app/providers/anthropic/",
        panelTitle: "anthropic setup",
        panelMode: .providerAnthropic
    ),
    CardSpec(
        filename: "provider-openrouter.png",
        eyebrow: "PROVIDER SETUP",
        title: "OpenRouter",
        subtitle: "Choose from OpenRouter's live model catalog with vision, image output, web search, decisions, and speech.",
        pathLabel: "inferencebridge.app/providers/openrouter/",
        panelTitle: "openrouter setup",
        panelMode: .providerOpenRouter
    ),
    CardSpec(
        filename: "provider-ollama.png",
        eyebrow: "PROVIDER SETUP",
        title: "Ollama (local server)",
        subtitle: "Run local models on your own computer in Chrome or Firefox with automatic loopback header stripping.",
        pathLabel: "inferencebridge.app/providers/ollama/",
        panelTitle: "local ollama",
        panelMode: .providerOllama
    ),
    CardSpec(
        filename: "provider-ollama-cloud.png",
        eyebrow: "PROVIDER SETUP",
        title: "Ollama Cloud",
        subtitle: "Connect hosted Ollama Cloud models over HTTPS across Chrome, Firefox, and Safari with no local daemon.",
        pathLabel: "inferencebridge.app/providers/ollama-cloud/",
        panelTitle: "ollama cloud",
        panelMode: .providerOllamaCloud
    ),
    CardSpec(
        filename: "provider-payperq.png",
        eyebrow: "PROVIDER SETUP",
        title: "PayPerQ (PPQ)",
        subtitle: "Access PayPerQ's hosted chat, typed decisions, speech, and search-enabled models with one API key.",
        pathLabel: "inferencebridge.app/providers/payperq/",
        panelTitle: "payperq (ppq)",
        panelMode: .providerPayPerQ
    ),
    CardSpec(
        filename: "provider-on-device.png",
        eyebrow: "PROVIDER SETUP",
        title: "Chrome On-device",
        subtitle: "Run Chrome's built-in Prompt API and experimental DecisionModel locally in desktop Chrome with no API key.",
        pathLabel: "inferencebridge.app/providers/on-device/",
        panelTitle: "chrome on-device",
        panelMode: .providerOnDevice
    ),
    CardSpec(
        filename: "provider-openai-compatible.png",
        eyebrow: "PROVIDER SETUP",
        title: "OpenAI-compatible servers",
        subtitle: "Connect LM Studio, llama.cpp, vLLM, Maple AI, or hosted HTTPS gateways using named endpoints.",
        pathLabel: "inferencebridge.app/providers/openai-compatible/",
        panelTitle: "custom endpoints",
        panelMode: .providerOpenAICompatible
    ),
    CardSpec(
        filename: "privacy.png",
        eyebrow: "PRIVACY & SECURITY",
        title: "Privacy, site by site.",
        subtitle: "Local key isolation, per-capability site grants, fail-closed approvals, and zero middleman servers.",
        pathLabel: "inferencebridge.app/privacy/",
        panelTitle: "security model",
        panelMode: .privacy
    ),
    CardSpec(
        filename: "faq.png",
        eyebrow: "TROUBLESHOOTING & FAQ",
        title: "Troubleshooting & FAQ",
        subtitle: "Practical answers for connectivity, API keys, provider errors, local CORS, and browser compatibility.",
        pathLabel: "inferencebridge.app/faq/",
        panelTitle: "common questions",
        panelMode: .faq
    ),
    CardSpec(
        filename: "apps.png",
        eyebrow: "COMPATIBLE APPS",
        title: "Compatible web apps",
        subtitle: "Try web apps built on window.inference and explore the open Inference Provider API ecosystem.",
        pathLabel: "inferencebridge.app/apps/",
        panelTitle: "window.inference",
        panelMode: .apps
    ),
]

func fail(_ message: String) -> Never {
    fputs("generate-og: \(message)\n", stderr)
    exit(1)
}

func colorHex(_ hex: UInt32, alpha: CGFloat = 1.0) -> NSColor {
    NSColor(
        calibratedRed: CGFloat((hex >> 16) & 0xff) / 255.0,
        green: CGFloat((hex >> 8) & 0xff) / 255.0,
        blue: CGFloat(hex & 0xff) / 255.0,
        alpha: alpha
    )
}

func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> NSRect {
    NSRect(x: x, y: y, width: w, height: h)
}

func drawRoundedRect(_ r: NSRect, radius: CGFloat, fill: NSColor?, stroke: NSColor? = nil, lineWidth: CGFloat = 1) {
    let path = NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius)
    if let fill {
        fill.setFill()
        path.fill()
    }
    if let stroke {
        stroke.setStroke()
        path.lineWidth = lineWidth
        path.stroke()
    }
}

func drawText(_ text: String, x: CGFloat, y: CGFloat, font: NSFont, color: NSColor) {
    (text as NSString).draw(at: NSPoint(x: x, y: y), withAttributes: [
        .font: font,
        .foregroundColor: color,
    ])
}

func drawPill(
    text: String,
    x: CGFloat,
    y: CGFloat,
    font: NSFont,
    textColor: NSColor,
    bgColor: NSColor,
    borderColor: NSColor,
    padX: CGFloat = 12,
    height: CGFloat = 28
) -> CGFloat {
    let size = (text as NSString).size(withAttributes: [.font: font])
    let width = ceil(size.width) + padX * 2
    drawRoundedRect(rect(x, y, width, height), radius: height / 2.0, fill: bgColor, stroke: borderColor, lineWidth: 1)
    let textY = y + (height - size.height) / 2.0 + 0.5
    drawText(text, x: x + padX, y: textY, font: font, color: textColor)
    return width
}

// Palette matching site/src/assets/styles.css
let paper = colorHex(0xFFFEF9)
let sky = colorHex(0xFAF9F2)
let surface = colorHex(0xF2F3EA)
let ink = colorHex(0x123B33)
let bodyColor = colorHex(0x40554E)
let muted = colorHex(0x5B6C65)
let lineColor = colorHex(0xD9DED4)
let lineStrong = colorHex(0xC2CBBF)
let green = colorHex(0x11624E)
let wash = colorHex(0xE7F1E7)
let washBorder = colorHex(0xC5DAC7)

let darkBg = colorHex(0x101F24)
let darkBar = colorHex(0x13272B)
let darkCard = colorHex(0x193034)
let darkLine = colorHex(0x33484A)
let darkInk = colorHex(0xF2F6EC)
let darkMuted = colorHex(0xBDCFCA)
let darkGreen = colorHex(0x91DAB9)
let darkGreenBg = colorHex(0x173A33)
let darkGreenBorder = colorHex(0x2F6658)

func drawRowCards(
    _ rows: [(String, String, Bool)],
    panelRect: NSRect,
    hasFooterPills: Bool = false
) {
    let px = panelRect.origin.x + 24
    let boxW = panelRect.width - 48
    let topY = panelRect.origin.y + panelRect.height - 64

    let boxHeight: CGFloat = rows.count <= 3 ? (hasFooterPills ? 74 : 86) : 64
    let stepY: CGFloat = rows.count <= 3 ? (hasFooterPills ? 88 : 102) : 76

    for (i, (title, sub, accent)) in rows.enumerated() {
        let boxY = topY - boxHeight - CGFloat(i) * stepY
        drawRoundedRect(
            rect(px, boxY, boxW, boxHeight),
            radius: 10,
            fill: darkCard,
            stroke: accent ? darkGreenBorder : darkLine,
            lineWidth: accent ? 1.25 : 1
        )
        let titleY = rows.count <= 3 ? boxY + (hasFooterPills ? 42 : 48) : boxY + 34
        let subY = rows.count <= 3 ? boxY + (hasFooterPills ? 16 : 20) : boxY + 11
        drawText(
            title,
            x: px + 16,
            y: titleY,
            font: NSFont.systemFont(ofSize: rows.count <= 3 ? 17 : 15, weight: .semibold),
            color: accent ? darkGreen : darkInk
        )
        drawText(
            sub,
            x: px + 16,
            y: subY,
            font: NSFont.monospacedSystemFont(ofSize: rows.count <= 3 ? 13 : 12.5, weight: .regular),
            color: darkMuted
        )
    }
}

func drawChipGrid(
    _ chips: [(String, Bool)],
    panelRect: NSRect,
    startY: CGFloat
) -> CGFloat {
    let px = panelRect.origin.x + 24
    let maxX = panelRect.origin.x + panelRect.width - 24
    let chipFont = NSFont.monospacedSystemFont(ofSize: 13.5, weight: .medium)
    var x = px
    var y = startY
    for (name, highlight) in chips {
        let size = (name as NSString).size(withAttributes: [.font: chipFont])
        let w = ceil(size.width) + 22
        if x + w > maxX {
            x = px
            y -= 40
        }
        _ = drawPill(
            text: name,
            x: x,
            y: y,
            font: chipFont,
            textColor: highlight ? darkGreen : darkInk,
            bgColor: highlight ? darkGreenBg : darkCard,
            borderColor: highlight ? darkGreenBorder : darkLine,
            padX: 11,
            height: 30
        )
        x += w + 8
    }
    return y
}

func drawPanelContent(_ mode: PanelMode, panelRect: NSRect) {
    let px = panelRect.origin.x + 24
    let boxW = panelRect.width - 48
    let topY = panelRect.origin.y + panelRect.height - 64

    switch mode {
    case .home:
        drawRowCards([
            ("1. Choose a provider", "Ollama · Gemini · OpenAI · Anthropic · PPQ", true),
            ("2. Approve each site", "Allow once or Remember for this site", false),
            ("3. Keep keys private", "Direct browser-to-provider requests", false),
        ], panelRect: panelRect, hasFooterPills: true)
        let chipFont = NSFont.monospacedSystemFont(ofSize: 12.5, weight: .medium)
        var cx = px
        let cy = panelRect.origin.y + 20
        cx += drawPill(text: "Chrome", x: cx, y: cy, font: chipFont, textColor: darkGreen, bgColor: darkGreenBg, borderColor: darkGreenBorder, padX: 10, height: 26) + 8
        cx += drawPill(text: "Firefox 140+", x: cx, y: cy, font: chipFont, textColor: darkInk, bgColor: darkCard, borderColor: darkLine, padX: 10, height: 26) + 8
        _ = drawPill(text: "Safari 18+", x: cx, y: cy, font: chipFont, textColor: darkInk, bgColor: darkCard, borderColor: darkLine, padX: 10, height: 26)

    case .quickstart:
        drawRowCards([
            ("01  Install extension", "Chrome Web Store · Firefox AMO · App Store", true),
            ("02  Configure provider", "Options -> Providers / Decisions / Speech", false),
            ("03  Approve web app", "Per-origin Allow / Deny / Remember", false),
        ], panelRect: panelRect)

    case .providers:
        _ = drawChipGrid([
            ("Ollama", true),
            ("Google AI Studio", true),
            ("OpenAI", true),
            ("Anthropic", true),
            ("OpenRouter", true),
            ("Ollama Cloud", true),
            ("PayPerQ", true),
            ("On-device", true),
            ("OpenAI-compatible", true),
        ], panelRect: panelRect, startY: topY - 34)
        drawRoundedRect(rect(px, panelRect.origin.y + 26, boxW, 108), radius: 10, fill: darkCard, stroke: darkLine)
        drawText("CAPABILITIES", x: px + 16, y: panelRect.origin.y + 106, font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), color: darkGreen)
        drawText("Chat · Vision · Function Tools · Web Search", x: px + 16, y: panelRect.origin.y + 74, font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular), color: darkInk)
        drawText("Image Output · Typed Decisions · Speech", x: px + 16, y: panelRect.origin.y + 46, font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular), color: darkMuted)

    case .providerGoogleAIStudio:
        _ = drawChipGrid([
            ("Cloud", true),
            ("Chat", true),
            ("Vision", true),
            ("Tools", true),
            ("Google Search", true),
            ("Decisions", false),
            ("Speech (WAV)", false),
        ], panelRect: panelRect, startY: topY - 34)
        drawRoundedRect(rect(px, panelRect.origin.y + 28, boxW, 134), radius: 10, fill: darkCard, stroke: darkLine)
        drawText("CHROME · FIREFOX · SAFARI", x: px + 16, y: panelRect.origin.y + 132, font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), color: darkGreen)
        drawText("Key: Google AI Studio API key", x: px + 16, y: panelRect.origin.y + 100, font: NSFont.monospacedSystemFont(ofSize: 14, weight: .regular), color: darkInk)
        drawText("Default: gemini-helium", x: px + 16, y: panelRect.origin.y + 72, font: NSFont.monospacedSystemFont(ofSize: 14, weight: .regular), color: darkMuted)
        drawText("Interactions API · store: false", x: px + 16, y: panelRect.origin.y + 44, font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular), color: darkMuted)

    case .providerOpenAI:
        drawRowCards([
            ("Curated GPT Models", "Default: gpt-6-luna · Chat + Responses", true),
            ("Images & Web Search", "Vision · Image output · web_search", false),
            ("Decisions (Beta)", "gpt-6-luna · up to 400 questions", false),
            ("Dedicated Speech", "Transcribe · MP3/WAV synthesis", false),
        ], panelRect: panelRect)

    case .providerAnthropic:
        drawRowCards([
            ("Messages API", "https://api.anthropic.com/v1/messages", true),
            ("Curated Claude Models", "Default: claude-sonnet-5-6", false),
            ("Vision, Tools & Search", "Passthrough vision · web_search", false),
            ("Chat & Tools Only", "No Decisions, Speech, or image output", false),
        ], panelRect: panelRect)

    case .providerOpenRouter:
        drawRowCards([
            ("Live Model Catalog", "/api/v1/models · openrouter/auto", true),
            ("Catalog-Gated Media", "Vision, image output & web_search", false),
            ("Decisions (Alpha)", "typesafe/jev-1.13 · /alpha/decisions", false),
            ("Dedicated Speech", "Live STT & MP3 TTS catalogs", false),
        ], panelRect: panelRect)

    case .providerOnDevice:
        drawRowCards([
            ("Desktop Chrome Only", "No API key · Gemini Nano", true),
            ("Install in Options", "chrome://on-device-internals", false),
            ("Function Tools Flag", "chrome://flags/#prompt-api-tool-use", false),
            ("Experimental Decisions", "Text only · up to 16 questions", false),
        ], panelRect: panelRect)

    case .providerOllama:
        drawRoundedRect(rect(px, topY - 122, boxW, 114), radius: 10, fill: darkCard, stroke: darkGreenBorder, lineWidth: 1.25)
        drawText("LOCAL DAEMON", x: px + 16, y: topY - 34, font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), color: darkGreen)
        drawText("$ ollama pull gemma4", x: px + 16, y: topY - 68, font: NSFont.monospacedSystemFont(ofSize: 16, weight: .medium), color: darkInk)
        drawText("Endpoint: http://localhost:11434", x: px + 16, y: topY - 98, font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular), color: darkMuted)

        drawRoundedRect(rect(px, panelRect.origin.y + 28, boxW, 152), radius: 10, fill: darkCard, stroke: darkLine)
        drawText("CHROME & FIREFOX", x: px + 16, y: panelRect.origin.y + 150, font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), color: darkGreen)
        drawText("Auto-strips Origin/Referer on loopback", x: px + 16, y: panelRect.origin.y + 116, font: NSFont.systemFont(ofSize: 15.5, weight: .medium), color: darkInk)
        drawText("No API key needed for local chat", x: px + 16, y: panelRect.origin.y + 84, font: NSFont.systemFont(ofSize: 15, weight: .regular), color: darkMuted)
        drawText("Supports local Decisions & WAV Speech", x: px + 16, y: panelRect.origin.y + 52, font: NSFont.systemFont(ofSize: 15, weight: .regular), color: darkMuted)

    case .providerOllamaCloud:
        drawRowCards([
            ("HTTPS Endpoint", "https://ollama.com/api/chat", true),
            ("Live Cloud Catalog", "Exact model IDs via /api/tags", false),
            ("Browsers", "Chrome · Firefox · Safari", false),
            ("Isolation", "Separate keys & grants from local", false),
        ], panelRect: panelRect)

    case .providerPayPerQ:
        drawRowCards([
            ("Endpoint", "https://api.ppq.ai/chat/completions", true),
            ("Live Catalogs", "/v1/models · decisions · audio", false),
            ("Search Boundary", "Rejects :online suffix without approval", false),
            ("Migration", "One-click Transfer settings", false),
        ], panelRect: panelRect)

    case .providerOpenAICompatible:
        drawRowCards([
            ("Local Presets", "LM Studio · llama.cpp · vLLM · LocalAI", true),
            ("Cloud Presets", "Maple AI (HTTPS)", false),
            ("Optional Search", "Responses API or Chat Completions tool", false),
            ("Host Access", "Requested per server on save", false),
        ], panelRect: panelRect)

    case .privacy:
        drawRowCards([
            ("Keys stay in extension", "Page scripts never see your API keys", true),
            ("No middleman backend", "Requests go straight to your provider", false),
            ("Per-capability grants", "Chat, tools, images, decisions, speech", false),
            ("Fail-closed prompts", "Allow disabled if capability missing", false),
        ], panelRect: panelRect)

    case .faq:
        drawRowCards([
            ("Connectivity", "Secure contexts & window.inference", true),
            ("API keys & accounts", "Local storage & billing boundaries", false),
            ("Local servers & CORS", "Loopback Origin stripping explained", false),
            ("Browser support", "Chrome, Firefox 140+, Safari 18+", false),
        ], panelRect: panelRect)

    case .apps:
        drawRowCards([
            ("window.inference.request()", "Lazy AsyncIterable streaming", true),
            ("IPA examples gallery", "Live chat, tools, search, decisions, speech", false),
            ("Built-in private chat", "Side Panel / Sidebar / Tab UI", false),
            ("Developer spec & tools", "inferenceproviderapi.com · ipa-tools", false),
        ], panelRect: panelRect)
    }
}

func drawBridgeIcon(in rect: NSRect, assetsDir: URL) {
    let iconURL = assetsDir.appendingPathComponent("bridge.png")
    guard let image = NSImage(contentsOf: iconURL) else {
        fail("Missing bridge.png at \(iconURL.path)")
    }
    NSGraphicsContext.saveGraphicsState()
    let clip = NSBezierPath(roundedRect: rect, xRadius: rect.width * 0.24, yRadius: rect.height * 0.24)
    clip.addClip()
    image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
}

func renderCard(_ spec: CardSpec, assetsDir: URL, outputDir: URL) {
    let width = 1200
    let height = 630

    guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: width,
        pixelsHigh: height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
        fail("Could not create bitmap context for \(spec.filename)")
    }

    bitmap.size = NSSize(width: width, height: height)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    context.cgContext.setShouldAntialias(true)

    // Warm paper background + sky right band
    paper.setFill()
    rect(0, 0, CGFloat(width), CGFloat(height)).fill()

    sky.setFill()
    rect(680, 0, 520, CGFloat(height)).fill()

    // Vertical hairline divider
    lineColor.setFill()
    rect(680, 0, 1, CGFloat(height)).fill()

    // Top forest green accent stripe
    green.setFill()
    rect(0, CGFloat(height - 6), CGFloat(width), 6).fill()

    // Outer subtle hairline frame
    drawRoundedRect(rect(16, 16, CGFloat(width - 32), CGFloat(height - 38)), radius: 16, fill: nil, stroke: lineColor, lineWidth: 1)

    // Top-left header: Bridge icon + wordmark + pill
    let topRowY: CGFloat = 530
    drawBridgeIcon(in: rect(64, topRowY, 38, 38), assetsDir: assetsDir)
    drawText("Inference Bridge", x: 114, y: topRowY + 7, font: NSFont.systemFont(ofSize: 21, weight: .bold), color: ink)
    _ = drawPill(
        text: "Extension",
        x: 294,
        y: topRowY + 5,
        font: NSFont.monospacedSystemFont(ofSize: 12.5, weight: .semibold),
        textColor: green,
        bgColor: wash,
        borderColor: washBorder,
        padX: 11,
        height: 28
    )

    // Eyebrow
    drawText(
        spec.eyebrow,
        x: 64,
        y: 454,
        font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .semibold),
        color: green
    )

    // Headline (left column width <= 575, wrapping gracefully up to 2 lines)
    let titleParagraph = NSMutableParagraphStyle()
    titleParagraph.lineSpacing = 4
    titleParagraph.lineBreakMode = .byWordWrapping

    var titleSize: CGFloat = 50
    var titleAttrs: [NSAttributedString.Key: Any] = [:]
    var titleBounds = NSRect.zero
    while titleSize >= 36 {
        titleAttrs = [
            .font: NSFont.systemFont(ofSize: titleSize, weight: .bold),
            .foregroundColor: ink,
            .paragraphStyle: titleParagraph,
        ]
        titleBounds = (spec.title as NSString).boundingRect(
            with: NSSize(width: 575, height: CGFloat.greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: titleAttrs
        )
        if ceil(titleBounds.height) <= 136 {
            break
        }
        titleSize -= 2
    }
    let titleHeight = ceil(titleBounds.height)
    let titleTopY: CGFloat = 434
    let titleRect = rect(64, titleTopY - titleHeight, 575, titleHeight + 6)
    (spec.title as NSString).draw(in: titleRect, withAttributes: titleAttrs)

    // Subtitle below title
    let subParagraph = NSMutableParagraphStyle()
    subParagraph.lineSpacing = 7
    subParagraph.lineBreakMode = .byWordWrapping
    let subAttrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: 22, weight: .regular),
        .foregroundColor: bodyColor,
        .paragraphStyle: subParagraph,
    ]
    let subTopY = titleTopY - titleHeight - 22
    let subBounds = (spec.subtitle as NSString).boundingRect(
        with: NSSize(width: 575, height: CGFloat.greatestFiniteMagnitude),
        options: [.usesLineFragmentOrigin, .usesFontLeading],
        attributes: subAttrs
    )
    let subHeight = ceil(subBounds.height)
    guard subTopY - subHeight >= 110 else {
        fail("Subtitle overlaps footer for \(spec.filename)")
    }
    (spec.subtitle as NSString).draw(in: rect(64, subTopY - subHeight, 575, subHeight + 6), withAttributes: subAttrs)

    // Bottom left path badge
    let footerFont = NSFont.monospacedSystemFont(ofSize: 14, weight: .medium)
    _ = drawPill(
        text: spec.pathLabel,
        x: 64,
        y: 52,
        font: footerFont,
        textColor: ink,
        bgColor: surface,
        borderColor: lineStrong,
        padX: 14,
        height: 34
    )

    // Right column dark card
    let panelRect = rect(704, 114, 436, 402)
    drawRoundedRect(panelRect, radius: 14, fill: darkBg, stroke: darkLine, lineWidth: 1.5)

    // Dark card top bar
    let barRect = rect(panelRect.origin.x + 1, panelRect.origin.y + panelRect.height - 44, panelRect.width - 2, 43)
    let barPath = NSBezierPath(roundedRect: barRect, xRadius: 12, yRadius: 12)
    darkBar.setFill()
    barPath.fill()
    darkLine.setFill()
    rect(panelRect.origin.x, panelRect.origin.y + panelRect.height - 44, panelRect.width, 1).fill()

    // Window dots + label
    for idx in 0..<3 {
        colorHex(0x4B6668).setFill()
        NSBezierPath(ovalIn: rect(panelRect.origin.x + 18 + CGFloat(idx) * 16, panelRect.origin.y + panelRect.height - 27, 9, 9)).fill()
    }
    drawText(
        spec.panelTitle,
        x: panelRect.origin.x + 76,
        y: panelRect.origin.y + panelRect.height - 30,
        font: NSFont.monospacedSystemFont(ofSize: 13.5, weight: .medium),
        color: darkMuted
    )

    drawPanelContent(spec.panelMode, panelRect: panelRect)

    NSGraphicsContext.restoreGraphicsState()

    guard let png = bitmap.representation(using: .png, properties: [:]) else {
        fail("Could not encode PNG for \(spec.filename)")
    }
    let outURL = outputDir.appendingPathComponent(spec.filename)
    do {
        try png.write(to: outURL, options: .atomic)
        print("Generated \(outURL.path)")
    } catch {
        fail("Failed to write \(outURL.path): \(error.localizedDescription)")
    }
}

let scriptDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let siteDir = scriptDir.deletingLastPathComponent()
let assetsDir = siteDir.appendingPathComponent("src/assets", isDirectory: true)
let outputDir = assetsDir.appendingPathComponent("site-og", isDirectory: true)

do {
    try FileManager.default.createDirectory(at: outputDir, withIntermediateDirectories: true)
} catch {
    fail("Could not create \(outputDir.path): \(error.localizedDescription)")
}

for card in cards {
    renderCard(card, assetsDir: assetsDir, outputDir: outputDir)
}
