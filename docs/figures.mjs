import { drawFigures, esc } from "./svg.mjs";

drawFigures([
  {
    id: "hosts",
    width: 840,
    height: 312,
    title: {
      en: "Install once for four hosts, share one local pool of accounts",
      zh: "一次安装接入四个宿主，共用同一个本地账号池",
    },
    subtitle: {
      en: "Pi, Codex, Claude Code, and Antigravity all share the same sign-ins, spend, and cooldowns",
      zh: "Pi、Codex、Claude Code 与 Antigravity 共享同一份登录态、花费统计与冷却状态",
    },
    render(ctx) {
      const { pal, t, arrow, pill } = ctx;
      const hosts = [
        { y: 82, name: "Pi", note: "/mcp-pool" },
        { y: 134, name: "Codex", note: "config.toml" },
        { y: 186, name: "Claude Code", note: "plugin / MCP" },
        { y: 238, name: "Antigravity", note: "native plugin" },
      ];
      const accounts = [
        { y: 88, name: "primary", spend: "$4.20", pct: 70, tone: "accent" },
        { y: 146, name: "work", spend: "$4.10", pct: 68, tone: "accent" },
        { y: 204, name: "team", spend: "$3.95", pct: 65, tone: "good" },
      ];

      return [
        // Left: 4 host pills fanning into the pool
        ...hosts.flatMap((h) => [
          `<rect x="24" y="${h.y}" width="166" height="40" rx="8" fill="${pal.surface}" stroke="${pal.border}"/>`,
          `<text class="sans" x="38" y="${h.y + 18}" font-size="14" font-weight="600" fill="${pal.ink}">${esc(h.name)}</text>`,
          `<text class="mono" x="38" y="${h.y + 33}" font-size="12" fill="${pal.muted}">${esc(h.note)}</text>`,
          arrow({
            from: [192, h.y + 20],
            via: [
              [216, h.y + 20],
              [216, 178],
            ],
            to: [246, 178],
          }),
        ]),

        // Center: Local mcp-pool balancer + shared store underneath
        `<rect x="250" y="102" width="212" height="122" rx="12" fill="${pal.green.bg}" stroke="${pal.green.border}" stroke-width="1.3"/>`,
        `<text class="mono" x="356" y="128" text-anchor="middle" font-size="14" font-weight="600" fill="${pal.green.title}">mcp-pool</text>`,
        `<text class="sans" x="356" y="149" text-anchor="middle" font-size="14" fill="${pal.body}">${esc(t({ en: "Local stdio MCP server", zh: "本地 stdio MCP 服务" }))}</text>`,
        pill({ x: 274, y: 164, text: "exa" }),
        pill({ x: 344, y: 164, text: "tavily" }),
        `<text class="sans" x="356" y="210" text-anchor="middle" font-size="13" fill="${pal.muted}">${esc(t({ en: "least-spend · failover", zh: "最低花费均衡 · 自动切号" }))}</text>`,

        // Shared store pill beneath center balancer
        arrow({ from: [356, 226], to: [356, 246], dashed: true, both: true }),
        `<rect x="250" y="248" width="212" height="38" rx="8" fill="${pal.surfaceMuted}" stroke="${pal.border}"/>`,
        `<text class="mono" x="356" y="271" text-anchor="middle" font-size="12.2" fill="${pal.body}">~/.config/mcp-pool</text>`,

        // Right: 3 signed-in accounts with spend bars -> remote MCP
        ...accounts.flatMap((a) => [
          arrow({
            from: [464, 163],
            via: [
              [490, 163],
              [490, a.y + 22],
            ],
            to: [514, a.y + 22],
            accent: a.tone === "good",
          }),
          `<rect x="518" y="${a.y}" width="178" height="44" rx="8" fill="${pal.surface}" stroke="${a.tone === "good" ? pal.accent : pal.border}"/>`,
          `<text class="mono" x="530" y="${a.y + 19}" font-size="12.5" font-weight="600" fill="${pal.ink}">${esc(a.name)}</text>`,
          `<text class="mono" x="684" y="${a.y + 19}" text-anchor="end" font-size="12" fill="${a.tone === "good" ? pal.good : pal.muted}">${esc(a.spend)}</text>`,
          `<rect x="530" y="${a.y + 28}" width="154" height="6" rx="3" fill="${pal.surfaceMuted}"/>`,
          `<rect x="530" y="${a.y + 28}" width="${Math.round(1.54 * a.pct)}" height="6" rx="3" fill="${a.tone === "good" ? pal.good : pal.accent}"/>`,
          arrow({ from: [698, a.y + 22], to: [722, a.y + 22] }),
        ]),

        // Far right: Remote MCP cloud block
        `<rect x="726" y="88" width="90" height="160" rx="12" fill="${pal.surface}" stroke="${pal.borderStrong}"/>`,
        `<text class="sans" x="771" y="152" text-anchor="middle" font-size="14" font-weight="600" fill="${pal.ink}">Exa</text>`,
        `<text class="sans" x="771" y="172" text-anchor="middle" font-size="13" fill="${pal.muted}">&amp;</text>`,
        `<text class="sans" x="771" y="192" text-anchor="middle" font-size="14" font-weight="600" fill="${pal.ink}">Tavily</text>`,
      ];
    },
  },
  {
    id: "failover",
    width: 840,
    height: 312,
    title: {
      en: "Calls step around rate limits and background token refreshes",
      zh: "遇上限流或后台刷新令牌时，调用自动切到其他账号",
    },
    subtitle: {
      en: "A rate-limited account rests for 120s; token refresh finishes in its own process even if the host exits",
      zh: "限流账号冷却 120 秒后恢复；令牌刷新在独立进程中完成，宿主退出也不会掉登录",
    },
    render(ctx) {
      const { pal, t, arrow } = ctx;
      const dark = pal.theme === "dark";
      const laneX = 148;
      const axisY = 278;
      const dotStroke = pal.canvas;
      const lanes = [
        { y: 80, cy: 106, name: "primary", sub: "$4.20" },
        { y: 142, cy: 168, name: "work", sub: "$4.10" },
        { y: 204, cy: 230, name: "team", sub: "$3.95" },
      ];
      const ticks = [
        { x: 180, label: "0s" },
        { x: 375, label: "60s" },
        { x: 570, label: "120s" },
        { x: 765, label: "180s" },
      ];
      const pauseBg = dark ? "#381c1e" : "#fde9e9";
      const pauseBorder = dark ? "#7a3538" : "#ebb5b5";
      const refBg = dark ? "#2e2412" : "#fdf1df";
      const refBorder = dark ? "#664e22" : "#e7cb9a";

      const dot = (cx, cy, fill = pal.accent) =>
        `<circle cx="${cx}" cy="${cy}" r="7" fill="${fill}" stroke="${dotStroke}" stroke-width="2"/>`;

      return [
        // Three account lanes
        ...lanes.flatMap((ln) => [
          `<rect x="24" y="${ln.y}" width="792" height="52" rx="10" fill="${pal.surface}" stroke="${pal.border}"/>`,
          `<line x1="${laneX}" y1="${ln.y}" x2="${laneX}" y2="${ln.y + 52}" stroke="${pal.border}"/>`,
          `<text class="mono" x="36" y="${ln.y + 23}" font-size="13" font-weight="600" fill="${pal.ink}">${esc(ln.name)}</text>`,
          `<text class="mono" x="36" y="${ln.y + 40}" font-size="12" fill="${pal.muted}">${esc(ln.sub)}</text>`,
        ]),

        // Track lines
        `<line x1="168" y1="106" x2="294" y2="106" stroke="${pal.accentBorder}" stroke-width="2"/>`,
        `<line x1="654" y1="106" x2="794" y2="106" stroke="${pal.good}" stroke-width="2" opacity="0.6"/>`,
        `<line x1="168" y1="168" x2="430" y2="168" stroke="${pal.accentBorder}" stroke-width="2"/>`,
        `<line x1="646" y1="168" x2="794" y2="168" stroke="${pal.accentBorder}" stroke-width="2"/>`,
        `<line x1="168" y1="230" x2="794" y2="230" stroke="${pal.accentBorder}" stroke-width="2"/>`,

        // Lane 1 (primary): 2 calls -> 429 -> 120s cooldown -> resumes
        dot(190, 106),
        dot(246, 106),
        `<circle cx="302" cy="106" r="8.5" fill="${pal.bad}" stroke="${dotStroke}" stroke-width="2"/>`,
        `<path d="M298.8 102.8 L305.2 109.2 M305.2 102.8 L298.8 109.2" stroke="${dark ? "#0e131b" : "#ffffff"}" stroke-width="1.8" stroke-linecap="round"/>`,
        `<rect x="322" y="92" width="322" height="28" rx="6" fill="${pauseBg}" stroke="${pauseBorder}" stroke-dasharray="5 3"/>`,
        `<text class="mono" x="483" y="110" text-anchor="middle" font-size="13" font-weight="600" fill="${pal.bad}">${esc(t({ en: "429 · 120s cooldown", zh: "429 · 冷却 120s" }))}</text>`,
        dot(696, 106, pal.good),
        dot(756, 106, pal.good),

        // Reroute from primary 429 down to work
        arrow({ from: [302, 117], via: [[302, 168]], to: [332, 168], accent: true }),

        // Lane 2 (work): catches calls, then runs detached token refresh while calls continue on team
        dot(218, 168),
        dot(344, 168),
        dot(402, 168),
        `<rect x="438" y="154" width="202" height="28" rx="6" fill="${refBg}" stroke="${refBorder}"/>`,
        `<text class="sans" x="539" y="172" text-anchor="middle" font-size="14" font-weight="600" fill="${pal.warn}">${esc(t({ en: "detached token refresh", zh: "独立进程刷新令牌" }))}</text>`,
        dot(680, 168),
        dot(742, 168),

        // Reroute from work refresh down to team
        arrow({ from: [458, 184], via: [[458, 230]], to: [488, 230], accent: true }),

        // Lane 3 (team): absorbs steady balanced load + overflow
        dot(194, 230),
        dot(274, 230),
        dot(374, 230),
        dot(500, 230),
        dot(564, 230),
        dot(628, 230),
        dot(720, 230),

        // Time axis
        `<line x1="${laneX}" y1="${axisY}" x2="804" y2="${axisY}" stroke="${pal.borderStrong}" stroke-width="1.25" marker-end="url(#tip-muted)"/>`,
        ...ticks.map(
          (tk) =>
            `<line x1="${tk.x}" y1="${axisY - 3}" x2="${tk.x}" y2="${axisY + 4}" stroke="${pal.borderStrong}"/>` +
            `<text class="mono" x="${tk.x}" y="${axisY + 18}" text-anchor="middle" font-size="12" fill="${pal.muted}">${tk.label}</text>`,
        ),
      ];
    },
  },
]);
