// The postcard made from a finished collage.
// Front: the collage itself. Back: the story of each piece.

const NS = "http://www.w3.org/2000/svg";
export const CARD_W = 1000;
export const CARD_H = 1414;
export const FRONT_SIZE = 1000;
const SERIF = "Besley, Georgia, serif";
const SANS = "'Atkinson Hyperlegible', ui-sans-serif, system-ui, sans-serif";
const MONO = "'Atkinson Hyperlegible Mono', ui-monospace, monospace";
const INK = "#26211d";
const SOFT = "#6e655c";

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

// Small seeded random generator so one seed always gives the same postcard.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function formatYear(y) {
  return y < 0 ? `${-y} BCE` : String(y);
}

export function detailLine(d) {
  return [d.maker, d.date].filter(Boolean).join(", ");
}

// ---------- front ----------
export function buildFront(svg, src) {
  svg.innerHTML = "";
  const S = FRONT_SIZE;
  const m = 38;
  const defs = el("defs", {}, svg);
  defs.innerHTML = `
    <filter id="pf-grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <filter id="pf-inset" x="-5%" y="-5%" width="110%" height="110%">
      <feDropShadow dx="0" dy="1.5" stdDeviation="1.5" flood-color="#2a1d10" flood-opacity="0.35"/>
    </filter>`;
  el("rect", { width: S, height: S, fill: "#fdfaf3" }, svg);
  if (src) el("image", { href: src, x: m, y: m, width: S - 2 * m, height: S - 2 * m, preserveAspectRatio: "xMidYMid slice", filter: "url(#pf-inset)" }, svg);
  // Paper grain over everything, so it reads as printed rather than on-screen.
  el("rect", { width: S, height: S, filter: "url(#pf-grain)", opacity: 0.08, style: "mix-blend-mode:multiply", "pointer-events": "none" }, svg);
}

// ---------- back ----------
let measureCtx = null;
function textWidth(text, font) {
  measureCtx = measureCtx || document.createElement("canvas").getContext("2d");
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}
function wrap(text, font, maxWidth, maxLines) {
  measureCtx = measureCtx || document.createElement("canvas").getContext("2d");
  measureCtx.font = font;
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? line + " " + w : w;
    if (measureCtx.measureText(next).width <= maxWidth || !line) line = next;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && measureCtx.measureText(last + "…").width > maxWidth) last = last.slice(0, -1);
    kept[maxLines - 1] = last.trimEnd() + "…";
    return kept;
  }
  return lines;
}

function tornSquare(rand, x, y, s) {
  const pts = [];
  const corners = [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  for (let c = 0; c < 4; c++) {
    const [ax, ay] = corners[c], [bx, by] = corners[(c + 1) % 4];
    for (let k = 0; k < 7; k++) {
      const t = k / 7;
      pts.push([ax + (bx - ax) * t + (rand() - 0.5) * 3.5, ay + (by - ay) * t + (rand() - 0.5) * 3.5]);
    }
  }
  return "M" + pts.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" L") + " Z";
}

export function artSpan(items) {
  const dated = items.map((it) => it.details).filter((d) => d && d.begin_year);
  const now = new Date().getFullYear();
  const years = dated.reduce((sum, d) => sum + Math.max(0, now - d.begin_year), 0);
  if (!dated.length) return null;
  const earliest = Math.min(...dated.map((d) => d.begin_year));
  const latest = Math.max(...dated.map((d) => d.begin_year));
  return { years, earliest, latest };
}

export function buildBack(svg, items, { templateName, stampSrc, seed, madeOn }) {
  svg.innerHTML = "";
  const rand = rng(seed + 7);
  const defs = el("defs", {}, svg);
  defs.innerHTML = `
    <filter id="pb-grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="5"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <filter id="pb-shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="1" dy="2" stdDeviation="2" flood-color="#2a1d10" flood-opacity="0.3"/>
    </filter>`;
  el("rect", { width: CARD_W, height: CARD_H, fill: "#fdfaf3" }, svg);

  // Heading
  el("text", { x: 60, y: 92, "font-family": MONO, "font-size": 17, fill: SOFT }, svg).textContent = "Greetings from your";
  const title = wrap(templateName, `500 54px ${SERIF}`, 560, 2);
  title.forEach((line, i) => {
    el("text", { x: 60, y: 152 + i * 58, "font-family": SERIF, "font-size": 54, "font-weight": 500, fill: INK }, svg).textContent = line;
  });
  const n = items.length;
  const subY = 152 + title.length * 58 + 4;
  const museums = [...new Set(items.map((it) => it.details?.source_name || it.source_name).filter(Boolean))];
  el("text", { x: 60, y: subY + 6, "font-family": SANS, "font-size": 19, fill: SOFT }, svg).textContent =
    `From ${n} ${n === 1 ? "piece" : "pieces"} of art ` + (museums.length === 1 ? `at the ${museums[0].replace(/^The /, "")}` : `from ${museums.length} museums`);

  // Stamp: the collage itself, with a perforated edge and a postmark.
  const sx = 770, sy = 56, sw = 170, sh = 216;
  const perf = el("mask", { id: "pb-perf" }, defs);
  el("rect", { x: sx - 8, y: sy - 8, width: sw + 16, height: sh + 16, fill: "white" }, perf);
  for (let x = sx - 8; x <= sx + sw + 8; x += 13) {
    el("circle", { cx: x, cy: sy - 8, r: 4.5, fill: "black" }, perf);
    el("circle", { cx: x, cy: sy + sh + 8, r: 4.5, fill: "black" }, perf);
  }
  for (let yy = sy - 8; yy <= sy + sh + 8; yy += 13) {
    el("circle", { cx: sx - 8, cy: yy, r: 4.5, fill: "black" }, perf);
    el("circle", { cx: sx + sw + 8, cy: yy, r: 4.5, fill: "black" }, perf);
  }
  const stamp = el("g", { filter: "url(#pb-shadow)", transform: `rotate(2.5 ${sx + sw / 2} ${sy + sh / 2})` }, svg);
  el("rect", { x: sx - 8, y: sy - 8, width: sw + 16, height: sh + 16, fill: "#fffdf8", mask: "url(#pb-perf)" }, stamp);
  if (stampSrc) el("image", { href: stampSrc, x: sx, y: sy, width: sw, height: sw, preserveAspectRatio: "xMidYMid slice" }, stamp);
  // The name sits in the middle of the strip under the picture, with room either side.
  el("text", { x: sx + sw / 2, y: sy + sw + (sh - sw) / 2 + 5, "text-anchor": "middle", "font-family": MONO, "font-size": 11.5, "letter-spacing": 0.2, fill: INK }, stamp).textContent = "Everyday Masterpiece";
  // Postmark: two rings with the date on two short lines inside, and wavy cancel lines across the picture only.
  const pmx = 690, pmy = 170;
  const pm = el("g", { opacity: 0.6, fill: "none", stroke: "#3a3f6b", "stroke-width": 2 }, svg);
  el("circle", { cx: pmx, cy: pmy, r: 56 }, pm);
  el("circle", { cx: pmx, cy: pmy, r: 47 }, pm);
  for (let k = 0; k < 4; k++) el("path", { d: `M752 ${pmy - 22 + k * 12} q 25 -8 50 0 t 50 0 t 50 0` }, pm);
  const ink = { "text-anchor": "middle", "font-family": MONO, fill: "#3a3f6b", stroke: "none" };
  el("text", { ...ink, x: pmx, y: pmy - 2, "font-size": 15, "font-weight": 700, "letter-spacing": 0.5 }, pm).textContent =
    madeOn.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  el("text", { ...ink, x: pmx, y: pmy + 18, "font-size": 13, "letter-spacing": 2 }, pm).textContent = String(madeOn.getFullYear());

  // One entry per piece.
  // Rows shrink as pieces are added; past what fits even at the smallest size, the rest are counted on one line.
  const top = 300, footer = 150, avail = CARD_H - top - footer, minRow = 48;
  const maxRows = Math.floor(avail / minRow);
  const shown = n > maxRows ? items.slice(0, maxRows - 1) : items;
  const rowH = Math.min(150, avail / Math.max(shown.length + (shown.length < n ? 1 : 0), 1));
  const tight = rowH < 72, compact = rowH < 110;
  const thumb = Math.min(96, rowH - (tight ? 10 : 18));
  const titleSize = tight ? 18 : compact ? 21 : 25, infoSize = compact ? 15 : 16, infoStep = compact ? 20 : 22;
  const linkFont = `13px ${MONO}`;
  el("line", { x1: 60, x2: CARD_W - 60, y1: top - 26, y2: top - 26, stroke: INK, "stroke-width": 1 }, svg);
  shown.forEach((it, i) => {
    const d = it.details || { title: it.title, date: it.date, maker: it.maker, medium: "", page_url: it.url, record_url: "", source_name: it.source_name };
    const y = top + i * rowH;
    const row = el("g", { class: "pb-entry", "data-item": it.key }, svg);
    const clipId = `pb-thumb-${i}`;
    el("path", { d: tornSquare(rand, 60, y, thumb) }, el("clipPath", { id: clipId }, defs));
    const tg = el("g", { filter: "url(#pb-shadow)" }, row);
    el("path", { d: tornSquare(rand, 57, y - 3, thumb + 6), fill: "#fffdf8" }, tg);
    const ig = el("g", { "clip-path": `url(#${clipId})` }, tg);
    const cover = Math.max(thumb / it.w, thumb / it.h) * 1.8;
    el("image", { href: it.src, x: 60 + thumb / 2 - (it.w * cover) / 2, y: y + thumb / 2 - (it.h * cover) / 2, width: it.w * cover, height: it.h * cover }, ig);

    const tx = 60 + thumb + 28, maxW = CARD_W - 60 - tx;
    const links = [[d.page_url, "View at the museum"], [d.record_url, "Full record"]].filter(([href]) => href);
    const linksW = links.reduce((w, [, label], k) => w + textWidth(label, linkFont) + (k ? 28 : 0), 0);
    const link = (href, label, x, y) => {
      const a = el("a", { href, target: "_blank" }, row);
      el("text", { x, y, "font-family": MONO, "font-size": 13, fill: INK, "text-decoration": "underline" }, a).textContent = label;
      return x + textWidth(label, linkFont) + 28;
    };
    const info = [detailLine(d), d.medium, d.source_name].filter(Boolean).join(" · ");
    if (tight) {
      // Smallest rows: the title, then the details and the links side by side.
      el("text", { x: tx, y: y + 16, "font-family": SERIF, "font-size": titleSize, "font-weight": 600, fill: INK }, row).textContent = wrap(d.title, `600 ${titleSize}px ${SERIF}`, maxW, 1)[0] || "";
      const iy = y + 36;
      el("text", { x: tx, y: iy, "font-family": SANS, "font-size": 13, fill: SOFT }, row).textContent = wrap(info, `13px ${SANS}`, maxW - linksW - 24, 1)[0] || "";
      let lx = CARD_W - 60 - linksW;
      for (const [href, label] of links) lx = link(href, label, lx, iy);
      return;
    }
    let ly = y + 20;
    const titleLines = wrap(d.title, `600 ${titleSize}px ${SERIF}`, maxW, compact ? 1 : 2);
    titleLines.forEach((line) => {
      el("text", { x: tx, y: ly, "font-family": SERIF, "font-size": titleSize, "font-weight": 600, fill: INK }, row).textContent = line;
      ly += titleSize + 4;
    });
    const infoLines = wrap(info, `${infoSize}px ${SANS}`, maxW, compact ? 1 : 2);
    infoLines.forEach((line) => {
      el("text", { x: tx, y: ly, "font-family": SANS, "font-size": infoSize, fill: SOFT }, row).textContent = line;
      ly += infoStep;
    });
    // The ways to read more, under the details.
    let bx = tx;
    for (const [href, label] of links) bx = link(href, label, bx, ly + 1);
  });
  if (shown.length < n) {
    const more = n - shown.length;
    el("text", { x: 60, y: top + shown.length * rowH + 22, "font-family": MONO, "font-size": 14, fill: SOFT }, svg).textContent =
      `and ${more} more ${more === 1 ? "piece" : "pieces"}`;
  }

  // Footer: how old everything in the collage is, all together.
  const span = artSpan(items);
  const fy = CARD_H - 100;
  el("line", { x1: 60, x2: CARD_W - 60, y1: fy - 40, y2: fy - 40, stroke: INK, "stroke-width": 1 }, svg);
  if (span) {
    el("text", { x: 60, y: fy, "font-family": SERIF, "font-size": 26, fill: INK }, svg).textContent =
      `Your collage holds ${span.years.toLocaleString()} years of art,`;
    el("text", { x: 60, y: fy + 34, "font-family": SERIF, "font-size": 26, fill: INK }, svg).textContent =
      span.earliest === span.latest ? `all from ${formatYear(span.earliest)}.` : `made between ${formatYear(span.earliest)} and ${formatYear(span.latest)}.`;
  }
  el("text", { x: CARD_W - 60, y: fy + 34, "text-anchor": "end", "font-family": MONO, "font-size": 12, fill: SOFT }, svg).textContent =
    "All images: open-licence museum collections";
  el("rect", { width: CARD_W, height: CARD_H, filter: "url(#pb-grain)", opacity: 0.07, style: "mix-blend-mode:multiply", "pointer-events": "none" }, svg);
}
