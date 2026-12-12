import { pictureFor, todayKey } from "/assets/daily.js";
import { buildFront, buildBack, CARD_W, CARD_H, FRONT_SIZE } from "/assets/postcard.js";

const NS = "http://www.w3.org/2000/svg";
const SIZE = 600;
const $ = (id) => document.getElementById(id);

const state = {
  day: null,         // the day being made (YYYY-MM-DD)
  template: null,
  scraps: [],        // the day's gallery of 100 pictures
  kinds: [],         // the gallery's type filters
  filters: new Set(),// which type filters are on (none on shows everything)
  round: 0,          // how many times the gallery was refreshed today
  pieces: [],        // {id, scrap, region, cx, cy, scale, rot, z, rips: [[x,y]...][]}
  selected: null,
  nextId: 1,
};


// ---------- helpers ----------
function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}
function scrapLabel(s) {
  const bits = [s.maker, s.date].filter(Boolean).join(", ");
  return `Detail from ${s.title}${bits ? " (" + bits + ")" : ""}${s.source_name ? " · " + s.source_name : ""}`;
}
function imageUrl(s) { return `/images/${s.id}.jpg`; }
function thumbUrl(s) { return `/images/${s.id}.jpg?size=thumb`; }
// Deterministic jitter so a tear keeps its shape across redraws.
function jitter(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// ---------- gallery ----------
function drawOutline(svg, template, { tinted, stroke = true }) {
  template.shapes.forEach((shape, i) => {
    const color = template.regions[shape.r].color;
    el("path", {
      d: shape.d,
      "fill-rule": shape.rule || "nonzero",
      fill: tinted ? color : "#fbf7ee",
      "fill-opacity": tinted ? 0.55 : 1,
      stroke: stroke ? "#8b7f70" : "none",
      "stroke-width": 1.4,
      "stroke-linejoin": "round",
      "data-r": shape.r,
      "data-i": i,
    }, svg);
  });
  if (stroke) for (const d of template.lines) el("path", { d, fill: "none", stroke: "#8b7f70", "stroke-width": 1.4, "stroke-linecap": "round" }, svg);
}

// ---------- home: today's picture and the calendar ----------
const LONG_DATE = { weekday: "long", day: "numeric", month: "long", year: "numeric" };
function dayDate(day) { return new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)); }
let postcardsByDay = {};
let calMonth = null;

function showOnly(view) {
  for (const id of ["home", "table", "postcard"]) $(id).hidden = id !== view;
  const onTable = view === "table";
  $("back").hidden = !onTable;
  $("export").hidden = !onTable;
  $("make-postcard").hidden = !onTable;
  if (!onTable) $("template-name").textContent = "";
  hideTooltip();
}

// The day the home shows and the collage works on: always today.
function workDay() { return todayKey(); }

async function showHome() {
  await flushDraft();
  showOnly("home");
  const day = workDay();
  const t = pictureFor(day);
  $("today-date").textContent = dayDate(day).toLocaleDateString(undefined, LONG_DATE);
  $("today-name").textContent = t.name;
  $("today-note").textContent = "Everyone who opens Everyday Masterpiece today gets this same outline, and fills it their own way.";
  $("today-status").textContent = "";
  const [cards, draft] = await Promise.all([
    fetch("/api/postcards").then((r) => (r.ok ? r.json() : { postcards: [] })),
    fetch(`/api/days/${day}/draft`).then((r) => (r.ok ? r.json() : { pieces: [] })),
  ]);
  postcardsByDay = Object.fromEntries(cards.postcards.map((c) => [c.date, c]));
  const made = postcardsByDay[day];
  // Once the day's postcard is made, the card shows it in place of the blank outline.
  const card = $("today-card");
  card.innerHTML = "";
  card.classList.toggle("made", Boolean(made));
  if (made) {
    card.appendChild(Object.assign(new Image(), { src: made.image_url, alt: "" }));
    card.setAttribute("aria-label", `See the ${made.template_name} postcard`);
  } else {
    const svg = el("svg", { viewBox: `0 0 ${SIZE} ${SIZE}` });
    drawOutline(svg, t, { tinted: true });
    card.appendChild(svg);
    card.setAttribute("aria-label", "Open the picture");
  }
  $("today-share").hidden = !made;
  const startBtn = $("today-start");
  startBtn.textContent = made ? "Change collage" : draft.pieces.length ? "Keep going" : "Start today's collage";
  startBtn.className = made ? "ghost" : "primary";
  if (made) prepareShare(day, made);
  if (!calMonth) calMonth = new Date(dayDate(day).getFullYear(), dayDate(day).getMonth(), 1);
  renderCalendar();
}

function renderCalendar() {
  const grid = $("cal-grid");
  grid.innerHTML = "";
  $("cal-title").textContent = calMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const offset = (calMonth.getDay() + 6) % 7;
  const days = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0).getDate();
  for (let i = 0; i < offset; i++) grid.appendChild(Object.assign(document.createElement("div"), { className: "cal-cell blank" }));
  const today = todayKey();
  for (let d = 1; d <= days; d++) {
    const key = todayKey(new Date(calMonth.getFullYear(), calMonth.getMonth(), d));
    const card = postcardsByDay[key];
    // Days with a postcard open it; coming days are plain cells until they arrive.
    const future = key > today;
    const cell = document.createElement(card ? "button" : "div");
    cell.className = "cal-cell" + (key === today ? " today" : "") + (card ? " made" : "") + (future ? " future" : "") + (key === workDay() ? " picked" : "");
    cell.dataset.day = key;
    cell.innerHTML = `<span class="cal-num">${d}</span>` + (card ? `<img src="${card.image_url}" alt="">` : "");
    if (card) cell.title = `${card.template_name}: ${card.pieces_count} ${card.pieces_count === 1 ? "artwork" : "artworks"}`;
    if (card) cell.addEventListener("click", () => openSavedPostcard(key));
    grid.appendChild(cell);
  }
  const count = Object.keys(postcardsByDay).length;
  $("cal-empty").textContent = count
    ? `${count} ${count === 1 ? "postcard" : "postcards"} so far. Click one to see both sides.`
    : "Each day you make a postcard, it lands here.";
}

function bindHome() {
  $("today-start").addEventListener("click", openToday);
  $("today-card").addEventListener("click", () => (postcardsByDay[workDay()] ? openSavedPostcard(workDay()) : openToday()));
  $("today-share").addEventListener("click", sharePostcard);
  $("cal-prev").addEventListener("click", () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCalendar(); });
  $("cal-next").addEventListener("click", () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCalendar(); });
}

// ---------- saving the day's collage as it changes ----------
let saveTimer = null;
let restoring = false;
function serializePiece(p) {
  return { id: p.id, scrap: p.scrap, region: p.region, cx: p.cx, cy: p.cy, scale: p.scale, rot: p.rot, z: p.z, rips: p.rips };
}
function draftBody() {
  return JSON.stringify({ template_id: state.template.id, pieces: state.pieces.map(serializePiece) });
}
function scheduleSave() {
  if (restoring || !state.day) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushDraft, 600);
}
async function flushDraft(keepalive = false) {
  if (!saveTimer || !state.day) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await fetch(`/api/days/${state.day}/draft`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: draftBody(), keepalive }).catch(() => {});
}

// ---------- gallery ----------
// One open gallery of 100 museum pictures for the day. The type filters narrow
// what's shown; "New 100" draws a different hundred. Nothing says where a
// picture "belongs": that's the user's call.
let galleryPoll = null;

async function loadGallery() {
  clearTimeout(galleryPoll);
  const t = state.template;
  const colors = Object.keys(t.regions).sort((a, b) => a - b).map((r) => t.regions[r].color.slice(1)).join(",");
  const res = await fetch(`/api/gallery?date=${state.day}&round=${state.round}&colors=${colors}`);
  const g = res.ok ? await res.json() : { ready: false, scraps: [], kinds: [] };
  if (state.template !== t) return;
  state.scraps = g.scraps;
  state.kinds = g.kinds;
  renderTray(g.ready);
  if (!g.ready) galleryPoll = setTimeout(loadGallery, 5000);
}

function renderTray(ready) {
  const wrap = $("tray-gallery");
  const filters = $("tray-filters");
  wrap.innerHTML = "";
  filters.innerHTML = "";
  if (!ready) {
    $("tray-count").textContent = "";
    wrap.innerHTML = `<p class="tray-empty">Gathering pictures from the museums. They'll appear here on their own.</p>`;
    return;
  }
  const counts = {};
  for (const s of state.scraps) counts[s.kind] = (counts[s.kind] || 0) + 1;
  for (const k of state.kinds) {
    if (!counts[k.id]) continue;
    const on = state.filters.has(k.id);
    const chip = document.createElement("button");
    chip.className = "chip" + (on ? " on" : "");
    chip.dataset.kind = k.id;
    chip.setAttribute("aria-pressed", String(on));
    chip.innerHTML = `${k.label} <span class="chip-count">${counts[k.id]}</span>`;
    chip.addEventListener("click", () => {
      if (on) state.filters.delete(k.id); else state.filters.add(k.id);
      renderTray(true);
    });
    filters.appendChild(chip);
  }
  if (state.filters.size) {
    const all = document.createElement("button");
    all.className = "chip clear";
    all.textContent = "Show all";
    all.addEventListener("click", () => { state.filters.clear(); renderTray(true); });
    filters.appendChild(all);
  }
  const shown = state.scraps.filter((s) => !state.filters.size || state.filters.has(s.kind));
  const museums = new Set(state.scraps.map((s) => s.source)).size;
  $("tray-count").textContent = state.filters.size
    ? `Showing ${shown.length} of ${state.scraps.length} pictures`
    : `${state.scraps.length} pictures from ${museums} ${museums === 1 ? "museum" : "museums"}`;
  for (const s of shown) {
    const div = document.createElement("div");
    div.className = "scrap";
    div.dataset.id = s.id;
    div.dataset.kind = s.kind;
    div.innerHTML = `<img src="${thumbUrl(s)}" alt="" loading="lazy">`;
    div.addEventListener("pointerenter", (e) => showTooltip(s, e));
    div.addEventListener("pointermove", (e) => moveTooltip(e));
    div.addEventListener("pointerleave", hideTooltip);
    div.addEventListener("pointerdown", (e) => startTrayDrag(e, s, s.suggested_region));
    wrap.appendChild(div);
  }
  if (!shown.length) wrap.innerHTML = `<p class="tray-empty">Nothing of that type in this hundred. Try "New 100" or another filter.</p>`;
}

function refreshGallery() {
  state.round += 1;
  localStorage.setItem(`ct-round-${state.day}`, String(state.round));
  document.querySelector(".tray").scrollTop = 0;
  loadGallery();
}

function updateTrayTip() {
  const swapping = state.selected !== null;
  $("tray-tip").textContent = swapping
    ? "Click a picture to swap it into the selected piece, or drag one onto the sheet."
    : "Drag any picture onto any space. Hover one to see what it is.";
  document.querySelector(".tray").classList.toggle("swapping", swapping);
}

// ---------- tooltip ----------
// The hover label: the artwork's title, then who made it and when, then the museum.
function showTooltip(s, e) {
  const tip = $("tooltip");
  const line = (cls, text) => Object.assign(document.createElement("span"), { className: cls, textContent: text });
  const made = [s.maker, s.date].filter(Boolean).join(", ");
  tip.replaceChildren(line("tip-title", s.title), ...(made ? [line("tip-meta", made)] : []), ...(s.source_name ? [line("tip-source", s.source_name)] : []));
  tip.hidden = false;
  moveTooltip(e);
}
function moveTooltip(e) {
  const tip = $("tooltip");
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = x + "px";
  tip.style.top = e.clientY + 16 + "px";
}
function hideTooltip() { $("tooltip").hidden = true; }

// ---------- sheet geometry ----------
const sheet = $("sheet");
const NEON = "#eaff3d";
const NEON_SHADOW = "#2b2a00";
const LABEL_SIZE = 16;
const FULL_SHEET = "M0 0 H600 V600 H0 Z";
let outlineLayer, piecesLayer, overlayLayer, hitLayer, defs, previewPath;

function sheetPoint(clientX, clientY) {
  const p = new DOMPoint(clientX, clientY).matrixTransform(sheet.getScreenCTM().inverse());
  return p;
}
function shapeEls() { return [...outlineLayer.querySelectorAll("path[data-i]")]; }

function regionAt(pt) {
  const els = shapeEls();
  for (let i = els.length - 1; i >= 0; i--) {
    if (els[i].isPointInFill(pt)) return Number(els[i].dataset.r);
  }
  return null;
}

function regionBBox(r) {
  let box = null;
  for (const p of shapeEls()) {
    if (Number(p.dataset.r) !== r) continue;
    const b = p.getBBox();
    if (!box) box = { x: b.x, y: b.y, x2: b.x + b.width, y2: b.y + b.height };
    else box = { x: Math.min(box.x, b.x), y: Math.min(box.y, b.y), x2: Math.max(box.x2, b.x + b.width), y2: Math.max(box.y2, b.y + b.height) };
  }
  return { x: box.x, y: box.y, w: box.x2 - box.x, h: box.y2 - box.y };
}

function tearPath(points, seed, extra = 0) {
  // Turn the dragged line into a tapered, ragged tongue of paper.
  if (points.length < 2) return "";
  const pts = [...points];
  const [a, b] = [pts[0], pts[Math.min(3, pts.length - 1)]];
  const len0 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  pts.unshift([a[0] - ((b[0] - a[0]) / len0) * 16, a[1] - ((b[1] - a[1]) / len0) * 16]);
  const total = pts.length - 1;
  const left = [], right = [];
  pts.forEach((p, i) => {
    const q = pts[Math.min(i + 1, total)], o = pts[Math.max(i - 1, 0)];
    let dx = q[0] - o[0], dy = q[1] - o[1];
    const l = Math.hypot(dx, dy) || 1;
    dx /= l; dy /= l;
    const t = i / total;
    const base = 36 * Math.pow(1 - t, 0.6) + 4 + extra;
    const wl = base * (0.75 + 0.5 * jitter(seed + i * 2));
    const wr = base * (0.75 + 0.5 * jitter(seed + i * 2 + 1));
    left.push([p[0] - dy * wl, p[1] + dx * wl]);
    right.push([p[0] + dy * wr, p[1] - dx * wr]);
  });
  const end = pts[total];
  const ring = [...left, [end[0], end[1]], ...right.reverse()];
  return "M" + ring.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" L") + " Z";
}

function simplify(points, minDist = 6) {
  const out = [points[0]];
  for (const p of points.slice(1)) {
    const l = out[out.length - 1];
    if (Math.hypot(p[0] - l[0], p[1] - l[1]) >= minDist) out.push(p);
  }
  return out;
}

// ---------- sheet render ----------
function setupSheet() {
  sheet.innerHTML = "";
  defs = el("defs", {}, sheet);
  defs.innerHTML = `
    <filter id="rough" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700">
      <feTurbulence type="fractalNoise" baseFrequency="0.07" numOctaves="3" seed="4" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="9" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="rough-deckle" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700">
      <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="3" seed="11" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="11" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="erode3" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700"><feMorphology operator="erode" radius="3"/></filter>
    <filter id="erode1" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700"><feMorphology operator="erode" radius="1"/></filter>
    <filter id="neon" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700">
      <feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="glow"/>
      <feMerge><feMergeNode in="glow"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="shadow" filterUnits="userSpaceOnUse" x="-50" y="-50" width="700" height="700">
      <feDropShadow dx="1.2" dy="2.2" stdDeviation="2.2" flood-color="#3b2a1a" flood-opacity="0.38"/>
    </filter>`;
  el("rect", { width: SIZE, height: SIZE, fill: "#fbf7ee" }, sheet);
  outlineLayer = el("g", { id: "outline" }, sheet);
  drawOutline(outlineLayer, state.template, { tinted: false, stroke: false });
  piecesLayer = el("g", { id: "pieces" }, sheet);
  overlayLayer = el("g", { id: "overlay", "pointer-events": "none" }, sheet);
  hitLayer = el("g", { id: "hits", visibility: "hidden" }, sheet);
  renderPieces();
}

function maskFor(piece, deckle) {
  const t = state.template;
  const id = `${deckle ? "d" : "m"}-${piece.id}`;
  const mask = el("mask", { id, maskUnits: "userSpaceOnUse", x: -50, y: -50, width: 700, height: 700 }, defs);
  const g = el("g", { filter: `url(#${deckle ? "rough-deckle" : "rough"})` }, mask);
  const slack = deckle ? 12 : 6;
  const first = t.shapes.findIndex((s) => s.r === piece.region);
  const cut = el("g", { filter: `url(#${deckle ? "erode1" : "erode3"})` });
  // Paint the template from this region's first shape on: own shapes white,
  // anything painted later black, so the piece shows only where its region does.
  t.shapes.forEach((s, i) => {
    if (i < first) return;
    if (s.r === piece.region) {
      if (cut.childNodes.length) { g.appendChild(cut.cloneNode(true)); cut.innerHTML = ""; }
      el("path", { d: s.d, fill: "white", stroke: "white", "stroke-width": slack, "stroke-linejoin": "round", "fill-rule": s.rule || "nonzero" }, g);
    } else {
      el("path", { d: s.d, fill: "black", "fill-rule": s.rule || "nonzero" }, cut);
    }
  });
  if (cut.childNodes.length) g.appendChild(cut);
  piece.rips.forEach((rip, k) => {
    el("path", { d: tearPath(rip, piece.id * 100 + k * 17, deckle ? 3 : 0), fill: "white", stroke: "white", "stroke-width": deckle ? 4 : 0 }, g);
  });
  return id;
}

function imageTransform(p) {
  return `translate(${p.cx} ${p.cy}) rotate(${p.rot}) scale(${p.scale}) translate(${-p.scrap.w / 2} ${-p.scrap.h / 2})`;
}

function renderPieces() {
  piecesLayer.innerHTML = "";
  defs.querySelectorAll("mask:not(.neon-mask)").forEach((m) => m.remove());
  const sorted = [...state.pieces].sort((a, b) => a.z - b.z);
  for (const p of sorted) {
    const mId = maskFor(p, false);
    const dId = maskFor(p, true);
    const g = el("g", { class: "piece", "data-id": p.id, filter: "url(#shadow)" }, piecesLayer);
    el("rect", { x: -50, y: -50, width: 700, height: 700, fill: "#f4eddc", mask: `url(#${dId})` }, g);
    const ig = el("g", { mask: `url(#${mId})` }, g);
    el("image", { href: imageUrl(p.scrap), width: p.scrap.w, height: p.scrap.h, transform: imageTransform(p), preserveAspectRatio: "none", "data-img": p.id }, ig);
  }
  renderOverlay();
  renderHits();
  scheduleSave();
  const btn = $("make-postcard");
  btn.disabled = state.pieces.length === 0;
  btn.title = btn.disabled ? "Place a few scraps first" : "";
}

function renderOverlay() {
  overlayLayer.innerHTML = "";
  const t = state.template;
  const filled = new Set(state.pieces.map((p) => p.region));
  // The outline and numbers ride above every scrap in neon yellow, so the
  // picture's lines stay visible however much is glued over them.
  const neon = el("g", { filter: "url(#neon)" }, overlayLayer);
  const ink = { fill: "none", "stroke-linejoin": "round", "stroke-linecap": "round" };
  // Each shape's line shows only where the shape itself shows: anything painted
  // after it hides the part of its line underneath (the cushion's edge stops at the cat).
  defs.querySelectorAll("mask.neon-mask").forEach((m) => m.remove());
  t.shapes.forEach((s, i) => {
    if (s.d === FULL_SHEET) return;
    const later = t.shapes.slice(i + 1);
    const g = el("g", {}, neon);
    if (later.length) {
      const mask = el("mask", { id: `neon-m-${i}`, class: "neon-mask", maskUnits: "userSpaceOnUse", x: -50, y: -50, width: 700, height: 700 }, defs);
      el("rect", { x: -50, y: -50, width: 700, height: 700, fill: "white" }, mask);
      for (const o of later) el("path", { d: o.d, fill: "black", "fill-rule": o.rule || "nonzero" }, mask);
      g.setAttribute("mask", `url(#neon-m-${i})`);
    }
    el("path", { d: s.d, ...ink, stroke: NEON_SHADOW, "stroke-width": 3.6, "stroke-opacity": 0.45 }, g);
    el("path", { d: s.d, ...ink, stroke: NEON, "stroke-width": 1.8 }, g);
  });
  for (const d of t.lines) {
    el("path", { d, ...ink, stroke: NEON_SHADOW, "stroke-width": 3.6, "stroke-opacity": 0.45 }, neon);
    el("path", { d, ...ink, stroke: NEON, "stroke-width": 1.8 }, neon);
  }
  for (const [n, [x, y]] of Object.entries(t.labels)) {
    el("text", {
      x, y, "font-size": LABEL_SIZE, "text-anchor": "middle", "dominant-baseline": "central",
      fill: NEON, stroke: NEON_SHADOW, "stroke-width": 3, "stroke-opacity": 0.6, "paint-order": "stroke",
      "font-family": "'Atkinson Hyperlegible', ui-sans-serif, system-ui, sans-serif", "font-weight": 700,
      class: filled.has(Number(n)) ? "label filled" : "label",
    }, neon).textContent = n;
  }
  const sel = selectedPiece();
  if (sel) {
    for (const s of t.shapes) {
      if (s.r !== sel.region) continue;
      el("path", { d: s.d, fill: "none", stroke: "#9c3b25", "stroke-width": 2, "stroke-dasharray": "6 5", "fill-rule": s.rule || "nonzero" }, overlayLayer);
    }
  }
  previewPath = el("path", { fill: "rgba(156,59,37,.18)", stroke: "#9c3b25", "stroke-width": 1.5, "stroke-dasharray": "4 3" }, overlayLayer);
}

function renderHits() {
  hitLayer.innerHTML = "";
  for (const p of state.pieces) {
    p.rips.forEach((rip, k) => el("path", { d: tearPath(rip, p.id * 100 + k * 17), "data-tongue": p.id }, hitLayer));
  }
  const sel = selectedPiece();
  if (sel) {
    for (const s of state.template.shapes) {
      if (s.r === sel.region) el("path", { d: s.d, fill: "none", stroke: "black", "stroke-width": 24, "data-edge": sel.id }, hitLayer);
    }
    sel.rips.forEach((rip, k) => el("path", { d: tearPath(rip, sel.id * 100 + k * 17), fill: "none", stroke: "black", "stroke-width": 20, "data-edge": sel.id }, hitLayer));
  }
}

function selectedPiece() { return state.pieces.find((p) => p.id === state.selected) || null; }

function pieceAt(pt) {
  const r = regionAt(pt);
  const sorted = [...state.pieces].sort((a, b) => b.z - a.z);
  for (const p of sorted) {
    const tongues = [...hitLayer.querySelectorAll(`path[data-tongue="${p.id}"]`)];
    if (tongues.some((t) => t.isPointInFill(pt))) return p;
    if (p.region === r) return p;
  }
  return null;
}

function nearSelectedEdge(pt) {
  const sel = selectedPiece();
  if (!sel) return false;
  return [...hitLayer.querySelectorAll(`path[data-edge="${sel.id}"]`)].some((e) => e.isPointInStroke(pt));
}

// ---------- pieces ----------
function addPiece(scrap, region) {
  const box = regionBBox(region);
  const cover = Math.max(box.w, box.h) * 1.1;
  const scale = cover / (Math.min(scrap.w, scrap.h) * 0.55);
  const piece = {
    id: state.nextId++, scrap, region,
    cx: box.x + box.w / 2, cy: box.y + box.h / 2,
    scale, rot: Math.round((Math.random() - 0.5) * 8),
    z: state.nextId, rips: [],
  };
  state.pieces.push(piece);
  select(piece.id);
}

function select(id) {
  state.selected = id;
  renderPieces();
  updatePieceBar();
  updateTrayTip();
}

function updatePieceBar() {
  const p = selectedPiece();
  $("piecebar").hidden = !p;
  $("hint").hidden = !!p;
  if (!p) return;
  $("piece-label").textContent = scrapLabel(p.scrap);
  $("piece-label").title = scrapLabel(p.scrap);
  $("piece-link").href = p.scrap.url;
  $("piece-link").textContent = p.scrap.source_name ? `View at the ${p.scrap.source_name.replace(/^The /, "")}` : "View at the museum";
  $("ctl-scale").value = p.scale;
  $("ctl-rotate").value = p.rot;
  $("ctl-untear").disabled = p.rips.length === 0;
}

function bindPieceBar() {
  $("ctl-scale").addEventListener("input", (e) => { const p = selectedPiece(); if (!p) return; p.scale = Number(e.target.value); updateImage(p); });
  $("ctl-rotate").addEventListener("input", (e) => { const p = selectedPiece(); if (!p) return; p.rot = Number(e.target.value); updateImage(p); });
  $("ctl-forward").addEventListener("click", () => { const p = selectedPiece(); if (!p) return; p.z = Math.max(...state.pieces.map((q) => q.z)) + 1; renderPieces(); });
  $("ctl-back").addEventListener("click", () => { const p = selectedPiece(); if (!p) return; p.z = Math.min(...state.pieces.map((q) => q.z)) - 1; renderPieces(); });
  $("ctl-untear").addEventListener("click", () => { const p = selectedPiece(); if (!p) return; p.rips.pop(); renderPieces(); updatePieceBar(); });
  $("ctl-remove").addEventListener("click", () => { state.pieces = state.pieces.filter((q) => q.id !== state.selected); select(null); });
}

function updateImage(p) {
  const img = piecesLayer.querySelector(`image[data-img="${p.id}"]`);
  if (img) img.setAttribute("transform", imageTransform(p));
  scheduleSave();
}

// ---------- sheet interaction ----------
const pointers = new Map();
let gesture = null;

function bindSheet() {
  sheet.addEventListener("pointerdown", (e) => {
    sheet.setPointerCapture(e.pointerId);
    const pt = sheetPoint(e.clientX, e.clientY);
    pointers.set(e.pointerId, pt);
    hideTooltip();
    if (pointers.size === 2 && selectedPiece()) {
      const [a, b] = [...pointers.values()];
      const p = selectedPiece();
      gesture = { kind: "pinch", dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), scale: p.scale, rot: p.rot };
      previewPath.setAttribute("d", "");
      return;
    }
    if (nearSelectedEdge(pt)) {
      gesture = { kind: "tear", points: [[pt.x, pt.y]] };
      return;
    }
    const hit = pieceAt(pt);
    if (hit) {
      if (hit.id !== state.selected) select(hit.id);
      gesture = { kind: "move", start: pt, cx: hit.cx, cy: hit.cy };
      sheet.classList.add("dragging");
    } else {
      select(null);
      gesture = null;
    }
  });
  sheet.addEventListener("pointermove", (e) => {
    const pt = sheetPoint(e.clientX, e.clientY);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pt);
    if (!gesture) {
      sheet.classList.toggle("can-tear", nearSelectedEdge(pt));
      const over = !sheet.classList.contains("can-tear") && pieceAt(pt);
      sheet.classList.toggle("over-piece", !!over);
      if (over) showTooltip(over.scrap, e); else hideTooltip();
      return;
    }
    const p = selectedPiece();
    if (gesture.kind === "pinch" && pointers.size === 2 && p) {
      const [a, b] = [...pointers.values()];
      p.scale = gesture.scale * Math.hypot(b.x - a.x, b.y - a.y) / gesture.dist;
      p.rot = gesture.rot + (Math.atan2(b.y - a.y, b.x - a.x) - gesture.angle) * 180 / Math.PI;
      updateImage(p); updatePieceBar();
    } else if (gesture.kind === "move" && p) {
      p.cx = gesture.cx + pt.x - gesture.start.x;
      p.cy = gesture.cy + pt.y - gesture.start.y;
      updateImage(p);
    } else if (gesture.kind === "tear") {
      gesture.points.push([pt.x, pt.y]);
      const pts = simplify(gesture.points);
      previewPath.setAttribute("d", tearPath(pts, 1));
    }
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    sheet.classList.remove("dragging");
    if (!gesture) return;
    const p = selectedPiece();
    if (gesture.kind === "tear" && p) {
      const pts = simplify(gesture.points);
      const [a, b] = [pts[0], pts[pts.length - 1]];
      if (pts.length >= 3 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 18) {
        p.rips.push(pts);
        renderPieces();
        updatePieceBar();
      }
      previewPath.setAttribute("d", "");
    }
    gesture = pointers.size ? gesture : null;
    if (gesture && gesture.kind === "pinch" && pointers.size < 2) gesture = null;
  };
  sheet.addEventListener("pointerup", end);
  sheet.addEventListener("pointercancel", end);
  sheet.addEventListener("pointerleave", () => { if (!gesture) { hideTooltip(); } });
  sheet.addEventListener("wheel", (e) => {
    const p = selectedPiece();
    if (!p) return;
    e.preventDefault();
    p.scale = Math.max(0.1, p.scale * Math.exp(-e.deltaY * 0.0015));
    updateImage(p); updatePieceBar();
  }, { passive: false });
}

// ---------- tray drag ----------
function startTrayDrag(e, scrap, region) {
  e.preventDefault();
  hideTooltip();
  const startX = e.clientX, startY = e.clientY;
  let ghost = null;
  const move = (ev) => {
    if (!ghost && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
      ghost = document.createElement("div");
      ghost.className = "ghost-scrap";
      ghost.innerHTML = `<img src="${thumbUrl(scrap)}" alt="">`;
      document.body.appendChild(ghost);
    }
    if (ghost) { ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px"; }
  };
  const up = (ev) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!ghost) {
      // A click: swap into the selected piece, or point at where it belongs.
      const p = selectedPiece();
      if (p) { p.scrap = scrap; renderPieces(); updatePieceBar(); }
      else flashRegion(region);
      return;
    }
    ghost.remove();
    const rect = sheet.getBoundingClientRect();
    if (ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom) return;
    const r = regionAt(sheetPoint(ev.clientX, ev.clientY));
    if (r !== null) addPiece(scrap, r);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function flashRegion(region) {
  const paths = shapeEls().filter((p) => Number(p.dataset.r) === region);
  paths.forEach((p) => { p.setAttribute("fill", state.template.regions[region].color); p.setAttribute("fill-opacity", 0.5); });
  setTimeout(() => paths.forEach((p) => { p.setAttribute("fill", "#fbf7ee"); p.setAttribute("fill-opacity", 1); }), 700);
}

// ---------- export ----------
async function toDataUrl(url) {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });
}

// A picture drawn from an SVG cannot see the page's fonts, so text in it carries its own copies.
const EMBEDDED_FONTS = [
  ["Besley", "400 900", "besley-latin.woff2"],
  ["Atkinson Hyperlegible", "400", "atkinson-hyperlegible-400-latin.woff2"],
  ["Atkinson Hyperlegible", "700", "atkinson-hyperlegible-700-latin.woff2"],
  ["Atkinson Hyperlegible Mono", "200 800", "atkinson-hyperlegible-mono-latin.woff2"],
];
let embeddedFontCss = null;
async function fontCss() {
  if (embeddedFontCss === null) {
    const faces = await Promise.all(EMBEDDED_FONTS.map(async ([family, weight, file]) =>
      `@font-face{font-family:"${family}";font-weight:${weight};src:url(${await toDataUrl(`/assets/${file}`)}) format("woff2");}`));
    embeddedFontCss = faces.join("");
  }
  return embeddedFontCss;
}

// Draw an SVG on the page into a canvas, with its images and fonts inlined so they survive.
async function svgToCanvas(svg, width, height, { strip = [], onlyPieces = null } = {}) {
  const clone = svg.cloneNode(true);
  for (const sel of strip) clone.querySelector(sel)?.remove();
  // Pieces nobody can see add nothing to the picture but still cost time to draw.
  if (onlyPieces) clone.querySelectorAll(".piece").forEach((g) => { if (!onlyPieces.has(Number(g.dataset.id))) g.remove(); });
  if (clone.querySelector("text")) {
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = await fontCss();
    clone.insertBefore(style, clone.firstChild);
  }
  clone.setAttribute("width", width);
  clone.setAttribute("height", height);
  const cache = {};
  for (const img of clone.querySelectorAll("image")) {
    const href = img.getAttribute("href");
    if (href.startsWith("data:")) continue;
    cache[href] = cache[href] || await toDataUrl(href);
    img.setAttribute("href", cache[href]);
  }
  const svgText = new XMLSerializer().serializeToString(clone);
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  canvas.getContext("2d").drawImage(img, 0, 0);
  return canvas;
}

function download(canvas, name) {
  const a = document.createElement("a");
  a.download = name;
  a.href = canvas.toDataURL("image/png");
  a.click();
}

async function exportPng() {
  const canvas = await svgToCanvas(sheet, 1800, 1800, { strip: ["#overlay", "#hits"] });
  download(canvas, `collage-${state.day}.png`);
}

// ---------- postcard ----------
const detailsCache = {};
async function fetchDetails(id) {
  if (!(id in detailsCache)) {
    const res = await fetch(`/api/scraps/${id}`);
    detailsCache[id] = res.ok ? await res.json() : null;
  }
  return detailsCache[id];
}

const postcard = { mode: "made", day: null, template: null, items: [], front: null };

// Which pieces can actually be seen in the finished collage. Pieces buried under
// others (pictures tried and then covered up) don't count. Each piece is drawn in
// its own flat colour, in its real place and layer, and its colour is counted.
const VISIBLE_SIZE = 300;
const VISIBLE_MIN_SHARE = 0.002;
async function visiblePieceIds() {
  const clone = sheet.cloneNode(true);
  for (const sel of ["#overlay", "#hits", "#outline"]) clone.querySelector(sel)?.remove();
  const byColor = new Map();
  [...clone.querySelectorAll(".piece")].forEach((g, i) => {
    const r = (i + 1) & 255, gr = (i + 1) >> 8;
    byColor.set(`${r},${gr}`, Number(g.dataset.id));
    g.removeAttribute("filter");
    g.querySelector(":scope > rect")?.remove();
    const img = g.querySelector("image");
    const flat = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const k of ["width", "height", "transform"]) flat.setAttribute(k, img.getAttribute(k));
    flat.setAttribute("fill", `rgb(${r},${gr},200)`);
    img.replaceWith(flat);
  });
  clone.querySelector(":scope > rect")?.setAttribute("fill", "#000");
  clone.setAttribute("width", VISIBLE_SIZE);
  clone.setAttribute("height", VISIBLE_SIZE);
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(clone));
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = VISIBLE_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, VISIBLE_SIZE, VISIBLE_SIZE).data;
  const counts = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 2] !== 200) continue;
    const id = byColor.get(`${px[i]},${px[i + 1]}`);
    if (id !== undefined) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const min = VISIBLE_SIZE * VISIBLE_SIZE * VISIBLE_MIN_SHARE;
  return new Set([...counts].filter(([, n]) => n >= min).map(([id]) => id));
}

function postcardItems(visible) {
  // Every distinct picture that shows in the collage, bottom layer first, with the numbers it fills.
  const byId = new Map();
  for (const p of [...state.pieces].sort((a, b) => a.z - b.z)) {
    if (!visible.has(p.id)) continue;
    const s = p.scrap;
    const it = byId.get(s.id) || {
      key: String(s.id), id: s.id, src: imageUrl(s), w: s.w, h: s.h,
      title: s.title, maker: s.maker, date: s.date, url: s.url, source_name: s.source_name, regions: [],
    };
    if (!it.regions.includes(p.region)) it.regions.push(p.region);
    byId.set(s.id, it);
  }
  return [...byId.values()];
}

function daySeed(day) { return Number(day.replaceAll("-", "")) % 1000003; }

async function drawPostcard(pc = postcard, front = $("pc-front"), back = $("pc-reverse")) {
  // The back measures its text to wrap it, so the fonts must be loaded first.
  await Promise.all(["500 54px Besley", "600 22px Besley", "16px 'Atkinson Hyperlegible'", "700 12px 'Atkinson Hyperlegible'", "13px 'Atkinson Hyperlegible Mono'"].map((f) => document.fonts.load(f)));
  buildFront(front, pc.front);
  buildBack(back, pc.items, {
    templateName: pc.template.name,
    stampSrc: pc.front,
    seed: daySeed(pc.day),
    madeOn: dayDate(pc.day),
  });
}

// Both sides as full-size PNG canvases.
const SAVE_SCALE = 1.448;
async function postcardCanvases(front, back) {
  const f = Math.round(FRONT_SIZE * SAVE_SCALE);
  return [await svgToCanvas(front, f, f), await svgToCanvas(back, Math.round(CARD_W * SAVE_SCALE), Math.round(CARD_H * SAVE_SCALE))];
}

// ---------- sharing a finished postcard from the home page ----------
// The share sheet only opens straight from a click, so both sides are drawn as
// soon as the postcard is on screen, and the click hands over the finished files.
let shareReady = null; // { key, files: Promise<File[]> }
function prepareShare(day, made) {
  const key = `${day}|${made.image_url}`;
  if (shareReady && shareReady.key === key) return;
  shareReady = { key, files: renderShareFiles(day) };
  shareReady.files.catch(() => { if (shareReady && shareReady.key === key) shareReady = null; });
}

async function renderShareFiles(day) {
  const res = await fetch(`/api/postcards/${day}`);
  if (!res.ok) throw new Error(`postcard ${day}: ${res.status}`);
  const card = await res.json();
  const pc = { day, template: { ...pictureFor(day), name: card.template_name }, items: card.items, front: card.image_url };
  const ns = "http://www.w3.org/2000/svg";
  const front = document.createElementNS(ns, "svg");
  front.setAttribute("viewBox", `0 0 ${FRONT_SIZE} ${FRONT_SIZE}`);
  const back = document.createElementNS(ns, "svg");
  back.setAttribute("viewBox", `0 0 ${CARD_W} ${CARD_H}`);
  await drawPostcard(pc, front, back);
  const canvases = await postcardCanvases(front, back);
  return Promise.all(canvases.map(async (c, i) => {
    const blob = await new Promise((resolve) => c.toBlob(resolve, "image/png"));
    return new File([blob], `collage-${day}-${i ? "back" : "front"}.png`, { type: "image/png" });
  }));
}

async function sharePostcard() {
  const day = workDay();
  const made = postcardsByDay[day];
  if (!made) return;
  const status = $("today-status");
  prepareShare(day, made);
  status.textContent = "Getting both sides ready...";
  let files;
  try { files = await shareReady.files; } catch { status.textContent = "Couldn't get the postcard ready. Try again."; return; }
  if (canOpenShareSheet(files)) {
    try {
      await navigator.share({ files, title: `${made.template_name} postcard` });
      status.textContent = "";
    } catch (e) {
      // Closing the share sheet is not an error; anything else (like the click going stale) falls back to saving.
      if (e.name === "AbortError") { status.textContent = ""; return; }
      saveFiles(files);
    }
    return;
  }
  saveFiles(files);
}

// The phone's share sheet (send to Messages, Mail, Photos...). On a computer, and
// inside the workspace's window frame, it is often missing or broken, so the two
// sides are saved as pictures there instead.
function canOpenShareSheet(files) {
  if (!navigator.canShare || !matchMedia("(pointer: coarse)").matches) return false;
  if (document.featurePolicy && !document.featurePolicy.allowsFeature("web-share")) return false;
  return navigator.canShare({ files });
}

function saveFiles(files) {
  for (const file of files) {
    const a = document.createElement("a");
    a.download = file.name;
    a.href = URL.createObjectURL(file);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  $("today-status").textContent = "Saved both sides as pictures, ready to send.";
}

function showPostcardView() {
  showOnly("postcard");
  $("pc-back").innerHTML = postcard.mode === "made" ? "&larr; Back to collage" : "&larr; Back to calendar";
}

async function openPostcard() {
  if (!state.pieces.length) return;
  select(null);
  await flushDraft();
  const visible = await visiblePieceIds();
  const items = postcardItems(visible);
  await Promise.all(items.map(async (it) => { it.details = await fetchDetails(it.id); }));
  const front = (await svgToCanvas(sheet, 1200, 1200, { strip: ["#overlay", "#hits"], onlyPieces: visible })).toDataURL("image/png");
  Object.assign(postcard, { mode: "made", day: state.day, template: state.template, items, front });
  showPostcardView();
  await drawPostcard();
  $("pc-status").textContent = "Keeping it in your calendar...";
  const res = await fetch("/api/postcards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      date: state.day, template_id: state.template.id, template_name: state.template.name,
      front_png: front, items, pieces: state.pieces.map(serializePiece),
    }),
  }).catch(() => null);
  $("pc-status").textContent = res && res.ok ? "Kept in your calendar." : "Couldn't keep it in your calendar. Try making it again.";
}

async function openSavedPostcard(day) {
  const res = await fetch(`/api/postcards/${day}`);
  if (!res.ok) return;
  const card = await res.json();
  Object.assign(postcard, { mode: "saved", day, template: { ...pictureFor(day), name: card.template_name }, items: card.items, front: card.image_url });
  showPostcardView();
  await drawPostcard();
  $("pc-status").textContent = `Made for ${dayDate(day).toLocaleDateString(undefined, LONG_DATE)}`;
}

function closePostcard() {
  if (postcard.mode === "made" && state.day === postcard.day) {
    showOnly("table");
    $("template-name").textContent = tableTitle();
  } else {
    showHome();
  }
}

// What the hover label shows for one entry on the back: the museum's record when it was fetched.
function itemLabel(key) {
  const it = postcard.items.find((x) => x.key === key);
  if (!it) return null;
  const d = it.details || it;
  return { title: d.title, maker: d.maker, date: d.date, source_name: d.source_name };
}

function bindPostcard() {
  $("make-postcard").addEventListener("click", openPostcard);
  $("pc-back").addEventListener("click", closePostcard);
  $("pc-save").addEventListener("click", async () => {
    const name = `collage-${postcard.day}`;
    const [front, back] = await postcardCanvases($("pc-front"), $("pc-reverse"));
    download(front, `${name}-front.png`);
    download(back, `${name}-back.png`);
  });
  // Hovering an entry on the back says what it is.
  const svg = $("pc-reverse");
  const light = (key) => svg.querySelectorAll(".pb-entry").forEach((e) => e.classList.toggle("lit", e.dataset.item === key));
  svg.addEventListener("pointermove", (e) => {
    const hit = e.target.closest("[data-item]");
    if (!hit) { hideTooltip(); light(null); return; }
    const label = itemLabel(hit.dataset.item);
    if (label) showTooltip(label, e); else hideTooltip();
    light(hit.dataset.item);
  });
  svg.addEventListener("pointerleave", () => { hideTooltip(); light(null); });
}

// ---------- boot ----------
function tableTitle() {
  const date = dayDate(state.day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  return `${state.template.name}, ${date}`;
}

async function openToday() {
  const day = workDay();
  const t = pictureFor(day);
  clearTimeout(saveTimer);
  saveTimer = null;
  Object.assign(state, { day, template: t, pieces: [], selected: null, scraps: [], nextId: 1 });
  state.round = Number(localStorage.getItem(`ct-round-${day}`) || 0);
  showOnly("table");
  $("template-name").textContent = tableTitle();
  restoring = true;
  setupSheet();
  const draft = await fetch(`/api/days/${day}/draft`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (draft && draft.template_id === t.id && draft.pieces.length) {
    state.pieces = draft.pieces.map((p) => ({ ...p, rips: p.rips || [] }));
    state.nextId = Math.max(...state.pieces.map((p) => p.id)) + 1;
  }
  renderPieces();
  restoring = false;
  loadGallery();
  updatePieceBar();
  updateTrayTip();
}

async function boot() {
  bindHome();
  bindSheet();
  bindPieceBar();
  bindPostcard();
  $("back").addEventListener("click", showHome);
  $("export").addEventListener("click", exportPng);
  $("tray-refresh").addEventListener("click", refreshGallery);
  window.addEventListener("pagehide", () => flushDraft(true));
  if (new URLSearchParams(location.search).get("view") === "today") openToday();
  else showHome();
}
boot();
