// =====================================================================
//  scene.js — 手続き生成ピクセルアート「雨夜の横丁」
//  画像ファイルは一切使わず、320x180 の G-Buffer をコードで描き起こす。
//    albedo : 昼光下の素材色（ライティング前の地の色）
//    emis   : RGB = 発光色, A = 点滅グループID（0 = 発光なし）
//    mat    : R = 水たまり高さ, G = 素材タイプ, B = 光沢, A = 奥行き（霧用）
//  併せて、シェーダーに渡す点光源リストと点滅グループも生成する。
// =====================================================================

export const W = 320;
export const H = 180;
export const BASE = 118; // 建物の足元ライン（＝歩道の上端）
export const ALLEY_FLOOR = 95; // 路地の奥の床ライン（路地内反射の鏡面ライン）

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

// 3x5 ピクセルフォント（ネオン看板用）
const FONT = {
  B: ['110', '101', '110', '101', '110'],
  A: ['010', '101', '111', '101', '101'],
  R: ['110', '101', '110', '101', '101'],
  O: ['111', '101', '101', '101', '111'],
  P: ['110', '101', '110', '100', '100'],
  E: ['111', '100', '110', '100', '111'],
  N: ['101', '111', '111', '111', '101'],
};

export function buildScene(seed = 7) {
  const albedo = new Uint8ClampedArray(W * H * 4);
  const emis = new Uint8ClampedArray(W * H * 4);
  const mat = new Uint8ClampedArray(W * H * 4);
  const lights = [];
  // groups は後で定義する group() から参照されるので先に用意
  const groups = [{ mode: MODE.STEADY, phase: 0 }]; // index 0 = 発光なし

  const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

  // ---- 基本描画プリミティブ ---------------------------------------
  const px = (x, y, c, t = null, gloss = null, depth = null) => {
    x |= 0; y |= 0;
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
  // 2色を Bayer 閾値でディザ合成
  const dith = (x, y, a, b, t) => (t > bayer(x, y) ? b : a);
  // パレットを fbm で塗るテクスチャ塗り
  const noisy = (x, y, w, h, pal, sc, s, t = null, g = null, d = null) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      const n = fbm(i * sc, j * sc, s, 3) * 0.85 + hash(i, j, s + 3) * 0.15;
      const k = Math.min(pal.length - 1, Math.floor(n * pal.length * 1.0 + bayer(i, j) * 0.6 - 0.3 + 0.0));
      px(i, j, pal[Math.max(0, k)], t, g, d);
    }
  };
  const setEmis = (x, y, c, grp, k = 1) => {
    x |= 0; y |= 0;
    if (!inb(x, y)) return;
    const i = (y * W + x) * 4;
    emis[i] = c[0] * k; emis[i + 1] = c[1] * k; emis[i + 2] = c[2] * k; emis[i + 3] = grp;
  };
  const emitRect = (x, y, w, h, c, grp, k = 1) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setEmis(i, j, c, grp, k);
  };
  const setMatR = (x, y, v) => { if (inb(x, y)) mat[(y * W + x) * 4] = v; };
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
  const wire = (x0, y0, x1, y1, sag, c) => {
    const n = Math.abs(x1 - x0) * 2;
    let lx = null, ly = null;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t + sag * 4 * t * (1 - t));
      if (x !== lx || y !== ly) { px(x, y, c, T.PROP, 120, 40); lx = x; ly = y; }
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
    lights.push({ x, y, gy, col: col.map((v) => v / 255), radius, intensity, group: grp });
  const glyph = (ch, x, y, s, fn) => {
    const g = FONT[ch];
    for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++)
      if (g[j][i] === '1') for (let b = 0; b < s; b++) for (let a = 0; a < s; a++) fn(x + i * s + a, y + j * s + b);
  };

  // ==================================================================
  // 1) 夜空：グラデーション + 雲（ディザ）
  // ==================================================================
  const skyTop = C('#0a1030'), skyMid = C('#1a2350'), skyLow = C('#3a3266');
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = Math.min(1, y / 105);
    let c = t < 0.55 ? mixc(skyTop, skyMid, t / 0.55) : mixc(skyMid, skyLow, (t - 0.55) / 0.45);
    // 雲：横長の fbm を閾値で2段階に
    const n = fbm(x * 0.022, y * 0.07, seed + 11, 5);
    const band = n + (y < 60 ? 0.05 : -0.05);
    if (band > 0.56) c = mixc(c, C('#4a4f86'), band > 0.63 ? 0.55 : (bayer(x, y) < 0.5 ? 0.3 : 0.15));
    if (band > 0.66) c = mixc(c, C('#6a6aa6'), 0.35);
    px(x, y, c, T.SKY, 0, 255);
  }
  // 雲間の星（ごく少数）
  const starG = group(MODE.CANDLE);
  for (let k = 0; k < 26; k++) {
    const x = Math.floor(hash(k, 1, seed) * W), y = Math.floor(hash(k, 2, seed) * 40);
    if (fbm(x * 0.022, y * 0.07, seed + 11, 5) < 0.5) { px(x, y, C('#c8d0ff'), T.SKY, 0, 255); setEmis(x, y, C('#9aa6ff'), starG, 0.5); }
  }

  // ==================================================================
  // 2) 遠景のビル群シルエット（窓明かりつき）
  // ==================================================================
  const twinkle = group(MODE.CANDLE);
  const blinkRed = group(MODE.BLINK, 0);
  let fx = 0;
  while (fx < W) {
    const bw = 10 + Math.floor(hash(fx, 7, seed) * 22);
    const top = 44 + Math.floor(hash(fx, 9, seed) * 30);
    const base = mixc(C('#1b2142'), C('#232a50'), hash(fx, 5, seed));
    for (let y = top; y < BASE; y++) for (let x = fx; x < fx + bw && x < W; x++) {
      px(x, y, mul(base, 1 + (x === fx ? 0.15 : 0)), T.FAR, 20, 235);
      if ((x - fx) % 3 === 1 && (y - top) % 4 === 2 && hash(x, y, seed + 4) < 0.28) {
        const wc = hash(x, y, 9) < 0.7 ? C('#ffcf8a') : C('#9fd8ff');
        px(x, y, mul(wc, 0.5), T.FAR, 20, 235);
        setEmis(x, y, wc, twinkle, 0.55);
      }
    }
    fx += bw + (hash(fx, 3, seed) < 0.3 ? 2 : 0);
  }
  // 電波塔と航空障害灯
  for (let y = 22; y < 60; y++) { const hw = Math.floor((y - 22) / 9); rect(118 - hw, y, 1 + hw * 2, 1, C('#262c52'), T.FAR, 20, 240); }
  rect(118, 18, 1, 4, C('#262c52'), T.FAR, 20, 240);
  px(118, 17, C('#ff4040'), T.FAR, 0, 240); setEmis(118, 17, C('#ff3030'), blinkRed);
  light(118, 17, C('#ff3030'), 10, 0.6, blinkRed, 17);

  // ==================================================================
  // 3) 右側の背景：木立・板塀・自転車置き場
  // ==================================================================
  for (let y = 58; y < 104; y++) for (let x = 258; x < W; x++) {
    const n = fbm(x * 0.09, y * 0.12, seed + 21, 4);
    const r = (x - 292) * (x - 292) / 900 + (y - 80) * (y - 80) / 500;
    if (n + 0.45 - r * 0.45 > 0.62) {
      const sh = fbm(x * 0.2, y * 0.2, seed + 22, 2);
      px(x, y, sh > 0.55 ? C('#2f4a3a') : sh > 0.45 ? C('#253b30') : C('#1a2b24'), T.PROP, 40, 150);
    }
  }
  // 板塀
  for (let x = 258; x < W; x++) for (let y = 96; y < BASE; y++) {
    const plank = (x - 258) % 5;
    let c = plank === 0 ? C('#3a2c26') : C('#5a463a');
    if (y === 96 || y === 97) c = C('#6c5646');
    c = mul(c, 0.9 + hash(x, y, 3) * 0.15);
    px(x, y, c, T.WALL, 60, 120);
  }

  // ==================================================================
  // 4) 路地（奥行きのある細道）x 150..178
  // ==================================================================
  const AL = 150, AR = 178;
  const alleyLan = group(MODE.LANTERN);
  for (let y = 26; y < BASE; y++) for (let x = AL; x < AR; x++) {
    // 奥へ向かって左右の壁が狭まる簡易パース
    const depthT = Math.max(0, Math.min(1, (BASE - y) / (BASE - ALLEY_FLOOR)));
    const lw = AL + 7 * depthT, rw = AR - 7 * depthT;
    if (y >= ALLEY_FLOOR) {
      if (x < lw || x >= rw) {
        px(x, y, mul(C('#3a3442'), 0.8 + 0.2 * (1 - depthT)), T.WALL, 40, 150 + depthT * 60);
      } else {
        // 床石：遠いほど目地が詰まる
        const row = Math.floor(Math.pow(y - ALLEY_FLOOR + 1, 0.7));
        const col = Math.floor((x - lw) / (2 + (1 - depthT) * 5) + row * 0.5);
        const g = (col + row) % 2 ? C('#4c4a52') : C('#57555e');
        px(x, y, mul(g, 0.75 + 0.25 * (1 - depthT)), T.WALK, 140, 150 + depthT * 80);
        setMatR(x, y, 70 + fbm(x * 0.3, y * 0.4, seed + 61, 2) * 140);
      }
    } else if (x < AL + 7 || x >= AR - 7) {
      // 路地の側壁（奥に向かう窓が並ぶ）
      const c = x < AL + 7 ? C('#2e2a38') : C('#363042');
      px(x, y, c, T.WALL, 40, 190);
      if ((y % 12 === 4 || y % 12 === 5) && (x === AL + 3 || x === AR - 4) && y > 40) {
        px(x, y, C('#ffd59a'), T.WALL, 40, 190); setEmis(x, y, C('#ffb860'), alleyLan, 0.6);
      }
    } else if (y >= 60) {
      // 奥の突き当たりの建物
      px(x, y, C('#2a2636'), T.WALL, 40, 215);
    }
  }
  // 奥の勝手口の灯り
  rect(160, 84, 7, 11, C('#f0c88a'), T.WALL, 40, 215); emitRect(160, 84, 7, 11, C('#ffaa55'), alleyLan, 0.75);
  rect(161, 85, 2, 10, C('#c08850'), T.WALL, 40, 215);
  light(163, 89, C('#ffa050'), 26, 0.8, alleyLan, 97);
  // 路地に渡した提灯の列（奥ほど小さい）
  const strand = group(MODE.LANTERN);
  [[156, 62, 2], [172, 66, 2], [158, 74, 1], [169, 77, 1], [162, 81, 1]].forEach(([x, y, s]) => {
    rect(x, y, s + 1, s + 2, C('#ff8a5a'), T.PROP, 80, 200);
    emitRect(x, y, s + 1, s + 2, C('#ff7040'), strand, 0.9);
  });
  wire(AL + 2, 58, AR - 2, 63, 4, C('#141418'));
  wire(AL + 4, 71, AR - 4, 74, 3, C('#141418'));
  light(164, 70, C('#ff7a40'), 22, 0.55, strand, 97);

  // ==================================================================
  // 5) 左端：隣の建物と縦型看板
  // ==================================================================
  for (let y = 8; y < BASE; y++) for (let x = 0; x < 38; x++) {
    let c = (y % 4 === 0) ? C('#253140') : C('#2f3d50'); // 横張りサイディング
    c = mul(c, 0.92 + fbm(x * 0.3, y * 0.1, seed + 31, 2) * 0.18);
    px(x, y, c, T.WALL, 70, 70);
  }
  rect(0, 6, 40, 2, C('#1a222e'), T.ROOF, 160, 70);
  // 2階の窓（青白い蛍光灯）
  const leftWin = group(MODE.FLUOR);
  rect(4, 28, 16, 18, C('#151b26'), T.WALL, 70, 70);
  rect(5, 29, 14, 16, C('#bfe0f0'), T.GLASS, 220, 70); emitRect(5, 29, 14, 16, C('#9ad4ff'), leftWin, 0.55);
  rect(11, 29, 1, 16, C('#2a3a48'), T.WALL, 70, 70); rect(5, 36, 14, 1, C('#2a3a48'), T.WALL, 70, 70);
  rect(5, 29, 6, 7, C('#7a9cb0'), T.GLASS, 220, 70); // ブラインド半分
  light(12, 37, C('#9ad4ff'), 26, 0.5, leftWin, BASE + 4);
  // 縦型の行灯看板（白地に赤い文字ブロック）
  const signG = group(MODE.STEADY);
  rect(18, 50, 12, 46, C('#20202a'), T.PROP, 120, 60);
  rect(19, 51, 10, 44, C('#f4ecdc'), T.PROP, 120, 60); emitRect(19, 51, 10, 44, C('#fff0d8'), signG, 0.8);
  for (let k = 0; k < 4; k++) {
    for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) {
      const sym = i < 3 ? i : 5 - i;
      if (hash(sym + k * 13, j, seed + 41) < 0.48 || (j === 3 && i > 0 && i < 5)) {
        const xx = 21 + i, yy = 54 + k * 10 + j;
        px(xx, yy, C('#c02028'), T.PROP, 120, 60); setEmis(xx, yy, C('#ff3030'), signG, 0.7);
      }
    }
  }
  rect(23, 46, 2, 4, C('#20202a'), T.PROP, 120, 60);
  light(24, 72, C('#ffe8cc'), 34, 0.6, signG, BASE + 4);

  // ==================================================================
  // 6) 居酒屋（2階建て木造）x 40..150
  // ==================================================================
  const IL = 40, IR = 150;
  // 2階壁：縦板張り
  for (let y = 20; y < 64; y++) for (let x = IL; x < IR; x++) {
    let c = (x - IL) % 4 === 0 ? C('#3a271f') : C('#5a3d2c');
    c = mul(c, 0.85 + fbm(x * 0.5, y * 0.08, seed + 51, 3) * 0.3);
    px(x, y, c, T.WALL, 50, 50);
  }
  // 大屋根（瓦）
  for (let y = 9; y < 21; y++) {
    const inset = Math.max(0, 11 - y) ; // 上ほど狭い
    for (let x = IL - 6 + inset; x < IR + 6 - inset; x++) {
      const r = (y - 9) % 3;
      let c = r === 0 ? C('#5a6680') : r === 1 ? C('#3a4358') : C('#262c3c');
      if ((x + (Math.floor((y - 9) / 3) % 2) * 2) % 4 === 0) c = mul(c, 0.8);
      px(x, y, c, T.ROOF, 210, 50);
    }
  }
  rect(IL - 7, 8, IR - IL + 14, 1, C('#1c2030'), T.ROOF, 210, 50);
  rect(IL - 6, 20, IR - IL + 12, 1, C('#141822'), T.ROOF, 210, 50);
  // 2階の障子窓（片方に人影）
  const winG1 = group(MODE.CANDLE), winG2 = group(MODE.CANDLE);
  const shoji = (x0, y0, w, h, grp, silhouette) => {
    rect(x0 - 2, y0 - 2, w + 4, h + 4, C('#22160f'), T.WALL, 50, 50);
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const latt = (x - x0) % 6 === 5 || (y - y0) % 7 === 6;
      if (latt) { px(x, y, C('#6b4a2e'), T.WALL, 50, 50); setEmis(x, y, C('#ff9a40'), grp, 0.15); }
      else {
        px(x, y, C('#efdcae'), T.GLASS, 80, 50);
        const vig = 1 - 0.35 * Math.hypot((x - x0 - w / 2) / w, (y - y0 - h / 2) / h);
        setEmis(x, y, C('#ffb860'), grp, 0.95 * vig);
      }
    }
    if (silhouette) {
      ellipse(x0 + 9, y0 + 8, 3, 3, (x, y) => { px(x, y, C('#6a4a34'), T.GLASS, 80, 50); setEmis(x, y, C('#a85a20'), grp, 0.35); });
      for (let y = y0 + 11; y < y0 + h; y++) for (let x = x0 + 4; x < x0 + 15; x++) {
        if (Math.abs(x - x0 - 9.5) < 2 + (y - y0 - 11) * 0.7) { px(x, y, C('#6a4a34'), T.GLASS, 80, 50); setEmis(x, y, C('#a85a20'), grp, 0.35); }
      }
    }
  };
  shoji(54, 30, 30, 22, winG1, true);
  shoji(106, 30, 30, 22, winG2, false);
  light(69, 41, C('#ffb060'), 40, 0.7, winG1, BASE + 2);
  light(121, 41, C('#ffb060'), 40, 0.7, winG2, BASE + 2);
  // 手すり
  for (let x = IL + 4; x < IR - 4; x++) {
    px(x, 56, C('#2c1d15'), T.WALL, 60, 48);
    if ((x - IL) % 5 === 0) rect(x, 57, 1, 5, C('#2c1d15'), T.WALL, 60, 48);
  }
  rect(IL + 4, 62, IR - IL - 8, 1, C('#2c1d15'), T.WALL, 60, 48);
  // 鉢植え（手すり上）
  ellipse(132, 52, 3, 2, (x, y) => px(x, y, C('#3c6a3a'), T.PROP, 60, 48));
  rect(130, 54, 5, 2, C('#8a4a30'), T.PROP, 60, 48);
  // 下屋（ひさし瓦）
  for (let y = 63; y < 73; y++) {
    const ext = Math.floor((y - 63) / 2);
    for (let x = IL - 3 - ext; x < IR + 3 + ext; x++) {
      const r = (y - 63) % 3;
      let c = r === 0 ? C('#626e88') : r === 1 ? C('#404a60') : C('#2a3142');
      if ((x + ((y - 63) / 3 | 0) * 2) % 4 === 0) c = mul(c, 0.82);
      px(x, y, c, T.ROOF, 220, 46);
    }
  }
  rect(IL - 8, 73, IR - IL + 16, 1, C('#151821'), T.ROOF, 220, 46);
  // 1階：柱・腰板
  for (let y = 74; y < BASE; y++) for (let x = IL; x < IR; x++) {
    let c = y > 106 ? C('#3e2a20') : C('#4e3628');
    if ((x - IL) % 6 === 0 && y > 106) c = C('#2e1e17');
    c = mul(c, 0.88 + fbm(x * 0.4, y * 0.2, seed + 52, 2) * 0.24);
    px(x, y, c, T.WALL, 60, 45);
  }
  // 軒下の陰（AO を albedo に焼き込む）
  for (let x = IL; x < IR; x++) for (let k = 0; k < 4; k++) {
    const i = ((74 + k) * W + x) * 4;
    const f = 0.55 + k * 0.12;
    albedo[i] *= f; albedo[i + 1] *= f; albedo[i + 2] *= f;
  }
  rect(IL, 74, 3, BASE - 74, C('#2a1b14'), T.WALL, 60, 45);
  rect(IR - 3, 74, 3, BASE - 74, C('#2a1b14'), T.WALL, 60, 45);
  // 左の格子窓（暖かい店内光）
  const shopG = group(MODE.CANDLE);
  rect(46, 80, 30, 26, C('#22160f'), T.WALL, 60, 45);
  for (let y = 81; y < 105; y++) for (let x = 47; x < 75; x++) {
    if ((x - 47) % 3 === 2) { px(x, y, C('#3a2618'), T.WALL, 60, 45); }
    else {
      const inside = y > 96 ? C('#c88850') : C('#f4c890');
      px(x, y, inside, T.GLASS, 120, 45);
      setEmis(x, y, y > 96 ? C('#d07030') : C('#ffb060'), shopG, 0.9 - (y - 81) * 0.012);
    }
  }
  light(61, 93, C('#ffa050'), 42, 0.75, shopG, BASE + 2);
  // 暖簾（藍染め・3枚・中央に白い紋）
  const DX = 82, DW = 34;
  rect(DX - 1, 76, DW + 2, 2, C('#2a1a12'), T.WALL, 60, 45); // 暖簾竿
  for (let y = 78; y < 96; y++) for (let x = DX; x < DX + DW; x++) {
    if ((x - DX) % 12 === 11 && y > 82) continue; // スリット
    const wave = Math.sin(x * 0.7) * 0.06;
    let c = mul(C('#24365e'), 0.9 + wave + (y > 93 ? -0.15 : 0));
    px(x, y, c, T.PROP, 40, 44);
  }
  ellipse(DX + 17, 86, 5, 5, (x, y, v) => { if (v > 0.45) px(x, y, C('#e8e2d0'), T.PROP, 40, 44); });
  ellipse(DX + 17, 86, 2, 2, (x, y) => px(x, y, C('#e8e2d0'), T.PROP, 40, 44));
  [DX + 5, DX + 29].forEach((cx) => { rect(cx - 1, 84, 3, 1, C('#d0cabc'), T.PROP, 40, 44); rect(cx, 83, 1, 6, C('#d0cabc'), T.PROP, 40, 44); });
  // 暖簾の下：格子の引き戸 + 店内の灯り
  const doorG = group(MODE.CANDLE);
  for (let y = 96; y < BASE; y++) for (let x = DX; x < DX + DW; x++) {
    const bar = (x - DX) % 4 === 0 || y === 106;
    if (bar) px(x, y, C('#3a2618'), T.WALL, 60, 45);
    else { px(x, y, C('#f6d49c'), T.GLASS, 120, 45); setEmis(x, y, C('#ffbe6a'), doorG, 1.0); }
  }
  // 店内のお客の影
  [[DX + 8, 99], [DX + 23, 100]].forEach(([cx, cy]) => {
    for (let y = cy; y < BASE; y++) for (let x = cx - 3; x <= cx + 3; x++) {
      if ((x - DX) % 4 === 0 || y === 106) continue;
      const head = (x - cx) ** 2 + (y - cy - 2) ** 2 < 6;
      const body = y > cy + 4 && Math.abs(x - cx) < 3 + (y - cy - 4) * 0.4;
      if (head || body) { px(x, y, C('#8a5a38'), T.GLASS, 120, 45); setEmis(x, y, C('#b06428'), doorG, 0.45); }
    }
  });
  light(DX + 17, 104, C('#ffb060'), 52, 1.0, doorG, BASE + 3);
  // 右側：品書きの木札と小窓
  rect(120, 80, 6, 28, C('#a07850'), T.PROP, 60, 44);
  for (let k = 0; k < 6; k++) rect(122, 83 + k * 4, 2, 2, C('#2a1810'), T.PROP, 60, 44);
  rect(129, 84, 16, 18, C('#22160f'), T.WALL, 60, 45);
  for (let y = 85; y < 101; y++) for (let x = 130; x < 144; x++) {
    if ((x - 130) % 5 === 4 || y === 92) px(x, y, C('#3a2618'), T.WALL, 60, 45);
    else { px(x, y, C('#f0c890'), T.GLASS, 120, 45); setEmis(x, y, C('#ffaa58'), shopG, 0.85); }
  }
  // 赤提灯（2つ）
  const lantern = (cx, top, grp) => {
    rect(cx, 73, 1, top - 73, C('#1a1210'), T.PROP, 80, 40);
    rect(cx - 2, top, 5, 1, C('#141010'), T.PROP, 80, 40);
    const h = 15;
    for (let j = 0; j < h; j++) {
      const t = (j + 0.5) / h;
      const hw = Math.round(2 + 3.2 * Math.sin(Math.PI * t));
      for (let i = -hw; i <= hw; i++) {
        const rib = j % 2 === 1;
        const shade = 1 - Math.abs(i) / (hw + 1) * 0.55;
        let c = mul(rib ? C('#a8281c') : C('#e04a30'), 0.7 + shade * 0.3);
        let e = mul(C('#ff5a28'), shade * (rib ? 0.7 : 1));
        if (i === 0 && j > 3 && j < h - 3 && j % 3 !== 0) { c = C('#2a0e0a'); e = mul(C('#601808'), 0.4); }
        px(cx + i, top + 1 + j, c, T.PROP, 90, 40);
        setEmis(cx + i, top + 1 + j, e, grp, 1);
      }
    }
    rect(cx - 2, top + h + 1, 5, 1, C('#141010'), T.PROP, 80, 40);
    rect(cx, top + h + 2, 1, 2, C('#c8a040'), T.PROP, 80, 40); // 房
    light(cx, top + 8, C('#ff5a2c'), 50, 1.25, grp, BASE + 7);
  };
  lantern(77, 76, group(MODE.LANTERN));
  lantern(124, 76, group(MODE.LANTERN));

  // ==================================================================
  // 7) 右の建物（3階建てコンクリ・ネオン看板・シャッター）x 178..262
  // ==================================================================
  const RL = 178, RR = 262;
  for (let y = 26; y < BASE; y++) for (let x = RL; x < RR; x++) {
    let c = mixc(C('#545a6a'), C('#626878'), fbm(x * 0.15, y * 0.05, seed + 71, 3));
    if (y === 56 || y === 86) c = C('#3c414e');
    if (y === 57 || y === 87) c = C('#727888');
    px(x, y, mul(c, 0.94 + hash(x, y, 5) * 0.1), T.WALL, 60, 55);
  }
  rect(RL - 1, 22, RR - RL + 2, 4, C('#3a3f4c'), T.ROOF, 140, 55);
  rect(RL - 1, 22, RR - RL + 2, 1, C('#7a8090'), T.ROOF, 140, 55);
  // 屋上の給水タンクとアンテナ
  for (let y = 10; y < 22; y++) for (let x = 236; x < 252; x++) {
    const shade = 1 - Math.abs(x - 241) / 14;
    let c = mul(C('#8a909e'), 0.6 + shade * 0.5);
    if (y === 13 || y === 18) c = mul(c, 0.7);
    px(x, y, c, T.ROOF, 170, 56);
  }
  rect(238, 9, 12, 1, C('#5a606c'), T.ROOF, 170, 56);
  line(200, 22, 200, 6, C('#2a2e38'), T.PROP, 100, 56);
  line(196, 9, 204, 9, C('#2a2e38'), T.PROP, 100, 56); line(197, 13, 203, 13, C('#2a2e38'), T.PROP, 100, 56);
  // 窓 helper（サッシ + ガラス + 室内光）
  const winBox = (x0, y0, w, h, kind, grp) => {
    rect(x0 - 1, y0 - 1, w + 2, h + 2, C('#2a2e38'), T.WALL, 90, 55);
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const mullion = x === x0 + (w >> 1);
      if (mullion) { px(x, y, C('#3a3e48'), T.WALL, 90, 55); continue; }
      if (kind === 'dark') {
        const blind = (y - y0) % 2 === 0;
        px(x, y, blind ? C('#3a4258') : C('#283046'), T.GLASS, 230, 55);
      } else if (kind === 'warm') {
        const curtain = (x - x0) < 4 || (x - x0) > w - 5;
        px(x, y, curtain ? C('#b0603a') : C('#f2d2a0'), T.GLASS, 230, 55);
        setEmis(x, y, curtain ? C('#a04a20') : C('#ffb868'), grp, curtain ? 0.5 : 0.9);
      } else if (kind === 'tv') {
        const glow = 1 - Math.hypot(x - x0 - w * 0.7, y - y0 - h * 0.7) / 22;
        px(x, y, C('#8ab0e0'), T.GLASS, 230, 55);
        setEmis(x, y, C('#5a9aff'), grp, Math.max(0.15, glow));
      }
      px(x, y0 + h - 1, C('#9aa0ac'), T.WALL, 90, 55); // 窓台
    }
    rect(x0 - 2, y0 + h + 1, w + 4, 1, C('#80869a'), T.WALL, 90, 55);
    // 窓下の雨だれ汚れ（コンクリの経年変化）
    for (let x = x0; x < x0 + w; x++) {
      const len = 3 + Math.floor(hash(x, y0, seed) * 9);
      for (let k = 2; k < len; k++) {
        const i = ((y0 + h + k) * W + x) * 4;
        if (hash(x, k, 2) < 0.75) { albedo[i] *= 0.86; albedo[i + 1] *= 0.86; albedo[i + 2] *= 0.88; }
      }
    }
  };
  const tvG = group(MODE.TV), warmG = group(MODE.CANDLE);
  winBox(204, 32, 18, 16, 'dark', 0);
  winBox(230, 32, 18, 16, 'tv', tvG);
  winBox(204, 62, 18, 16, 'warm', warmG);
  winBox(230, 62, 18, 16, 'dark', 0);
  light(239, 40, C('#5a9aff'), 34, 0.55, tvG, BASE + 2);
  light(213, 70, C('#ffb060'), 36, 0.6, warmG, BASE + 2);
  // 室外機
  rect(231, 80, 16, 6, C('#c8ccd4'), T.PROP, 150, 54);
  ellipse(236, 82, 2, 2, (x, y, v) => px(x, y, v > 0.5 ? C('#5a606c') : C('#3a3f48'), T.PROP, 150, 54));
  for (let k = 0; k < 3; k++) rect(241, 81 + k * 2, 5, 1, C('#8a909e'), T.PROP, 150, 54);
  rect(233, 86, 1, 2, C('#4a4f5a'), T.PROP, 100, 54); rect(245, 86, 1, 2, C('#4a4f5a'), T.PROP, 100, 54);
  // 縦樋
  rect(RR - 3, 22, 2, BASE - 22, C('#6a707e'), T.PROP, 160, 54);
  for (let y = 30; y < BASE; y += 14) rect(RR - 4, y, 4, 1, C('#4a4f5a'), T.PROP, 160, 54);
  // ネオン看板「BAR」（縦型）+ シアンの縁取り
  const neonPink = group(MODE.NEON), neonCyan = group(MODE.NEON);
  rect(182, 30, 14, 44, C('#141418'), T.PROP, 160, 52);
  rect(186, 27, 2, 3, C('#2a2e38'), T.PROP, 100, 52); rect(186, 74, 2, 3, C('#2a2e38'), T.PROP, 100, 52);
  for (let y = 30; y < 74; y++) for (let x = 182; x < 196; x++) {
    if (x === 182 || x === 195 || y === 30 || y === 73) {
      if ((x + y) % 7 !== 0) { px(x, y, C('#b8fbff'), T.PROP, 160, 52); setEmis(x, y, C('#30f0ff'), neonCyan, 1); }
    }
  }
  ['B', 'A', 'R'].forEach((ch, k) => glyph(ch, 186, 34 + k * 13, 2, (x, y) => {
    px(x, y, C('#ffd0ec'), T.PROP, 160, 52); setEmis(x, y, C('#ff3fa8'), neonPink, 1);
  }));
  light(189, 52, C('#ff3fa8'), 48, 1.0, neonPink, BASE + 6);
  light(189, 52, C('#30f0ff'), 30, 0.5, neonCyan, BASE + 6);
  // 1階：テナント看板 + 半開きのシャッター
  const fluor = group(MODE.FLUOR);
  rect(184, 89, 50, 6, C('#e8eef4'), T.PROP, 140, 52); emitRect(185, 90, 48, 4, C('#d8eeff'), fluor, 0.85);
  ['O', 'P', 'E', 'N'].forEach((ch, k) => glyph(ch, 198 + k * 5, 90, 1, (x, y) => { px(x, y, C('#3060c0'), T.PROP, 140, 52); setEmis(x, y, C('#2040a0'), fluor, 0.3); }));
  for (let y = 96; y < BASE; y++) for (let x = 186; x < 232; x++) {
    if (y < 110) {
      const r = (y - 96) % 3;
      px(x, y, r === 0 ? C('#9aa0ae') : r === 1 ? C('#7a808e') : C('#5c616e'), T.PROP, 170, 52);
    } else {
      px(x, y, C('#e8c890'), T.GLASS, 120, 52); setEmis(x, y, C('#ffc070'), fluor, 0.8 - (y - 110) * 0.04);
    }
  }
  rect(186, 109, 46, 1, C('#3a3e48'), T.PROP, 170, 52);
  light(209, 112, C('#ffd090'), 34, 0.7, fluor, BASE + 3);
  light(209, 92, C('#d8eeff'), 30, 0.45, fluor, BASE + 3);

  // ==================================================================
  // 8) 街灯（右手前）
  // ==================================================================
  const lampG = group(MODE.FLUOR);
  rect(286, 30, 2, BASE + 2 - 30, C('#3a3e48'), T.PROP, 150, 30);
  rect(287, 30, 1, BASE + 2 - 30, C('#5a606c'), T.PROP, 150, 30);
  rect(285, BASE - 4, 4, 6, C('#2a2e38'), T.PROP, 150, 30);
  line(286, 32, 278, 28, C('#3a3e48'), T.PROP, 150, 30);
  rect(272, 27, 9, 2, C('#4a4f5a'), T.PROP, 150, 30);
  rect(273, 29, 7, 1, C('#f0fbff'), T.PROP, 150, 30); emitRect(273, 29, 7, 1, C('#d8f4ff'), lampG, 1.0);
  light(276, 31, C('#c8ecff'), 78, 1.25, lampG, BASE + 26);

  // ==================================================================
  // 9) 地面：歩道・縁石・アスファルト（水たまり高さ R を同時生成）
  // ==================================================================
  for (let y = BASE; y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= AL + 7 && x < AR - 7 && y < BASE) continue;
    let c, t, g, d = Math.max(0, 40 - (y - BASE) * 0.7);
    let h = 255;
    if (y < 126) {
      // 歩道：石板（目地つき）
      const tx = (x + (((y - BASE) / 4 | 0) % 2) * 5) % 10;
      const grout = tx === 0 || (y - BASE) % 4 === 3;
      c = grout ? C('#3e424c') : mixc(C('#6a6e78'), C('#7a7e88'), hash(Math.floor((x + (((y - BASE) / 4 | 0) % 2) * 5) / 10), (y - BASE) / 4 | 0, seed));
      c = mul(c, 0.92 + hash(x, y, 8) * 0.12);
      t = T.WALK; g = 120;
      h = 150 + fbm(x * 0.08, y * 0.3, seed + 81, 3) * 105 - (grout ? 25 : 0);
    } else if (y < 130) {
      c = y < 128 ? (y === 126 ? C('#a0a4ae') : C('#8a8e98')) : C('#3a3e48');
      t = T.WALK; g = 100; h = 255;
    } else {
      // アスファルト：骨材ノイズ + ひび割れ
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
  for (let k = 0; k < 9; k++) {
    let x = hash(k, 31, seed) * W, y = 132 + hash(k, 32, seed) * 46;
    for (let s = 0; s < 22; s++) {
      px(x, y, C('#202228'), T.ROAD, 170, null);
      x += (hash(k, s, 33) - 0.5) * 2.4 + 0.6; y += (hash(k, s, 34) - 0.5) * 1.4;
    }
  }
  // 白線（かすれた破線）
  for (let x = 0; x < W; x++) for (let y = 163; y < 165; y++) {
    if ((x + 6) % 28 < 16 && hash(x, y, 51) > 0.18) px(x, y, mul(C('#c8c8c0'), 0.75 + hash(x, y, 52) * 0.25), T.ROAD, 150, null);
  }
  // マンホール（遠近で楕円に）
  ellipse(214, 147, 11, 4, (x, y, v, i, j) => {
    let c = v > 0.72 ? C('#5a5048') : ((i + j * 3) & 3) === 0 ? C('#6e645a') : C('#4a423c');
    if (v < 0.2) c = C('#7a6e62');
    px(x, y, c, T.ROAD, 200, null); setMatR(x, y, 210);
  });
  // 側溝の格子蓋
  for (let x = 96; x < 116; x++) for (let y = 130; y < 133; y++) {
    px(x, y, (x % 2 === 0) ? C('#16181c') : C('#4a4e58'), T.ROAD, 180, null); setMatR(x, y, 255);
  }

  // ==================================================================
  // 10) 小物：ビールケース・A型看板・傘・植木鉢・自販機・猫・自転車
  // ==================================================================
  // ビールケース（黄色・2段）
  const crate = (x0, y0) => {
    rect(x0, y0, 12, 6, C('#d8a028'), T.PROP, 110, 30);
    for (let i = 1; i < 11; i += 3) rect(x0 + i, y0 + 1, 2, 3, C('#7a5410'), T.PROP, 110, 30);
    rect(x0, y0, 12, 1, C('#f0c850'), T.PROP, 110, 30);
    rect(x0, y0 + 5, 12, 1, C('#9a6c14'), T.PROP, 110, 30);
  };
  crate(132, 112); crate(133, 106); crate(146, 112);
  // A型看板（黒板）
  for (let y = 104; y < BASE + 1; y++) {
    const hw = 4 + (y - 104) * 0.18;
    for (let x = Math.round(66 - hw); x <= Math.round(66 + hw); x++) {
      const edge = x === Math.round(66 - hw) || x === Math.round(66 + hw) || y === 104;
      px(x, y, edge ? C('#6a4a30') : C('#22342c'), T.PROP, 60, 30);
    }
  }
  [[63, 107, 6], [62, 110, 8], [64, 113, 4]].forEach(([x, y, w]) => { for (let i = 0; i < w; i++) if (hash(i, y, 7) > 0.25) px(x + i, y, C('#d8dcd0'), T.PROP, 60, 30); });
  // ビニール傘（壁に立てかけ）
  line(80, 100, 82, 117, C('#c8d0d8'), T.PROP, 200, 30);
  line(79, 100, 78, 112, C('#a8b4c0'), T.PROP, 200, 30); line(81, 100, 84, 112, C('#a8b4c0'), T.PROP, 200, 30);
  px(80, 99, C('#e0e8f0'), T.PROP, 200, 30); px(82, 118, C('#3a3a40'), T.PROP, 200, 30);
  // 植木鉢（シダ）
  rect(42, 110, 7, 8, C('#8a4a30'), T.PROP, 80, 30); rect(41, 110, 9, 1, C('#a85a3a'), T.PROP, 80, 30);
  for (let k = 0; k < 7; k++) {
    const ang = -Math.PI * (0.15 + k * 0.12);
    for (let s = 0; s < 7; s++) px(45.5 + Math.cos(ang) * s * 1.1, 109 + Math.sin(ang) * s * 0.9 + s * s * 0.06, k % 2 ? C('#3a6a3a') : C('#4c8048'), T.PROP, 60, 30);
  }
  // 自販機（白ボディ・赤ヘッダ・ドリンク列が発光）
  const vendG = group(MODE.FLUOR);
  const VX = 236;
  rect(VX, 86, 20, 32, C('#d8dde6'), T.PROP, 180, 35);
  rect(VX, 86, 20, 4, C('#c8323a'), T.PROP, 180, 35);
  rect(VX + 19, 86, 1, 32, C('#9aa0ac'), T.PROP, 180, 35);
  rect(VX + 2, 91, 16, 15, C('#e8f4ff'), T.GLASS, 230, 35); emitRect(VX + 2, 91, 16, 15, C('#e0f2ff'), vendG, 0.85);
  const cans = ['#e04040', '#3070d0', '#f0b020', '#30a050', '#f0f0f0', '#a04080', '#202020', '#f07020'];
  for (let r = 0; r < 3; r++) for (let k = 0; k < 5; k++) {
    const c = C(cans[(r * 5 + k * 3 + 1) % cans.length]);
    rect(VX + 3 + k * 3, 92 + r * 5, 2, 3, c, T.GLASS, 230, 35); emitRect(VX + 3 + k * 3, 92 + r * 5, 2, 3, c, vendG, 0.65);
    px(VX + 3 + k * 3, 95 + r * 5, C('#ff4040'), T.GLASS, 230, 35); setEmis(VX + 3 + k * 3, 95 + r * 5, C('#ff2020'), vendG, 0.6);
  }
  rect(VX + 4, 108, 6, 2, C('#2a2e38'), T.PROP, 180, 35); px(VX + 14, 108, C('#30ff60'), T.PROP, 180, 35); setEmis(VX + 14, 108, C('#30ff60'), vendG);
  rect(VX + 3, 112, 14, 4, C('#202228'), T.PROP, 180, 35);
  light(VX + 10, 99, C('#dff0ff'), 44, 0.9, vendG, BASE + 6);
  // 黒猫（目が光る）
  const catG = group(MODE.STEADY);
  const cat = [
    '.x...x..', '.xx.xx..', '.xxxxx..', 'xxxxxxx.', '.xxxxx..', '.xxxxxx.', 'xxxxxxx.', 'xxxxxxxx', 'xxxxxxxx', '.xxxxxx.x', '..xxxxxxx',
  ];
  cat.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === 'x') px(258 + i - 2, 107 + j, C('#141218'), T.PROP, 60, 34); }));
  px(258, 110, C('#d8ff60'), T.PROP, 60, 34); px(260, 110, C('#d8ff60'), T.PROP, 60, 34);
  setEmis(258, 110, C('#c8ff40'), catG, 0.9); setEmis(260, 110, C('#c8ff40'), catG, 0.9);
  // 自転車（板塀の前）
  const bike = C('#8a2a2a'), tire = C('#14161a');
  ellipse(298, 113, 4, 4, (x, y, v) => { if (v > 0.55) px(x, y, tire, T.PROP, 100, 32); });
  ellipse(312, 113, 4, 4, (x, y, v) => { if (v > 0.55) px(x, y, tire, T.PROP, 100, 32); });
  line(298, 113, 304, 113, bike, T.PROP, 160, 32); line(304, 113, 309, 107, bike, T.PROP, 160, 32);
  line(301, 107, 309, 107, bike, T.PROP, 160, 32); line(298, 113, 301, 107, bike, T.PROP, 160, 32);
  line(309, 107, 312, 113, bike, T.PROP, 160, 32); line(301, 107, 300, 105, bike, T.PROP, 160, 32);
  rect(298, 104, 4, 1, C('#1a1a1a'), T.PROP, 100, 32); line(309, 107, 310, 103, bike, T.PROP, 160, 32);
  rect(308, 103, 5, 1, C('#5a5e68'), T.PROP, 160, 32);

  // ==================================================================
  // 11) 電柱と電線（最前面）
  // ==================================================================
  for (let y = 0; y < BASE + 2; y++) for (let x = 30; x < 35; x++) {
    const shade = x === 30 ? 0.7 : x === 34 ? 0.6 : x === 31 ? 1.1 : 0.95;
    px(x, y, mul(C('#6a6660'), shade * (0.92 + hash(x, y, 61) * 0.12)), T.PROP, 60, 20);
  }
  for (let y = 40; y < BASE; y += 9) rect(35, y, 2, 1, C('#2a2a2c'), T.PROP, 120, 20); // 足場ボルト
  rect(20, 14, 26, 2, C('#4a4640'), T.PROP, 90, 20);
  [22, 27, 38, 43].forEach((x) => rect(x, 12, 2, 2, C('#d8d0c0'), T.PROP, 160, 20));
  // 変圧器
  for (let y = 24; y < 40; y++) for (let x = 35; x < 43; x++) {
    const s = 1 - Math.abs(x - 38) / 8;
    px(x, y, mul(C('#8a9098'), 0.6 + s * 0.5), T.PROP, 180, 20);
  }
  rect(35, 27, 8, 1, C('#5a606a'), T.PROP, 180, 20); rect(35, 36, 8, 1, C('#5a606a'), T.PROP, 180, 20);
  // 「止まれ」ではない、汎用の住所プレート
  rect(30, 74, 5, 8, C('#2a6aa8'), T.PROP, 120, 20); rect(31, 76, 3, 1, C('#e8ecf0'), T.PROP, 120, 20); rect(31, 79, 3, 1, C('#e8ecf0'), T.PROP, 120, 20);
  const wc = C('#101216');
  wire(23, 13, 182, 24, 10, wc);
  wire(28, 13, 236, 26, 22, wc);
  wire(39, 13, 286, 31, 30, wc);
  wire(44, 13, 286, 33, 36, wc);
  wire(0, 20, 22, 13, 2, wc);
  wire(0, 26, 27, 14, 3, wc);
  wire(286, 31, 320, 26, 3, wc);
  wire(40, 30, 0, 44, 4, wc);

  return { albedo, emis, mat, lights, groups, W, H, BASE, ALLEY_FLOOR };
}
