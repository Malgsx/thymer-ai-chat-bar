# Thymer AI Chat Bar

A floating, Superwhisper-inspired AI chat bar & draggable HUD window for **Thymer Desktop, Web, and Mobile**.

It automatically discovers whichever AI agent CLIs you have installed and connected to your **Thymer MCP** (`http://127.0.0.1:13100`)—including **Claude Code**, **OpenCode**, **Antigravity (`agy`)**, **Codex CLI**, and **Gemini CLI**—and also includes a **Direct API** mode (Anthropic, OpenAI, Google Gemini, OpenRouter) for offline/away-from-computer mobile use.

## Features

- **Auto-discovers your connected MCP agents:** Shows official lab logos and live `MCP` / `CLI` status badges for whichever supported CLIs you have installed.
- **Draggable & resizable floating HUD (`⌘T` / `Ctrl+T`):** Press `⌘T` to pop open the floating chat window, drag it anywhere by the top bar, resize from any edge or corner, or click the shrink icon for mini-card mode. Press `⌘T` again to dismiss.
- **Message queueing:** Keep typing while a response is streaming—follow-up prompts queue up in order and run automatically as soon as the current job finishes.
- **Mobile-first:** Sized cleanly for iPhone/iPad with safe-area padding, keyboard-aware layout, voice input, and Tailscale HTTPS support.
- **Build Thymer plugins right from chat:** Toggle the puzzle-piece **Plugin Builder** button (or just ask *"Build me a … plugin in Thymer"*) and your connected CLI agent will write, syntax-check, and push new plugins live into Thymer via `thymercli`.
- **Direct API fallback:** Switch to Direct API anytime when your computer is asleep.

## 1. Install the Plugin in Thymer

1. In Thymer, press `⌘P` → **Manage Plugins** → **Global Plugins** → **+ Add plugin** → **Install from URL**.
2. Paste this repository URL, click **Load Plugin**, then **Install**.
   *(Or choose **Create a plugin** and paste `plugin.json` into Configuration and `plugin.js` into Custom Code.)*

## 2. Start the Local Bridge (for MCP CLI Agents)

Requires Node.js 18+ (zero `npm install` dependencies):

```bash
node bridge/setup.mjs
node bridge/server.mjs
```

`setup.mjs` generates a private bearer token in `bridge/.env` and lists every detected CLI + whether it has Thymer MCP configured.

### Using on Thymer Mobile (iPhone / iPad)

Expose the local bridge privately to your devices over HTTPS using **Tailscale Serve**:

```bash
tailscale serve --bg --https=8448 http://127.0.0.1:13199
```

*(Or use Cloudflare Tunnel if you prefer.)*

## 3. Connect in Thymer

1. Open the AI Chat Bar (`⌘T` or tap the provider logo) → **Settings (⚙)**.
2. Enter your **Bridge URL** (`http://127.0.0.1:13199` on desktop, or `https://<your-machine>.<tailnet>.ts.net:8448` for desktop + mobile) and **Bridge Token**.
3. Click **Test Bridge & MCP** → **Save Settings**.

*(Tip: You can also put `bridgeUrl` and `bridgeToken` inside your private Thymer plugin Config JSON under `"custom"` so they sync automatically across your devices.)*
