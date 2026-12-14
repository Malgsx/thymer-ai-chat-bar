#!/usr/bin/env node
/**
 * One-command setup for Thymer AI Bridge
 * Run: node bridge/setup.mjs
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
  console.log(`Created ${ENV_PATH} with a new bearer token.`);
} else {
  console.log(`Using existing token from ${ENV_PATH}.`);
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

console.log("\nNext Steps:");
console.log("  1. Start the bridge:");
console.log(`     node ${path.join(__dirname, "server.mjs")}`);
if (tsUrl) {
  console.log("  2. Expose privately to your phone over Tailscale HTTPS:");
  console.log("     tailscale serve --bg --https=8448 http://127.0.0.1:13199");
  console.log(`     Bridge URL for Thymer Mobile: ${tsUrl}`);
} else {
  console.log("  2. For Thymer Mobile, expose http://127.0.0.1:13199 over HTTPS via Tailscale Serve or Cloudflare Tunnel.");
  console.log("     Bridge URL for Desktop: http://127.0.0.1:13199");
}
console.log(`  3. Paste this Bridge Token in Thymer AI Chat Bar → Settings:\n     ${token}\n`);
