import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FONTS = Object.freeze({
  sans: "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif",
  mono: "ui-monospace, 'SFMono-Regular', 'SF Mono', Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Noto Sans CJK SC', monospace",
});

const themes = [
  {
    theme: "light",
    canvas: "#f8fafc",
    canvasBorder: "#dbe3ee",
    surface: "#ffffff",
    surfaceMuted: "#f1f5f9",
    border: "#cbd5e1",
    borderStrong: "#94a3b8",
    ink: "#0f172a",
    body: "#334155",
    muted: "#526277",
    good: "#1d7a4c",
    warn: "#a35b0a",
    bad: "#b8332a",
    green: { bg: "#e4f3ea", border: "#b7dec6", title: "#1c5a37" },
    accent: "#246b3b",
    accentBg: "#e5f4ea",
    accentBorder: "#abd7b9",
    accentInk: "#1a522c",
  },
  {
    theme: "dark",
    canvas: "#0e131b",
    canvasBorder: "#232e40",
    surface: "#18202c",
    surfaceMuted: "#131a24",
    border: "#2c394d",
    borderStrong: "#435570",
    ink: "#eaf0f9",
    body: "#c3cfe0",
    muted: "#8e9eb5",
    good: "#68d396",
    warn: "#f0b75e",
    bad: "#f28379",
    green: { bg: "#12221a", border: "#234734", title: "#75d49c" },
    accent: "#6cd48e",
    accentBg: "#142b1d",
    accentBorder: "#295c3c",
    accentInk: "#97e5b0",
  },
];

export function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function arrow(pal, { from, to, via = [], dashed, accent, both }) {
  const points = [from, ...via, to];
  const d = points.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
  const stroke = accent ? pal.accent : pal.muted;
  const marker = accent ? "url(#tip-accent)" : "url(#tip-muted)";
  const dashAttr = dashed ? ' stroke-dasharray="4 3"' : "";
  const startAttr = both ? ` marker-start="${marker}"` : "";
  return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${accent ? 1.6 : 1.35}" stroke-linejoin="round"${dashAttr}${startAttr} marker-end="${marker}"/>`;
}

function pill(pal, { x, y, text }) {
  const width = Math.ceil(text.length * 12 * 0.64 * 1.08) + 16;
  return [
    `<rect x="${x}" y="${y}" width="${width}" height="22" rx="11" fill="${pal.accentBg}" stroke="${pal.accentBorder}"/>`,
    `<text class="mono" x="${x + width / 2}" y="${y + 15}" text-anchor="middle" font-size="12" font-weight="600" fill="${pal.accentInk}">${esc(text)}</text>`,
  ].join("\n  ");
}

function svgDocument({ width, height, title, subtitle, render }, locale, pal) {
  const t = ({ en, zh }) => (locale === "en" ? en : zh);
  const titleText = t(title);
  const subText = t(subtitle);
  const body = render({ pal, t, arrow: (opts) => arrow(pal, opts), pill: (opts) => pill(pal, opts) });
  const css = [
    `.sans { font-family: ${FONTS.sans}; }`,
    `.mono { font-family: ${FONTS.mono}; }`,
    `.fig-title { fill: ${pal.ink}; font-size: 18px; font-weight: 600; }`,
    `.fig-sub { fill: ${pal.muted}; font-size: 14px; }`,
  ].join(" ");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t" lang="${esc(locale)}" xml:lang="${esc(locale)}">`,
    `  <title id="t">${esc(titleText)}</title>`,
    `  <style>${css}</style>`,
    `  <defs>`,
    `    <marker id="tip-accent" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1 7.2 4 0 7z" fill="${pal.accent}"/></marker>`,
    `    <marker id="tip-muted" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1 7.2 4 0 7z" fill="${pal.muted}"/></marker>`,
    `  </defs>`,
    `  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="16" fill="${pal.canvas}" stroke="${pal.canvasBorder}"/>`,
    `  <text class="sans fig-title" x="24" y="34">${esc(titleText)}</text>`,
    `  <text class="sans fig-sub" x="24" y="54">${esc(subText)}</text>`,
    ...body.map((line) => `  ${line}`),
    `</svg>`,
    "",
  ].join("\n");
}

/** Validates that a generated SVG is safe for GitHub and npm <img> rendering. */
function validateSvg(svg, label) {
  if (!/^<svg\b/.test(svg) || !svg.trimEnd().endsWith("</svg>"))
    throw new Error(`${label}: output is not a complete <svg> document.`);
  if (/<script\b/i.test(svg)) throw new Error(`${label}: SVG must not contain <script>.`);
  if (/https?:\/\//i.test(svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, "")))
    throw new Error(`${label}: SVG must not reference external URLs.`);
  if (!/<title\b[^>]*>[^<]+<\/title>/.test(svg)) throw new Error(`${label}: SVG must include a non-empty <title>.`);
}

export function drawFigures(figures) {
  const dir = join(import.meta.dirname, "..", "assets");
  mkdirSync(dir, { recursive: true });
  for (const figure of figures) {
    for (const locale of ["en", "zh-CN"]) {
      for (const pal of themes) {
        const file = `${figure.id}.${locale}.${pal.theme}.svg`;
        const svg = svgDocument(figure, locale, pal);
        validateSvg(svg, file);
        writeFileSync(join(dir, file), svg);
      }
    }
  }
}
