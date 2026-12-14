#!/usr/bin/env node
/**
 * One-command setup for Thymer AI Bridge
 *
 * Usage:
 *   node bridge/setup.mjs                    # Generate token, detect CLIs/MCPs, print steps
 *   node bridge/setup.mjs --install-service  # Also install & start macOS background service (LaunchAgent)
 *   node bridge/setup.mjs --uninstall-service
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const ENV_PATH = path.join(__dirname, ".env");
const args = new Set(process.argv.slice(2));
const PLIST_LABEL = "com.thymer.ai-chat-bar.bridge";
const PLIST_PATH = path.join(HOME, "Library", "LaunchAgents", `${PLIST_LABEL}.plist`);

if (args.has("--uninstall-service")) {
  if (process.platform !== "darwin") {
    console.log("Background service installer currently supports macOS (launchd).");
    process.exit(0);
  }
  try {
    const uid = process.getuid();
    execFileSync("launchctl", ["bootout", `gui/${uid}`, PLIST_PATH], { stdio: "ignore" });
  } catch {}
  if (fs.existsSync(PLIST_PATH)) fs.unlinkSync(PLIST_PATH);
  console.log(`Removed background service (${PLIST_LABEL}).`);
  process.exit(0);
}

let token = "";
if (fs.existsSync(ENV_PATH)) {
  const m = fs.readFileSync(ENV_PATH, "utf8").match(/^THYMER_BRIDGE_TOKEN=(.+)$/m);
  if (m) token = m[1].trim();
}

if (!token) {
  token = "tab_" + crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(
    ENV_PATH,
    `THYMER_BRIDGE_PORT=13199\nTHYMER_BRIDGE_HOST=127.0.0.1\nTHYMER_BRIDGE_TOKEN=${token}\n`,
    { mode: 0o600 }
  );
  console.log(`✓ Created ${ENV_PATH} with a new private bearer token.`);
} else {
  console.log(`✓ Using existing token from ${ENV_PATH}.`);
}

function hasBin(name) {
  const dirs = [
    path.join(HOME, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
  ];
  for (const d of dirs) {
    try {
      const p = path.join(d, name);
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

const checks = [
  ["Claude Code", "claude", [path.join(HOME, ".claude.json"), path.join(HOME, ".claude/settings.json")]],
  ["OpenCode", "opencode", [path.join(HOME, ".config/opencode/opencode.json")]],
  ["Antigravity", "agy", [path.join(HOME, ".gemini/config/mcp_config.json")]],
  ["Codex CLI", "codex", [path.join(HOME, ".codex/config.toml")]],
  ["Gemini CLI", "gemini", [path.join(HOME, ".gemini/settings.json")]],
];

console.log("\nDetected CLI Agents:");
for (const [label, binName, cfgs] of checks) {
  const bin = hasBin(binName);
  const hasMcp = cfgs.some((c) => {
    try {
      return fs.existsSync(c) && /thymer|127\.0\.0\.1:13100/i.test(fs.readFileSync(c, "utf8"));
    } catch {
      return false;
    }
  });
  if (bin) {
    console.log(`  ✓ ${label.padEnd(13)} ${bin}${hasMcp ? "  [Thymer MCP connected]" : "  [no Thymer MCP found]"}`);
  } else {
    console.log(`  - ${label.padEnd(13)} not installed`);
  }
}

const thymerCli = hasBin("thymercli");
console.log(
  `\nPlugin Builder (thymercli): ${thymerCli ? `✓ ${thymerCli}` : "- not found (optional; install thymercli to build plugins from chat)"}`
);

if (args.has("--install-service")) {
  if (process.platform !== "darwin") {
    console.log("\nNote: --install-service is for macOS. On Linux/Windows, run `node bridge/server.mjs` with systemd/pm2.");
  } else {
    fs.mkdirSync(path.dirname(PLIST_PATH), { recursive: true });
    const nodeBin = process.execPath;
    const serverScript = path.join(__dirname, "server.mjs");
    const logOut = path.join(__dirname, "bridge.log");
    const logErr = path.join(__dirname, "bridge.err.log");
    const pathEnv = `${path.join(HOME, ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${serverScript}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${__dirname}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>PATH</key>
    <string>${pathEnv}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${logOut}</string>
  <key>StandardErrorPath</key>
  <string>${logErr}</string>
</dict>
</plist>
`;
    fs.writeFileSync(PLIST_PATH, plist, "utf8");
    const uid = process.getuid();
    try {
      execFileSync("launchctl", ["bootout", `gui/${uid}`, PLIST_PATH], { stdio: "ignore" });
    } catch {}
    execFileSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST_PATH], { stdio: "inherit" });
    console.log(`\n✓ Installed & started macOS background service (${PLIST_LABEL}).`);
    console.log("  The bridge will now auto-start on login. To remove: node bridge/setup.mjs --uninstall-service");
  }
}

let tsUrl = null;
const tsBins = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", hasBin("tailscale")].filter(Boolean);
for (const tb of tsBins) {
  try {
    const out = execFileSync(tb, ["status", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const dns = JSON.parse(out)?.Self?.DNSName?.replace(/\.$/, "");
    if (dns) {
      tsUrl = `https://${dns}:8448`;
      break;
    }
  } catch {}
}

console.log("\n=== Paste into Thymer → AI Chat Bar → Settings (⚙) ===");
if (tsUrl) {
  console.log(`  Bridge URL (Desktop & Mobile): ${tsUrl}`);
  console.log(`  Bridge URL (Desktop only):     http://127.0.0.1:13199`);
  console.log(`  Bridge Token:                  ${token}`);
  console.log("\nTo enable Mobile access over private Tailscale HTTPS, run once:");
  console.log("  tailscale serve --bg --https=8448 http://127.0.0.1:13199\n");
} else {
  console.log(`  Bridge URL (Desktop):          http://127.0.0.1:13199`);
  console.log(`  Bridge Token:                  ${token}`);
  console.log("\nFor Mobile access, expose http://127.0.0.1:13199 over HTTPS with Tailscale Serve or Cloudflare Tunnel.\n");
}
if (!args.has("--install-service")) {
  console.log("Start the bridge now:");
  console.log(`  node ${path.join(__dirname, "server.mjs")}`);
  if (process.platform === "darwin") {
    console.log("Or run it permanently in the background on macOS:");
    console.log(`  node ${path.join(__dirname, "setup.mjs")} --install-service\n`);
  }
}
