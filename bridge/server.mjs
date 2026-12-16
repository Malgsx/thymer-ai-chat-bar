#!/usr/bin/env node
/**
 * Thymer AI Bridge Server (Shareable, Zero-Dependency)
 *
 * Dynamically discovers installed CLI agents on the host machine (Claude Code,
 * OpenCode, Antigravity `agy`, OpenAI Codex CLI, Google Gemini CLI), detects
 * which ones have Thymer MCP configured, and exposes a secure local HTTP/SSE
 * bridge for the Thymer AI Chat Bar plugin (Desktop, Web, and Mobile via
 * Tailscale Serve or Cloudflare Tunnel).
 */

import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const ENV_PATH = path.join(__dirname, ".env");

function loadEnv() {
  const env = {};
  if (fs.existsSync(ENV_PATH)) {
    const raw = fs.readFileSync(ENV_PATH, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  }
  return env;
}

const fileEnv = loadEnv();
const PORT = Number(process.env.THYMER_BRIDGE_PORT || fileEnv.THYMER_BRIDGE_PORT || 13199);
const HOST = process.env.THYMER_BRIDGE_HOST || fileEnv.THYMER_BRIDGE_HOST || "127.0.0.1";
const AUTH_TOKEN = process.env.THYMER_BRIDGE_TOKEN || fileEnv.THYMER_BRIDGE_TOKEN || "";
const THYMER_MCP_HOST = process.env.THYMER_MCP_HOST || fileEnv.THYMER_MCP_HOST || "127.0.0.1";
const THYMER_MCP_PORT = Number(process.env.THYMER_MCP_PORT || fileEnv.THYMER_MCP_PORT || 13100);
const DEFAULT_CWD = process.env.THYMER_BRIDGE_CWD || fileEnv.THYMER_BRIDGE_CWD || HOME;
const COMMAND_TIMEOUT_MS = Number(
  process.env.THYMER_BRIDGE_TIMEOUT_MS || fileEnv.THYMER_BRIDGE_TIMEOUT_MS || 180000
);

const SEARCH_PATHS = [
  path.join(HOME, ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
];

const BIN_CACHE = new Map(); // name -> { bin, checkedAt }
const BIN_CACHE_TTL_MS = 60_000;
const FILE_JSON_CACHE = new Map(); // path -> { mtimeMs, data }
const FILE_TEXT_CACHE = new Map(); // path -> { mtimeMs, text }

function resolveBinary(name, envOverride) {
  if (envOverride && fs.existsSync(envOverride)) return envOverride;
  const cached = BIN_CACHE.get(name);
  const now = Date.now();
  if (cached && now - cached.checkedAt < BIN_CACHE_TTL_MS) {
    return cached.bin;
  }
  let resolved = null;
  for (const dir of SEARCH_PATHS) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      resolved = candidate;
      break;
    } catch {}
  }
  if (!resolved) {
    try {
      const found = execFileSync("which", [name], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1500,
      }).trim();
      if (found && fs.existsSync(found)) resolved = found;
    } catch {}
  }
  BIN_CACHE.set(name, { bin: resolved, checkedAt: now });
  return resolved;
}

function readTextCached(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const cached = FILE_TEXT_CACHE.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.text;
    const text = fs.readFileSync(filePath, "utf8");
    FILE_TEXT_CACHE.set(filePath, { mtimeMs: stat.mtimeMs, text });
    return text;
  } catch {
    FILE_TEXT_CACHE.delete(filePath);
    return null;
  }
}

function fileContainsThymer(filePath) {
  const content = readTextCached(filePath);
  if (!content) return false;
  return /["']?thymer["']?\s*[:=]|127\.0\.0\.1:13100|thymercli/i.test(content);
}

const PROVIDER_SPECS = [
  {
    id: "claude",
    name: "Claude Code",
    shortName: "Claude",
    placeholder: "Ask Claude...",
    binName: "claude",
    envBinKey: "CLAUDE_BIN",
    mcpConfigPaths: [
      path.join(HOME, ".claude.json"),
      path.join(HOME, ".claude", "settings.json"),
      path.join(HOME, ".mcp.json"),
    ],
    buildArgs(prompt, opts = {}) {
      const args = ["-p", prompt, "--output-format", "text", "--dangerously-skip-permissions"];
      if (opts.model) args.push("--model", opts.model);
      return args;
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    shortName: "OpenCode",
    placeholder: "Ask OpenCode...",
    binName: "opencode",
    envBinKey: "OPENCODE_BIN",
    mcpConfigPaths: [
      path.join(HOME, ".config", "opencode", "opencode.json"),
      path.join(HOME, ".config", "opencode", "config.json"),
    ],
    buildArgs(prompt, opts = {}) {
      const args = ["run", "--auto"];
      if (opts.model) args.push("--model", opts.model);
      args.push(prompt);
      return args;
    },
  },
  {
    id: "agy",
    name: "Antigravity",
    shortName: "AGY",
    placeholder: "Ask Antigravity...",
    binName: "agy",
    envBinKey: "AGY_BIN",
    mcpConfigPaths: [
      path.join(HOME, ".gemini", "config", "mcp_config.json"),
      path.join(HOME, ".gemini", "antigravity-cli", "mcp_config.json"),
    ],
    buildArgs(prompt, opts = {}) {
      const args = ["--output-format", "text", "--dangerously-skip-permissions"];
      if (opts.model) args.push("--model", opts.model);
      args.push("-p", prompt);
      return args;
    },
  },
  {
    id: "codex",
    name: "Codex CLI",
    shortName: "Codex",
    placeholder: "Ask Codex...",
    binName: "codex",
    envBinKey: "CODEX_BIN",
    mcpConfigPaths: [
      path.join(HOME, ".codex", "config.toml"),
      path.join(HOME, ".codex", "config.json"),
    ],
    buildArgs(prompt, opts = {}) {
      const args = ["exec", "--skip-git-repo-check"];
      if (opts.model) args.push("--model", opts.model);
      args.push(prompt);
      return args;
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    shortName: "Gemini",
    placeholder: "Ask Gemini...",
    binName: "gemini",
    envBinKey: "GEMINI_BIN",
    mcpConfigPaths: [
      path.join(HOME, ".gemini", "settings.json"),
      path.join(HOME, ".gemini", "config", "mcp_config.json"),
    ],
    buildArgs(prompt, opts = {}) {
      const args = ["-p", prompt];
      if (opts.model) args.push("--model", opts.model);
      return args;
    },
  },
];

function readJsonSafe(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const cached = FILE_JSON_CACHE.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.data;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    FILE_JSON_CACHE.set(filePath, { mtimeMs: stat.mtimeMs, data });
    return data;
  } catch {
    FILE_JSON_CACHE.delete(filePath);
    return null;
  }
}

function detectConfiguredModel(providerId) {
  try {
    if (providerId === "agy") {
      const d = readJsonSafe(path.join(HOME, ".gemini", "antigravity-cli", "settings.json"));
      if (d && d.model) {
        return d.effort ? `${d.model} (${d.effort})` : String(d.model);
      }
      return "Default (Antigravity)";
    }
    if (providerId === "claude") {
      const d = readJsonSafe(path.join(HOME, ".claude", "settings.json"));
      if (d && d.model) {
        return d.effort ? `${d.model} (${d.effort})` : String(d.model);
      }
      return "Default (Claude Code)";
    }
    if (providerId === "opencode") {
      const d = readJsonSafe(path.join(HOME, ".config", "opencode", "opencode.json"));
      if (d && d.model) return String(d.model);
      const st = readJsonSafe(path.join(HOME, ".local", "state", "opencode", "model.json"));
      const recent = st && Array.isArray(st.recent) && st.recent[0];
      if (recent && recent.modelID) {
        return recent.providerID ? `${recent.providerID}/${recent.modelID}` : String(recent.modelID);
      }
      return "Default (OpenCode)";
    }
    if (providerId === "codex") {
      const raw = readTextCached(path.join(HOME, ".codex", "config.toml"));
      if (raw) {
        const modelM = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        const effortM = raw.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
        if (modelM) {
          return effortM ? `${modelM[1]} (${effortM[1]})` : modelM[1];
        }
      }
      return "Default (Codex)";
    }
    if (providerId === "gemini") {
      const d = readJsonSafe(path.join(HOME, ".gemini", "settings.json"));
      if (d && d.model) {
        return typeof d.model === "string" ? d.model : d.model.name || "Default (Gemini CLI)";
      }
      return "Default (Gemini CLI)";
    }
  } catch {}
  return "Default";
}

function discoverProviders() {
  return PROVIDER_SPECS.map((spec) => {
    const envBin = process.env[spec.envBinKey] || fileEnv[spec.envBinKey];
    const bin = resolveBinary(spec.binName, envBin);
    const mcpConfigured = spec.mcpConfigPaths.some((p) => fileContainsThymer(p));
    const configuredModel = bin ? detectConfiguredModel(spec.id) : null;
    return {
      id: spec.id,
      name: spec.name,
      shortName: spec.shortName,
      placeholder: spec.placeholder,
      available: Boolean(bin),
      bin: bin || null,
      mcpConfigured,
      configuredModel,
      buildArgs: spec.buildArgs,
    };
  });
}

function checkTcpPort(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
    socket.connect(port, host);
  });
}

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Bridge-Token");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  const auth = req.headers["authorization"] || "";
  const xTok = req.headers["x-bridge-token"] || "";
  const candidate = auth.startsWith("Bearer ") ? auth.slice(7).trim() : String(xTok).trim();
  if (!candidate || candidate.length !== AUTH_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(AUTH_TOKEN));
}

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function buildCompositePrompt({ prompt, history = [], context = null, mode = "chat" }) {
  const parts = [];
  const thymerCliBin = resolveBinary("thymercli") || "thymercli";
  const wantsPluginBuild =
    mode === "plugin_builder" ||
    /\b(build|create|make|write|generate|update|edit|modify)\b[\s\S]{0,60}\bplugin\b/i.test(String(prompt || ""));

  parts.push(
    "You are replying inside the user's Thymer AI Chat Bar. Keep responses concise, well-formatted in clean Markdown, and directly helpful. You have access to the user's Thymer workspace via the `thymer` MCP server when needed."
  );

  if (wantsPluginBuild) {
    parts.push(
      [
        "--- Thymer Plugin Builder Mode ---",
        "The user wants to create or update a Thymer plugin directly inside their live Thymer workspace.",
        `Use the local Thymer CLI (${thymerCliBin}) to build and push the plugin live:`,
        `1. Inspect existing plugins: \`${thymerCliBin} plugin list\``,
        `2. To create a new plugin: \`${thymerCliBin} collection create "<Plugin Name>"\` (returns its GUID).`,
        `3. Write clean \`plugin.json\` (set \`"show_sidebar_items": false\` for floating/utility UI plugins so they don't clutter the sidebar) and \`plugin.js\` (\`class Plugin extends CollectionPlugin { onLoad() { ... } onUnload() { ... } }\`).`,
        "   - Always remove any existing DOM/style IDs at the start of `onLoad()` and clean up all listeners/DOM/styles in `onUnload()` so hot-reloads never duplicate.",
        "   - Use `this.ui`, `this.data`, `this.events`, and `document.body` / `document.head` cleanly. Support both light and dark mode.",
        "4. Syntax-check with `node --check <path-to-plugin.js>` before pushing.",
        `5. Push live into Thymer: \`${thymerCliBin} plugin update config <GUID> --file <plugin.json>\` and \`${thymerCliBin} plugin update code <GUID> --file <plugin.js>\`.`,
        "6. Reply concisely with the plugin name, GUID, and how to use it.",
      ].join("\n")
    );
  }

  if (context && typeof context === "object") {
    const ctxLines = [];
    if (context.activePageTitle) ctxLines.push(`Active page: ${context.activePageTitle}`);
    if (context.activePageSnippet) ctxLines.push(`Active page snippet:\n${context.activePageSnippet}`);
    if (context.workspaceSummary) ctxLines.push(`Workspace summary:\n${context.workspaceSummary}`);
    if (ctxLines.length) {
      parts.push(`--- Current Thymer Context ---\n${ctxLines.join("\n\n")}`);
    }
  }

  if (Array.isArray(history) && history.length > 0) {
    const recent = history.slice(-8);
    const transcript = recent
      .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${String(m.content || "").trim()}`)
      .join("\n\n");
    parts.push(`--- Recent Conversation ---\n${transcript}`);
  }

  parts.push(`--- User Message ---\n${String(prompt || "").trim()}`);
  return parts.join("\n\n");
}

function spawnProvider(providerDef, fullPrompt, opts = {}) {
  const args = providerDef.buildArgs(fullPrompt, opts);
  const childEnv = {
    ...process.env,
    PATH: Array.from(new Set(SEARCH_PATHS.filter(Boolean))).join(path.delimiter),
    NO_COLOR: "1",
    TERM: "dumb",
  };
  return spawn(providerDef.bin, args, {
    cwd: DEFAULT_CWD,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function stripAnsi(str) {
  return str.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
}

const server = http.createServer(async (req, res) => {
  setCors(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && (url.pathname === "/preview" || url.pathname === "/preview/")) {
    const previewPath = path.join(__dirname, "..", "test", "preview.html");
    if (fs.existsSync(previewPath)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(previewPath, "utf8").replace("../plugin/plugin.js", "/plugin/plugin.js"));
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/plugin/plugin.js") {
    const pluginPath = path.join(__dirname, "..", "plugin", "plugin.js");
    if (fs.existsSync(pluginPath)) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(pluginPath, "utf8"));
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/plugin/plugin.json") {
    const cfgPath = path.join(__dirname, "..", "plugin", "plugin.json");
    if (fs.existsSync(cfgPath)) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(fs.readFileSync(cfgPath, "utf8"));
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/plugin/thymer-plugin.json") {
    const manifestPath = path.join(__dirname, "..", "thymer-plugin.json");
    if (fs.existsSync(manifestPath)) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(fs.readFileSync(manifestPath, "utf8"));
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/health") {
    const thymerMcpOnline = await checkTcpPort(THYMER_MCP_HOST, THYMER_MCP_PORT);
    const providers = discoverProviders().map(({ buildArgs, ...pub }) => pub);
    sendJson(res, 200, {
      ok: true,
      service: "thymer-ai-bridge",
      authorized: isAuthorized(req),
      thymerMcpOnline,
      thymerMcpUrl: `http://${THYMER_MCP_HOST}:${THYMER_MCP_PORT}`,
      pluginBuilderAvailable: Boolean(resolveBinary("thymercli")),
      providers,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/chat") {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized: invalid or missing bridge token" });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return;
    }

    const providers = discoverProviders();
    const providerId = String(body.provider || "").toLowerCase();
    const providerDef =
      providers.find((p) => p.id === providerId) ||
      providers.find((p) => p.available && p.mcpConfigured) ||
      providers.find((p) => p.available);

    if (!providerDef) {
      sendJson(res, 503, {
        ok: false,
        error: "No supported CLI agent found on host (install claude, opencode, agy, codex, or gemini).",
      });
      return;
    }

    if (!providerDef.available || !providerDef.bin) {
      sendJson(res, 503, {
        ok: false,
        error: `Provider "${providerDef.name}" CLI is not installed on this machine.`,
      });
      return;
    }

    const prompt = String(body.prompt || "").trim();
    if (!prompt) {
      sendJson(res, 400, { ok: false, error: "Prompt is required" });
      return;
    }

    const wantStream = body.stream !== false;
    const fullPrompt = buildCompositePrompt({
      prompt,
      history: body.history,
      context: body.context,
      mode: body.mode || "chat",
    });

    const startedAt = Date.now();
    const child = spawnProvider(providerDef, fullPrompt, { model: body.model });

    const timeout = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {}
    }, COMMAND_TIMEOUT_MS);

    req.on("close", () => {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill("SIGTERM");
        } catch {}
      }
    });

    if (wantStream) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      const sendEvent = (event, payload) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      sendEvent("meta", { provider: providerDef.id, name: providerDef.name });

      let stdoutAll = "";
      let stderrAll = "";

      child.stdout.on("data", (chunk) => {
        const text = stripAnsi(chunk.toString("utf8"));
        stdoutAll += text;
        if (text) sendEvent("delta", { text });
      });

      child.stderr.on("data", (chunk) => {
        stderrAll += stripAnsi(chunk.toString("utf8"));
      });

      child.on("error", (err) => {
        clearTimeout(timeout);
        sendEvent("error", { error: err.message });
        res.end();
      });

      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code === 0 || stdoutAll.trim()) {
          sendEvent("done", {
            ok: true,
            provider: providerDef.id,
            text: stdoutAll.trim(),
            exitCode: code,
            durationMs: Date.now() - startedAt,
          });
        } else {
          sendEvent("error", {
            error: stderrAll.trim() || `Process exited with code ${code}`,
            exitCode: code,
          });
        }
        res.end();
      });
    } else {
      let stdoutAll = "";
      let stderrAll = "";

      child.stdout.on("data", (chunk) => {
        stdoutAll += stripAnsi(chunk.toString("utf8"));
      });
      child.stderr.on("data", (chunk) => {
        stderrAll += stripAnsi(chunk.toString("utf8"));
      });
      child.on("error", (err) => {
        clearTimeout(timeout);
        sendJson(res, 500, { ok: false, error: err.message });
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code === 0 || stdoutAll.trim()) {
          sendJson(res, 200, {
            ok: true,
            provider: providerDef.id,
            name: providerDef.name,
            text: stdoutAll.trim(),
            exitCode: code,
            durationMs: Date.now() - startedAt,
          });
        } else {
          sendJson(res, 500, {
            ok: false,
            provider: providerDef.id,
            error: stderrAll.trim() || `Process exited with code ${code}`,
            exitCode: code,
          });
        }
      });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(PORT, HOST, () => {
  const discovered = discoverProviders().filter((p) => p.available);
  console.log(`[thymer-ai-bridge] listening on http://${HOST}:${PORT}`);
  console.log(`[thymer-ai-bridge] auth: ${AUTH_TOKEN ? "enabled (bearer token)" : "DISABLED"}`);
  console.log(
    `[thymer-ai-bridge] detected CLIs: ${
      discovered.length ? discovered.map((p) => `${p.id}${p.mcpConfigured ? "(MCP)" : ""}`).join(", ") : "none"
    }`
  );
});
