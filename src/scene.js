// =====================================================================
//  scene.js — 手続き生成ピクセルアート「雨夜のコンビニと路地」
//  左半分：街角のコンビニ / 右半分：一点透視で奥へ延びる路地
//  画像ファイルは一切使わず、320x180 の G-Buffer をコードで描き起こす。
//    albedo : 昼光下の素材色（ライティング前の地の色）
//    emis   : RGB = 発光色, A = 点滅グループID（0 = 発光なし）
//    mat    : R = 水たまり高さ, G = 素材タイプ, B = 光沢, A = 奥行き（霧用）
//  併せて、シェーダーに渡す点光源リストと点滅グループも生成する。
// =====================================================================

export const W = 320;
export const H = 180;
export const BASE = 118; // 建物の足元ライン（＝歩道の上端）
export const ALLEY_FLOOR = 95; // 路地の床（足元ラインより上の地面）の鏡面ライン＝路地の突き当たりの床

// 素材タイプ（mat.G）
export const T = {
  SKY: 0, FAR: 40, WALL: 80, PROP: 100, ROOF: 120, GLASS: 160, WALK: 200, ROAD: 240,
};

// 点滅モード（シェーダー側ではなくCPU側で毎フレーム計算）
export const MODE = { STEADY: 0, LANTERN: 1, NEON: 2, FLUOR: 3, TV: 4, BLINK: 5, CANDLE: 6 };

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x, y) => (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16;

// ---- 決定論的ハッシュ & ノイズ ---------------------------------------
function hash(x, y, s) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s);
  const c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s, oct = 4) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += vnoise(x * f, y * f, s + i * 17) * amp;
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm;
}

const C = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

// 3x5 ピクセルフォント（看板用）
const FONT = {
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['111', '100', '100', '100', '111'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'],
  N: ['101', '111', '111', '111', '101'],
  O: ['111', '101', '101', '101', '111'],
  P: ['110', '101', '110', '100', '100'],
  R: ['110', '101', '110', '101', '101'],
  S: ['111', '100', '111', '001', '111'],
  T: ['111', '010', '010', '010', '010'],
  2: ['111', '001', '111', '100', '111'],
  4: ['101', '101', '111', '001', '001'],
};

// 星マーク（コンビニのロゴ）
const STAR = [
  '....x....',
  '...xxx...',
  '...xxx...',
  'xxxxxxxxx',
  '.xxxxxxx.',
  '..xxxxx..',
  '..xxxxx..',
  '.xxx.xxx.',
  '.xx...xx.',
];

export function buildScene(seed = 7) {
  const albedo = new Uint8ClampedArray(W * H * 4);
  const emis = new Uint8ClampedArray(W * H * 4);
  const mat = new Uint8ClampedArray(W * H * 4);
  const lights = [];
  // groups は後で定義する group() から参照されるので先に用意
  const groups = [{ mode: MODE.STEADY, phase: 0 }]; // index 0 = 発光なし

  const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  // 描画オフセット：ブロック単位で絵を横にずらす（コンビニ一式を左半分へ寄せるのに使う）
  let OX = 0;

  // ---- 基本描画プリミティブ ---------------------------------------
  const px = (x, y, c, t = null, gloss = null, depth = null) => {
    x = (x + OX) | 0; y |= 0;
    if (!inb(x, y)) return;
    const i = (y * W + x) * 4;
    albedo[i] = c[0]; albedo[i + 1] = c[1]; albedo[i + 2] = c[2]; albedo[i + 3] = 255;
    if (t !== null) mat[i + 1] = t;
    if (gloss !== null) mat[i + 2] = gloss;
    if (depth !== null) mat[i + 3] = depth;
    emis[i] = emis[i + 1] = emis[i + 2] = emis[i + 3] = 0; // 上書き時は発光を消す
  };
  const rect = (x, y, w, h, c, t = null, g = null, d = null) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) px(i, j, c, t, g, d);
  };
  const setEmis = (x, y, c, grp, k = 1) => {
    x = (x + OX) | 0; y |= 0;
    if (!inb(x, y)) return;
    const i = (y * W + x) * 4;
    emis[i] = c[0] * k; emis[i + 1] = c[1] * k; emis[i + 2] = c[2] * k; emis[i + 3] = grp;
  };
  const emitRect = (x, y, w, h, c, grp, k = 1) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setEmis(i, j, c, grp, k);
  };
  const setMatR = (x, y, v) => { x += OX; if (inb(x, y)) mat[(y * W + x) * 4] = v; };
  const darken = (x, y, f) => {
    x += OX;
    if (!inb(x, y)) return;
    const i = (y * W + x) * 4;
    albedo[i] *= f; albedo[i + 1] *= f; albedo[i + 2] *= f;
  };
  const line = (x0, y0, x1, y1, c, t = null, g = null, d = null) => {
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      px(x0, y0, c, t, g, d);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  };
  // 電線のたるみ（懸垂線を放物線で近似）
  const wire = (x0, y0, x1, y1, sag, c, depth = 40) => {
    const n = Math.abs(x1 - x0) * 2;
    let lx = null, ly = null;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t + sag * 4 * t * (1 - t));
      if (x !== lx || y !== ly) { px(x, y, c, T.PROP, 120, depth); lx = x; ly = y; }
    }
  };
  const ellipse = (cx, cy, rx, ry, fn) => {
    for (let j = -ry; j <= ry; j++) for (let i = -rx; i <= rx; i++) {
      const v = (i * i) / (rx * rx + 0.3) + (j * j) / (ry * ry + 0.3);
      if (v <= 1) fn(cx + i, cy + j, v, i, j);
    }
  };
  const group = (mode, phase = hash(groups.length, 99, seed)) => { groups.push({ mode, phase }); return groups.length - 1; };
  // 点光源: (x,y) 光源位置, gy = 地面に落ちる影響の基準ライン
  const light = (x, y, col, radius, intensity, grp, gy = BASE + 6) =>
    lights.push({ x: x + OX, y, gy, col: col.map((v) => v / 255), radius, intensity, group: grp });
  const glyph = (ch, x, y, s, fn) => {
    const g = FONT[ch];
    for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++)
      if (g[j][i] === '1') for (let b = 0; b < s; b++) for (let a = 0; a < s; a++) fn(x + i * s + a, y + j * s + b);
  };
  const text = (str, x, y, s, fn) => [...str].forEach((ch, k) => { if (FONT[ch]) glyph(ch, x + k * 4 * s, y, s, fn); });

  // ==================================================================
  // 1) 夜空：街明かりで地平線側が赤紫に染まる + 下から照らされた雲
  // ==================================================================
  const skyTop = C('#0a0e2a'), skyMid = C('#1e2048'), skyLow = C('#4e3460');
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = Math.min(1, y / 90);
    let c = t < 0.5 ? mixc(skyTop, skyMid, t / 0.5) : mixc(skyMid, skyLow, (t - 0.5) / 0.5);
    const n = fbm(x * 0.02, y * 0.075, seed + 11, 5);
    const band = n + (y < 50 ? 0.05 : -0.03);
    // 雲の下面ほど街の光を受けて暖色に
    const under = Math.min(1, y / 60);
    if (band > 0.55) c = mixc(c, mixc(C('#3e3e78'), C('#6a4a78'), under), band > 0.62 ? 0.6 : (bayer(x, y) < 0.5 ? 0.35 : 0.18));
    if (band > 0.66) c = mixc(c, mixc(C('#5a5a96'), C('#8a6080'), under), 0.4);
    px(x, y, c, T.SKY, 0, 255);
  }

  // ==================================================================
  // 2) 遠景の高層ビル群（窓明かり・航空障害灯つき）
  // ==================================================================
  const twinkle = group(MODE.CANDLE);
  const officeFar = group(MODE.FLUOR);
  const blinkRed = group(MODE.BLINK, 0);
  const blinkRed2 = group(MODE.BLINK, 0.007);
  let fx = 0;
  while (fx < W) {
    const bw = 12 + Math.floor(hash(fx, 7, seed) * 20);
    const top = 26 + Math.floor(hash(fx, 9, seed) * 30);
    const base = mixc(C('#1a2040'), C('#262c54'), hash(fx, 5, seed));
    const grid = hash(fx, 11, seed) < 0.5; // 格子状のオフィス窓か、まばらな住宅窓か
    for (let y = top; y < BASE; y++) for (let x = fx; x < fx + bw && x < W; x++) {
      px(x, y, mul(base, 1 + (x === fx ? 0.15 : 0)), T.FAR, 20, 235);
      if (grid) {
        if ((x - fx) % 3 !== 0 && (y - top) % 4 === 2 && hash(x >> 2, y, seed + 6) < 0.55) {
          px(x, y, C('#6a8ab0'), T.FAR, 20, 235); setEmis(x, y, C('#a8d0ff'), officeFar, 0.45);
        }
      } else if ((x - fx) % 3 === 1 && (y - top) % 4 === 2 && hash(x, y, seed + 4) < 0.3) {
        const wc = hash(x, y, 9) < 0.7 ? C('#ffcf8a') : C('#9fd8ff');
        px(x, y, mul(wc, 0.5), T.FAR, 20, 235); setEmis(x, y, wc, twinkle, 0.55);
      }
    }
    fx += bw + (hash(fx, 3, seed) < 0.3 ? 2 : 0);
  }
  // 超高層タワー（先端に障害灯）
  for (let y = 12; y < BASE; y++) {
    const hw = y < 20 ? 3 : 7;
    for (let x = 64 - hw; x <= 64 + hw; x++) {
      let c = x === 64 - hw ? C('#303a66') : C('#222a4e');
      px(x, y, c, T.FAR, 30, 240);
      if (y > 22 && (y % 3 === 0) && x > 64 - hw && x < 64 + hw && hash(x, y, 77) < 0.6) {
        px(x, y, C('#7a9ac0'), T.FAR, 30, 240); setEmis(x, y, C('#b0d8ff'), officeFar, 0.4);
      }
    }
  }
  rect(64, 5, 1, 7, C('#303a66'), T.FAR, 20, 240);
  px(64, 4, C('#ff4040'), T.FAR, 0, 240); setEmis(64, 4, C('#ff3030'), blinkRed);
  light(64, 4, C('#ff3030'), 9, 0.6, blinkRed, 4);
  px(262, 26, C('#ff4040'), T.FAR, 0, 240); setEmis(262, 26, C('#ff3030'), blinkRed2);

  // ==================================================================
  // 3) 左半分：コンビニの入るビル（座標は x 72..234 で記述し、OX=-70 で x 2..164 に描く）
  // ==================================================================
  OX = -70;
  const SL = 72, SR = 234;
  // 2階の外壁：ベージュのタイル
  for (let y = 44; y < 74; y++) for (let x = SL; x < SR; x++) {
    const grout = (y - 44) % 3 === 2 || (x + ((y - 44) / 3 | 0) * 3) % 6 === 0;
    let c = grout ? C('#8a8278') : C('#b0a898');
    c = mul(c, 0.93 + fbm(x * 0.2, y * 0.2, seed + 41, 2) * 0.12);
    px(x, y, c, T.WALL, 70, 56);
  }
  rect(SL - 1, 40, SR - SL + 2, 4, C('#6a6460'), T.ROOF, 140, 56);
  rect(SL - 1, 40, SR - SL + 2, 1, C('#a09a90'), T.ROOF, 140, 56);
  // 2階の窓（事務所・TV・暖色）
  const offG = group(MODE.FLUOR), tvG = group(MODE.TV), warmG = group(MODE.CANDLE);
  const swin = (x0, kind, grp) => {
    rect(x0 - 1, 49, 24, 18, C('#3a3e48'), T.WALL, 90, 56);
    for (let y = 50; y < 66; y++) for (let x = x0; x < x0 + 22; x++) {
      if (x === x0 + 11) { px(x, y, C('#4a4e58'), T.WALL, 90, 56); continue; }
      if (kind === 'dark') px(x, y, (y % 2) ? C('#2e3446') : C('#3a4258'), T.GLASS, 230, 56);
      else if (kind === 'office') {
        const tube = y === 51;
        const desk = y > 60;
        px(x, y, desk ? C('#7a8a9a') : C('#d8eef8'), T.GLASS, 230, 56);
        setEmis(x, y, C('#c8ecff'), grp, tube ? 1.0 : desk ? 0.35 : 0.65);
      } else if (kind === 'tv') {
        const glow = 1 - Math.hypot(x - x0 - 16, y - 60) / 20;
        px(x, y, C('#8ab0e0'), T.GLASS, 230, 56); setEmis(x, y, C('#5a9aff'), grp, Math.max(0.12, glow));
      } else {
        const curtain = (x - x0) < 4 || (x - x0) > 17;
        px(x, y, curtain ? C('#b0603a') : C('#f2d2a0'), T.GLASS, 230, 56);
        setEmis(x, y, curtain ? C('#a04a20') : C('#ffb868'), grp, curtain ? 0.5 : 0.9);
      }
    }
    rect(x0 - 2, 67, 26, 1, C('#d0c8b8'), T.WALL, 90, 56);
    for (let x = x0; x < x0 + 22; x++) { // 窓下の雨だれ汚れ
      const len = 2 + Math.floor(hash(x, 49, seed) * 6);
      for (let k = 1; k < len; k++) if (hash(x, k, 2) < 0.75) darken(x, 67 + k, 0.86);
    }
  };
  swin(80, 'office', offG); swin(112, 'office', offG); swin(144, 'dark', 0); swin(176, 'tv', tvG); swin(208, 'warm', warmG);
  light(102, 58, C('#c8ecff'), 34, 0.5, offG, BASE + 2);
  light(192, 60, C('#5a9aff'), 30, 0.45, tvG, BASE + 2);
  light(219, 58, C('#ffb060'), 30, 0.5, warmG, BASE + 2);
  // 屋上の広告塔（スポットライトで照らされたボード）
  const boardG = group(MODE.STEADY);
  rect(184, 31, 2, 9, C('#2a2e38'), T.PROP, 120, 58); rect(224, 31, 2, 9, C('#2a2e38'), T.PROP, 120, 58);
  line(185, 39, 225, 32, C('#2a2e38'), T.PROP, 120, 58); line(185, 32, 225, 39, C('#2a2e38'), T.PROP, 120, 58);
  for (let y = 16; y < 31; y++) for (let x = 178; x < 232; x++) {
    const edge = y === 16 || y === 30 || x === 178 || x === 231;
    // 傘のイラスト入りの雨具の広告（左：水色グラデ、右：傘）
    let c = edge ? C('#d8dce4') : mixc(C('#3a8ad0'), C('#7ac8f0'), (x - 178) / 54);
    const ux = x - 222, uy = y - 24;
    const dome = uy <= 0 && ux * ux + uy * uy * 3.2 < 64;
    if (!edge && dome) c = (Math.floor((Math.atan2(uy, ux) + 4) * 2) % 2) ? C('#f04a6a') : C('#ffe0e8');
    if (!edge && ux === 0 && uy > 0 && uy < 6) c = C('#2a2e38');
    if (!edge && uy === 5 && (ux === -1 || ux === -2)) c = C('#2a2e38');
    px(x, y, c, T.PROP, 120, 58);
    const v = edge ? 0.3 : 0.5 + 0.35 * Math.max(0, 1 - Math.abs(y - 30) / 14);
    setEmis(x, y, c, boardG, v);
  }
  text('RAIN', 181, 19, 2, (x, y) => { px(x, y, C('#ffffff'), T.PROP, 120, 58); setEmis(x, y, C('#ffffff'), boardG, 0.9); });
  rect(182, 31, 3, 1, C('#e8f0ff'), T.PROP, 120, 58); rect(226, 31, 3, 1, C('#e8f0ff'), T.PROP, 120, 58);
  setEmis(183, 31, C('#ffffff'), boardG); setEmis(227, 31, C('#ffffff'), boardG);
  light(205, 24, C('#a8dcff'), 30, 0.4, boardG, 42);
  // 屋上のエアコン室外機
  for (const ax of [84, 100]) {
    rect(ax, 33, 13, 7, C('#b8bcc4'), T.ROOF, 150, 58);
    ellipse(ax + 4, 36, 2, 2, (x, y, v) => px(x, y, v > 0.5 ? C('#5a606c') : C('#3a3f48'), T.ROOF, 150, 58));
    for (let k = 0; k < 3; k++) rect(ax + 8, 34 + k * 2, 4, 1, C('#7a808e'), T.ROOF, 150, 58);
  }

  // ---- コンビニ本体 ------------------------------------------------
  // 看板帯 y 74..87：白い発光パネル + 藍と黄のライン + 星ロゴ + 店名
  const signG = group(MODE.FLUOR, 0.77);
  const indigo = C('#24308c'), yellow = C('#f4c21e');
  for (let y = 74; y < 88; y++) for (let x = SL; x < SR; x++) {
    let c = C('#f6f8ff'), k = 0.75;
    if (y === 74 || y === 87) { c = C('#3a3e48'); k = 0; }
    else if (y <= 76) { c = indigo; k = 0.55; }
    else if (y >= 85) { c = yellow; k = 0.7; }
    px(x, y, c, T.PROP, 150, 50);
    if (k) setEmis(x, y, c, signG, k);
  }
  ellipse(87, 81, 7, 5, (x, y) => { px(x, y, indigo, T.PROP, 150, 50); setEmis(x, y, indigo, signG, 0.55); });
  STAR.forEach((row, j) => [...row].forEach((ch, i) => {
    if (ch === 'x') { px(83 + i, 77 + j, yellow, T.PROP, 150, 50); setEmis(83 + i, 77 + j, C('#ffd030'), signG, 1); }
  }));
  text('HOSHI', 100, 78, 2, (x, y) => { px(x, y, indigo, T.PROP, 150, 50); setEmis(x, y, indigo, signG, 0.45); });
  text('MART', 144, 78, 2, (x, y) => { px(x, y, C('#e8402a'), T.PROP, 150, 50); setEmis(x, y, C('#ff4a2a'), signG, 0.6); });
  rect(192, 77, 35, 8, indigo, T.PROP, 150, 50); emitRect(192, 77, 35, 8, indigo, signG, 0.5);
  text('24H', 195, 79, 1, (x, y) => { px(x, y, C('#ffffff'), T.PROP, 150, 50); setEmis(x, y, C('#ffffff'), signG, 1); });
  text('OPEN', 210, 79, 1, (x, y) => { px(x, y, yellow, T.PROP, 150, 50); setEmis(x, y, C('#ffd030'), signG, 1); });
  light(153, 82, C('#f0f6ff'), 50, 0.5, signG, BASE + 4);
  // 庇の下端とダウンライト
  rect(SL - 2, 88, SR - SL + 4, 2, C('#2c3038'), T.PROP, 140, 50);
  const downG = group(MODE.STEADY);
  for (let x = SL + 6; x < SR - 4; x += 13) { px(x, 89, C('#fff4e0'), T.PROP, 140, 50); setEmis(x, 89, C('#fff0d0'), downG, 1); }

  // 店内（ガラス越し）y 90..117
  const storeG = group(MODE.FLUOR, 0.13), tubeG = group(MODE.FLUOR, 0.58), hotG = group(MODE.CANDLE);
  // 店内は発光で描くが、外の夜景と釣り合うよう全体を 0.6 倍に抑える
  // albedo を暗く・光沢を低くしておくのは、店先のライトがガラス面を照らして白く飛ぶのを防ぐため
  const inner = (x, y, c, k, grp = storeG) => { px(x, y, mul(c, 0.3), T.GLASS, 50, 48); setEmis(x, y, c, grp, k * 0.75); };
  const prodPal = ['#e84a3a', '#f0b020', '#3a8ae0', '#40b060', '#f0f0f0', '#e070a0', '#f08030', '#8a5ad0', '#30c0c0'].map(C);
  for (let y = 90; y < BASE; y++) for (let x = SL + 2; x < SR - 2; x++) {
    let c, k;
    if (y < 94) {
      // 天井：蛍光灯の列（2本、遠近でずらす）
      const tube = (y === 91 && (x - SL) % 12 < 9) || (y === 93 && (x - SL + 6) % 14 < 10);
      c = tube ? C('#ffffff') : C('#d8e2ea'); k = tube ? 1.0 : 0.6;
      inner(x, y, c, k, tube ? tubeG : storeG);
      continue;
    }
    if (y < 101) {
      // 奥の壁：ドリンクの冷蔵ケース（棚板 + 色とりどりのボトル）
      const shelf = y === 97 || y === 100;
      if (shelf) { c = C('#c8d4dc'); k = 0.7; }
      else if ((x - SL) % 16 === 0) { c = C('#8a96a0'); k = 0.45; } // ケースの扉枠
      else { c = mixc(prodPal[Math.floor(hash(x >> 1, y >> 2, 21) * prodPal.length)], C('#e8f4ff'), 0.35); k = 0.7; }
      inner(x, y, c, k);
      continue;
    }
    if (y < 112) {
      // 手前の陳列棚（ゴンドラ）：商品 2 段 + 白い棚板
      const shelf = y === 104 || y === 108 || y === 111;
      if (shelf) { c = C('#f0f4f8'); k = 0.75; }
      else {
        const p = prodPal[Math.floor(hash(x >> (hash(x >> 3, y, 5) < 0.5 ? 1 : 0), y >> 1, 31) * prodPal.length)];
        c = hash(x, y, 33) < 0.12 ? C('#ffffff') : p; k = 0.62;
      }
      inner(x, y, c, k);
      continue;
    }
    // 床：明るいタイル（白いリノリウム）
    c = ((x >> 2) + (y >> 1)) % 2 ? C('#e0e6ea') : C('#ccd4da'); k = 0.55 + (y - 112) * 0.03;
    inner(x, y, c, k);
  }
  // 雑誌ラック（窓際・左2区画）とそこで立ち読みする客
  for (let y = 105; y < 117; y++) for (let x = SL + 3; x < 134; x++) {
    if (x === 104 || x === 105) continue;
    const row = y < 110 ? 0 : 1;
    const col = Math.floor((x - SL - 3 + row * 2) / 5);
    const inCover = (x - SL - 3 + row * 2) % 5 !== 4 && y !== 110 && y !== 116;
    const c = inCover ? mixc(prodPal[Math.floor(hash(col, row, 41) * prodPal.length)], C('#ffffff'), (y % 5 === 1) ? 0.6 : 0.15) : C('#8a96a0');
    inner(x, y, c, inCover ? 0.7 : 0.4);
  }
  const figure = (cx, top, bodyCol, emisK, grp = storeG, coat = null) => {
    // 頭 r=2, 肩幅 7px のシルエット
    for (let y = top; y < BASE; y++) for (let x = cx - 4; x <= cx + 4; x++) {
      const head = (x - cx) ** 2 + (y - top - 2) ** 2 <= 4.5;
      const body = y > top + 4 && Math.abs(x - cx) <= (y < top + 7 ? 2 + (y - top - 4) : 3) && y < top + 13;
      const legs = y >= top + 13 && (x === cx - 1 || x === cx + 1 || x === cx - 2 || x === cx + 2) && Math.abs(x - cx) <= 2;
      if (head) inner(x, y, C('#3a2a24'), emisK * 0.5, grp);
      else if (body) inner(x, y, coat || bodyCol, emisK, grp);
      else if (legs) inner(x, y, C('#2a2e3a'), emisK * 0.4, grp);
    }
  };
  figure(92, 99, C('#7a4a3a'), 0.3);
  rect(94, 105, 3, 2, C('#f0e8d0'), T.GLASS, 230, 48); emitRect(94, 105, 3, 2, C('#ffffff'), storeG, 0.8); // 開いた雑誌
  // 右区画：レジカウンター・店員・ホットスナック・コーヒーマシン
  for (let y = 93; y < 101; y++) for (let x = 168; x < 200; x++) { // たばこ/小物の棚
    const c = y === 96 || y === 100 ? C('#5a606a') : prodPal[Math.floor(hash(x, y >> 1, 51) * prodPal.length)];
    inner(x, y, mixc(c, C('#ffffff'), 0.2), 0.55);
  }
  figure(191, 96, C('#3048a8'), 0.35);
  for (let y = 105; y < BASE; y++) for (let x = 166; x < 232; x++) {
    if (x === 196 || x === 197) continue;
    const top = y < 107;
    const c = top ? C('#e8ecf0') : (y < 112 ? C('#f6f8fa') : indigo);
    inner(x, y, c, top ? 0.8 : (y < 112 ? 0.6 : 0.35));
  }
  rect(176, 101, 8, 4, C('#2a2e38'), T.GLASS, 230, 48); // レジ
  rect(177, 102, 6, 2, C('#40e090'), T.GLASS, 230, 48); emitRect(177, 102, 6, 2, C('#40ff90'), storeG, 0.8);
  for (let y = 99; y < 105; y++) for (let x = 212; x < 228; x++) { // ホットスナックのショーケース
    const item = y > 101 && (x - 212) % 4 < 3;
    const c = item ? C('#c07030') : C('#ffd090');
    inner(x, y, c, item ? 0.7 : 1.0, hotG);
  }
  rect(202, 97, 7, 8, C('#2a2a30'), T.GLASS, 230, 48); px(205, 99, C('#ff4040'), T.GLASS, 230, 48); setEmis(205, 99, C('#ff3030'), storeG, 0.9); // コーヒーマシン
  light(220, 102, C('#ffb060'), 22, 0.45, hotG, BASE + 3);
  // 窓ガラス面：斜めの映り込みハイライト（発光を少しだけ白へ寄せる）
  for (let y = 90; y < BASE; y++) for (let x = SL + 2; x < SR - 2; x++) {
    const d = (x + y * 2) % 41;
    if (d < 2 || d === 5) {
      const i = (y * W + x + OX) * 4;
      emis[i] = Math.min(255, emis[i] * 0.85 + 26); emis[i + 1] = Math.min(255, emis[i + 1] * 0.85 + 30); emis[i + 2] = Math.min(255, emis[i + 2] * 0.85 + 36);
    }
  }
  // サッシ（柱・方立）と自動ドア
  const sash = C('#4a4e58');
  rect(SL, 90, 2, BASE - 90, C('#2c3038'), T.PROP, 160, 46); rect(SR - 2, 90, 2, BASE - 90, C('#2c3038'), T.PROP, 160, 46);
  for (const mx of [104, 196]) rect(mx, 90, 2, BASE - 90, sash, T.PROP, 160, 46);
  rect(SL, 116, SR - SL, 2, C('#3a3e48'), T.PROP, 160, 46); // 足元の巾木
  // 自動ドア x 136..165：枠 + 2枚のガラス戸（少し開いている）
  rect(134, 90, 2, BASE - 90, sash, T.PROP, 160, 46); rect(164, 90, 2, BASE - 90, sash, T.PROP, 160, 46);
  rect(136, 90, 28, 3, sash, T.PROP, 160, 46); // ドアエンジンのカバー
  rect(137, 91, 4, 1, C('#40ff90'), T.PROP, 160, 46); setEmis(137, 91, C('#40ff90'), storeG, 0.6); setEmis(138, 91, C('#40ff90'), storeG, 0.6);
  for (const dx of [140, 159]) rect(dx, 93, 1, BASE - 93, C('#6a707a'), T.PROP, 160, 46); // 戸の縦框（開いた隙間）
  for (let y = 93; y < BASE; y++) for (const dx of [136, 137, 162, 163]) px(dx, y, C('#5a606a'), T.PROP, 160, 46);
  rect(144, 104, 12, 1, C('#d0d8e0'), T.PROP, 160, 46); // ドアの帯ステッカー
  text('ATM', 199, 91, 1, (x, y) => { px(x, y, C('#ffffff'), T.GLASS, 230, 48); setEmis(x, y, C('#ffffff'), storeG, 0.9); });
  rect(198, 90, 13, 1, C('#2a64c8'), T.GLASS, 230, 48); rect(198, 96, 13, 1, C('#2a64c8'), T.GLASS, 230, 48);
  // 店の明かり：庇の下から歩道へ溢れ出す白い光
  for (const lx of [92, 128, 172, 212]) light(lx, 104, C('#e8f2ff'), 54, 0.55, storeG, BASE + 6);
  light(150, 106, C('#f4f8ff'), 40, 0.5, tubeG, BASE + 8);
  OX = 0;

  // ==================================================================
  // 4) 右半分：一点透視で奥へ延びる路地
  //    路地を「床・左壁・右壁・突き当たり」の箱として扱い、画素ごとに
  //    各面までの距離の逆数 s（=1/奥行き d）を求めて、いちばん手前の面を描く。
  //    手前の開口 x 166..310 / 床 y=118、突き当たり（d=6）は x 226..250 / 床 y=95。
  // ==================================================================
  const VPX = 238, VPY = 90.4, AU0 = 166, AU1 = 310, DMAX = 6;
  const P = (u, v, d) => [VPX + (u - VPX) / d, VPY + (v - VPY) / d]; // 路地座標 (u, v, d) → 画面
  const floorY = (d) => VPY + (BASE - VPY) / d;
  const aDepth = (d) => Math.round(110 + (1 - 1 / d) * 120); // 奥ほど霧が濃い
  const izaG = group(MODE.CANDLE), alleyWin = group(MODE.CANDLE), alleyCool = group(MODE.FLUOR, 0.66);
  const backDoorG = group(MODE.FLUOR, 0.21), farEndG = group(MODE.CANDLE), snackG = group(MODE.NEON);
  for (let y = 0; y < BASE; y++) for (let x = AU0; x < AU1; x++) {
    const fxp = x + 0.5, fyp = y + 0.5;
    const sf = fyp > VPY ? (fyp - VPY) / (BASE - VPY) : -1;
    const sl = fxp < VPX ? (VPX - fxp) / (VPX - AU0) : -1;
    const sr = fxp > VPX ? (fxp - VPX) / (AU1 - VPX) : -1;
    const sMax = Math.max(sf, sl, sr);
    const back = sMax < 1 / DMAX;
    const s = back ? 1 / DMAX : sMax;
    const d = 1 / s;
    const dep = aDepth(d);
    let c = null, e = null, ek = 0, grp = 0, t = T.WALL, g = 50;
    if (back) {
      // 突き当たり：向こうの通りに面した建物（灯りのともる店）
      const u = VPX + (fxp - VPX) * d, v = VPY + (fyp - VPY) * d;
      if (v < -24) continue;
      c = C('#2a2834');
      // 上階はまばらな窓明かり、1階だけ暖簾の店が明るい
      // 窓は小さく散らす（大きな窓2つだと床の映り込みと合わせて「顔」に見えてしまう）
      if (v > 0 && v < 76 && (v % 12) < 6 && ((u - 166) % 14) < 7 && hash(Math.floor((u - 166) / 14), Math.floor(v / 12), 5) < 0.22) { c = C('#c8a070'); e = hash(Math.floor(u / 14), 3, 9) < 0.5 ? C('#ffb060') : C('#a8d8ff'); ek = 0.45; grp = farEndG; }
      if (v >= 92 && u > 208 && u < 256) {
        const noren = v < 100;
        c = noren ? C('#24365e') : C('#f6d8a0'); e = noren ? null : C('#ffb860'); ek = 0.55; grp = farEndG;
      }
    } else if (sMax === sf) {
      // 床：コンクリート平板（目地は消失点へ収束）+ 中央の排水溝
      const u = VPX + (fxp - VPX) * d;
      const pxW = d;                       // 1px が床の u 方向で何単位か
      const pxD = (d * d) / (BASE - VPY);  // 1px が奥行き方向で何単位か
      const seamU = ((u - AU0) % 24 + 24) % 24 < pxW;
      const seamD = (d * 2.5) % 1 < pxD * 2.5;
      const slab = hash(Math.floor((u - AU0) / 24), Math.floor(d * 2.5), seed + 3);
      c = seamU || seamD ? C('#3c3b42') : mixc(C('#5a5860'), C('#6a6872'), slab);
      if (Math.abs(u - VPX) < 4.5) c = (y % 2) ? C('#1e1f24') : C('#4a4c54'); // 排水溝のグレーチング
      c = mul(c, 0.85 + 0.15 * s);
      t = T.WALK; g = 140;
      const gutter = Math.max(0, 1 - Math.abs(u - VPX) / 22) * 0.25;
      const edge = Math.max(0, 1 - Math.min(u - AU0, AU1 - u) / 14) * 0.25;
      const h = 0.32 + fbm(u * 0.04, d * 2.2, seed + 61, 3) * 0.6 - gutter + edge - (seamU || seamD ? 0.06 : 0);
      px(x, y, c, t, g, dep); setMatR(x, y, Math.max(0, Math.min(255, h * 255)));
      continue;
    } else if (sMax === sl) {
      // 左の壁（u=166 の面）
      const v = VPY + (fyp - VPY) * d;
      if (d < 1.5) { // A: コンビニのビルの側面
        if (v < 40) continue;
        c = v < 44 ? C('#4e4a46') : mul(C('#8a8276'), (Math.floor(v) % 6 === 0) ? 0.62 : 0.72);
        if (d > 1.08 && d < 1.34 && v > 60 && v < 73) { c = Math.floor(v) % 2 ? C('#9aa0aa') : C('#6a707a'); t = T.PROP; g = 150; } // 室外機
        if (v > 75 && v < 89) { c = C('#2c3038'); } // 看板帯の裏側
      } else if (d < 3.0) { // B: 居酒屋（木造）
        if (v < 8) continue;
        const plank = Math.floor((d - 1.5) * 36) % 3 === 0;
        c = plank ? C('#2e2018') : C('#4a3226');
        if (v < 12) { c = C('#262c3c'); t = T.ROOF; g = 200; }
        if (v >= 66 && v < 73) { c = Math.floor(v) % 2 ? C('#3a4258') : C('#262c3c'); t = T.ROOF; g = 210; } // 下屋の瓦
        if (d > 1.75 && d < 2.4 && v > 30 && v < 56) { // 2階の障子窓
          const latt = Math.floor((d - 1.75) * 28) % 4 === 3 || Math.floor(v - 30) % 7 === 6;
          c = latt ? C('#6b4a2e') : C('#efdcae'); e = latt ? C('#ff9a40') : C('#ffb860'); ek = latt ? 0.15 : 0.85; grp = izaG; t = T.GLASS; g = 80;
        }
        if (d > 2.0 && d < 2.7 && v >= 82) { // 1階：暖簾と入口
          if (v < 94 && !(Math.floor((d - 2.0) * 22) % 5 === 4 && v > 87)) { c = C('#24365e'); t = T.PROP; g = 40; }
          else { c = C('#f6d49c'); e = C('#ffbe6a'); ek = 0.9; grp = izaG; t = T.GLASS; g = 120; }
        }
      } else { // C: コンクリートのアパート
        if (v < 24) continue;
        c = mul(C('#5a5c66'), Math.floor(v) % 28 === 0 ? 0.55 : 0.75);
        [[40, 52], [64, 76]].forEach(([v0, v1], r) => [[3.3, 3.8], [4.2, 4.8], [5.2, 5.7]].forEach(([d0, d1], k) => {
          if (v > v0 && v < v1 && d > d0 && d < d1) {
            const lit = (r * 3 + k) % 3 !== 1;
            c = lit ? ((r + k) % 2 ? C('#d0ecff') : C('#f2d2a0')) : C('#262c40'); t = T.GLASS; g = 200;
            if (lit) { e = (r + k) % 2 ? C('#a8dcff') : C('#ffb868'); ek = 0.7; grp = (r + k) % 2 ? alleyCool : alleyWin; }
          }
        }));
        if (d > 4.0 && d < 4.4 && v >= 92) c = C('#2a2a30');
      }
      c = mul(c, 0.95); // 左壁は少し陰に
    } else {
      // 右の壁（u=310 の面）
      const v = VPY + (fyp - VPY) * d;
      if (d < 2.6) { // D: モルタルの雑居ビル（背が高い）
        c = mul(mixc(C('#4a5266'), C('#566078'), fbm(d * 3, v * 0.05, seed + 71, 2)), Math.floor(v) % 28 === 6 ? 0.7 : 1);
        [[24, 40], [52, 68]].forEach(([v0, v1], r) => [[1.15, 1.6], [1.85, 2.35]].forEach(([d0, d1], k) => {
          if (v > v0 && v < v1 && d > d0 && d < d1) {
            const lit = r !== k;
            c = lit ? (r ? C('#f0d0a0') : C('#cfe8f8')) : C('#2e3446'); t = T.GLASS; g = 200;
            if (lit) { e = r ? C('#ffb060') : C('#a8dcff'); ek = 0.65; grp = r ? alleyWin : alleyCool; }
          }
        }));
        if (d > 1.95 && d < 2.3 && v >= 90) { c = Math.floor((d - 1.95) * 40) % 4 === 0 ? C('#2a4a40') : C('#3a6a5a'); t = T.PROP; g = 150; } // 裏口の鉄扉
        if (d > 1.9 && d < 2.35 && v >= 85 && v < 87) { c = C('#f0fbff'); e = C('#d0f0ff'); ek = 1; grp = backDoorG; t = T.PROP; } // 扉の上の蛍光灯
        if (d > 1.3 && d < 1.55 && v > 70 && v < 80) { c = Math.floor(v) % 2 ? C('#a0a6b0') : C('#70767e'); t = T.PROP; g = 150; } // 室外機
      } else { // E: スナック街の低い建物
        if (v < 14) continue;
        c = mul(C('#6a5a52'), 0.85);
        [[3.0, 3.4], [4.0, 4.4], [5.0, 5.4]].forEach(([d0, d1], k) => {
          if (v > 44 && v < 56 && d > d0 && d < d1) { c = C('#f0b0c8'); e = C('#ff70a8'); ek = 0.6; grp = snackG; t = T.GLASS; }
        });
        if (d > 3.6 && d < 4.0 && v >= 88) { c = C('#f6c890'); e = C('#ffa860'); ek = 0.85; grp = alleyWin; t = T.GLASS; }
      }
      c = mul(c, 0.85); // 右壁はさらに陰に
    }
    px(x, y, c, t, g, dep);
    if (e) setEmis(x, y, e, grp, ek);
  }
  // 突き当たりの店の灯り・居酒屋・裏口・スナックの光
  light(238, 93, C('#ffb060'), 18, 0.55, farEndG, 96);
  { const [lx, ly] = P(168, 100, 2.35); light(lx, ly, C('#ffb060'), 26, 0.8, izaG, floorY(2.35)); }
  { const [lx, ly] = P(308, 86, 2.1); light(lx, ly, C('#c8f0ff'), 24, 0.7, backDoorG, floorY(2.1)); }
  { const [lx, ly] = P(308, 96, 3.8); light(lx, ly, C('#ffa860'), 16, 0.6, alleyWin, floorY(3.8)); }

  // 壁付けの裸電球（路地の壁と床をほんのり照らす）
  const bulbW = group(MODE.CANDLE), bulbC = group(MODE.FLUOR, 0.44);
  [[308, 62, 1.5, C('#ffd8a0'), C('#ffb060'), bulbW, 44, 0.75], [168, 66, 3.3, C('#e0f4ff'), C('#b8e4ff'), bulbC, 28, 0.6]].forEach(([u, v, d, cc, lc, gg, r, k]) => {
    const [bx, by] = P(u, v, d);
    const X = Math.round(bx), Y = Math.round(by);
    px(X, Y - 1, C('#3a3e48'), T.PROP, 120, aDepth(d));
    px(X, Y, cc, T.PROP, 120, aDepth(d)); setEmis(X, Y, lc, gg, 1);
    light(X, Y, lc, r, k, gg, floorY(d));
  });

  // ---- 路地の奥行きスプライト（手前を向いた看板・提灯など）を奥から順に ----
  // (u0,v0)-(u1,v1) の長方形を奥行き d に置いたときの画面矩形に fn で塗る
  const quad = (u0, v0, u1, v1, d, fn) => {
    const [ax, ay] = P(u0, v0, d), [bx, by] = P(u1, v1, d);
    const X0 = Math.round(ax), Y0 = Math.round(ay), X1 = Math.round(bx), Y1 = Math.round(by);
    for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) fn(x, y, x - X0, y - Y0, X1 - X0, Y1 - Y0);
    return [X0, Y0, X1, Y1];
  };
  // 提灯の紐（路地を横切る電線 + 小さな赤提灯の列）
  const lanG = group(MODE.LANTERN);
  const lanternRow = (d, v0, v1, sag, us, w, h) => {
    const [ax, ay] = P(AU0, v0, d), [bx, by] = P(AU1, v1, d);
    wire(Math.round(ax), Math.round(ay), Math.round(bx), Math.round(by), sag / d, C('#141418'), aDepth(d));
    us.forEach((u) => {
      const tt = (u - AU0) / (AU1 - AU0);
      const [x, y] = P(u, v0 + (v1 - v0) * tt + sag * 4 * tt * (1 - tt), d);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const edge = (j === 0 || j === h - 1) && (i === 0 || i === w - 1) && w > 2;
        if (edge) continue;
        px(Math.round(x) + i - (w >> 1), Math.round(y) + 1 + j, j === 0 && h > 3 ? C('#a8281c') : C('#ff8a5a'), T.PROP, 80, aDepth(d));
        setEmis(Math.round(x) + i - (w >> 1), Math.round(y) + 1 + j, C('#ff6a38'), lanG, 0.9);
      }
    });
  };
  // 奥の看板（黄色地・スナック）と白い行灯看板
  const sign4G = group(MODE.NEON);
  quad(294, 48, 307, 100, 3.4, (x, y, i, j, w, h) => {
    const border = i === 0 || i === w - 1 || j === 0 || j === h - 1;
    const block = !border && j % 4 !== 3 && hash(i, j >> 2, 91) < 0.6;
    const c = border ? C('#2a2a30') : block ? C('#8a2a6a') : C('#ffe070');
    px(x, y, c, T.PROP, 120, aDepth(3.4)); if (!border) setEmis(x, y, block ? C('#a03080') : C('#ffd040'), sign4G, 0.8);
  });
  const sign3G = group(MODE.STEADY);
  quad(169, 44, 183, 104, 2.8, (x, y, i, j, w, h) => {
    const border = i === 0 || i === w - 1 || j === 0 || j === h - 1;
    const sym = Math.min(i - 1, w - 2 - i);
    const block = !border && j % 6 !== 5 && hash(sym, j, seed + 41) < 0.5;
    const c = border ? C('#20202a') : block ? C('#c02028') : C('#f4ecdc');
    px(x, y, c, T.PROP, 120, aDepth(2.8)); if (!border) setEmis(x, y, block ? C('#ff3030') : C('#fff0d8'), sign3G, 0.75);
  });
  lanternRow(2.3, 46, 50, 10, [184, 208, 232, 256, 280], 3, 4);
  { const [lx, ly] = P(238, 56, 2.3); light(lx, ly, C('#ff7a40'), 26, 0.55, lanG, floorY(2.3)); }
  // 居酒屋の赤提灯（壁から吊るす）
  const izaLan = group(MODE.LANTERN);
  {
    const d = 1.8, [cxf, eave] = P(176, 70, d), [, topf] = P(176, 76, d);
    const cx = Math.round(cxf), top = Math.round(topf), hgt = 12;
    rect(cx, Math.round(eave), 1, top - Math.round(eave), C('#1a1210'), T.PROP, 80, aDepth(d));
    for (let j = 0; j < hgt; j++) {
      const tt = (j + 0.5) / hgt;
      const hw = Math.round(1 + 2.4 * Math.sin(Math.PI * tt));
      for (let i = -hw; i <= hw; i++) {
        const rib = j % 2 === 1;
        const shade = 1 - Math.abs(i) / (hw + 1) * 0.55;
        let cc = mul(rib ? C('#a8281c') : C('#e04a30'), 0.7 + shade * 0.3);
        let ee = mul(C('#ff5a28'), shade * (rib ? 0.7 : 1));
        if (i === 0 && j > 2 && j < hgt - 3 && j % 3 !== 0) { cc = C('#2a0e0a'); ee = mul(C('#601808'), 0.4); }
        px(cx + i, top + j, cc, T.PROP, 90, aDepth(d)); setEmis(cx + i, top + j, ee, izaLan, 1);
      }
    }
    rect(cx - 1, top + hgt, 3, 1, C('#141010'), T.PROP, 80, aDepth(d));
    light(cx, top + 6, C('#ff5a2c'), 40, 1.1, izaLan, floorY(d));
  }
  // ビールケース（居酒屋の前）
  quad(172, 106, 186, 118, 2.15, (x, y, i, j, w) => {
    const c = j === 0 ? C('#f0c850') : (i % 3 === 1 && j > 0 && j < 4) ? C('#7a5410') : C('#d8a028');
    px(x, y, c, T.PROP, 110, aDepth(2.15));
  });
  // 縦型ネオン「BAR」（右の壁から突き出す）
  const barPink = group(MODE.NEON), neonCyan = group(MODE.NEON);
  {
    const d = 1.9;
    const [X0, Y0, X1, Y1] = quad(290, 30, 306, 106, d, (x, y, i, j, w, h) => {
      const border = i === 0 || i === w - 1 || j === 0 || j === h - 1;
      px(x, y, border ? C('#b8fbff') : C('#141418'), T.PROP, 160, aDepth(d));
      if (border && (x + y) % 7 !== 0) setEmis(x, y, C('#30f0ff'), neonCyan, 1);
    });
    rect(X1, Y0 + 4, 2, 1, C('#2a2e38'), T.PROP, 100, aDepth(d)); rect(X1, Y1 - 5, 2, 1, C('#2a2e38'), T.PROP, 100, aDepth(d));
    [...'BAR'].forEach((ch, k) => glyph(ch, X0 + Math.round((X1 - X0 - 6) / 2), Y0 + 3 + k * 12, 2, (x, y) => {
      px(x, y, C('#ffd0ec'), T.PROP, 160, aDepth(d)); setEmis(x, y, C('#ff3fa8'), barPink, 1);
    }));
    light((X0 + X1) / 2, (Y0 + Y1) / 2, C('#ff3fa8'), 40, 0.9, barPink, floorY(d));
  }
  // ゴミ袋（左の壁際・手前）
  [[176, 113, 5, 3], [184, 115, 4, 2]].forEach(([cx, cy, rx, ry], k) => ellipse(cx, cy, rx, ry, (x, y, v, i, j) => {
    const hl = i < 0 && j < 0 && v < 0.35;
    px(x, y, hl ? C('#6a7a6a') : k ? C('#1a1c20') : C('#22302a'), T.PROP, 230, 118);
  }));
  rect(177, 109, 1, 2, C('#c8c040'), T.PROP, 120, 118); // 袋の結び目
  // 縦型ネオン「CAFE」（左の壁から突き出す・いちばん手前）
  const cafePink = group(MODE.NEON);
  {
    const d = 1.25;
    const [X0, Y0, X1, Y1] = quad(168, 20, 186, 96, d, (x, y, i, j, w, h) => {
      const border = i === 0 || i === w - 1 || j === 0 || j === h - 1;
      px(x, y, border ? C('#b8fbff') : C('#121218'), T.PROP, 160, aDepth(d));
      if (border && (x + y) % 9 !== 0) setEmis(x, y, C('#30f0ff'), neonCyan, 1);
    });
    rect(X0 - 2, Y0 + 6, 2, 2, C('#2a2e38'), T.PROP, 100, aDepth(d)); rect(X0 - 2, Y1 - 8, 2, 2, C('#2a2e38'), T.PROP, 100, aDepth(d));
    [...'CAFE'].forEach((ch, k) => glyph(ch, X0 + Math.round((X1 - X0 - 6) / 2), Y0 + 4 + k * 13, 2, (x, y) => {
      px(x, y, C('#ffd0ec'), T.PROP, 160, aDepth(d)); setEmis(x, y, C('#ff3fa8'), cafePink, 1);
    }));
    light((X0 + X1) / 2, (Y0 + Y1) / 2, C('#ff3fa8'), 46, 0.95, cafePink, floorY(d));
  }
  // 傘をさして路地を歩く人（中ほど）
  {
    const d = 2.6, fy = Math.round(floorY(d)), cx = Math.round(P(262, 0, d)[0]);
    const dp = aDepth(d);
    [[0, 1], [1, 2], [2, 3]].forEach(([j, hw]) => { for (let i = -hw; i <= hw; i++) px(cx + i, fy - 9 + j, j === 0 ? C('#e04a5a') : C('#b02a3a'), T.PROP, 200, dp); });
    rect(cx, fy - 6, 1, 1, C('#2a2a30'), T.PROP, 90, dp);
    rect(cx - 1, fy - 6, 2, 4, C('#2a3040'), T.PROP, 90, dp);
    px(cx - 1, fy - 2, C('#1a1c22'), T.PROP, 90, dp); px(cx, fy - 1, C('#1a1c22'), T.PROP, 90, dp); px(cx - 1, fy - 1, C('#1a1c22'), T.PROP, 90, dp);
  }
  // 右手前の建物の正面（路地の角）
  for (let y = 0; y < BASE; y++) for (let x = AU1; x < W; x++) {
    let c = mixc(C('#4e586e'), C('#5a6680'), fbm(x * 0.2, y * 0.05, seed + 72, 2));
    if (x === AU1) c = C('#7a849a');
    if (y % 28 === 6) c = mul(c, 0.7);
    if (x >= 315 && x <= 316) c = C('#6a707e'); // 縦樋
    px(x, y, c, T.WALL, 80, 60);
  }

  // ==================================================================
  // 5) 地面：歩道・縁石・アスファルト・横断歩道（水たまり高さ R を同時生成）
  // ==================================================================
  for (let y = BASE; y < H; y++) for (let x = 0; x < W; x++) {
    let c, t, g, d = Math.max(0, 40 - (y - BASE) * 0.7);
    let h = 255;
    if (y < 126) {
      // 歩道：インターロッキングブロック
      const row = (y - BASE) / 2 | 0;
      const tx = (x + (row % 2) * 3) % 6;
      const grout = tx === 0 || (y - BASE) % 2 === 1 && hash(x, row, 3) < 0.15;
      c = grout ? C('#4a4e58') : mixc(C('#7a7874'), C('#8a847c'), hash(Math.floor((x + (row % 2) * 3) / 6), row, seed));
      if (!grout && hash(Math.floor((x + (row % 2) * 3) / 6), row, seed + 1) < 0.08) c = C('#9a8c70'); // 点字ブロック風の差し色
      c = mul(c, 0.92 + hash(x, y, 8) * 0.12);
      t = T.WALK; g = 120;
      h = 150 + fbm(x * 0.08, y * 0.3, seed + 81, 3) * 105 - (grout ? 25 : 0);
    } else if (y < 130) {
      c = y < 128 ? (y === 126 ? C('#7e828c') : C('#6a6e78')) : C('#33363e');
      t = T.WALK; g = 100; h = 255;
    } else {
      // アスファルト：骨材ノイズ
      const n = fbm(x * 0.6, y * 0.9, seed + 91, 2);
      c = n > 0.62 ? C('#454852') : n > 0.5 ? C('#3a3d46') : n > 0.38 ? C('#33363e') : C('#2c2e36');
      if (hash(x, y, 13) > 0.985) c = C('#5a5e68');
      t = T.ROAD; g = 170;
      // 水たまりの高さ：路肩（側溝側）と轍が低い。遠近で縦方向を圧縮したノイズ
      const fy = (y - 130) / 50;
      const gutter = Math.max(0, 1 - (y - 130) / 7) * 0.3;
      const rut = Math.exp(-(((y - 158) / 6) ** 2)) * 0.12 + Math.exp(-(((y - 172) / 5) ** 2)) * 0.1;
      const crown = Math.sin(fy * Math.PI) * 0.1;
      const nn = fbm(x * 0.035, y * 0.11, seed + 101, 5);
      h = Math.max(0, Math.min(255, (nn + crown - gutter - rut + 0.1) * 255));
    }
    px(x, y, c, t, g, d);
    setMatR(x, y, h);
  }
  // ひび割れ（ランダムウォーク）
  for (let k = 0; k < 7; k++) {
    let x = hash(k, 31, seed) * 230, y = 132 + hash(k, 32, seed) * 46;
    for (let s = 0; s < 20; s++) {
      px(x, y, C('#202228'), T.ROAD, 170, null);
      x += (hash(k, s, 33) - 0.5) * 2.4 + 0.6; y += (hash(k, s, 34) - 0.5) * 1.4;
    }
  }
  // 横断歩道 x 244..316：遠近で奥ほど縞が細く・間隔が詰まる
  const XW = [[133, 135], [138, 141], [145, 149], [154, 159], [165, 171]];
  XW.forEach(([y0, y1]) => {
    const inset = Math.round((180 - y0) * 0.12);
    for (let y = y0; y < y1; y++) for (let x = 244 + inset; x < 316 - inset * 0.3; x++) {
      if (hash(x, y, 61) < 0.1) continue; // かすれ
      px(x, y, mul(C('#d4d4cc'), 0.8 + hash(x, y, 62) * 0.2), T.ROAD, 150, null);
      setMatR(x, y, Math.min(255, mat[(y * W + x) * 4] + 40)); // 塗装の厚み分わずかに高い
    }
  });
  // 中央線（かすれた破線、横断歩道の手前で切る）
  for (let x = 0; x < 236; x++) for (let y = 163; y < 165; y++) {
    if ((x + 6) % 28 < 16 && hash(x, y, 51) > 0.18) px(x, y, mul(C('#c8c8c0'), 0.75 + hash(x, y, 52) * 0.25), T.ROAD, 150, null);
  }
  // 停止線
  for (let y = 132; y < 180; y++) { const xx = 236 - Math.round((y - 132) * 0.15); px(xx, y, C('#c8c8c0'), T.ROAD, 150, null); px(xx + 1, y, C('#b8b8b0'), T.ROAD, 150, null); }
  // マンホール（遠近で楕円に）
  ellipse(196, 147, 11, 4, (x, y, v, i, j) => {
    let c = v > 0.72 ? C('#5a5048') : ((i + j * 3) & 3) === 0 ? C('#6e645a') : C('#4a423c');
    if (v < 0.2) c = C('#7a6e62');
    px(x, y, c, T.ROAD, 200, null); setMatR(x, y, 210);
  });
  // 側溝の格子蓋
  for (const gx of [60, 176]) for (let x = gx; x < gx + 20; x++) for (let y = 130; y < 133; y++) {
    px(x, y, (x % 2 === 0) ? C('#16181c') : C('#4a4e58'), T.ROAD, 180, null); setMatR(x, y, 255);
  }

  // ==================================================================
  // 6) 歩道の小物：のぼり・ゴミ箱・傘立て・傘の人（コンビニ前なので OX=-70）・自販機・猫
  // ==================================================================
  OX = -70;
  // のぼり旗（黄色地に藍の帯）
  rect(78, 88, 1, 33, C('#9aa0aa'), T.PROP, 160, 34);
  for (let y = 90; y < 114; y++) for (let x = 79; x < 85; x++) {
    let c = y < 93 ? indigo : C('#f4d040');
    if (y >= 95 && y < 111 && x >= 80 && x <= 83 && hash(x, (y - 95) >> 1, 71) < 0.55) c = C('#c8322a');
    if (y > 108 && (x + y) % 3 === 0) c = mul(c, 0.85); // 裾のなびき
    px(x, y, c, T.PROP, 60, 34);
  }
  // 分別ゴミ箱（3連）
  const bins = [['#3a7ac8', 'can'], ['#3aa060', 'pet'], ['#c8a03a', 'etc']];
  bins.forEach(([col, _], k) => {
    const bx = 108 + k * 8;
    rect(bx, 104, 7, 15, C('#c8ccd4'), T.PROP, 170, 36);
    rect(bx, 104, 7, 1, C('#e8ecf0'), T.PROP, 170, 36);
    rect(bx + 1, 106, 5, 3, C(col), T.PROP, 170, 36);
    ellipse(bx + 3, 107, 1, 0, (x, y) => px(x, y, C('#16181c'), T.PROP, 170, 36));
    rect(bx + 6, 104, 1, 15, C('#9aa0aa'), T.PROP, 170, 36);
  });
  // 傘立てと傘
  rect(167, 110, 7, 9, C('#6a707a'), T.PROP, 180, 36); rect(167, 110, 7, 1, C('#9aa0aa'), T.PROP, 180, 36);
  [[168, '#e04a4a'], [170, '#d8e4f0'], [172, '#2a3a6a']].forEach(([ux, col], k) => {
    line(ux, 110, ux + (k - 1), 101 + k, C(col), T.PROP, 200, 36);
    px(ux + (k - 1), 100 + k, C('#3a3a40'), T.PROP, 200, 36);
  });
  // 透明なビニール傘をさして店の前に立つ人
  for (let y = 102; y < 121; y++) for (let x = 201; x < 210; x++) {
    const cx = 205;
    const body = y < 113 && Math.abs(x - cx) <= (y < 105 ? 1 + (y - 102) : 3);
    const legs = y >= 113 && (x === cx - 1 || x === cx - 2 || x === cx + 1 || x === cx + 2) && !(y > 118 && x === cx + 2);
    if (body) px(x, y, y < 105 ? C('#3a2a24') : C('#2a3448'), T.PROP, 90, 33);
    else if (legs) px(x, y, C('#1e2028'), T.PROP, 90, 33);
  }
  ellipse(205, 103, 2, 2, (x, y) => px(x, y, C('#3a2a24'), T.PROP, 90, 33));
  for (let j = 0; j < 7; j++) { // 傘のドーム（骨だけ描き、地は半透明風に淡く）
    const hw = Math.round(Math.sqrt(1 - ((6 - j) / 7) ** 2) * 11);
    for (let i = -hw; i <= hw; i++) {
      const rib = i === 0 || Math.abs(i) === Math.round(hw * 0.55) || j === 6;
      const x = 205 + i, y = 93 + j;
      if (rib) px(x, y, C('#e0e8f0'), T.PROP, 240, 33);
      else if ((x + y) % 2 === 0) px(x, y, C('#b0c0d0'), T.PROP, 240, 33);
    }
  }
  line(205, 100, 205, 108, C('#c8d0d8'), T.PROP, 200, 33);
  OX = 0;
  // 自販機（路地の入口、右の壁際）
  const vend = (VX, body, head, grp) => {
    rect(VX, 86, 20, 32, C(body), T.PROP, 180, 35);
    rect(VX, 86, 20, 4, C(head), T.PROP, 180, 35);
    rect(VX + 19, 86, 1, 32, mul(C(body), 0.75), T.PROP, 180, 35);
    rect(VX + 2, 91, 16, 15, C('#e8f4ff'), T.GLASS, 230, 35); emitRect(VX + 2, 91, 16, 15, C('#e0f2ff'), grp, 0.85);
    const cans = ['#e04040', '#3070d0', '#f0b020', '#30a050', '#f0f0f0', '#a04080', '#202020', '#f07020'];
    for (let r = 0; r < 3; r++) for (let k = 0; k < 5; k++) {
      const c = C(cans[(r * 5 + k * 3 + VX) % cans.length]);
      rect(VX + 3 + k * 3, 92 + r * 5, 2, 3, c, T.GLASS, 230, 35); emitRect(VX + 3 + k * 3, 92 + r * 5, 2, 3, c, grp, 0.65);
      px(VX + 3 + k * 3, 95 + r * 5, C('#ff4040'), T.GLASS, 230, 35); setEmis(VX + 3 + k * 3, 95 + r * 5, C('#ff2020'), grp, 0.6);
    }
    rect(VX + 4, 108, 6, 2, C('#2a2e38'), T.PROP, 180, 35); px(VX + 14, 108, C('#30ff60'), T.PROP, 180, 35); setEmis(VX + 14, 108, C('#30ff60'), grp);
    rect(VX + 3, 112, 14, 4, C('#202228'), T.PROP, 180, 35);
    light(VX + 10, 99, C('#dff0ff'), 42, 0.85, grp, BASE + 6);
  };
  vend(290, '#2a5ab0', '#e8ecf0', group(MODE.FLUOR));
  // 黒猫（自販機の横で雨宿り、目が光る）
  const catG = group(MODE.STEADY);
  const cat = ['.x...x..', '.xx.xx..', '.xxxxx..', 'xxxxxxx.', '.xxxxx..', '.xxxxxx.', 'xxxxxxx.', 'xxxxxxxx', 'xxxxxxxx', '.xxxxxx.x', '..xxxxxxx'];
  cat.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === 'x') px(280 + i, 107 + j, C('#141218'), T.PROP, 60, 34); }));
  px(282, 110, C('#d8ff60'), T.PROP, 60, 34); px(284, 110, C('#d8ff60'), T.PROP, 60, 34);
  setEmis(282, 110, C('#c8ff40'), catG, 0.9); setEmis(284, 110, C('#c8ff40'), catG, 0.9);

  // ==================================================================
  // 7) 電柱と街灯（コンビニと路地の境目）+ 電線
  // ==================================================================
  for (let y = 0; y < BASE + 2; y++) for (let x = 160; x < 165; x++) {
    const shade = x === 160 ? 0.7 : x === 164 ? 0.6 : x === 161 ? 1.1 : 0.95;
    px(x, y, mul(C('#6a6660'), shade * (0.92 + hash(x, y, 61) * 0.12)), T.PROP, 60, 20);
  }
  for (let y = 44; y < BASE; y += 9) rect(158, y, 2, 1, C('#2a2a2c'), T.PROP, 120, 20); // 足場ボルト
  rect(150, 14, 26, 2, C('#4a4640'), T.PROP, 90, 20);
  [152, 157, 168, 173].forEach((x) => rect(x, 12, 2, 2, C('#d8d0c0'), T.PROP, 160, 20));
  for (let y = 34; y < 50; y++) for (let x = 165; x < 173; x++) { // 変圧器
    const sh = 1 - Math.abs(x - 168) / 8;
    px(x, y, mul(C('#8a9098'), 0.6 + sh * 0.5), T.PROP, 180, 20);
  }
  rect(165, 37, 8, 1, C('#5a606a'), T.PROP, 180, 20); rect(165, 46, 8, 1, C('#5a606a'), T.PROP, 180, 20);
  rect(160, 92, 5, 8, C('#2a6aa8'), T.PROP, 120, 20); rect(161, 94, 3, 1, C('#e8ecf0'), T.PROP, 120, 20); rect(161, 97, 3, 1, C('#e8ecf0'), T.PROP, 120, 20);
  // 電柱に付いた街灯（路地の入口を照らす）
  const lampG = group(MODE.FLUOR, 0.9);
  line(164, 30, 172, 26, C('#3a3e48'), T.PROP, 150, 20);
  rect(170, 25, 10, 2, C('#4a4f5a'), T.PROP, 150, 20);
  rect(171, 27, 8, 1, C('#f0fbff'), T.PROP, 150, 20); emitRect(171, 27, 8, 1, C('#d8f4ff'), lampG, 1.0);
  light(175, 29, C('#c8ecff'), 72, 1.1, lampG, BASE + 14);
  const wc = C('#101216');
  wire(0, 22, 152, 13, 3, wc);
  wire(0, 30, 157, 14, 4, wc);
  wire(168, 13, 320, 18, 10, wc);
  wire(173, 13, 320, 28, 14, wc);
  wire(173, 15, 234, 72, 3, wc, 150);   // 路地の奥へ延びる電線（消失点へ収束）
  wire(168, 15, 230, 74, 2, wc, 150);
  wire(312, 34, 244, 74, 3, wc, 150);
  wire(312, 42, 246, 76, 2, wc, 150);

  return { albedo, emis, mat, lights, groups, W, H, BASE, ALLEY_FLOOR };
}
