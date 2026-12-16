// Thymer Mobile & Desktop AI Chat Bar Plugin
// Superwhisper-inspired draggable floating chat window + sleek bottom pill bar
// Cmd+T (or Ctrl+T) toggles the floating chat window open/closed.
// Supports Mac Bridge (Claude Code, OpenCode, Antigravity `agy` with Thymer MCP)
// AND Direct API (Anthropic, OpenAI, Gemini, OpenRouter).

class Plugin extends CollectionPlugin {
  onLoad() {
    this._storageKey = "thymer_ai_bar_v1";
    this._state = this._loadState();
    this._messages = [];
    this._queue = [];
    this._drawerOpen = false;
    this._menuOpen = false;
    this._menuAnchor = "bar"; // "bar" | "window"
    this._settingsOpen = false;
    this._pluginBuilderMode = false;
    this._streaming = false;
    this._abortController = null;
    this._recognition = null;
    this._listening = false;
    this._bridgeHealth = null;
    this._drag = null;

    this._injectStyles();
    this._mountUI();
    this._bindViewport();
    this._bindMobileSidebarWatch();
    this._bindHotkeys();
    this._checkBridgeHealth();

    if (this.ui && typeof this.ui.addCommandPaletteCommand === "function") {
      try {
        this._cmdToggle = this.ui.addCommandPaletteCommand({
          label: "AI Chat: Toggle Floating Window (⌘T)",
          icon: "sparkles",
          onSelected: () => {
            this._toggleDrawer();
          },
        });
      } catch {}
    }

    this._reloadHandlerId = this.events.on("reload", () => {
      this._unmountUI();
      this._injectStyles();
      this._mountUI();
    });
  }

  onUnload() {
    if (this._reloadHandlerId) {
      this.events.off(this._reloadHandlerId);
      this._reloadHandlerId = null;
    }
    if (this._cmdToggle && typeof this._cmdToggle.remove === "function") {
      try { this._cmdToggle.remove(); } catch {}
    }
    this._stopVoice();
    if (this._abortController) {
      try { this._abortController.abort(); } catch {}
    }
    this._unbindHotkeys();
    this._unbindMobileSidebarWatch();
    this._unbindViewport();
    this._unmountUI();
  }

  _defaultState() {
    let custom = {};
    try {
      if (typeof this.getConfiguration === "function") {
        const cfg = this.getConfiguration();
        if (cfg && cfg.custom && typeof cfg.custom === "object") custom = cfg.custom;
      }
    } catch {}
    return {
      provider: custom.defaultProvider || "claude",
      bridgeUrl: custom.bridgeUrl || "http://127.0.0.1:13199",
      bridgeToken: custom.bridgeToken || "",
      includeContext: true,
      mobileOnly: false,
      compact: false,
      windowPos: null, // { x, y }
      windowSize: null, // { w, h }
      cliModels: {
        claude: "",
        opencode: "",
        agy: "",
        codex: "",
        gemini: "",
      },
      direct: {
        vendor: "anthropic", // anthropic | openai | gemini | openrouter
        apiKey: "",
        model: "claude-sonnet-4-20250514",
      },
    };
  }

  _loadState() {
    const def = this._defaultState();
    try {
      const raw = localStorage.getItem(this._storageKey);
      if (!raw) return def;
      const parsed = JSON.parse(raw);
      return {
        ...def,
        ...parsed,
        cliModels: { ...def.cliModels, ...(parsed.cliModels || {}) },
        direct: { ...def.direct, ...(parsed.direct || {}) },
      };
    } catch {
      return def;
    }
  }

  _saveState() {
    try {
      localStorage.setItem(this._storageKey, JSON.stringify(this._state));
    } catch {}
  }

  _providers() {
    const catalog = {
      claude: {
        id: "claude",
        name: "Claude Code",
        shortName: "Claude",
        placeholder: "Ask Claude...",
        accent: "#D97757",
      },
      opencode: {
        id: "opencode",
        name: "OpenCode",
        shortName: "OpenCode",
        placeholder: "Ask OpenCode...",
        accent: "#10B981",
      },
      agy: {
        id: "agy",
        name: "Antigravity",
        shortName: "AGY",
        placeholder: "Ask Antigravity...",
        accent: "#4285F4",
      },
      codex: {
        id: "codex",
        name: "Codex CLI",
        shortName: "Codex",
        placeholder: "Ask Codex...",
        accent: "#10A37F",
      },
      gemini: {
        id: "gemini",
        name: "Gemini CLI",
        shortName: "Gemini",
        placeholder: "Ask Gemini...",
        accent: "#4285F4",
      },
    };

    const bridgeProviders = [];
    if (this._bridgeHealth && Array.isArray(this._bridgeHealth.providers)) {
      // Dynamically show only CLIs actually installed on the user's machine (MCP-connected first)
      const installed = this._bridgeHealth.providers
        .filter((p) => p.available)
        .sort((a, b) => Number(Boolean(b.mcpConfigured)) - Number(Boolean(a.mcpConfigured)));
      for (const bp of installed) {
        const meta = catalog[bp.id] || {
          id: bp.id,
          name: bp.name || bp.id,
          shortName: bp.shortName || bp.id,
          placeholder: bp.placeholder || `Ask ${bp.name || bp.id}...`,
          accent: "#6366F1",
        };
        const activeModel =
          (this._state.cliModels && this._state.cliModels[bp.id]) || bp.configuredModel || "";
        bridgeProviders.push({
          ...meta,
          subtitle: activeModel
            ? `${bp.mcpConfigured ? "MCP" : "CLI"} · ${activeModel}`
            : bp.mcpConfigured
              ? "Local Bridge · Thymer MCP"
              : "Local Bridge · CLI",
          configuredModel: bp.configuredModel || "",
          mcpConfigured: Boolean(bp.mcpConfigured),
          mode: "bridge",
        });
      }
    }

    // Fallback list before bridge health loads or when bridge is offline
    if (bridgeProviders.length === 0) {
      for (const id of ["claude", "opencode", "agy", "codex", "gemini"]) {
        bridgeProviders.push({
          ...catalog[id],
          subtitle: "Local Bridge · Thymer MCP",
          mcpConfigured: false,
          mode: "bridge",
        });
      }
    }

    bridgeProviders.push({
      id: "direct",
      name: "Direct API",
      shortName: "API",
      placeholder: "Ask AI (Direct)...",
      subtitle: `${(this._state.direct.vendor || "anthropic").toUpperCase()} · No bridge needed`,
      accent: "#6366F1",
      mode: "direct",
    });

    return bridgeProviders;
  }

  _currentProvider() {
    const list = this._providers();
    return list.find((p) => p.id === this._state.provider) || list[0];
  }

  _logoSvg(providerId, size = 20) {
    const uid = Math.random().toString(36).slice(2, 7);
    if (providerId === "claude") {
      // Official Anthropic Claude sunburst logo (#D97757)
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757"/>
      </svg>`;
    }
    if (providerId === "opencode") {
      // Official OpenCode geometric square mark
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#111113"/>
        <path fill-rule="evenodd" clip-rule="evenodd" d="M6.5 6.5H17.5V17.5H6.5V6.5ZM9.5 9.5V14.5H14.5V9.5H9.5Z" fill="#F4F4F5"/>
        <rect x="10.8" y="10.8" width="2.4" height="2.4" fill="#9CA3AF"/>
      </svg>`;
    }
    if (providerId === "agy") {
      // Official Google Antigravity logo (embedded transparent PNG — zero SVG clipPath/ID issues)
      return `<img src="data:image/png;base64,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" width="${size}" height="${size}" alt="Antigravity" style="display:block;width:${size}px;height:${size}px;object-fit:contain;flex-shrink:0;pointer-events:none;" />`;
    }
    if (providerId === "codex") {
      // Official OpenAI blossom knot for Codex CLI
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/>
      </svg>`;
    }
    if (providerId === "gemini") {
      // Official Google Gemini 4-point star for Gemini CLI
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="gemcli_g_${uid}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#4285F4"/>
            <stop offset="50%" stop-color="#9B72CB"/>
            <stop offset="100%" stop-color="#D96570"/>
          </linearGradient>
        </defs>
        <path d="M12 2C12.3 7.8 16.2 11.7 22 12C16.2 12.3 12.3 16.2 12 22C11.7 16.2 7.8 12.3 2 12C7.8 11.7 11.7 7.8 12 2Z" fill="url(#gemcli_g_${uid})"/>
      </svg>`;
    }
    // Direct API: render the actual official logo of the selected Direct API lab
    const vendor = (this._state && this._state.direct && this._state.direct.vendor) || "anthropic";
    if (vendor === "openai") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/>
      </svg>`;
    }
    if (vendor === "gemini") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="gem_g_${uid}" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#4285F4"/>
            <stop offset="50%" stop-color="#9B72CB"/>
            <stop offset="100%" stop-color="#D96570"/>
          </linearGradient>
        </defs>
        <path d="M12 2C12.3 7.8 16.2 11.7 22 12C16.2 12.3 12.3 16.2 12 22C11.7 16.2 7.8 12.3 2 12C7.8 11.7 11.7 7.8 12 2Z" fill="url(#gem_g_${uid})"/>
      </svg>`;
    }
    if (vendor === "openrouter") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#6366F1" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 12h6l4-6h6M10 12l4 6h6"/>
        <path d="M17 3l3 3-3 3M17 15l3 3-3 3"/>
      </svg>`;
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="#D97757" aria-hidden="true">
      <path d="M17.304 3.541h-3.672l6.696 16.918H24zm-10.608 0L0 20.459h3.744l1.37-3.553h7.005l1.369 3.553h3.744L10.536 3.541zm-.371 10.223L8.616 7.82l2.291 5.945z"/>
    </svg>`;
  }

  _injectStyles() {
    const existing = document.getElementById("tai-styles");
    if (existing) existing.remove();
    const style = document.createElement("style");
    style.id = "tai-styles";
    style.textContent = `
      :root {
        --tai-glass-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.80) 0%, rgba(246, 248, 252, 0.66) 100%);
        --tai-win-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.86) 0%, rgba(248, 250, 253, 0.78) 100%);
        --tai-glass-border: rgba(255, 255, 255, 0.62);
        --tai-glass-outer-ring: rgba(15, 23, 42, 0.09);
        --tai-glass-highlight: inset 0 1px 0.5px rgba(255, 255, 255, 0.95), inset 0 -1px 1px rgba(15, 23, 42, 0.04);
        --tai-glass-shadow: 0 10px 30px rgba(15, 23, 42, 0.11), 0 2px 6px rgba(15, 23, 42, 0.05), 0 0 0 1px var(--tai-glass-outer-ring);
        --tai-win-shadow: 0 24px 64px rgba(15, 23, 42, 0.18), 0 4px 16px rgba(15, 23, 42, 0.07), 0 0 0 1px var(--tai-glass-outer-ring);
        --tai-sheen: linear-gradient(110deg, transparent 20%, rgba(255, 255, 255, 0.65) 48%, rgba(255, 255, 255, 0.12) 60%, transparent 80%);
        --tai-focus-ring: 0 0 0 2px rgba(99, 102, 241, 0.22);
        --tai-spring: cubic-bezier(0.22, 1, 0.36, 1);
        --tai-spring-bounce: cubic-bezier(0.34, 1.38, 0.64, 1);
        --tai-text: #111827;
        --tai-muted: #6B7280;
        --tai-surface: #FFFFFF;
        --tai-surface-2: rgba(15, 23, 42, 0.05);
        --tai-user-bubble: #111827;
        --tai-user-text: #FFFFFF;
        --tai-ai-bubble: rgba(243, 244, 246, 0.86);
        --tai-divider: rgba(15, 23, 42, 0.07);
        --tai-grip: rgba(15, 23, 42, 0.18);
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --tai-glass-bg: linear-gradient(180deg, rgba(42, 42, 48, 0.78) 0%, rgba(24, 24, 29, 0.68) 100%);
          --tai-win-bg: linear-gradient(180deg, rgba(34, 34, 40, 0.86) 0%, rgba(20, 20, 24, 0.80) 100%);
          --tai-glass-border: rgba(255, 255, 255, 0.16);
          --tai-glass-outer-ring: rgba(0, 0, 0, 0.45);
          --tai-glass-highlight: inset 0 1px 0.5px rgba(255, 255, 255, 0.18), inset 0 -1px 1px rgba(0, 0, 0, 0.25);
          --tai-glass-shadow: 0 14px 36px rgba(0, 0, 0, 0.48), 0 2px 6px rgba(0, 0, 0, 0.3), 0 0 0 1px var(--tai-glass-outer-ring);
          --tai-win-shadow: 0 28px 72px rgba(0, 0, 0, 0.62), 0 4px 16px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.1);
          --tai-sheen: linear-gradient(110deg, transparent 20%, rgba(255, 255, 255, 0.16) 48%, rgba(255, 255, 255, 0.04) 60%, transparent 80%);
          --tai-focus-ring: 0 0 0 2px rgba(129, 140, 248, 0.32);
          --tai-text: #F9FAFB;
          --tai-muted: #9CA3AF;
          --tai-surface: #18181B;
          --tai-surface-2: rgba(255, 255, 255, 0.08);
          --tai-user-bubble: #F9FAFB;
          --tai-user-text: #111827;
          --tai-ai-bubble: rgba(255, 255, 255, 0.08);
          --tai-divider: rgba(255, 255, 255, 0.09);
          --tai-grip: rgba(255, 255, 255, 0.24);
        }
      }
      @keyframes tai-glass-pop {
        from { opacity: 0; transform: translateY(10px) scale(0.96); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes tai-menu-in {
        from { opacity: 0; transform: translateY(8px) scale(0.96); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes tai-pill-in {
        from { opacity: 0; transform: translateY(6px) scale(0.94); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes tai-msg-in {
        from { opacity: 0; transform: translateY(6px) scale(0.985); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes tai-liquid-sheen {
        0% { transform: translateX(-130%); }
        100% { transform: translateX(130%); }
      }
      @media (prefers-reduced-motion: reduce) {
        .tai-root *, .tai-root *::before, .tai-root *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
        }
      }
      .tai-root, .tai-root * {
        box-sizing: border-box;
      }
      .tai-root {
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
        color: var(--tai-text);
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 99990;
      }
      .tai-root.tai-mobile-only {
        display: none;
      }
      @media (max-width: 900px) {
        .tai-root.tai-mobile-only {
          display: block;
        }
      }

      /* Bottom floating pill bar (centered cleanly on page, lifted above Thymer status bar) */
      .tai-bar-wrap {
        position: fixed;
        left: 0;
        right: 0;
        width: 100%;
        bottom: 58px; /* Clean clearance above Thymer desktop status bar at any window width */
        display: flex;
        align-items: flex-end;
        justify-content: center;
        gap: 10px;
        padding: 0 16px;
        pointer-events: none;
        transition: bottom 0.16s ease-out, opacity 0.16s ease, transform 0.16s ease;
        z-index: 99995;
      }
      @media (pointer: coarse) and (max-width: 900px) {
        .tai-bar-wrap {
          bottom: calc(24px + env(safe-area-inset-bottom, 0px));
          gap: 8px;
          padding: 0 12px;
        }
      }
      .tai-bar-wrap.hidden-for-window {
        opacity: 0;
        transform: translateY(14px);
        pointer-events: none;
      }
      .tai-bar-wrap.hidden-for-window * {
        pointer-events: none !important;
      }
      .tai-circle-btn {
        pointer-events: auto;
        width: 40px;
        height: 40px;
        border-radius: 999px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-glass-bg);
        backdrop-filter: blur(26px) saturate(195%);
        -webkit-backdrop-filter: blur(26px) saturate(195%);
        box-shadow: var(--tai-glass-shadow), var(--tai-glass-highlight);
        color: var(--tai-text);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        padding: 0;
        transition: transform 0.2s var(--tai-spring-bounce), box-shadow 0.2s var(--tai-spring);
      }
      @media (min-width: 768px) {
        .tai-circle-btn {
          width: 44px;
          height: 44px;
        }
      }
      .tai-circle-btn:hover {
        transform: translateY(-1px) scale(1.04);
      }
      .tai-circle-btn:active {
        transform: scale(0.92);
      }
      .tai-pill {
        pointer-events: auto;
        position: relative;
        overflow: hidden;
        flex: 1;
        min-width: 0;
        max-width: 500px;
        min-height: 42px;
        border-radius: 999px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-glass-bg);
        backdrop-filter: blur(26px) saturate(195%);
        -webkit-backdrop-filter: blur(26px) saturate(195%);
        box-shadow: var(--tai-glass-shadow), var(--tai-glass-highlight);
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 3px 5px 3px 6px;
        transition: box-shadow 0.22s var(--tai-spring), transform 0.22s var(--tai-spring);
      }
      .tai-pill:focus-within {
        box-shadow: var(--tai-glass-shadow), var(--tai-glass-highlight), var(--tai-focus-ring);
      }
      .tai-pill::before {
        content: "";
        position: absolute;
        inset: 0;
        background: var(--tai-sheen);
        transform: translateX(-130%);
        pointer-events: none;
        opacity: 0;
      }
      .tai-pill.is-working::before {
        opacity: 1;
        animation: tai-liquid-sheen 2.1s ease-in-out infinite;
      }
      @media (min-width: 768px) {
        .tai-pill {
          min-height: 46px;
          gap: 6px;
          padding: 4px 6px 4px 8px;
        }
      }
      .tai-kbd-hint {
        font-size: 11px;
        font-weight: 500;
        color: var(--tai-muted);
        background: var(--tai-surface-2);
        border: 1px solid var(--tai-glass-border);
        border-radius: 6px;
        height: 22px;
        padding: 0 6px;
        margin-right: 2px;
        margin-bottom: 5px;
        user-select: none;
        cursor: pointer;
        flex-shrink: 0;
        display: none;
      }
      .tai-kbd-hint:hover {
        color: var(--tai-text);
      }
      @media (min-width: 768px) {
        .tai-kbd-hint {
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
      }
      .tai-provider-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 34px;
        padding: 0 6px 0 5px;
        border-radius: 999px;
        border: none;
        background: transparent;
        color: var(--tai-text);
        cursor: pointer;
        flex-shrink: 0;
        position: relative;
      }
      .tai-provider-btn:hover {
        background: var(--tai-surface-2);
      }
      .tai-status-dot {
        position: absolute;
        bottom: 4px;
        left: 20px;
        width: 7px;
        height: 7px;
        border-radius: 999px;
        border: 1.5px solid var(--tai-surface);
        background: #9CA3AF;
      }
      .tai-status-dot.online { background: #10B981; }
      .tai-status-dot.offline { background: #EF4444; }
      .tai-input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        color: var(--tai-text);
        font-family: inherit;
        font-size: 16px; /* Prevents iOS auto-zoom on focus */
        line-height: 1.38;
        padding: 5px 2px;
        margin: 0;
        resize: none;
        overflow-y: auto;
        max-height: 112px;
        white-space: pre-wrap;
        word-break: break-word;
        display: block;
      }
      @media (min-width: 768px) {
        .tai-input {
          font-size: 14.5px;
          padding: 5px 2px;
        }
      }
      .tai-pill {
        align-items: flex-end;
      }
      .tai-pill .tai-provider-btn,
      .tai-pill .tai-icon-btn,
      .tai-pill .tai-send-btn {
        margin-bottom: 1px;
      }
      .tai-win-composer-box {
        align-items: flex-end;
      }
      .tai-win-composer-box .tai-provider-btn,
      .tai-win-composer-box .tai-icon-btn,
      .tai-win-composer-box .tai-send-btn {
        margin-bottom: 1px;
      }

      /* Minimal compact circular working indicator above the bottom bar & in window header */
      @keyframes tai-spin {
        to { transform: rotate(360deg); }
      }
      .tai-spinner {
        width: 11px;
        height: 11px;
        border-radius: 999px;
        border: 1.7px solid rgba(107, 114, 128, 0.28);
        border-top-color: var(--tai-text);
        animation: tai-spin 0.72s linear infinite;
        flex-shrink: 0;
        display: inline-block;
      }
      .tai-bar-stack {
        display: flex;
        flex-direction: column;
        align-items: center;
        flex: 1;
        min-width: 0;
        max-width: 500px;
        gap: 5px;
        pointer-events: none;
      }
      .tai-bar-stack .tai-pill {
        width: 100%;
        flex: none;
      }
      .tai-bar-status {
        pointer-events: auto;
        position: relative;
        overflow: hidden;
        display: none;
        align-items: center;
        gap: 6px;
        height: 23px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-glass-bg);
        backdrop-filter: blur(22px) saturate(190%);
        -webkit-backdrop-filter: blur(22px) saturate(190%);
        box-shadow: 0 4px 14px rgba(15, 23, 42, 0.09), var(--tai-glass-highlight);
        font-size: 11px;
        font-weight: 500;
        color: var(--tai-muted);
        cursor: pointer;
        user-select: none;
        transition: transform 0.18s var(--tai-spring-bounce);
      }
      .tai-bar-status:hover {
        transform: translateY(-1px) scale(1.03);
      }
      .tai-bar-status.active {
        display: inline-flex;
        animation: tai-pill-in 0.2s var(--tai-spring) both;
      }
      .tai-bar-status.active::before {
        content: "";
        position: absolute;
        inset: 0;
        background: var(--tai-sheen);
        pointer-events: none;
        animation: tai-liquid-sheen 2s ease-in-out infinite;
      }
      .tai-input::placeholder {
        color: var(--tai-muted);
      }
      .tai-icon-btn {
        width: 32px;
        height: 32px;
        border-radius: 999px;
        border: none;
        background: transparent;
        color: var(--tai-muted);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        padding: 0;
        transition: background 0.12s ease, color 0.12s ease;
      }
      .tai-icon-btn:hover {
        color: var(--tai-text);
        background: var(--tai-surface-2);
      }
      .tai-icon-btn.active-mode {
        color: #6366F1;
        background: rgba(99, 102, 241, 0.14);
      }
      .tai-win-pill-badge.builder {
        background: rgba(99, 102, 241, 0.14);
        color: #6366F1;
      }
      .tai-starter-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        margin-top: 10px;
        padding: 5px 11px;
        border-radius: 999px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-surface-2);
        color: var(--tai-text);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .tai-starter-chip:hover {
        border-color: rgba(99, 102, 241, 0.4);
      }
      .tai-icon-btn.listening {
        color: #EF4444;
        background: rgba(239, 68, 68, 0.14);
      }
      .tai-send-btn {
        width: 32px;
        height: 32px;
        border-radius: 999px;
        border: none;
        background: var(--tai-surface-2);
        color: var(--tai-muted);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        padding: 0;
        transition: background 0.14s ease, color 0.14s ease, transform 0.1s ease;
      }
      .tai-send-btn.ready {
        background: var(--tai-text);
        color: var(--tai-surface);
      }
      .tai-send-btn.streaming {
        background: #EF4444;
        color: #FFFFFF;
      }
      .tai-send-btn:active {
        transform: scale(0.92);
      }

      /* Superwhisper-inspired Draggable & Resizable Floating Chat Window */
      .tai-window {
        pointer-events: auto;
        display: none;
        position: fixed;
        container-type: inline-size;
        contain: layout style;
        width: min(370px, calc(100vw - 24px));
        height: min(410px, 68dvh);
        min-width: 240px;
        min-height: 165px;
        max-width: calc(100vw - 20px);
        max-height: calc(100dvh - 48px);
        background: var(--tai-win-bg);
        backdrop-filter: blur(28px) saturate(185%);
        -webkit-backdrop-filter: blur(28px) saturate(185%);
        border-radius: 18px;
        box-shadow: var(--tai-win-shadow), var(--tai-glass-highlight);
        flex-direction: column;
        overflow: hidden;
        z-index: 99996;
      }
      @container (max-width: 350px) {
        .tai-win-pill-badge {
          display: none !important;
        }
      }
      @container (max-width: 295px) {
        .tai-win-head {
          padding: 12px 8px 8px 10px;
          gap: 4px;
        }
        .tai-win-actions .tai-icon-btn {
          width: 26px;
          height: 26px;
        }
        .tai-win-title {
          gap: 6px;
          font-size: 13px;
        }
      }
      .tai-window.compact .tai-win-pill-badge {
        display: none !important;
      }
      .tai-window.compact {
        width: min(310px, calc(100vw - 24px));
        height: min(230px, 46dvh);
      }
      .tai-window.resizing {
        user-select: none;
        will-change: width, height, left;
        transition: none !important;
      }
      /* Custom smooth edge & corner resize handles */
      .tai-rz {
        position: absolute;
        z-index: 10;
        touch-action: none;
      }
      .tai-rz-b {
        left: 16px;
        right: 16px;
        bottom: 0;
        height: 8px;
        cursor: ns-resize;
      }
      .tai-rz-r {
        top: 16px;
        bottom: 16px;
        right: 0;
        width: 8px;
        cursor: ew-resize;
      }
      .tai-rz-l {
        top: 16px;
        bottom: 16px;
        left: 0;
        width: 8px;
        cursor: ew-resize;
      }
      .tai-rz-br {
        right: 0;
        bottom: 0;
        width: 20px;
        height: 20px;
        cursor: nwse-resize;
        display: flex;
        align-items: flex-end;
        justify-content: flex-end;
        padding: 4px;
        color: var(--tai-muted);
        opacity: 0.55;
      }
      .tai-rz-br:hover {
        opacity: 1;
      }
      .tai-rz-bl {
        left: 0;
        bottom: 0;
        width: 18px;
        height: 18px;
        cursor: nesw-resize;
      }
      .tai-window.compact .tai-win-head {
        padding: 10px 10px 8px 12px;
      }
      .tai-window.compact .tai-messages {
        padding: 10px 12px;
        gap: 8px;
      }
      .tai-window.compact .tai-empty {
        padding: 8px 10px;
        font-size: 12px;
      }
      .tai-window.compact .tai-empty-logo {
        width: 34px;
        height: 34px;
        border-radius: 11px;
        margin-bottom: 6px;
      }
      .tai-window.compact .tai-win-composer {
        padding: 7px 9px 9px;
      }
      @media (max-width: 767px) {
        .tai-window {
          width: calc(100vw - 24px);
          height: min(56dvh, 410px);
          max-height: calc(100dvh - 110px);
        }
        .tai-rz-r, .tai-rz-l, .tai-rz-br, .tai-rz-bl {
          display: none;
        }
      }
      .tai-window.open {
        display: flex;
        animation: tai-glass-pop 0.22s var(--tai-spring) both;
      }
      .tai-window.dragging {
        user-select: none;
        will-change: left, top;
        transition: none !important;
        box-shadow: 0 32px 84px rgba(15, 23, 42, 0.24), 0 0 0 1px rgba(15, 23, 42, 0.12);
      }
      .tai-win-head {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 12px 10px 14px;
        border-bottom: 1px solid var(--tai-divider);
        gap: 8px;
        cursor: grab;
        touch-action: none;
        user-select: none;
      }
      .tai-win-head:active {
        cursor: grabbing;
      }
      .tai-win-grip {
        position: absolute;
        top: 6px;
        left: 50%;
        transform: translateX(-50%);
        width: 36px;
        height: 4px;
        border-radius: 999px;
        background: var(--tai-grip);
        pointer-events: none;
      }
      .tai-win-title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13.5px;
        font-weight: 600;
        flex: 1;
        min-width: 0;
        overflow: hidden;
      }
      .tai-win-title > svg {
        flex-shrink: 0;
      }
      .tai-win-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
      }
      .tai-win-pill-badge {
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        background: var(--tai-surface-2);
        color: var(--tai-muted);
        white-space: nowrap;
        flex-shrink: 0;
      }
      .tai-win-pill-badge.online {
        background: rgba(16, 185, 129, 0.13);
        color: #10B981;
      }
      .tai-win-actions {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
      }
      .tai-messages {
        flex: 1;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .tai-empty {
        margin: auto 0;
        text-align: center;
        padding: 22px 16px;
        color: var(--tai-muted);
        font-size: 13px;
      }
      .tai-empty-logo {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 46px;
        height: 46px;
        border-radius: 15px;
        background: var(--tai-surface-2);
        border: 1px solid var(--tai-glass-border);
        margin-bottom: 10px;
      }
      .tai-msg {
        display: flex;
        flex-direction: column;
        max-width: 88%;
        gap: 4px;
        animation: tai-msg-in 0.18s var(--tai-spring) both;
      }
      .tai-msg.user {
        align-self: flex-end;
      }
      .tai-msg.assistant {
        align-self: flex-start;
      }
      .tai-msg-meta {
        display: flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: var(--tai-muted);
        padding: 0 4px;
      }
      .tai-bubble {
        padding: 10px 13px;
        border-radius: 16px;
        font-size: 13.8px;
        line-height: 1.48;
        word-break: break-word;
      }
      .tai-msg.user .tai-bubble {
        background: var(--tai-user-bubble);
        color: var(--tai-user-text);
        border-bottom-right-radius: 5px;
      }
      .tai-msg.assistant .tai-bubble {
        background: var(--tai-ai-bubble);
        color: var(--tai-text);
        border-bottom-left-radius: 5px;
      }
      .tai-bubble pre {
        background: rgba(0, 0, 0, 0.12);
        padding: 8px 10px;
        border-radius: 8px;
        overflow-x: auto;
        font-size: 12.2px;
        margin: 6px 0;
      }
      .tai-bubble code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12.2px;
      }
      .tai-msg-tools {
        display: flex;
        gap: 6px;
        padding: 0 2px;
      }
      .tai-mini-btn {
        border: none;
        background: transparent;
        color: var(--tai-muted);
        font-size: 11px;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 6px;
      }
      .tai-mini-btn:hover {
        background: var(--tai-surface-2);
        color: var(--tai-text);
      }

      /* Queued messages strip */
      .tai-queue-strip {
        display: none;
        flex-direction: column;
        gap: 4px;
        padding: 7px 12px;
        border-top: 1px solid var(--tai-divider);
        background: rgba(99, 102, 241, 0.05);
      }
      .tai-queue-strip.has-items {
        display: flex;
      }
      .tai-queue-label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10.5px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--tai-muted);
      }
      .tai-queue-item {
        display: flex;
        align-items: center;
        gap: 6px;
        background: var(--tai-surface);
        border: 1px solid var(--tai-glass-border);
        border-radius: 10px;
        padding: 5px 8px;
        font-size: 12.5px;
      }
      .tai-queue-item-text {
        flex: 1;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--tai-text);
      }
      .tai-queue-rm {
        border: none;
        background: transparent;
        color: var(--tai-muted);
        cursor: pointer;
        padding: 0 3px;
        font-size: 13px;
        line-height: 1;
      }
      .tai-queue-rm:hover {
        color: #EF4444;
      }

      /* Integrated Superwhisper-style composer inside floating window */
      .tai-win-composer {
        padding: 10px 12px 12px;
        border-top: 1px solid var(--tai-divider);
        background: rgba(128, 128, 128, 0.03);
      }
      .tai-win-composer-box {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 6px 4px 6px;
        border-radius: 16px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-surface);
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
      }

      /* Provider popover (Liquid Glass) */
      .tai-menu {
        pointer-events: auto;
        position: fixed;
        width: min(310px, calc(100vw - 28px));
        background: var(--tai-win-bg);
        backdrop-filter: blur(28px) saturate(195%);
        -webkit-backdrop-filter: blur(28px) saturate(195%);
        border: 1px solid var(--tai-glass-border);
        border-radius: 20px;
        box-shadow: var(--tai-win-shadow), var(--tai-glass-highlight);
        padding: 8px;
        z-index: 99999;
        display: none;
        transform-origin: bottom left;
      }
      .tai-menu.open {
        display: block;
        animation: tai-menu-in 0.18s var(--tai-spring) both;
      }
      .tai-menu-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 8px 8px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--tai-muted);
      }
      .tai-menu-item {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 10px;
        border-radius: 12px;
        border: none;
        background: transparent;
        color: var(--tai-text);
        text-align: left;
        cursor: pointer;
      }
      .tai-menu-item:hover, .tai-menu-item.active {
        background: var(--tai-surface-2);
      }
      .tai-menu-item-text {
        flex: 1;
        min-width: 0;
      }
      .tai-menu-item-name {
        font-size: 13.5px;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .tai-menu-item-sub {
        font-size: 11.5px;
        color: var(--tai-muted);
        margin-top: 1px;
      }
      .tai-badge {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(16, 185, 129, 0.14);
        color: #10B981;
      }
      .tai-badge.warn {
        background: rgba(239, 68, 68, 0.14);
        color: #EF4444;
      }
      .tai-menu-footer {
        border-top: 1px solid var(--tai-divider);
        margin-top: 6px;
        padding-top: 6px;
        display: flex;
        gap: 6px;
      }
      .tai-menu-foot-btn {
        flex: 1;
        border: none;
        background: var(--tai-surface-2);
        color: var(--tai-text);
        font-size: 12px;
        font-weight: 500;
        padding: 7px 10px;
        border-radius: 10px;
        cursor: pointer;
      }

      /* Settings view */
      .tai-settings {
        flex: 1;
        padding: 14px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .tai-settings-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-surface-2);
      }
      .tai-settings-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .tai-settings-card-title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13px;
        font-weight: 600;
      }
      .tai-model-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 500;
        color: var(--tai-text);
        background: var(--tai-surface);
        border: 1px solid var(--tai-glass-border);
        border-radius: 8px;
        padding: 5px 9px;
      }
      .tai-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .tai-field label {
        font-size: 12px;
        font-weight: 600;
        color: var(--tai-muted);
      }
      .tai-field input, .tai-field select {
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-surface-2);
        color: var(--tai-text);
        border-radius: 10px;
        padding: 8px 10px;
        font-size: 13.5px;
        outline: none;
      }
      .tai-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 13px;
      }
      .tai-btn-primary {
        border: none;
        background: var(--tai-text);
        color: var(--tai-surface);
        padding: 9px 14px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .tai-btn-secondary {
        border: 1px solid var(--tai-glass-border);
        background: var(--tai-surface-2);
        color: var(--tai-text);
        padding: 8px 12px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      /* =====================================================================
         MOBILE-ONLY OVERRIDES (.tai-is-mobile)
         Completely isolated from Desktop / Web so desktop HUD & bar stay 100% untouched.
         Matches native iOS single-pill bottom bar + full-screen chat sheet.
         ===================================================================== */
      .tai-root.tai-is-mobile .tai-bar-wrap {
        left: 0;
        right: 0;
        width: 100%;
        padding: 0 70px 0 12px; /* Aligns cleanly beside Thymer Mobile's native bottom-right + button */
        gap: 0;
        bottom: calc(4px + env(safe-area-inset-bottom, 0px));
      }
      .tai-root.tai-is-mobile.tai-mobile-sidebar-open .tai-bar-wrap {
        opacity: 0;
        transform: translateY(16px);
        pointer-events: none;
      }
      .tai-root.tai-is-mobile.tai-mobile-sidebar-open .tai-bar-wrap * {
        pointer-events: none !important;
      }
      .tai-root.tai-is-mobile .tai-circle-btn {
        display: none !important;
      }
      .tai-root.tai-is-mobile .tai-bar-stack {
        max-width: none;
        width: 100%;
      }
      .tai-root.tai-is-mobile .tai-pill {
        width: 100%;
        max-width: none;
        min-height: 46px;
        padding: 4px 7px 4px 9px;
        gap: 6px;
        border-radius: 999px;
      }
      .tai-root.tai-is-mobile .tai-kbd-hint {
        display: none !important;
      }
      .tai-root.tai-is-mobile .tai-input {
        font-size: 16px;
        line-height: 22px;
        min-height: 34px;
        padding: 6px 2px;
      }
      .tai-root.tai-is-mobile .tai-icon-btn,
      .tai-root.tai-is-mobile .tai-send-btn {
        width: 34px;
        height: 34px;
      }
      .tai-root.tai-is-mobile .tai-window {
        position: fixed;
        inset: 0 !important;
        left: 0 !important;
        top: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        width: 100vw !important;
        height: 100dvh;
        max-width: 100vw !important;
        max-height: 100dvh;
        min-width: 0 !important;
        min-height: 0 !important;
        border-radius: 0 !important;
        background: var(--tai-surface);
        box-shadow: none;
      }
      .tai-root.tai-is-mobile .tai-win-grip,
      .tai-root.tai-is-mobile .tai-rz,
      .tai-root.tai-is-mobile #tai-btn-compact {
        display: none !important;
      }
      .tai-root.tai-is-mobile .tai-win-head {
        cursor: default;
        padding: calc(12px + env(safe-area-inset-top, 0px)) 14px 12px 14px;
        background: var(--tai-glass-bg);
        backdrop-filter: blur(22px) saturate(180%);
        -webkit-backdrop-filter: blur(22px) saturate(180%);
      }
      .tai-root.tai-is-mobile .tai-win-title {
        font-size: 15px;
      }
      .tai-root.tai-is-mobile .tai-messages {
        padding: 16px 16px 12px;
        gap: 14px;
      }
      .tai-root.tai-is-mobile .tai-bubble {
        font-size: 15px;
        padding: 11px 14px;
      }
      .tai-root.tai-is-mobile .tai-win-composer {
        padding: 10px 14px calc(14px + env(safe-area-inset-bottom, 0px));
        background: var(--tai-surface);
      }
      .tai-root.tai-is-mobile .tai-win-composer-box {
        border-radius: 26px;
        padding: 5px 8px 5px 10px;
        min-height: 48px;
      }
      .tai-root.tai-is-mobile .tai-menu {
        left: 16px !important;
        right: 16px !important;
        width: auto !important;
        bottom: calc(76px + env(safe-area-inset-bottom, 0px)) !important;
        border-radius: 20px;
      }
    `;
    document.head.appendChild(style);
  }

  _mountUI() {
    const existingRoot = document.getElementById("tai-root");
    if (existingRoot) existingRoot.remove();

    const root = document.createElement("div");
    root.id = "tai-root";
    root.className = `tai-root${this._state.mobileOnly ? " tai-mobile-only" : ""}${this._isTouchMobile() ? " tai-is-mobile" : ""}`;

    // Draggable Floating Chat Window (Superwhisper-inspired)
    const win = document.createElement("div");
    win.className = "tai-window";
    win.id = "tai-window";
    win.innerHTML = `
      <div class="tai-win-head" id="tai-win-head">
        <div class="tai-win-grip"></div>
        <div class="tai-win-title" id="tai-win-title"></div>
        <div class="tai-win-actions">
          <button class="tai-icon-btn" id="tai-btn-plugin-mode" title="Build Thymer Plugin mode">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.315 8.685a.98.98 0 0 1 .837-.276c.47.07.802.48.968.925a2.501 2.501 0 1 0 3.214-3.214c-.446-.166-.855-.497-.925-.968a.979.979 0 0 1 .276-.837l1.61-1.61a2.404 2.404 0 0 1 1.705-.707 2.402 2.402 0 0 1 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"/></svg>
          </button>
          <button class="tai-icon-btn" id="tai-btn-compact" title="Shrink / Expand">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
          <button class="tai-icon-btn" id="tai-btn-new-chat" title="New thread">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <button class="tai-icon-btn" id="tai-btn-settings" title="Settings">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </button>
          <button class="tai-icon-btn" id="tai-btn-close" title="Close (⌘T)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
        </div>
      </div>
      <div class="tai-messages" id="tai-messages"></div>
      <div class="tai-settings" id="tai-settings" style="display:none"></div>
      <div class="tai-queue-strip" id="tai-queue-strip"></div>
      <div class="tai-win-composer" id="tai-win-composer">
        <div class="tai-win-composer-box">
          <button class="tai-provider-btn" id="tai-win-provider-btn" title="Switch AI Provider"></button>
          <textarea class="tai-input" id="tai-win-input" rows="1" autocomplete="off" enterkeyhint="send"></textarea>
          <button class="tai-icon-btn" id="tai-win-mic" title="Voice input">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 19v3"/></svg>
          </button>
          <button class="tai-send-btn" id="tai-win-send" title="Send">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
          </button>
        </div>
      </div>
      <div class="tai-rz tai-rz-b" data-rz="b"></div>
      <div class="tai-rz tai-rz-r" data-rz="r"></div>
      <div class="tai-rz tai-rz-l" data-rz="l"></div>
      <div class="tai-rz tai-rz-bl" data-rz="bl"></div>
      <div class="tai-rz tai-rz-br" data-rz="br">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M9 1L1 9M9 5L5 9"/></svg>
      </div>
    `;

    // Provider switcher menu
    const menu = document.createElement("div");
    menu.className = "tai-menu";
    menu.id = "tai-menu";

    // Bottom floating pill bar (when floating window is closed)
    const barWrap = document.createElement("div");
    barWrap.className = "tai-bar-wrap";
    barWrap.id = "tai-bar-wrap";
    barWrap.innerHTML = `
      <button class="tai-circle-btn" id="tai-btn-search" title="Search Thymer (⌘K)">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      </button>
      <div class="tai-bar-stack">
        <div class="tai-bar-status" id="tai-bar-status" title="Open active chat (⌘T)"></div>
        <div class="tai-pill">
          <button class="tai-provider-btn" id="tai-provider-btn" title="Switch AI Provider"></button>
          <textarea class="tai-input" id="tai-input" rows="1" autocomplete="off" enterkeyhint="send"></textarea>
          <span class="tai-kbd-hint" id="tai-kbd-toggle" title="Open floating chat (⌘T)">⌘T</span>
          <button class="tai-icon-btn" id="tai-btn-mic" title="Voice input">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 19v3"/></svg>
          </button>
          <button class="tai-send-btn" id="tai-btn-send" title="Send">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
          </button>
        </div>
      </div>
      <button class="tai-circle-btn" id="tai-btn-note" title="Open Today's Journal">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
      </button>
    `;

    root.appendChild(win);
    root.appendChild(menu);
    root.appendChild(barWrap);
    document.body.appendChild(root);

    this._els = {
      root,
      win,
      winHead: win.querySelector("#tai-win-head"),
      winTitle: win.querySelector("#tai-win-title"),
      winQueueStrip: win.querySelector("#tai-queue-strip"),
      winComposer: win.querySelector("#tai-win-composer"),
      winProviderBtn: win.querySelector("#tai-win-provider-btn"),
      winInput: win.querySelector("#tai-win-input"),
      winMicBtn: win.querySelector("#tai-win-mic"),
      winSendBtn: win.querySelector("#tai-win-send"),
      menu,
      barWrap,
      barStatus: barWrap.querySelector("#tai-bar-status"),
      messages: win.querySelector("#tai-messages"),
      settings: win.querySelector("#tai-settings"),
      providerBtn: barWrap.querySelector("#tai-provider-btn"),
      input: barWrap.querySelector("#tai-input"),
      micBtn: barWrap.querySelector("#tai-btn-mic"),
      sendBtn: barWrap.querySelector("#tai-btn-send"),
      searchBtn: barWrap.querySelector("#tai-btn-search"),
      noteBtn: barWrap.querySelector("#tai-btn-note"),
      pluginModeBtn: win.querySelector("#tai-btn-plugin-mode"),
      compactBtn: win.querySelector("#tai-btn-compact"),
      newChatBtn: win.querySelector("#tai-btn-new-chat"),
      settingsBtn: win.querySelector("#tai-btn-settings"),
      closeBtn: win.querySelector("#tai-btn-close"),
    };

    // Outside click closes provider menu
    this._onDocClick = (e) => {
      if (this._menuOpen && this._els && !this._els.menu.contains(e.target) && !this._els.providerBtn.contains(e.target) && !this._els.winProviderBtn.contains(e.target)) {
        this._closeMenu();
      }
    };
    document.addEventListener("click", this._onDocClick);

    // Dragging the floating window via its header + resizing via edges/corners
    this._bindWindowDrag();
    this._bindWindowResize();

    // Provider switchers (both bar and floating window)
    this._els.providerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._toggleMenu("bar");
    });
    this._els.winProviderBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._toggleMenu("window");
    });

    // Inputs & send buttons (bar + floating window stay in sync + auto-wrap height)
    this._els.input.addEventListener("input", () => {
      this._els.winInput.value = this._els.input.value;
      this._autoResizeInputs();
      this._syncSendButtons();
    });
    this._els.winInput.addEventListener("input", () => {
      this._els.input.value = this._els.winInput.value;
      this._autoResizeInputs();
      this._syncSendButtons();
    });
    this._els.barStatus.addEventListener("click", () => this._openDrawer(true));
    const kbdToggle = this._els.barWrap.querySelector("#tai-kbd-toggle");
    if (kbdToggle) kbdToggle.addEventListener("click", () => this._toggleDrawer());

    const onKeyDownInput = (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this._handleSend();
      }
    };
    this._els.input.addEventListener("keydown", onKeyDownInput);
    this._els.winInput.addEventListener("keydown", onKeyDownInput);

    const onSendClick = () => {
      const hasText = (this._drawerOpen ? this._els.winInput.value : this._els.input.value).trim().length > 0;
      if (this._streaming && !hasText) this._cancelStream();
      else this._handleSend();
    };
    this._els.sendBtn.addEventListener("click", onSendClick);
    this._els.winSendBtn.addEventListener("click", onSendClick);

    this._els.micBtn.addEventListener("click", () => this._toggleVoice());
    this._els.winMicBtn.addEventListener("click", () => this._toggleVoice());
    this._els.searchBtn.addEventListener("click", () => this._triggerSearch());
    this._els.noteBtn.addEventListener("click", () => this._openTodayJournal());
    this._els.pluginModeBtn.addEventListener("click", () => {
      this._pluginBuilderMode = !this._pluginBuilderMode;
      this._els.pluginModeBtn.classList.toggle("active-mode", this._pluginBuilderMode);
      this._renderProviderButtons();
      this._renderWindowHeader();
      if (this._messages.length === 0 && !this._settingsOpen) this._renderWindowBody();
      this._els.winInput.focus();
    });
    this._els.compactBtn.addEventListener("click", () => {
      this._state.compact = !this._state.compact;
      this._els.win.classList.toggle("compact", this._state.compact);
      if (this._state.compact) {
        this._els.win.style.width = "";
        this._els.win.style.height = "";
      } else if (this._state.windowSize && window.innerWidth >= 768) {
        this._els.win.style.width = `${this._state.windowSize.w}px`;
        this._els.win.style.height = `${this._state.windowSize.h}px`;
      } else {
        this._els.win.style.width = "";
        this._els.win.style.height = "";
      }
      this._saveState();
      this._syncCompactButton();
    });
    if (this._state.compact) {
      this._els.win.classList.add("compact");
    } else if (this._state.windowSize && window.innerWidth >= 768) {
      this._els.win.style.width = `${this._state.windowSize.w}px`;
      this._els.win.style.height = `${this._state.windowSize.h}px`;
    }
    this._syncCompactButton();
    // Window size is persisted once on pointerup in _bindWindowResize (no per-frame ResizeObserver overhead)
    this._els.newChatBtn.addEventListener("click", () => {
      this._messages = [];
      this._queue = [];
      this._settingsOpen = false;
      this._renderQueue();
      this._renderWindowBody();
      this._els.winInput.focus();
    });
    this._els.settingsBtn.addEventListener("click", () => {
      this._settingsOpen = !this._settingsOpen;
      if (this._settingsOpen) this._checkBridgeHealth();
      this._renderWindowBody();
    });
    this._els.closeBtn.addEventListener("click", () => this._closeDrawer());

    this._renderProviderButtons();
    this._renderMenu();
    this._renderWindowHeader();
    this._renderWindowBody();
    this._syncSendButtons();
  }

  _unmountUI() {
    if (this._streamRaf) {
      cancelAnimationFrame(this._streamRaf);
      this._streamRaf = null;
    }
    if (this._onDocClick) {
      document.removeEventListener("click", this._onDocClick);
      this._onDocClick = null;
    }
    const root = document.getElementById("tai-root");
    if (root) root.remove();
    const styles = document.getElementById("tai-styles");
    if (styles) styles.remove();
    this._els = null;
  }

  _syncCompactButton() {
    if (!this._els || !this._els.compactBtn) return;
    const isCompact = Boolean(this._state.compact);
    this._els.compactBtn.title = isCompact ? "Expand window" : "Shrink window";
    this._els.compactBtn.innerHTML = isCompact
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  }

  _bindHotkeys() {
    this._onGlobalKeydown = (e) => {
      // Cmd+T (macOS) or Ctrl+T toggles the floating AI chat window
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        e.stopPropagation();
        this._toggleDrawer();
        return;
      }
      if (e.key === "Escape") {
        if (this._menuOpen) {
          this._closeMenu();
        } else if (this._drawerOpen) {
          this._closeDrawer();
        }
      }
    };
    window.addEventListener("keydown", this._onGlobalKeydown, true);
  }

  _unbindHotkeys() {
    if (this._onGlobalKeydown) {
      window.removeEventListener("keydown", this._onGlobalKeydown, true);
      this._onGlobalKeydown = null;
    }
  }

  _bindWindowDrag() {
    const head = this._els.winHead;
    const win = this._els.win;

    head.addEventListener("dblclick", (e) => {
      if (e.target.closest("button")) return;
      this._state.windowPos = null;
      this._saveState();
      this._positionWindow();
    });

    head.addEventListener("pointerdown", (e) => {
      if (this._isTouchMobile() || e.target.closest("button")) return;
      const rect = win.getBoundingClientRect();
      this._drag = {
        pointerId: e.pointerId,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
      };
      win.classList.add("dragging");
      try { head.setPointerCapture(e.pointerId); } catch {}
    });

    head.addEventListener("pointermove", (e) => {
      if (!this._drag || e.pointerId !== this._drag.pointerId) return;
      const rect = win.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);
      const x = Math.min(maxX, Math.max(8, e.clientX - this._drag.offsetX));
      const y = Math.min(maxY, Math.max(8, e.clientY - this._drag.offsetY));
      win.style.left = `${x}px`;
      win.style.top = `${y}px`;
      win.style.bottom = "auto";
      win.style.right = "auto";
      this._state.windowPos = { x, y };
      if (this._menuOpen) this._positionMenu();
    });

    const endDrag = (e) => {
      if (!this._drag || e.pointerId !== this._drag.pointerId) return;
      win.classList.remove("dragging");
      try { head.releasePointerCapture(e.pointerId); } catch {}
      this._drag = null;
      this._saveState();
    };
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);
  }

  _bindWindowResize() {
    const win = this._els.win;
    const handles = win.querySelectorAll("[data-rz]");

    handles.forEach((handle) => {
      const dir = handle.getAttribute("data-rz");
      let rz = null;

      handle.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = win.getBoundingClientRect();
        // Smoothly exit compact mode if user starts manually resizing
        if (this._state.compact) {
          this._state.compact = false;
          win.classList.remove("compact");
          this._syncCompactButton();
        }
        // Pin current geometry explicitly before resizing
        win.style.left = `${rect.left}px`;
        win.style.top = `${rect.top}px`;
        win.style.width = `${rect.width}px`;
        win.style.height = `${rect.height}px`;
        win.style.right = "auto";
        win.style.bottom = "auto";
        win.classList.add("resizing");

        rz = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startL: rect.left,
          startT: rect.top,
          startW: rect.width,
          startH: rect.height,
        };
        try { handle.setPointerCapture(e.pointerId); } catch {}
      });

      handle.addEventListener("pointermove", (e) => {
        if (!rz || e.pointerId !== rz.pointerId) return;
        const dx = e.clientX - rz.startX;
        const dy = e.clientY - rz.startY;
        const minW = 240;
        const minH = 165;
        const maxW = window.innerWidth - 20;
        const maxH = window.innerHeight - 28;

        let newW = rz.startW;
        let newH = rz.startH;
        let newL = rz.startL;

        if (dir.includes("r")) {
          newW = Math.min(maxW - rz.startL, Math.max(minW, rz.startW + dx));
        }
        if (dir.includes("l")) {
          const proposedW = Math.min(maxW, Math.max(minW, rz.startW - dx));
          const deltaW = proposedW - rz.startW;
          newL = Math.max(8, rz.startL - deltaW);
          newW = rz.startL + rz.startW - newL;
        }
        if (dir.includes("b")) {
          newH = Math.min(maxH - rz.startT, Math.max(minH, rz.startH + dy));
        }

        win.style.left = `${Math.round(newL)}px`;
        win.style.width = `${Math.round(newW)}px`;
        win.style.height = `${Math.round(newH)}px`;
        this._state.windowPos = { x: Math.round(newL), y: Math.round(rz.startT) };
        this._state.windowSize = { w: Math.round(newW), h: Math.round(newH) };
        if (this._menuOpen) this._positionMenu();
      });

      const endResize = (e) => {
        if (!rz || e.pointerId !== rz.pointerId) return;
        win.classList.remove("resizing");
        try { handle.releasePointerCapture(e.pointerId); } catch {}
        rz = null;
        this._saveState();
      };
      handle.addEventListener("pointerup", endResize);
      handle.addEventListener("pointercancel", endResize);
    });
  }

  _positionWindow() {
    if (!this._els) return;
    if (this._isTouchMobile()) return; // Full-screen sheet handled cleanly by .tai-is-mobile CSS
    const win = this._els.win;
    const rect = win.getBoundingClientRect();
    const w = rect.width || Math.min(440, window.innerWidth - 24);
    const h = rect.height || Math.min(520, window.innerHeight * 0.72);

    if (this._state.windowPos && typeof this._state.windowPos.x === "number") {
      const x = Math.min(Math.max(8, window.innerWidth - w - 8), Math.max(8, this._state.windowPos.x));
      const y = Math.min(Math.max(8, window.innerHeight - h - 8), Math.max(8, this._state.windowPos.y));
      win.style.left = `${x}px`;
      win.style.top = `${y}px`;
      win.style.bottom = "auto";
      win.style.right = "auto";
      return;
    }

    // Default: neatly centered in the middle of the page
    const x = Math.max(12, Math.round((window.innerWidth - w) / 2));
    const y = Math.max(24, Math.round((window.innerHeight - h) / 2));
    win.style.left = `${x}px`;
    win.style.top = `${y}px`;
    win.style.bottom = "auto";
    win.style.right = "auto";
  }

  _positionMenu() {
    if (!this._els || !this._menuOpen) return;
    const anchor = this._menuAnchor === "window" ? this._els.winProviderBtn : this._els.providerBtn;
    const rect = anchor.getBoundingClientRect();
    const menu = this._els.menu;
    const menuW = Math.min(310, window.innerWidth - 28);
    const left = Math.min(window.innerWidth - menuW - 14, Math.max(14, rect.left));
    const bottom = Math.max(14, window.innerHeight - rect.top + 10);
    menu.style.left = `${left}px`;
    menu.style.bottom = `${bottom}px`;
    menu.style.top = "auto";
  }

  _bindViewport() {
    this._onWindowResize = () => {
      const mobile = this._isTouchMobile();
      if (this._els) {
        this._els.root.classList.toggle("tai-is-mobile", mobile);
        if (!mobile) {
          // Never leave a stale mobile inline bottom override on desktop
          this._els.barWrap.style.bottom = "";
          this._els.win.style.height = "";
        }
      }
      if (this._drawerOpen) this._positionWindow();
      if (this._menuOpen) this._positionMenu();
    };
    window.addEventListener("resize", this._onWindowResize);

    if (!window.visualViewport) return;
    this._onViewportChange = () => {
      if (!this._els) return;
      if (!this._isTouchMobile()) {
        this._els.barWrap.style.bottom = "";
        this._els.win.style.height = "";
        return;
      }
      const vv = window.visualViewport;
      const keyboardHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      this._els.barWrap.style.bottom = keyboardHeight > 40 ? `${keyboardHeight + 10}px` : "";
      if (this._drawerOpen) {
        this._els.win.style.height = keyboardHeight > 40 ? `${vv.height}px` : "";
      }
      if (this._menuOpen) this._positionMenu();
    };
    window.visualViewport.addEventListener("resize", this._onViewportChange);
    window.visualViewport.addEventListener("scroll", this._onViewportChange);
  }

  _isTouchMobile() {
    try {
      const isCoarse = window.matchMedia("(pointer: coarse)").matches;
      const isMobileUA = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");
      return (isCoarse || isMobileUA) && window.innerWidth <= 900;
    } catch {
      return false;
    }
  }

  _isMobileSidebarOpen() {
    if (!this._isTouchMobile()) return false;
    try {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const candidates = document.querySelectorAll(
        'aside, nav, [class*="sidebar"], [class*="Sidebar"], [class*="drawer"], [class*="Drawer"]'
      );
      for (const el of candidates) {
        if (!el || el.offsetWidth === 0 || el.offsetHeight === 0 || el.closest("#tai-root")) continue;
        const rect = el.getBoundingClientRect();
        if (
          rect.width >= 180 &&
          rect.width <= vw * 0.94 &&
          rect.height >= vh * 0.6 &&
          rect.left >= -24 &&
          rect.right >= 160
        ) {
          const style = window.getComputedStyle(el);
          if (style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) >= 0.05) {
            return true;
          }
        }
      }
    } catch {}
    return false;
  }

  _syncMobileSidebarVisibility() {
    if (!this._els || !this._isTouchMobile()) return;
    const open = !this._drawerOpen && this._isMobileSidebarOpen();
    this._els.root.classList.toggle("tai-mobile-sidebar-open", open);
    if (open && this._menuOpen) this._closeMenu();
  }

  _bindMobileSidebarWatch() {
    this._unbindMobileSidebarWatch();
    // Never attach a document-wide MutationObserver on desktop
    if (!this._isTouchMobile()) return;
    const scheduleSync = () => {
      if (this._sbTimer) return;
      this._sbTimer = setTimeout(() => {
        this._sbTimer = null;
        this._syncMobileSidebarVisibility();
      }, 140);
    };
    this._sbObserver = new MutationObserver(scheduleSync);
    try {
      this._sbObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "aria-hidden", "data-state"],
      });
    } catch {}
    this._sbTouchListener = () => setTimeout(scheduleSync, 120);
    document.addEventListener("click", this._sbTouchListener, true);
    document.addEventListener("transitionend", scheduleSync, true);
    this._syncMobileSidebarVisibility();
  }

  _unbindMobileSidebarWatch() {
    if (this._sbObserver) {
      try { this._sbObserver.disconnect(); } catch {}
      this._sbObserver = null;
    }
    if (this._sbTouchListener) {
      document.removeEventListener("click", this._sbTouchListener, true);
      this._sbTouchListener = null;
    }
    if (this._sbTimer) {
      clearTimeout(this._sbTimer);
      this._sbTimer = null;
    }
  }

  _unbindViewport() {
    if (this._onWindowResize) {
      window.removeEventListener("resize", this._onWindowResize);
      this._onWindowResize = null;
    }
    if (window.visualViewport && this._onViewportChange) {
      window.visualViewport.removeEventListener("resize", this._onViewportChange);
      window.visualViewport.removeEventListener("scroll", this._onViewportChange);
    }
  }

  _renderProviderButtons() {
    if (!this._els) return;
    const p = this._currentProvider();
    let dotClass = "";
    if (p.mode === "bridge" && this._bridgeHealth) {
      dotClass = this._bridgeHealth.ok ? " online" : " offline";
    } else if (p.mode === "direct") {
      dotClass = this._state.direct.apiKey ? " online" : "";
    }
    const makeBtnHtml = () => `
      ${this._logoSvg(p.id, 20)}
      <span class="tai-status-dot${dotClass}"></span>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.65"><path d="M6 9l6 6 6-6"/></svg>
    `;
    this._els.providerBtn.innerHTML = makeBtnHtml();
    this._els.winProviderBtn.innerHTML = makeBtnHtml();
    this._els.input.placeholder = p.placeholder;
    this._els.winInput.placeholder = this._pluginBuilderMode
      ? "Build a Thymer plugin..."
      : p.placeholder;
  }

  _renderMenu() {
    if (!this._els) return;
    const bridgeOk = Boolean(this._bridgeHealth && this._bridgeHealth.ok);
    const mcpOk = Boolean(this._bridgeHealth && this._bridgeHealth.thymerMcpOnline);

    const itemsHtml = this._providers()
      .map((p) => {
        const active = p.id === this._state.provider ? " active" : "";
        let badge = "";
        if (p.mode === "bridge") {
          if (this._bridgeHealth === null) {
            badge = "";
          } else if (bridgeOk && mcpOk && p.mcpConfigured) {
            badge = `<span class="tai-badge">MCP</span>`;
          } else if (bridgeOk) {
            badge = `<span class="tai-badge">CLI</span>`;
          } else {
            badge = `<span class="tai-badge warn">Offline</span>`;
          }
        } else if (this._state.direct.apiKey) {
          badge = `<span class="tai-badge">Ready</span>`;
        }
        return `
          <button class="tai-menu-item${active}" data-provider="${p.id}">
            ${this._logoSvg(p.id, 22)}
            <div class="tai-menu-item-text">
              <div class="tai-menu-item-name">${p.name} ${badge}</div>
              <div class="tai-menu-item-sub">${p.subtitle}</div>
            </div>
            ${active ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>` : ""}
          </button>
        `;
      })
      .join("");

    this._els.menu.innerHTML = `
      <div class="tai-menu-header">
        <span>Select AI Provider</span>
        <span>${bridgeOk ? "Mac Online" : "Mac Offline"}</span>
      </div>
      ${itemsHtml}
      <div class="tai-menu-footer">
        <button class="tai-menu-foot-btn" id="tai-menu-open-chat">${this._drawerOpen ? "Hide Window (⌘T)" : "Open Window (⌘T)"}</button>
        <button class="tai-menu-foot-btn" id="tai-menu-open-settings">Settings</button>
      </div>
    `;

    this._els.menu.querySelectorAll("[data-provider]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._state.provider = btn.getAttribute("data-provider");
        this._saveState();
        this._renderProviderButtons();
        this._renderMenu();
        this._renderWindowHeader();
        if (this._messages.length === 0 && !this._settingsOpen) {
          this._renderWindowBody();
        }
        this._closeMenu();
        (this._drawerOpen ? this._els.winInput : this._els.input).focus();
      });
    });

    this._els.menu.querySelector("#tai-menu-open-chat").addEventListener("click", () => {
      this._closeMenu();
      this._toggleDrawer();
    });
    this._els.menu.querySelector("#tai-menu-open-settings").addEventListener("click", () => {
      this._closeMenu();
      this._settingsOpen = true;
      this._openDrawer(false);
    });
  }

  _toggleMenu(anchor = "bar") {
    if (this._menuOpen && this._menuAnchor === anchor) {
      this._closeMenu();
      return;
    }
    this._menuAnchor = anchor;
    this._menuOpen = true;
    this._renderMenu();
    this._els.menu.classList.add("open");
    this._positionMenu();
    this._checkBridgeHealth();
  }

  _closeMenu() {
    this._menuOpen = false;
    if (this._els) this._els.menu.classList.remove("open");
  }

  _toggleDrawer() {
    if (this._drawerOpen) {
      this._closeDrawer();
    } else {
      this._settingsOpen = false;
      this._openDrawer(true);
    }
  }

  _openDrawer(focusInput = false) {
    if (!this._els) return;
    this._drawerOpen = true;
    this._unreadReply = false;
    this._els.win.classList.add("open");
    this._els.barWrap.classList.add("hidden-for-window");
    this._positionWindow();
    this._renderWindowHeader();
    this._renderWindowBody();
    if (focusInput) {
      setTimeout(() => this._els && this._els.winInput.focus(), 40);
    }
  }

  _closeDrawer() {
    this._drawerOpen = false;
    this._settingsOpen = false;
    this._closeMenu();
    if (this._els) {
      this._els.win.classList.remove("open");
      this._els.barWrap.classList.remove("hidden-for-window");
      if (!this._isTouchMobile()) {
        this._els.barWrap.style.bottom = "";
      }
    }
  }

  _renderWindowHeader() {
    if (!this._els) return;
    const p = this._currentProvider();
    const bridgeOk = Boolean(this._bridgeHealth && this._bridgeHealth.ok);
    const mcpOk = Boolean(this._bridgeHealth && this._bridgeHealth.thymerMcpOnline);
    const badgeText =
      p.mode === "direct"
        ? (this._state.direct.vendor || "api").toUpperCase()
        : bridgeOk && mcpOk
          ? "MCP"
          : bridgeOk
            ? "Bridge"
            : "Offline";
    const badgeCls =
      (p.mode === "bridge" && bridgeOk) || (p.mode === "direct" && this._state.direct.apiKey)
        ? " online"
        : "";
    this._els.winTitle.innerHTML = `
      ${this._logoSvg(p.id, 18)}
      <span class="tai-win-name">${this._settingsOpen ? "AI Chat Settings" : p.name}</span>
      ${this._settingsOpen ? "" : this._pluginBuilderMode ? `<span class="tai-win-pill-badge builder">Plugin Builder</span>` : `<span class="tai-win-pill-badge${badgeCls}">${badgeText}</span>`}
      ${this._streaming && !this._settingsOpen ? `<span class="tai-spinner" title="Working..."></span>` : ""}
    `;
    this._renderBarStatus();
  }

  _renderBarStatus() {
    if (!this._els || !this._els.barStatus) return;
    const pill = this._els.barWrap && this._els.barWrap.querySelector(".tai-pill");
    if (pill) pill.classList.toggle("is-working", Boolean(this._streaming));
    if (this._streaming || this._queue.length > 0) {
      const qText = this._queue.length > 0 ? ` · ${this._queue.length} queued` : "";
      this._els.barStatus.classList.add("active");
      this._els.barStatus.innerHTML = `<span class="tai-spinner"></span><span>Working${qText}</span>`;
      return;
    }
    if (this._unreadReply && !this._drawerOpen) {
      this._els.barStatus.classList.add("active");
      this._els.barStatus.innerHTML = `<span style="color:#10B981;font-weight:700">✓</span><span>Reply ready · Open</span>`;
      return;
    }
    this._els.barStatus.classList.remove("active");
    this._els.barStatus.innerHTML = "";
  }

  _autoResizeInputs() {
    if (!this._els) return;
    for (const el of [this._els.input, this._els.winInput]) {
      if (!el) continue;
      el.style.height = "auto";
      el.style.height = `${Math.min(112, el.scrollHeight)}px`;
    }
  }

  _renderWindowBody() {
    if (!this._els) return;
    this._renderWindowHeader();
    this._renderQueue();
    if (this._settingsOpen) {
      this._els.messages.style.display = "none";
      this._els.winComposer.style.display = "none";
      this._els.settings.style.display = "flex";
      this._renderSettings();
      return;
    }

    this._els.settings.style.display = "none";
    this._els.messages.style.display = "flex";
    this._els.winComposer.style.display = "block";

    if (this._messages.length === 0) {
      const p = this._currentProvider();
      this._els.messages.innerHTML = `
        <div class="tai-empty">
          <div class="tai-empty-logo">${this._logoSvg(p.id, 26)}</div>
          <div style="font-weight:600;color:var(--tai-text);margin-bottom:4px;">${this._pluginBuilderMode ? "Thymer Plugin Builder" : p.name}</div>
          <div>${this._pluginBuilderMode ? "Describe any plugin and I'll build & push it live into Thymer." : p.mode === "bridge" ? "Connected via Local Bridge with Thymer MCP tools." : "Direct API mode — works anywhere without your bridge."}</div>
          ${
            !this._pluginBuilderMode && p.mode === "bridge"
              ? `<button class="tai-starter-chip" id="tai-chip-builder">🧩 Build a Thymer plugin</button>`
              : ""
          }
          <div style="margin-top:8px;font-size:11.5px;opacity:0.75;">Drag top bar to move · Press ⌘T to toggle</div>
        </div>
      `;
      const chip = this._els.messages.querySelector("#tai-chip-builder");
      if (chip) {
        chip.addEventListener("click", () => {
          this._pluginBuilderMode = true;
          this._els.pluginModeBtn.classList.add("active-mode");
          this._renderProviderButtons();
          this._renderWindowBody();
          this._els.winInput.focus();
        });
      }
      return;
    }

    this._els.messages.innerHTML = this._messages
      .map((m, idx) => {
        if (m.role === "user") {
          return `
            <div class="tai-msg user">
              <div class="tai-bubble">${this._escapeHtml(m.content)}</div>
            </div>
          `;
        }
        const prov = this._providers().find((x) => x.id === m.provider) || this._currentProvider();
        return `
          <div class="tai-msg assistant">
            <div class="tai-msg-meta">
              ${this._logoSvg(prov.id, 13)}
              <span>${prov.name}</span>
            </div>
            <div class="tai-bubble"${m.streaming ? ' data-streaming-bubble="1"' : ""}>${m.content ? this._renderMarkdown(m.content) : '<span style="opacity:0.6">Thinking...</span>'}</div>
            ${
              m.content && !m.streaming
                ? `<div class="tai-msg-tools">
                    <button class="tai-mini-btn" data-copy="${idx}">Copy</button>
                    <button class="tai-mini-btn" data-journal="${idx}">Save to Journal</button>
                  </div>`
                : ""
            }
          </div>
        `;
      })
      .join("");

    this._els.messages.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const msg = this._messages[Number(btn.getAttribute("data-copy"))];
        if (!msg) return;
        try {
          await navigator.clipboard.writeText(msg.content);
          btn.textContent = "Copied!";
          setTimeout(() => (btn.textContent = "Copy"), 1200);
        } catch {}
      });
    });

    this._els.messages.querySelectorAll("[data-journal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const msg = this._messages[Number(btn.getAttribute("data-journal"))];
        if (!msg) return;
        const ok = await this._appendToTodayJournal(msg.content);
        btn.textContent = ok ? "Saved!" : "Failed";
        setTimeout(() => (btn.textContent = "Save to Journal"), 1500);
      });
    });

    this._els.messages.scrollTop = this._els.messages.scrollHeight;
  }

  _activeModelLabel(provider) {
    const p = provider || this._currentProvider();
    if (p.mode === "direct") {
      return `${(this._state.direct.vendor || "anthropic").toUpperCase()} · ${this._state.direct.model || "default"}`;
    }
    const override = this._state.cliModels && this._state.cliModels[p.id];
    if (override) return `${override} (override)`;
    const live =
      this._bridgeHealth &&
      Array.isArray(this._bridgeHealth.providers) &&
      this._bridgeHealth.providers.find((x) => x.id === p.id);
    if (live && live.configuredModel) return live.configuredModel;
    return p.configuredModel || "Default (from CLI config)";
  }

  _renderSettings() {
    const s = this._state;
    const p = this._currentProvider();
    const activeModel = this._activeModelLabel(p);
    const cliOverride = (s.cliModels && s.cliModels[p.id]) || "";
    const isBridgeProvider = p.mode === "bridge";

    this._els.settings.innerHTML = `
      <div class="tai-settings-card">
        <div class="tai-settings-card-head">
          <div class="tai-settings-card-title">
            ${this._logoSvg(p.id, 18)}
            <span>Active: ${this._escapeHtml(p.name)}</span>
          </div>
          <button class="tai-mini-btn" id="tai-refresh-model" title="Re-read CLI config">↻ Refresh</button>
        </div>
        <div class="tai-model-pill" id="tai-active-model-pill">
          <span style="color:var(--tai-muted);font-weight:600;font-size:11px;">MODEL</span>
          <span>${this._escapeHtml(activeModel)}</span>
        </div>
        ${
          isBridgeProvider
            ? `<div class="tai-field" style="margin-top:2px">
                <label>Override ${this._escapeHtml(p.name)} Model (optional)</label>
                <input id="tai-set-cli-model" type="text" value="${this._escapeAttr(cliOverride)}" placeholder="Leave blank to use CLI default" />
              </div>`
            : ""
        }
      </div>
      <div class="tai-field">
        <label>Mac Bridge URL (Tailscale HTTPS)</label>
        <input id="tai-set-url" type="url" value="${this._escapeAttr(s.bridgeUrl)}" placeholder="https://your-mac.ts.net:8448" />
      </div>
      <div class="tai-field">
        <label>Mac Bridge Token</label>
        <input id="tai-set-token" type="password" value="${this._escapeAttr(s.bridgeToken)}" placeholder="tab_..." />
      </div>
      <div class="tai-row">
        <button class="tai-btn-secondary" id="tai-test-bridge">Test Bridge & MCP</button>
        <span id="tai-test-result" style="font-size:12px;color:var(--tai-muted)"></span>
      </div>
      <hr style="border:none;border-top:1px solid var(--tai-divider);margin:4px 0" />
      <div class="tai-field">
        <label>Direct API Provider (No Mac needed)</label>
        <select id="tai-set-vendor">
          <option value="anthropic" ${s.direct.vendor === "anthropic" ? "selected" : ""}>Anthropic (Claude)</option>
          <option value="openai" ${s.direct.vendor === "openai" ? "selected" : ""}>OpenAI</option>
          <option value="gemini" ${s.direct.vendor === "gemini" ? "selected" : ""}>Google Gemini</option>
          <option value="openrouter" ${s.direct.vendor === "openrouter" ? "selected" : ""}>OpenRouter</option>
        </select>
      </div>
      <div class="tai-field">
        <label>Direct API Key</label>
        <input id="tai-set-apikey" type="password" value="${this._escapeAttr(s.direct.apiKey)}" placeholder="sk-..." />
      </div>
      <div class="tai-field">
        <label>Direct API Model</label>
        <input id="tai-set-model" type="text" value="${this._escapeAttr(s.direct.model)}" placeholder="claude-sonnet-4-20250514" />
      </div>
      <hr style="border:none;border-top:1px solid var(--tai-divider);margin:4px 0" />
      <label class="tai-row">
        <span>Include current workspace context</span>
        <input id="tai-set-ctx" type="checkbox" ${s.includeContext ? "checked" : ""} />
      </label>
      <label class="tai-row">
        <span>Show chat bar on mobile screens only</span>
        <input id="tai-set-mobile" type="checkbox" ${s.mobileOnly ? "checked" : ""} />
      </label>
      <button class="tai-btn-primary" id="tai-save-settings">Save Settings</button>
    `;

    this._els.settings.querySelector("#tai-refresh-model").addEventListener("click", async () => {
      const pill = this._els.settings.querySelector("#tai-active-model-pill");
      if (pill) pill.innerHTML = `<span style="color:var(--tai-muted)">Refreshing...</span>`;
      await this._checkBridgeHealth();
      if (pill) {
        pill.innerHTML = `<span style="color:var(--tai-muted);font-weight:600;font-size:11px;">MODEL</span><span>${this._escapeHtml(this._activeModelLabel())}</span>`;
      }
    });

    this._els.settings.querySelector("#tai-test-bridge").addEventListener("click", async () => {
      const out = this._els.settings.querySelector("#tai-test-result");
      out.textContent = "Testing...";
      this._state.bridgeUrl = this._els.settings.querySelector("#tai-set-url").value.trim().replace(/\/+$/, "");
      this._state.bridgeToken = this._els.settings.querySelector("#tai-set-token").value.trim();
      const health = await this._checkBridgeHealth();
      if (health && health.ok) {
        out.textContent = `Online · Auth: ${health.authorized ? "OK" : "Bad token"} · MCP: ${health.thymerMcpOnline ? "ON" : "OFF"}`;
        const pill = this._els.settings.querySelector("#tai-active-model-pill");
        if (pill) {
          pill.innerHTML = `<span style="color:var(--tai-muted);font-weight:600;font-size:11px;">MODEL</span><span>${this._escapeHtml(this._activeModelLabel())}</span>`;
        }
      } else {
        out.textContent = "Unreachable (check Tailscale & Mac)";
      }
    });

    this._els.settings.querySelector("#tai-save-settings").addEventListener("click", () => {
      this._state.bridgeUrl = this._els.settings.querySelector("#tai-set-url").value.trim().replace(/\/+$/, "");
      this._state.bridgeToken = this._els.settings.querySelector("#tai-set-token").value.trim();
      const cliModelEl = this._els.settings.querySelector("#tai-set-cli-model");
      if (cliModelEl) {
        if (!this._state.cliModels) this._state.cliModels = {};
        this._state.cliModels[p.id] = cliModelEl.value.trim();
      }
      this._state.direct.vendor = this._els.settings.querySelector("#tai-set-vendor").value;
      this._state.direct.apiKey = this._els.settings.querySelector("#tai-set-apikey").value.trim();
      this._state.direct.model = this._els.settings.querySelector("#tai-set-model").value.trim();
      this._state.includeContext = this._els.settings.querySelector("#tai-set-ctx").checked;
      this._state.mobileOnly = this._els.settings.querySelector("#tai-set-mobile").checked;
      this._saveState();
      this._els.root.classList.toggle("tai-mobile-only", this._state.mobileOnly);
      this._settingsOpen = false;
      this._renderProviderButtons();
      this._renderMenu();
      this._renderWindowBody();
      this._checkBridgeHealth();
    });
  }

  _syncSendButtons() {
    if (!this._els) return;
    const hasText = (this._els.winInput.value || this._els.input.value).trim().length > 0;
    const showStop = this._streaming && !hasText;
    const mode = showStop ? "stop" : "send";
    const title = showStop ? "Stop current response" : this._streaming && hasText ? "Queue message" : "Send";
    for (const btn of [this._els.sendBtn, this._els.winSendBtn]) {
      btn.classList.toggle("ready", hasText);
      btn.classList.toggle("streaming", showStop);
      btn.title = title;
      if (btn.dataset.iconMode !== mode) {
        btn.dataset.iconMode = mode;
        btn.innerHTML = showStop
          ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`
          : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`;
      }
    }
  }

  _scheduleStreamRender(assistantMsg) {
    if (!this._els || !this._drawerOpen || this._settingsOpen) return;
    this._pendingStreamMsg = assistantMsg;
    if (this._streamRaf) return;
    this._streamRaf = requestAnimationFrame(() => {
      this._streamRaf = null;
      const msg = this._pendingStreamMsg;
      if (!msg || !this._els || !this._drawerOpen || this._settingsOpen) return;
      const bubble = this._els.messages.querySelector('[data-streaming-bubble="1"]');
      if (bubble) {
        bubble.innerHTML = msg.content
          ? this._renderMarkdown(msg.content)
          : '<span style="opacity:0.6">Thinking...</span>';
        this._els.messages.scrollTop = this._els.messages.scrollHeight;
      } else {
        this._renderWindowBody();
      }
    });
  }

  _renderQueue() {
    if (!this._els || !this._els.winQueueStrip) return;
    const strip = this._els.winQueueStrip;
    if (!this._queue.length || this._settingsOpen) {
      strip.classList.remove("has-items");
      strip.innerHTML = "";
      return;
    }
    strip.classList.add("has-items");
    const items = this._queue
      .map((q, idx) => `
        <div class="tai-queue-item">
          ${this._logoSvg(q.providerId, 14)}
          <span class="tai-queue-item-text">${this._escapeHtml(q.text)}</span>
          <button class="tai-queue-rm" data-qrm="${idx}" title="Remove from queue">×</button>
        </div>
      `)
      .join("");
    strip.innerHTML = `
      <div class="tai-queue-label">
        <span>Queued (${this._queue.length}) · runs next</span>
      </div>
      ${items}
    `;
    strip.querySelectorAll("[data-qrm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-qrm"));
        if (!Number.isNaN(idx)) {
          this._queue.splice(idx, 1);
          this._renderQueue();
          this._renderBarStatus();
        }
      });
    });
  }

  async _checkBridgeHealth() {
    if (!this._state.bridgeUrl) return null;
    try {
      const headers = {};
      if (this._state.bridgeToken) {
        headers["Authorization"] = `Bearer ${this._state.bridgeToken}`;
      }
      const res = await fetch(`${this._state.bridgeUrl}/health`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this._bridgeHealth = await res.json();
    } catch {
      this._bridgeHealth = { ok: false, thymerMcpOnline: false };
    }
    this._renderProviderButtons();
    this._renderWindowHeader();
    if (this._menuOpen) this._renderMenu();
    if (this._settingsOpen && this._els) {
      const pill = this._els.settings.querySelector("#tai-active-model-pill");
      if (pill) {
        pill.innerHTML = `<span style="color:var(--tai-muted);font-weight:600;font-size:11px;">MODEL</span><span>${this._escapeHtml(this._activeModelLabel())}</span>`;
      }
    }
    return this._bridgeHealth;
  }

  async _gatherContext() {
    if (!this._state.includeContext) return null;
    const ctx = {};
    try {
      if (document.title) ctx.activePageTitle = document.title;
      const collections = await this.data.getAllCollections();
      if (Array.isArray(collections) && collections.length) {
        ctx.workspaceSummary = "Collections: " + collections.map((c) => c.getName ? c.getName() : c.name || "").filter(Boolean).join(", ");
      }
    } catch {}
    return ctx;
  }

  async _handleSend() {
    const text = (this._drawerOpen ? this._els.winInput.value : this._els.input.value).trim();
    if (!text) return;

    this._els.input.value = "";
    this._els.winInput.value = "";
    this._autoResizeInputs();
    this._settingsOpen = false;
    this._closeMenu();
    // Do NOT auto-pop out the chat window when sending directly from the bottom bar;
    // the window opens only when the user explicitly maximizes/opens it (⌘T, pill, or menu).

    const provider = this._currentProvider();

    // If a job is still finishing up, queue this message to run next automatically
    if (this._streaming) {
      this._queue.push({ text, providerId: provider.id });
      this._syncSendButtons();
      this._renderQueue();
      this._renderBarStatus();
      return;
    }

    await this._runJob(text, provider.id);
  }

  async _runJob(text, providerId) {
    const provider = this._providers().find((p) => p.id === providerId) || this._currentProvider();
    this._messages.push({ role: "user", content: text });
    const assistantMsg = { role: "assistant", content: "", provider: provider.id, streaming: true };
    this._messages.push(assistantMsg);
    this._streaming = true;
    this._syncSendButtons();
    this._renderQueue();
    this._renderWindowBody();

    this._abortController = new AbortController();
    const context = await this._gatherContext();
    const history = this._messages.slice(0, -2).map((m) => ({ role: m.role, content: m.content }));

    try {
      if (provider.mode === "bridge") {
        await this._sendViaBridge(provider.id, text, history, context, assistantMsg);
      } else {
        await this._sendViaDirectApi(text, history, context, assistantMsg);
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        assistantMsg.content = assistantMsg.content || "_Stopped._";
      } else {
        assistantMsg.content = `**Error:** ${err ? err.message : String(err)}`;
      }
    } finally {
      assistantMsg.streaming = false;
      this._streaming = false;
      this._abortController = null;
      if (!this._drawerOpen && assistantMsg.content) {
        this._unreadReply = true;
      }
      this._syncSendButtons();
      this._renderWindowBody();
      this._renderQueue();
      this._renderBarStatus();

      // Automatically run next queued message if any
      if (this._queue.length > 0 && this._els) {
        const next = this._queue.shift();
        this._renderQueue();
        if (next && next.text) {
          this._runJob(next.text, next.providerId);
        }
      }
    }
  }

  _cancelStream() {
    if (this._abortController) {
      try { this._abortController.abort(); } catch {}
    }
  }

  async _sendViaBridge(providerId, prompt, history, context, assistantMsg) {
    if (!this._state.bridgeUrl) {
      throw new Error("Bridge URL is not configured. Open Settings to set it.");
    }
    const res = await fetch(`${this._state.bridgeUrl}/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this._state.bridgeToken ? { Authorization: `Bearer ${this._state.bridgeToken}` } : {}),
      },
      body: JSON.stringify({
        provider: providerId,
        prompt,
        history,
        context,
        mode: this._pluginBuilderMode ? "plugin_builder" : "chat",
        model: (this._state.cliModels && this._state.cliModels[providerId]) || undefined,
        stream: true,
      }),
      signal: this._abortController.signal,
    });

    if (!res.ok) {
      let msg = `Bridge HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j.error) msg = j.error;
      } catch {}
      throw new Error(msg);
    }

    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const data = await res.json();
      assistantMsg.content = data.text || data.error || "(empty response)";
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";

      for (const frame of frames) {
        const lines = frame.split("\n");
        let eventName = "message";
        let dataStr = "";
        for (const line of lines) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        try {
          const payload = JSON.parse(dataStr);
          if (eventName === "delta" && payload.text) {
            assistantMsg.content += payload.text;
            this._scheduleStreamRender(assistantMsg);
          } else if (eventName === "done" && payload.text && !assistantMsg.content) {
            assistantMsg.content = payload.text;
            this._scheduleStreamRender(assistantMsg);
          } else if (eventName === "error") {
            throw new Error(payload.error || "Bridge stream error");
          }
        } catch (parseErr) {
          if (eventName === "error") throw parseErr;
        }
      }
    }
  }

  async _sendViaDirectApi(prompt, history, context, assistantMsg) {
    const { vendor, apiKey, model } = this._state.direct;
    if (!apiKey) {
      throw new Error("Direct API key is empty. Tap the gear icon to add your API key.");
    }
    const sysPrompt =
      "You are a concise, helpful AI assistant inside Thymer." +
      (context && context.workspaceSummary ? `\n${context.workspaceSummary}` : "") +
      (context && context.activePageTitle ? `\nActive page: ${context.activePageTitle}` : "");

    const msgs = [...history.slice(-10), { role: "user", content: prompt }];

    if (vendor === "anthropic") {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model: model || "claude-sonnet-4-20250514",
          max_tokens: 2048,
          system: sysPrompt,
          messages: msgs,
        }),
        signal: this._abortController.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `Anthropic HTTP ${res.status}`);
      assistantMsg.content = (data.content || []).map((c) => c.text || "").join("");
      return;
    }

    if (vendor === "gemini") {
      const useModel = model || "gemini-2.5-flash";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(useModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysPrompt }] },
            contents: msgs.map((m) => ({
              role: m.role === "assistant" ? "model" : "user",
              parts: [{ text: m.content }],
            })),
          }),
          signal: this._abortController.signal,
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
      assistantMsg.content =
        data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "(empty response)";
      return;
    }

    const endpoint =
      vendor === "openrouter"
        ? "https://openrouter.ai/api/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model || (vendor === "openrouter" ? "anthropic/claude-sonnet-4" : "gpt-4o-mini"),
        messages: [{ role: "system", content: sysPrompt }, ...msgs],
      }),
      signal: this._abortController.signal,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `API HTTP ${res.status}`);
    assistantMsg.content = data?.choices?.[0]?.message?.content || "(empty response)";
  }

  _toggleVoice() {
    if (this._listening) {
      this._stopVoice();
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      (this._drawerOpen ? this._els.winInput : this._els.input).focus();
      return;
    }
    try {
      const rec = new SR();
      rec.lang = navigator.language || "en-US";
      rec.interimResults = true;
      rec.continuous = false;
      rec.onstart = () => {
        this._listening = true;
        if (this._els) {
          this._els.micBtn.classList.add("listening");
          this._els.winMicBtn.classList.add("listening");
        }
      };
      rec.onresult = (e) => {
        const transcript = Array.from(e.results)
          .map((r) => r[0].transcript)
          .join("");
        if (this._els) {
          this._els.input.value = transcript;
          this._els.winInput.value = transcript;
          this._syncSendButtons();
        }
      };
      rec.onerror = () => this._stopVoice();
      rec.onend = () => this._stopVoice();
      this._recognition = rec;
      rec.start();
    } catch {
      this._stopVoice();
    }
  }

  _stopVoice() {
    this._listening = false;
    if (this._els) {
      this._els.micBtn.classList.remove("listening");
      this._els.winMicBtn.classList.remove("listening");
    }
    if (this._recognition) {
      try { this._recognition.stop(); } catch {}
      this._recognition = null;
    }
  }

  _triggerSearch() {
    const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const ev = new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(ev);
  }

  async _openTodayJournal() {
    try {
      const users = this.data.getActiveUsers();
      if (!users || !users.length) return;
      const panel = this.ui.getActivePanel();
      if (!panel) return;
      const now = new Date();
      const dt = DateTime.dateOnly(now.getFullYear(), now.getMonth(), now.getDate());
      panel.navigateToJournal(users[0], dt);
    } catch {}
  }

  async _appendToTodayJournal(text) {
    try {
      const collections = await this.data.getAllCollections();
      const journal = collections.find((c) => c.isJournalPlugin && c.isJournalPlugin());
      if (!journal) return false;
      await this._openTodayJournal();
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  _escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  _escapeAttr(str) {
    return this._escapeHtml(str || "");
  }

  _renderMarkdown(md) {
    let html = this._escapeHtml(md || "");
    html = html.replace(/```[\w-]*\n([\s\S]*?)```/g, "<pre><code>$1</code></pre>");
    html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    html = html.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline">$1</a>'
    );
    html = html.replace(/\n/g, "<br>");
    return html;
  }
}
