// @ts-check
// Branded graphics for posts, designed by Claude and drawn here.
// Claude picks a layout (headline / tips / quote / offer), a brand palette and short Hebrew texts
// (see designGraphic in claude.js). This module turns that design into an SVG and renders it to PNG
// with sharp: a 1:1 feed image (1080x1080) and a 9:16 story (1080x1920). Text is wrapped and shrunk
// to fit, so a long headline never runs off the image. No photos: this is for offers, tips, quotes
// and prices.

/**
 * @typedef {'headline' | 'tips' | 'quote' | 'offer'} Layout
 * @typedef {'sage' | 'cream' | 'honey' | 'forest'} PaletteName
 * @typedef {{
 *   layout: Layout, palette: PaletteName, eyebrow: string, headline: string, subline: string,
 *   items: string[], badge: string, cta: string, showJar: boolean,
 * }} GraphicSpec
 * @typedef {'feed' | 'story'} Kind
 */

export const LAYOUTS = /** @type {const} */ (['headline', 'tips', 'quote', 'offer']);
export const PALETTE_NAMES = /** @type {const} */ (['sage', 'cream', 'honey', 'forest']);

/** Brand palettes: background gradient, main ink, accent, soft decoration, and the text on the accent. */
const PALETTES = {
  sage: { bg: ['#f1f6f1', '#cfe0d0'], ink: '#22332a', muted: '#436c48', accent: '#37573b', soft: '#a0c2a3', onAccent: '#f8f6ef' },
  cream: { bg: ['#fbf8f1', '#efe4cf'], ink: '#2b2f2c', muted: '#7a5a22', accent: '#b5832f', soft: '#e9c46a', onAccent: '#fffaf0' },
  honey: { bg: ['#f8dc98', '#d9a441'], ink: '#2b2412', muted: '#5a3d0c', accent: '#37573b', soft: '#fff3d1', onAccent: '#fffaf0' },
  forest: { bg: ['#304a33', '#1b2b1e'], ink: '#f6f3ea', muted: '#cfe0d0', accent: '#e9c46a', soft: '#56875c', onAccent: '#1b2b1e' },
};

const SIZES = { feed: { width: 1080, height: 1080 }, story: { width: 1080, height: 1920 } };
const FONT = "Arial, 'Segoe UI', sans-serif";
const LIMITS = { eyebrow: 30, headline: 70, subline: 140, item: 60, badge: 16, cta: 30, items: 4 };

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * Cleans a design from Claude: unknown layouts or palettes fall back, texts are trimmed to fit.
 * @param {Partial<GraphicSpec> & Record<string, unknown>} raw
 * @returns {GraphicSpec}
 */
export function normalizeSpec(raw = {}) {
  const layout = LAYOUTS.includes(/** @type {any} */ (raw.layout)) ? /** @type {Layout} */ (raw.layout) : 'headline';
  const items = Array.isArray(raw.items) ? raw.items.map((i) => clip(i, LIMITS.item)).filter(Boolean).slice(0, LIMITS.items) : [];
  return {
    layout: layout === 'tips' && !items.length ? 'headline' : layout,
    palette: PALETTE_NAMES.includes(/** @type {any} */ (raw.palette)) ? /** @type {PaletteName} */ (raw.palette) : 'sage',
    eyebrow: clip(raw.eyebrow, LIMITS.eyebrow),
    headline: clip(raw.headline, LIMITS.headline) || 'בריא',
    subline: clip(raw.subline, LIMITS.subline),
    items,
    badge: clip(raw.badge, LIMITS.badge),
    cta: clip(raw.cta, LIMITS.cta),
    showJar: raw.showJar === true,
  };
}

// ---------- text measuring and wrapping

/** Estimated width of a text in pixels (Arial). Errs on the wide side, so text never overflows. */
export function textWidth(text, size, bold = false) {
  let em = 0;
  for (const ch of text) {
    if (ch === ' ') em += 0.28;
    else if (/[֐-׿]/.test(ch)) em += 0.56;
    else if (/[0-9]/.test(ch)) em += 0.56;
    else if (/[A-Z]/.test(ch)) em += 0.68;
    else if (/[a-z]/.test(ch)) em += 0.52;
    else if (ch === '₪' || ch === '%') em += 0.85;
    else if (/[.,:;!'"׳״()\-–]/.test(ch)) em += 0.32;
    else em += 0.9; // emoji and anything else
  }
  return em * size * (bold ? 1.07 : 1);
}

/** Splits text into lines no wider than maxWidth. A single word longer than a line stays whole. */
export function wrap(text, size, maxWidth, bold = false) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > maxWidth) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Same number of lines, but as even as possible: no single word left alone on the last line. */
function balance(text, size, maxWidth, bold, lines) {
  if (lines.length < 2) return lines;
  let best = lines;
  for (let w = maxWidth - 10; w > maxWidth * 0.4; w -= 10) {
    const tryLines = wrap(text, size, w, bold);
    if (tryLines.length !== lines.length || tryLines.some((l) => textWidth(l, size, bold) > w)) break;
    best = tryLines;
  }
  return best;
}

/**
 * The largest font size (down to min) at which the text fits in maxLines lines of maxWidth.
 * @returns {{ size: number, lines: string[] }}
 */
export function fit(text, { size, min, maxWidth, maxLines, bold = false }) {
  for (let s = size; s >= min; s -= 2) {
    const lines = wrap(text, s, maxWidth, bold);
    if (lines.length <= maxLines && lines.every((l) => textWidth(l, s, bold) <= maxWidth)) return { size: s, lines: balance(text, s, maxWidth, bold, lines) };
  }
  const lines = wrap(text, min, maxWidth, bold);
  return { size: min, lines: lines.slice(0, maxLines) };
}

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- drawing

/** Right-to-left text lines. anchor 'middle' centers on x; 'start' puts the right edge at x. */
function textLines(lines, { x, y, size, color, bold = false, anchor = 'middle', lineHeight = 1.22 }) {
  return lines.map((l, i) => `<text x="${x}" y="${Math.round(y + size + i * size * lineHeight)}" direction="rtl" text-anchor="${anchor}" font-family="${FONT}" font-size="${size}"${bold ? ' font-weight="700"' : ''} fill="${color}">${esc(l)}</text>`).join('\n  ');
}
const linesHeight = (n, size, lineHeight = 1.22) => (n ? size + (n - 1) * size * lineHeight + size * 0.3 : 0);

/** A glass jar with the "בריא" label: the brand's product shape, without naming a product. */
function jar(cx, top, scale, p) {
  const w = 230 * scale, h = 290 * scale;
  const x = cx - w / 2;
  return `<g>
    <rect x="${x - 10 * scale}" y="${top}" width="${w + 20 * scale}" height="${52 * scale}" rx="${14 * scale}" fill="${p.accent}"/>
    <rect x="${x}" y="${top + 40 * scale}" width="${w}" height="${h}" rx="${40 * scale}" fill="#e9c46a" opacity="0.95"/>
    <rect x="${x}" y="${top + 40 * scale}" width="${w}" height="${h}" rx="${40 * scale}" fill="url(#shine)"/>
    <rect x="${x + 26 * scale}" y="${top + 120 * scale}" width="${w - 52 * scale}" height="${110 * scale}" rx="${12 * scale}" fill="#fbf8f1"/>
    <text x="${cx}" y="${top + 192 * scale}" direction="rtl" text-anchor="middle" font-family="${FONT}" font-size="${48 * scale}" font-weight="700" fill="#22332a">בריא</text>
  </g>`;
}

/** The "בריא" wordmark at the bottom, with a small leaf dot. */
function wordmark(width, y, p) {
  const cx = width / 2;
  return `<circle cx="${cx + 62}" cy="${y - 13}" r="9" fill="${p.accent}"/>
  <text x="${cx - 8}" y="${y}" direction="rtl" text-anchor="middle" font-family="${FONT}" font-size="40" font-weight="700" fill="${p.ink}">בריא</text>`;
}

/**
 * The design as SVG markup.
 * @param {GraphicSpec} spec
 * @param {Kind} kind
 * @param {number} [squeeze]  below 1 when the design did not fit and is drawn smaller
 */
export function toSvg(spec, kind, squeeze = 1) {
  const { width, height } = SIZES[kind];
  const p = PALETTES[spec.palette];
  const story = kind === 'story';
  const margin = 96;
  const maxWidth = width - margin * 2;
  const top = story ? 230 : 110;
  const bottom = height - (story ? 250 : 150);
  const k = (story ? 1.12 : 1) * squeeze;

  /** Blocks laid out top to bottom, then centered in the free space. */
  const blocks = [];
  const gap = (h) => blocks.push({ h, draw: () => '' });
  const textBlock = (text, opts) => {
    const { size, lines } = fit(text, { ...opts, maxWidth: opts.maxWidth ?? maxWidth });
    blocks.push({ h: linesHeight(lines.length, size), draw: (y) => textLines(lines, { x: width / 2, y, size, color: opts.color, bold: opts.bold }) });
  };

  if (spec.eyebrow) {
    const size = 34 * k;
    const w = textWidth(spec.eyebrow, size, true) + 64;
    blocks.push({ h: size + 40, draw: (y) => `<rect x="${(width - w) / 2}" y="${y}" width="${w}" height="${size + 34}" rx="${(size + 34) / 2}" fill="${p.accent}"/>
  ${textLines([spec.eyebrow], { x: width / 2, y: y + 7, size, color: p.onAccent, bold: true })}` });
    gap(36 * k);
  }

  if (spec.layout === 'offer' && spec.badge) {
    const r = 120 * k;
    const { size, lines } = fit(spec.badge, { size: 84 * k, min: 40, maxWidth: r * 1.6, maxLines: 2, bold: true });
    blocks.push({ h: r * 2, draw: (y) => `<circle cx="${width / 2}" cy="${y + r}" r="${r}" fill="${p.accent}"/>
  <circle cx="${width / 2}" cy="${y + r}" r="${r - 12}" fill="none" stroke="${p.onAccent}" stroke-width="3" stroke-dasharray="6 10" opacity="0.7"/>
  ${textLines(lines, { x: width / 2, y: y + r - linesHeight(lines.length, size) / 2 - size * 0.05, size, color: p.onAccent, bold: true })}` });
    gap(40 * k);
  }

  if (spec.layout === 'quote') {
    blocks.push({ h: 120 * k, draw: (y) => `<text x="${width / 2}" y="${y + 150 * k}" text-anchor="middle" font-family="Georgia, serif" font-size="${220 * k}" fill="${p.soft}">”</text>` });
  }

  textBlock(spec.headline, { size: (spec.layout === 'quote' ? 70 : 88) * k, min: 46, maxLines: spec.layout === 'tips' ? 2 : 3, bold: true, color: p.ink });

  if (spec.subline) { gap(28 * k); textBlock(spec.subline, { size: 42 * k, min: 30, maxLines: 3, color: p.muted }); }

  if (spec.layout === 'tips' && spec.items.length) {
    gap(44 * k);
    const size = Math.round(40 * k);
    const r = 30 * k;
    const textMax = maxWidth - r * 2 - 28;
    const rows = spec.items.map((item) => fit(item, { size, min: 28, maxWidth: textMax, maxLines: 2 }));
    const rowH = rows.map((row) => Math.max(r * 2, linesHeight(row.lines.length, row.size)) + 26 * k);
    blocks.push({
      h: rowH.reduce((a, b) => a + b, 0),
      draw: (y) => {
        let yy = y;
        return rows.map((row, i) => {
          const cx = width - margin - r;
          const out = `<circle cx="${cx}" cy="${yy + r}" r="${r}" fill="${p.accent}"/>
  <text x="${cx}" y="${yy + r + 13 * k}" text-anchor="middle" font-family="${FONT}" font-size="${36 * k}" font-weight="700" fill="${p.onAccent}">${i + 1}</text>
  ${textLines(row.lines, { x: width - margin - r * 2 - 28, y: yy + r - Math.min(r, linesHeight(row.lines.length, row.size) / 2) - row.size * 0.1, size: row.size, color: p.ink, anchor: 'start' })}`;
          yy += rowH[i];
          return out;
        }).join('\n  ');
      },
    });
  }

  if (spec.showJar && spec.layout !== 'tips') {
    gap(48 * k);
    const scale = story ? 1.25 : 0.9;
    blocks.push({ h: 340 * scale, draw: (y) => jar(width / 2, y, scale, p) });
  }

  if (spec.cta) {
    gap(44 * k);
    const size = 36 * k;
    const { lines } = fit(spec.cta, { size, min: 28, maxWidth: maxWidth - 80, maxLines: 1, bold: true });
    const w = textWidth(lines[0], size, true) + 90;
    blocks.push({ h: size + 48, draw: (y) => `<rect x="${(width - w) / 2}" y="${y}" width="${w}" height="${size + 44}" rx="${(size + 44) / 2}" fill="none" stroke="${p.ink}" stroke-width="3"/>
  ${textLines(lines, { x: width / 2, y: y + 11, size, color: p.ink, bold: true })}` });
  }

  // Too tall: drop the jar first, then draw everything a little smaller.
  const total = blocks.reduce((a, b) => a + b.h, 0);
  if (total > bottom - top) {
    if (spec.showJar) return toSvg({ ...spec, showJar: false }, kind, squeeze);
    if (squeeze > 0.65) return toSvg(spec, kind, Math.round((squeeze - 0.1) * 100) / 100);
  }
  let y = top + Math.max(0, (bottom - top - total) / 2);
  const body = blocks.map((b) => { const out = b.draw(y); y += b.h; return out; }).join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset="1" stop-color="${p.bg[1]}"/></linearGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0.35"/><stop offset="0.35" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/>
  <circle cx="${width * 0.92}" cy="${height * 0.06}" r="${width * 0.26}" fill="${p.soft}" opacity="0.32"/>
  <circle cx="${width * 0.04}" cy="${height * 0.96}" r="${width * 0.3}" fill="${p.soft}" opacity="0.22"/>
  ${body}
  ${wordmark(width, height - (story ? 150 : 64), p)}
</svg>`;
}

/**
 * The design as a PNG image.
 * @param {GraphicSpec} spec
 * @param {Kind} kind
 * @returns {Promise<Buffer>}
 */
export async function renderPng(spec, kind) {
  const { default: sharp } = await import('sharp');
  return sharp(Buffer.from(toSvg(spec, kind))).png().toBuffer();
}
