# Thymer AI Chat Bar

A floating AI chat bar and Superwhisper-style draggable HUD window for **Thymer Desktop, Web, and Mobile**.

- **Auto-discovers your installed MCP agents** (**Claude Code**, **OpenCode**, **Antigravity (`agy`)**, **Codex CLI**, **Gemini CLI**) with official logos, live `MCP` / `CLI` status badges, and live model readback from each CLI's config.
- **Direct API mode** (**Anthropic**, **OpenAI**, **Google Gemini**, **OpenRouter**) works anywhere with zero setup on your computer.
- **Build Thymer plugins right from chat** (`🧩` Plugin Builder mode) using `thymercli`.
- **Desktop & Mobile tailored:** Draggable/resizable floating HUD (`⌘T` / `Ctrl+T`) on Desktop; isolated single-pill iOS bottom bar + full-screen chat sheet on Mobile.
- **Message queueing:** Keep typing while a job finishes—follow-up messages queue up and run automatically in order.

---

## Step 1 — Install the Plugin in Thymer (10 seconds)

1. In **Thymer**, press `⌘P` (or `Ctrl+P`) → **Manage Plugins**.
2. Go to **Global Plugins** → click **+ Add plugin** → **Install from URL**.
3. Paste this GitHub URL:
   ```
   https://github.com/Malgsx/thymer-ai-chat-bar
   ```
4. Click **Load Plugin** → **Install**.

*(Manual fallback: click **Create a plugin**, paste [plugin.json](plugin.json) into **Configuration** and [plugin.js](plugin.js) into **Custom Code**, then **Save**.)*

---

## Step 2 — Choose How You Want to Connect

### Option A: Direct API (Fastest — No Terminal Needed)
Works immediately on Desktop, Web, and Mobile:
1. Tap the provider logo in the bottom bar → **Settings (`⚙`)**.
2. Choose your **Direct API Provider** (Anthropic, OpenAI, Gemini, or OpenRouter), paste your API key, and click **Save Settings**.
3. Switch the provider logo to **Direct API** and start chatting.

---

### Option B: Use Your Local MCP Agents & Subscriptions (Recommended)
Use your existing **Claude Code**, **OpenCode**, **Antigravity**, **Codex**, or **Gemini CLI** subscriptions—with full read/write access to your Thymer workspace via **Thymer MCP**.

Requires **Node.js 18+** (zero `npm install` dependencies).

#### 1. Clone and run the setup script
```bash
git clone https://github.com/Malgsx/thymer-ai-chat-bar.git
cd thymer-ai-chat-bar
node bridge/setup.mjs
```
This generates a private bearer token in `bridge/.env`, detects which agent CLIs and Thymer MCPs you have installed, and prints your exact **Bridge URL** and **Bridge Token**.

#### 2. Start the bridge
- **Run in foreground (any OS):**
  ```bash
  node bridge/server.mjs
  ```
- **Or auto-start in the background on macOS (recommended):**
  ```bash
  node bridge/setup.mjs --install-service
  ```
  *(To stop & remove later: `node bridge/setup.mjs --uninstall-service`)*

#### 3. (Optional) Enable Thymer Mobile Access with Tailscale
If you use **Tailscale** on your computer and phone, run this once to expose the bridge privately to your devices over HTTPS:
```bash
tailscale serve --bg --https=8448 http://127.0.0.1:13199
```
*(No Tailscale? You can also use a Cloudflare Tunnel pointing to `http://127.0.0.1:13199`.)*

#### 4. Connect in Thymer
1. Press **`⌘T`** (or tap the provider logo) → **Settings (`⚙`)**.
2. Paste your **Bridge URL** (`http://127.0.0.1:13199` for Desktop, or `https://<your-machine>.<tailnet>.ts.net:8448` for Desktop + Mobile) and **Bridge Token**.
3. Click **Test Bridge & MCP** → **Save Settings**.

> **Tip — Sync settings to Mobile automatically:** Paste your `bridgeUrl` and `bridgeToken` into your private Thymer plugin **Configuration** JSON under `"custom"` so they sync to your iPhone/iPad automatically without re-typing:
> ```json
> "custom": {
>   "bridgeUrl": "https://your-machine.your-tailnet.ts.net:8448",
>   "bridgeToken": "tab_your_token_here"
> }
> ```

---

## Connecting Thymer MCP to Your CLIs

Make sure **Thymer Desktop** is open (it hosts the local MCP server at `http://127.0.0.1:13100`).

| Agent CLI | How to connect Thymer MCP |
|---|---|
| **Claude Code** | `claude mcp add thymer --transport http http://127.0.0.1:13100` |
| **OpenCode** | Add `"thymer": { "type": "remote", "url": "http://127.0.0.1:13100" }` under `mcp` in `~/.config/opencode/opencode.json` |
| **Antigravity (`agy`)** | Add `"thymer": { "command": "thymercli", "args": ["stdio"] }` under `mcpServers` in `~/.gemini/config/mcp_config.json` |
| **Codex CLI** | Add Thymer MCP under `~/.codex/config.toml` |
| **Gemini CLI** | Add Thymer MCP under `~/.gemini/settings.json` |

---

## Controls & Tips

- **`⌘T` / `Ctrl+T`** — Toggle the floating chat window open/closed (or click the `⌘T` badge in the bar).
- **Stay on your page** — Sending directly from the bottom bar runs in the background with a compact circular **Working** spinner above the bar; click **✓ Reply ready · Open** only if you want to expand the chat.
- **Drag & resize** — Drag the top bar to move anywhere on screen, pull any edge or corner to resize (size & position are remembered), double-click the header to recenter, or click the shrink icon for mini-card mode.
- **Queue messages** — Keep typing while a prompt is running; messages queue in order and start automatically as soon as the current job finishes.
- **Build Thymer plugins from chat** — Click the **`🧩`** puzzle icon in the floating window header (or ask *"Build me a … plugin in Thymer"*) to have your CLI agent create, syntax-check, and push plugins live via `thymercli`.

---

## Troubleshooting

- **Bridge shows Offline on Mobile:** Make sure Tailscale is turned on on your phone, your computer is awake, and you ran `tailscale serve --bg --https=8448 http://127.0.0.1:13199`.
- **Antigravity (`agy`) hangs when calling Thymer MCP:** Use stdio transport (`"command": "thymercli", "args": ["stdio"]`) in `~/.gemini/config/mcp_config.json` instead of HTTP.
- **Model changed in CLI not showing yet:** Open **Settings (`⚙`)** and click **↻ Refresh** to re-read your CLI's live config file.

## License

MIT
