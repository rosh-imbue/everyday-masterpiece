// The day's picture: one simple, blocky paint-by-numbers outline per day, the same
// for everyone who opens the app that day. The date picks the scene and seeds its
// shapes and colours, so no server has to agree on it.
//
// A picture has the same shape as the hand-drawn ones in templates.js: `regions`
// (part, target colour, hint), `shapes` in painter's order (the first is the full
// sheet), `labels` placing each number on a visible part, and outline-only `lines`.

import { TEMPLATES } from "/assets/templates.js";

const SHEET = "M0 0 H600 V600 H0 Z";

function seeded(text) {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (v) => Math.round(v);
const rect = (x, y, w, h) => `M${round(x)} ${round(y)} H${round(x + w)} V${round(y + h)} H${round(x)} Z`;
const circle = (cx, cy, r) =>
  `M${round(cx - r)} ${round(cy)} A${round(r)} ${round(r)} 0 1 0 ${round(cx + r)} ${round(cy)} A${round(r)} ${round(r)} 0 1 0 ${round(cx - r)} ${round(cy)} Z`;
const poly = (pts) => "M" + pts.map(([x, y]) => `${round(x)} ${round(y)}`).join(" L") + " Z";
const at = (pts, x) => {
  // The y of a left-to-right polyline at x.
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
    }
  }
  return pts[pts.length - 1][1];
};
const inside = (x, y, box, pad = 18) => x > box[0] - pad && x < box[2] + pad && y > box[1] - pad && y < box[3] + pad;

// Colour choices for each kind of part, with the hint shown on hover.
const COLORS = {
  sky: [["#9fb8cf", "Pale blue, a sky or porcelain"], ["#c9d6df", "Misty blue-grey, a cloudy sky"], ["#e8d9b5", "Warm cream, paper or silk"], ["#e3b6a3", "Peach, a sunset sky"]],
  night: [["#2b3550", "Night blue, a dark painting"], ["#3a3050", "Dusk violet, a dark silk"]],
  sun: [["#d9a43c", "Golden, a sun or gilding"], ["#c0603a", "Orange-red, a setting sun"], ["#e9c46a", "Yellow, a lemon or brass"]],
  moon: [["#efe6d2", "Pale cream, a moon or ivory"], ["#e9d8a6", "Soft yellow, an old page"]],
  farGreen: [["#8fa77a", "Soft green, a distant landscape"], ["#a9b98f", "Sage, leaves or a garden"], ["#7f9aa8", "Blue-grey, faraway hills"]],
  nearGreen: [["#5f7d5a", "Leaf green, botanical"], ["#4f6b3a", "Deep green, foliage"], ["#b08a4a", "Ochre, a field of wheat"]],
  wall: [["#efe6d2", "Cream, lace or paper"], ["#c99a5b", "Warm tan, wood or parchment"], ["#d99a94", "Dusty pink, a textile"], ["#e2c48f", "Straw yellow, a woven mat"]],
  roof: [["#9c2f2a", "Deep red, a carpet"], ["#7a3b22", "Reddish brown, wood or lacquer"], ["#2f4f8f", "Deep blue, porcelain"], ["#4a3a2a", "Dark brown, carved wood"]],
  door: [["#2f4f8f", "Deep blue, porcelain"], ["#4a3a2a", "Dark brown, carved wood"], ["#5f7d5a", "Green, a glazed tile"], ["#9c2f2a", "Red, lacquer"]],
  sea: [["#2f4f8f", "Deep blue, the sea or water"], ["#3f6f86", "Teal, waves or a glaze"]],
  sand: [["#e2c48f", "Sand, parchment or straw"], ["#c99a5b", "Warm tan, a wooden panel"]],
  hull: [["#7a3b22", "Reddish brown, wood or lacquer"], ["#9c2f2a", "Deep red, a carpet"], ["#2b2b2b", "Black, ink or lacquer"]],
  sail: [["#efe6d2", "Cream, lace or paper"], ["#f3ead7", "White, embroidery or porcelain"]],
  sail2: [["#d99a94", "Dusty pink, a textile"], ["#c9a23c", "Gold, a brocade"], ["#9fb8cf", "Pale blue, a silk"]],
  building: [["#c99a5b", "Warm tan, a wooden panel"], ["#9c2f2a", "Brick red, a carpet"], ["#7f9aa8", "Blue-grey, stone or slate"], ["#e2c48f", "Straw yellow, a woven mat"], ["#5f6f7a", "Slate, a dark print"], ["#d99a94", "Dusty pink, a textile"]],
  street: [["#4a3a2a", "Dark brown, carved wood"], ["#5f6f7a", "Slate grey, stone"]],
  block: [["#efe6d2", "Cream, paper or lace"], ["#9c2f2a", "Red, a carpet or lacquer"], ["#2f4f8f", "Deep blue, porcelain"], ["#d9a43c", "Yellow, gilding or a lemon"], ["#2b2b2b", "Black, ink or lacquer"], ["#7f9aa8", "Grey-blue, stone"], ["#5f7d5a", "Green, leaves"], ["#d99a94", "Pink, petals"]],
  table: [["#6e4b2a", "Dark wood, a carved panel"], ["#9c2f2a", "Deep red, a tablecloth or carpet"], ["#c99a5b", "Warm tan, a wooden panel"]],
  vase: [["#2f4f8f", "Deep blue, porcelain"], ["#c0603a", "Terracotta, something ceramic"], ["#5f7d5a", "Green, a glazed pot"]],
  flower: [["#d99a94", "Pink, petals or a silk"], ["#c0603a", "Orange, a poppy"], ["#e9c46a", "Yellow, sunflowers or brass"], ["#9c2f2a", "Red, roses or velvet"]],
  fruit: [["#c0603a", "Orange, a peach or terracotta"], ["#9c2f2a", "Red, apples or lacquer"], ["#b5a642", "Green-gold, pears or brass"]],
  bowl: [["#efe6d2", "Cream, white porcelain"], ["#c9a23c", "Gold, a gilded dish"], ["#7f9aa8", "Blue-grey, pewter"]],
  trunk: [["#4a3a2a", "Dark brown, carved wood"], ["#6e4b2a", "Brown, a wooden panel"]],
  leaves: [["#5f7d5a", "Leaf green, botanical"], ["#4f6b3a", "Deep green, foliage"], ["#8fa77a", "Soft green, a garden"], ["#c0603a", "Autumn orange, a tapestry"]],
  path: [["#e2c48f", "Sand, parchment or straw"], ["#c9b8a0", "Pale stone, a carving"]],
  mountain: [["#7f9aa8", "Blue-grey, stone or slate"], ["#8a7f9a", "Lilac grey, a far painting"], ["#6f8f6a", "Grey-green, a wooded hill"]],
  snow: [["#f3ead7", "White, porcelain or lace"], ["#efe6d2", "Cream, paper"]],
  lake: [["#3f6f86", "Teal, water or a glaze"], ["#2f4f8f", "Deep blue, water"]],
  pine: [["#2f4a33", "Dark green, a pine forest"], ["#4f6b3a", "Deep green, foliage"]],
  window: [["#9fb8cf", "Pale blue, glass or sky"], ["#e9c46a", "Warm yellow, a lit window"], ["#efe6d2", "Cream, a curtain"]],
};

function painter(rand) {
  const used = new Set();
  return (role) => {
    const options = COLORS[role].filter(([c]) => !used.has(c));
    const [color, hint] = (options.length ? options : COLORS[role])[Math.floor(rand() * (options.length || COLORS[role].length))];
    used.add(color);
    return { color, hint };
  };
}

function freeSpot(candidates, boxes, fallback) {
  return candidates.find(([x, y]) => !boxes.some((b) => inside(x, y, b))) || fallback;
}

// ---- scenes -----------------------------------------------------------------

function hills(rand, between, paint) {
  const sunLeft = rand() < 0.5;
  const sun = { r: between(42, 60), x: sunLeft ? between(110, 180) : between(420, 490), y: between(95, 140) };
  const far = [0, 150, 300, 450, 600].map((x) => [x, between(270, 340)]);
  const near = [0, 200, 400, 600].map((x) => [x, between(405, 455)]);
  const hw = between(130, 165);
  const hx = sunLeft ? between(320, 600 - hw - 50) : between(50, 140);
  const wallH = between(95, 120);
  const top = 525 - wallH;
  const roofH = between(60, 80);
  const doorW = 40;
  const doorX = hx + hw * 0.58;
  const treeX = sunLeft ? between(80, 150) : between(450, 520);
  const regions = {
    1: { part: "sky", ...paint("sky") },
    2: { part: "sun", ...paint("sun") },
    3: { part: "far hills", ...paint("farGreen") },
    4: { part: "field", ...paint("nearGreen") },
    5: { part: "tree trunk", ...paint("trunk") },
    6: { part: "tree", ...paint("leaves") },
    7: { part: "walls", ...paint("wall") },
    8: { part: "roof", ...paint("roof") },
    9: { part: "door", ...paint("door") },
  };
  const shapes = [
    { r: 1, d: SHEET },
    { r: 2, d: circle(sun.x, sun.y, sun.r) },
    { r: 3, d: poly([...far, [600, 600], [0, 600]]) },
    { r: 4, d: poly([...near, [600, 600], [0, 600]]) },
    { r: 5, d: rect(treeX - 13, 460, 26, 85) },
    { r: 6, d: circle(treeX, 425, 52) },
    { r: 7, d: rect(hx, top, hw, wallH) },
    { r: 8, d: poly([[hx - 16, top], [hx + hw + 16, top], [hx + hw / 2, top - roofH]]) },
    { r: 9, d: rect(doorX, 525 - 64, doorW, 64) },
  ];
  const boxes = [[hx - 16, top - roofH, hx + hw + 16, 525], [treeX - 52, 373, treeX + 52, 545]];
  const farSpot = freeSpot(
    [90, 210, 300, 390, 510, 150, 450].map((x) => [x, (at(far, x) + at(near, x)) / 2]).filter(([x]) => at(near, x) - at(far, x) > 50),
    boxes,
    [300, (at(far, 300) + at(near, 300)) / 2]
  );
  const labels = {
    1: [sunLeft ? 540 : 60, 60],
    2: [sun.x, sun.y],
    3: farSpot,
    4: [freeSpot([[300, 572], [200, 572], [400, 572]], [], [300, 572])[0], 572],
    5: [treeX, 515],
    6: [treeX, 420],
    7: [hx + (doorX - hx) / 2, top + wallH * 0.6],
    8: [hx + hw / 2, top - roofH * 0.33],
    9: [doorX + doorW / 2, 525 - 32],
  };
  const winX = hx + 18;
  const lines = [rect(winX, top + 22, 32, 30), `M${round(winX + 16)} ${round(top + 22)} V${round(top + 52)}`];
  return { name: "Hills and a house", regions, shapes, labels, lines };
}

function seaside(rand, between, paint) {
  const horizon = between(290, 340);
  const s1 = between(490, 540);
  const s2 = between(490, 540);
  const hullW = between(170, 210);
  const boatLeft = rand() < 0.5;
  const x0 = boatLeft ? between(70, 140) : between(600 - hullW - 140, 600 - hullW - 70);
  const hb = between(horizon + 90, Math.min(s1, s2) - 25);
  const sun = { r: between(40, 58), x: boatLeft ? between(420, 500) : between(100, 180), y: between(100, 150) };
  const mast = x0 + hullW * 0.48;
  const sailTop = hb - 35 - between(150, 185);
  const regions = {
    1: { part: "sky", ...paint("sky") },
    2: { part: "sun", ...paint("sun") },
    3: { part: "sea", ...paint("sea") },
    4: { part: "beach", ...paint("sand") },
    5: { part: "front sail", ...paint("sail2") },
    6: { part: "mainsail", ...paint("sail") },
    7: { part: "hull", ...paint("hull") },
  };
  const shapes = [
    { r: 1, d: SHEET },
    { r: 2, d: circle(sun.x, sun.y, sun.r) },
    { r: 3, d: rect(0, horizon, 600, 600 - horizon) },
    { r: 4, d: poly([[0, s1], [600, s2], [600, 600], [0, 600]]) },
    { r: 5, d: poly([[mast - 6, sailTop + 25], [mast - 6, hb - 45], [mast - 6 - hullW * 0.36, hb - 45]]) },
    { r: 6, d: poly([[mast + 6, sailTop], [mast + 6, hb - 45], [mast + 6 + hullW * 0.44, hb - 45]]) },
    { r: 7, d: poly([[x0, hb - 35], [x0 + hullW, hb - 35], [x0 + hullW - 28, hb], [x0 + 28, hb]]) },
  ];
  const seaY = (horizon + Math.min(s1, s2)) / 2;
  const seaX = boatLeft ? 470 : 130;
  const labels = {
    1: [boatLeft ? 60 : 540, 60],
    2: [sun.x, sun.y],
    3: [seaX, seaY],
    4: [300, (at([[0, s1], [600, s2]], 300) + 600) / 2],
    5: [mast - 6 - hullW * 0.11, hb - 70],
    6: [mast + 6 + hullW * 0.13, hb - 75],
    7: [x0 + hullW / 2, hb - 17],
  };
  const lines = [`M${round(mast)} ${round(sailTop - 10)} V${round(hb - 35)}`];
  for (let i = 0; i < 4; i++) {
    const wx = seaX - 60 + i * 35 + (i % 2) * 10;
    const wy = horizon + 30 + i * 22;
    if (Math.abs(wx - seaX) > 24 || Math.abs(wy - seaY) > 20) lines.push(`M${round(wx)} ${round(wy)} q10 -8 20 0 q10 8 20 0`);
  }
  return { name: "By the sea", regions, shapes, labels, lines };
}

function city(rand, between, paint) {
  const ground = 540;
  const night = rand() < 0.5;
  const count = 5 + Math.floor(rand() * 2);
  const cuts = [0];
  for (let i = 1; i < count; i++) cuts.push((600 * i) / count + between(-25, 25));
  cuts.push(600);
  const buildings = cuts.slice(0, -1).map((x, i) => ({ x, w: cuts[i + 1] - x, h: between(190, 410), r: 3 + (i % 3) }));
  const order = [...buildings].sort((a, b) => a.h - b.h);
  const low = order[0];
  const moonR = between(32, 44);
  const moon = { x: low.x + low.w / 2, y: Math.min(115, ground - low.h - moonR - 30), r: moonR };
  const regions = {
    1: { part: "sky", ...paint(night ? "night" : "sky") },
    2: { part: night ? "moon" : "sun", ...paint(night ? "moon" : "sun") },
    3: { part: "buildings", ...paint("building") },
    4: { part: "buildings", ...paint("building") },
    5: { part: "buildings", ...paint("building") },
    6: { part: "street", ...paint("street") },
  };
  const shapes = [{ r: 1, d: SHEET }, { r: 2, d: circle(moon.x, moon.y, moon.r) }];
  buildings.forEach((b) => shapes.push({ r: b.r, d: rect(b.x, ground - b.h, b.w, b.h + 2) }));
  shapes.push({ r: 6, d: rect(0, ground, 600, 60) });
  const second = order[1];
  const labels = { 1: [second.x + second.w / 2, Math.max(36, ground - second.h - 40)], 2: [moon.x, moon.y], 6: [300, 572] };
  for (const r of [3, 4, 5]) {
    const b = buildings.find((x) => x.r === r);
    labels[r] = [b.x + b.w / 2, ground - 45];
  }
  const lines = [];
  buildings.forEach((b) => {
    const cols = Math.max(1, Math.floor((b.w - 20) / 34));
    const rows = Math.max(1, Math.floor((b.h - 110) / 46));
    const gap = (b.w - cols * 18) / (cols + 1);
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) lines.push(rect(b.x + gap + c * (18 + gap), ground - b.h + 22 + r * 46, 18, 24));
    }
  });
  return { name: night ? "City at night" : "City by day", regions, shapes, labels, lines };
}

function blocks(rand, between, paint) {
  let rects = [[0, 0, 600, 600]];
  const target = 8 + Math.floor(rand() * 4);
  while (rects.length < target) {
    rects.sort((a, b) => b[2] * b[3] - a[2] * a[3]);
    const [x, y, w, h] = rects.shift();
    const split = Math.round(between(0.32, 0.68) * 10) / 10;
    if (w >= h) {
      const cut = Math.round((w * split) / 10) * 10;
      rects.push([x, y, cut, h], [x + cut, y, w - cut, h]);
    } else {
      const cut = Math.round((h * split) / 10) * 10;
      rects.push([x, y, w, cut], [x, y + cut, w, h - cut]);
    }
  }
  const colours = 5 + Math.floor(rand() * 2);
  const regions = {};
  for (let r = 1; r <= colours; r++) regions[r] = { part: r === 1 ? "background blocks" : "blocks", ...paint("block") };
  const shuffled = rects.map((rc) => ({ rc, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.rc);
  const assigned = shuffled.map((rc, i) => ({ rc, r: i < colours ? i + 1 : 1 + Math.floor(rand() * colours) }));
  const shapes = [{ r: 1, d: SHEET }];
  const labels = {};
  for (const { rc, r } of assigned) {
    if (r !== 1) shapes.push({ r, d: rect(...rc) });
    const best = labels[r];
    const area = rc[2] * rc[3];
    if (!best || best[2] < area) labels[r] = [rc[0] + rc[2] / 2, rc[1] + rc[3] / 2, area];
  }
  for (const r of Object.keys(labels)) labels[r] = labels[r].slice(0, 2);
  return { name: "Blocks of colour", regions, shapes, labels, lines: [] };
}

function stillLife(rand, between, paint) {
  const table = between(395, 430);
  const vaseLeft = rand() < 0.5;
  const vx = vaseLeft ? between(130, 190) : between(410, 470);
  const vw = between(70, 90);
  const vh = between(110, 135);
  const vaseTop = table + 45 - vh;
  const bx = vaseLeft ? between(360, 420) : between(170, 230);
  const bw = between(150, 180);
  const winX = vaseLeft ? between(330, 380) : between(60, 110);
  const winW = 160;
  const regions = {
    1: { part: "wall", ...paint("wall") },
    2: { part: "window", ...paint("window") },
    3: { part: "table", ...paint("table") },
    4: { part: "fruit", ...paint("fruit") },
    5: { part: "bowl", ...paint("bowl") },
    6: { part: "flowers", ...paint("flower") },
    7: { part: "vase", ...paint("vase") },
  };
  const flowers = [[vx - 45, vaseTop - 70, 34], [vx + 40, vaseTop - 85, 38], [vx, vaseTop - 130, 36]];
  const fruitY = table + 18;
  const shapes = [
    { r: 1, d: SHEET },
    { r: 2, d: rect(winX, 70, winW, 170) },
    { r: 3, d: rect(0, table, 600, 600 - table) },
    { r: 4, d: circle(bx - 34, fruitY, 32) },
    { r: 4, d: circle(bx + 30, fruitY - 6, 34) },
    { r: 5, d: poly([[bx - bw / 2, table + 20], [bx + bw / 2, table + 20], [bx + bw / 2 - 30, table + 70], [bx - bw / 2 + 30, table + 70]]) },
    ...flowers.map(([x, y, r]) => ({ r: 6, d: circle(x, y, r) })),
    { r: 7, d: poly([[vx - vw * 0.28, vaseTop], [vx + vw * 0.28, vaseTop], [vx + vw * 0.28, vaseTop + 20], [vx + vw / 2, vaseTop + 45], [vx + vw / 2, table + 45], [vx - vw / 2, table + 45], [vx - vw / 2, vaseTop + 45], [vx - vw * 0.28, vaseTop + 20]]) },
  ];
  const wallSpot = freeSpot(
    [[60, 320], [540, 320], [300, 320], [60, 40], [540, 40]],
    [[winX, 70, winX + winW, 240], [vx - 85, vaseTop - 170, vx + 85, table + 45]],
    [300, 330]
  );
  const labels = {
    1: wallSpot,
    2: [winX + winW * 0.25, 70 + 170 * 0.25],
    3: [vaseLeft ? 520 : 80, 572],
    4: [bx + 30, fruitY - 20],
    5: [bx, table + 45],
    6: [flowers[2][0], flowers[2][1]],
    7: [vx, table + 10],
  };
  const lines = [
    `M${round(winX + winW / 2)} 70 V240`,
    `M${round(winX)} 155 H${round(winX + winW)}`,
    `M${round(vx)} ${round(vaseTop)} L${round(flowers[0][0])} ${round(flowers[0][1])}`,
    `M${round(vx)} ${round(vaseTop)} L${round(flowers[1][0])} ${round(flowers[1][1])}`,
  ];
  return { name: "Still life with flowers", regions, shapes, labels, lines };
}

function tree(rand, between, paint) {
  const sunLeft = rand() < 0.5;
  const sun = { r: between(40, 55), x: sunLeft ? between(90, 150) : between(450, 510), y: between(90, 130) };
  const ground = [0, 300, 600].map((x) => [x, between(400, 440)]);
  const tx = sunLeft ? between(340, 420) : between(180, 260);
  const crownR = between(95, 115);
  const crownY = 250;
  const pineX = sunLeft ? between(500, 540) : between(60, 100);
  const pathTop = sunLeft ? 230 : 370;
  const regions = {
    1: { part: "sky", ...paint("sky") },
    2: { part: "sun", ...paint("sun") },
    3: { part: "grass", ...paint("nearGreen") },
    4: { part: "path", ...paint("path") },
    5: { part: "pine tree", ...paint("pine") },
    6: { part: "trunk", ...paint("trunk") },
    7: { part: "leaves", ...paint("leaves") },
  };
  const pineBase = at(ground, pineX) + 40;
  const shapes = [
    { r: 1, d: SHEET },
    { r: 2, d: circle(sun.x, sun.y, sun.r) },
    { r: 3, d: poly([...ground, [600, 600], [0, 600]]) },
    { r: 4, d: poly([[pathTop - 12, at(ground, pathTop) + 4], [pathTop + 12, at(ground, pathTop) + 4], [pathTop + 110, 600], [pathTop - 110, 600]]) },
    { r: 5, d: poly([[pineX, pineBase - 190], [pineX + 50, pineBase - 20], [pineX - 50, pineBase - 20]]) },
    { r: 6, d: rect(tx - 20, crownY + 40, 40, 540 - crownY - 40) },
    { r: 7, d: circle(tx, crownY, crownR) },
    { r: 7, d: circle(tx - crownR * 0.75, crownY + 30, crownR * 0.6) },
    { r: 7, d: circle(tx + crownR * 0.75, crownY + 30, crownR * 0.6) },
  ];
  const lines = [rect(pineX - 6, pineBase - 20, 12, 22)];
  const grassX = sunLeft ? 80 : 520;
  const labels = {
    1: [sunLeft ? 540 : 60, 50],
    2: [sun.x, sun.y],
    3: [grassX, 560],
    4: [pathTop, 560],
    5: [pineX, pineBase - 70],
    6: [tx, 500],
    7: [tx, crownY - 20],
  };
  return { name: "A tree on a hill", regions, shapes, labels, lines };
}

function mountains(rand, between, paint) {
  const peaks = rand() < 0.5 ? 2 : 3;
  const pts = [[0, between(330, 380)]];
  const tops = [];
  for (let i = 0; i < peaks; i++) {
    const px = ((i + 0.5) * 600) / peaks + between(-40, 40);
    const py = between(130, 220);
    tops.push([px, py]);
    pts.push([px, py]);
    if (i < peaks - 1) pts.push([((i + 1) * 600) / peaks + between(-20, 20), between(300, 350)]);
  }
  pts.push([600, between(330, 380)]);
  const lakeTop = between(400, 425);
  const shore = between(495, 515);
  const sunLeft = tops[0][1] > tops[tops.length - 1][1];
  const sun = { r: between(36, 48), x: sunLeft ? 80 : 520, y: 80 };
  const pineLeft = rand() < 0.5;
  const pineXs = pineLeft ? [60, 115, 170] : [430, 485, 540];
  const regions = {
    1: { part: "sky", ...paint("sky") },
    2: { part: "sun", ...paint("sun") },
    3: { part: "mountains", ...paint("mountain") },
    4: { part: "snow", ...paint("snow") },
    5: { part: "lake", ...paint("lake") },
    6: { part: "shore", ...paint("nearGreen") },
    7: { part: "pines", ...paint("pine") },
  };
  const shapes = [{ r: 1, d: SHEET }, { r: 2, d: circle(sun.x, sun.y, sun.r) }, { r: 3, d: poly([...pts, [600, 600], [0, 600]]) }];
  const snow = tops.map(([px, py]) => {
    const i = pts.findIndex(([x]) => x === px);
    const [lx, ly] = pts[i - 1];
    const [rx, ry] = pts[i + 1];
    const f = 0.3;
    return [[px, py], [px + (rx - px) * f, py + (ry - py) * f], [px + (lx - px) * f, py + (ly - py) * f]];
  });
  snow.forEach((tri) => shapes.push({ r: 4, d: poly(tri) }));
  shapes.push({ r: 5, d: rect(0, lakeTop, 600, shore - lakeTop + 4) });
  shapes.push({ r: 6, d: rect(0, shore, 600, 600 - shore) });
  pineXs.forEach((x) => shapes.push({ r: 7, d: poly([[x, shore - 95], [x + 32, shore + 30], [x - 32, shore + 30]]) }));
  const main = tops.reduce((a, b) => (a[1] < b[1] ? a : b));
  const tri = snow[tops.indexOf(main)];
  const labels = {
    1: [sunLeft ? 540 : 60, 60],
    2: [sun.x, sun.y],
    3: [main[0], (at(pts, main[0]) + lakeTop) / 2 + 30],
    4: [(tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][1] + tri[1][1] + tri[2][1]) / 3 + 4],
    5: [pineLeft ? 450 : 150, (lakeTop + shore) / 2],
    6: [pineLeft ? 400 : 200, 565],
    7: [pineXs[1], shore],
  };
  const lines = [];
  for (let i = 0; i < 3; i++) {
    const y = lakeTop + 18 + i * 22;
    const x = pineLeft ? 260 + i * 30 : 260 - i * 30;
    lines.push(`M${round(x)} ${round(y)} h50`);
  }
  return { name: "Mountains and a lake", regions, shapes, labels, lines };
}

function cottage(rand, between, paint) {
  const wx = between(110, 150);
  const ww = 600 - 2 * wx;
  const wallTop = between(270, 300);
  const groundY = 500;
  const roofTop = wallTop - between(120, 150);
  const chimneyX = wx + ww * (rand() < 0.5 ? 0.22 : 0.7);
  const doorW = 70;
  const doorX = 300 - doorW / 2;
  const regions = {
    1: { part: "sky", ...paint("sky") },
    2: { part: "garden", ...paint("nearGreen") },
    3: { part: "chimney", ...paint("building") },
    4: { part: "walls", ...paint("wall") },
    5: { part: "roof", ...paint("roof") },
    6: { part: "windows", ...paint("window") },
    7: { part: "door", ...paint("door") },
  };
  const winW = 70;
  const winY = wallTop + 50;
  const shapes = [
    { r: 1, d: SHEET },
    { r: 2, d: rect(0, groundY, 600, 100) },
    { r: 3, d: rect(chimneyX - 20, roofTop + 10, 40, wallTop - roofTop) },
    { r: 4, d: rect(wx, wallTop, ww, groundY - wallTop + 2) },
    { r: 5, d: poly([[wx - 30, wallTop], [wx + ww + 30, wallTop], [300, roofTop]]) },
    { r: 6, d: rect(wx + 40, winY, winW, 70) },
    { r: 6, d: rect(wx + ww - 40 - winW, winY, winW, 70) },
    { r: 7, d: rect(doorX, groundY - 120, doorW, 120) },
  ];
  const lines = [
    `M${round(wx + 40 + winW / 2)} ${round(winY)} V${round(winY + 70)}`,
    `M${round(wx + ww - 40 - winW / 2)} ${round(winY)} V${round(winY + 70)}`,
    `M${round(doorX + doorW / 2)} ${groundY} L${round(doorX + doorW / 2 - 60)} 600`,
    `M${round(doorX + doorW / 2)} ${groundY} L${round(doorX + doorW / 2 + 60)} 600`,
  ];
  const labels = {
    1: [60, 60],
    2: [80, 555],
    3: [chimneyX, roofTop + 30],
    4: [wx + 25, groundY - 30],
    5: [300, wallTop - (wallTop - roofTop) * 0.35],
    6: [wx + 40 + winW * 0.25, winY + 50],
    7: [300, groundY - 45],
  };
  return { name: "A little house", regions, shapes, labels, lines };
}

const SCENES = [hills, seaside, city, blocks, stillLife, tree, mountains, cottage];
const HAND_DRAWN = TEMPLATES.map((t) => t.id);

// Every scene and hand-drawn picture, in a fixed shuffled order the days walk through.
const ROTATION = (() => {
  const items = [...SCENES.map((s) => ({ scene: s })), ...HAND_DRAWN.map((id) => ({ hand: id }))];
  const rand = seeded("collage-table rotation");
  return items.map((item) => ({ item, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.item);
})();

export function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function pictureFor(day) {
  const dayNumber = Math.round(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86400000);
  const entry = ROTATION[((dayNumber % ROTATION.length) + ROTATION.length) % ROTATION.length];
  if (entry.hand) {
    const hand = TEMPLATES.find((t) => t.id === entry.hand);
    return { ...hand, id: `day-${day}`, base: hand.id, day };
  }
  const rand = seeded(`collage-table ${day}`);
  const between = (a, b) => a + rand() * (b - a);
  const scene = entry.scene(rand, between, painter(rand));
  const labels = {};
  for (const [r, [x, y]] of Object.entries(scene.labels)) labels[r] = [round(x), round(y), 16];
  return { ...scene, labels, id: `day-${day}`, base: entry.scene.name, day };
}
