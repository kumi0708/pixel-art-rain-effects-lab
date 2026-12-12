// =====================================================================
//  scene.js — 手続き生成ピクセルアート「雨夜のコンビニ」
//  画像ファイルは一切使わず、320x180 の G-Buffer をコードで描き起こす。
//    albedo : 昼光下の素材色（ライティング前の地の色）
//    emis   : RGB = 発光色, A = 点滅グループID（0 = 発光なし）
//    mat    : R = 水たまり高さ, G = 素材タイプ, B = 光沢, A = 奥行き（霧用）
//  併せて、シェーダーに渡す点光源リストと点滅グループも生成する。
// =====================================================================

export const W = 320;
export const H = 180;
export const BASE = 118; // 建物の足元ライン（＝歩道の上端）
export const ALLEY_FLOOR = 95; // 足元ラインより上の地面用の鏡面ライン（このシーンでは未使用）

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
  const darken = (x, y, f) => {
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
  let fx = 60;
  while (fx < 250) {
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
    for (let x = 150 - hw; x <= 150 + hw; x++) {
      let c = x === 150 - hw ? C('#303a66') : C('#222a4e');
      px(x, y, c, T.FAR, 30, 240);
      if (y > 22 && (y % 3 === 0) && x > 150 - hw && x < 150 + hw && hash(x, y, 77) < 0.6) {
        px(x, y, C('#7a9ac0'), T.FAR, 30, 240); setEmis(x, y, C('#b0d8ff'), officeFar, 0.4);
      }
    }
  }
  rect(150, 5, 1, 7, C('#303a66'), T.FAR, 20, 240);
  px(150, 4, C('#ff4040'), T.FAR, 0, 240); setEmis(150, 4, C('#ff3030'), blinkRed);
  light(150, 4, C('#ff3030'), 9, 0.6, blinkRed, 4);
  px(96, 30, C('#ff4040'), T.FAR, 0, 240); setEmis(96, 30, C('#ff3030'), blinkRed2);

  // ==================================================================
  // 3) 左の雑居ビル（6階建て・縦型ネオン看板・階段口）x 0..70
  // ==================================================================
  const LB = 70;
  for (let y = 0; y < BASE; y++) for (let x = 0; x < LB; x++) {
    // 2x4 の小口タイル
    const brick = (y % 3 === 2) || ((x + ((y / 3 | 0) % 2) * 2) % 5 === 0);
    let c = brick ? C('#2c2834') : C('#423a48');
    c = mul(c, 0.92 + fbm(x * 0.3, y * 0.1, seed + 31, 2) * 0.16);
    px(x, y, c, T.WALL, 70, 70);
  }
  for (const fy of [26, 54, 82]) rect(0, fy, LB, 2, C('#5a5262'), T.WALL, 90, 70); // 各階の水切り
  const leftWarm = group(MODE.CANDLE), leftCool = group(MODE.FLUOR);
  const lwin = (x0, y0, kind) => {
    rect(x0 - 1, y0 - 1, 18, 16, C('#18161e'), T.WALL, 90, 70);
    for (let y = y0; y < y0 + 14; y++) for (let x = x0; x < x0 + 16; x++) {
      if (x === x0 + 8) { px(x, y, C('#2a2832'), T.WALL, 90, 70); continue; }
      if (kind === 0) px(x, y, (y - y0) % 2 ? C('#262c40') : C('#30384e'), T.GLASS, 230, 70);
      else if (kind === 1) {
        const curtain = x < x0 + 3 || x > x0 + 12;
        px(x, y, curtain ? C('#a86040') : C('#f0d0a0'), T.GLASS, 230, 70);
        setEmis(x, y, curtain ? C('#a04a20') : C('#ffb868'), leftWarm, curtain ? 0.45 : 0.85);
      } else {
        const blind = (y - y0) % 3 === 0;
        px(x, y, blind ? C('#8aa8c0') : C('#d0ecff'), T.GLASS, 230, 70);
        setEmis(x, y, C('#a8dcff'), leftCool, blind ? 0.4 : 0.7);
      }
    }
  };
  lwin(4, 6, 2); lwin(26, 6, 0);
  lwin(4, 34, 0); lwin(26, 34, 1);
  lwin(4, 62, 1); lwin(26, 62, 0);
  light(34, 70, C('#ffb060'), 30, 0.5, leftWarm, BASE + 2);
  light(12, 13, C('#a8dcff'), 26, 0.4, leftCool, BASE + 2);
  // 縦型ネオン看板「CAFE」（ピンク地 + シアン縁）
  const neonPink = group(MODE.NEON), neonCyan = group(MODE.NEON);
  rect(51, 22, 15, 56, C('#121218'), T.PROP, 160, 62);
  rect(48, 30, 3, 2, C('#2a2e38'), T.PROP, 100, 62); rect(48, 68, 3, 2, C('#2a2e38'), T.PROP, 100, 62);
  for (let y = 22; y < 78; y++) for (let x = 51; x < 66; x++) {
    if ((x === 51 || x === 65 || y === 22 || y === 77) && (x + y) % 9 !== 0) {
      px(x, y, C('#b8fbff'), T.PROP, 160, 62); setEmis(x, y, C('#30f0ff'), neonCyan, 1);
    }
  }
  [...'CAFE'].forEach((ch, k) => glyph(ch, 55, 26 + k * 13, 2, (x, y) => {
    px(x, y, C('#ffd0ec'), T.PROP, 160, 62); setEmis(x, y, C('#ff3fa8'), neonPink, 1);
  }));
  light(58, 50, C('#ff3fa8'), 46, 0.95, neonPink, BASE + 6);
  light(58, 50, C('#30f0ff'), 28, 0.45, neonCyan, BASE + 6);
  // 1階：閉まったシャッター + 青白い階段口
  for (let y = 88; y < BASE; y++) for (let x = 2; x < 40; x++) {
    const r = (y - 88) % 3;
    px(x, y, r === 0 ? C('#8a909e') : r === 1 ? C('#6c7280') : C('#525764'), T.PROP, 170, 66);
  }
  rect(2, 86, 38, 2, C('#2a2e38'), T.PROP, 120, 66);
  for (let k = 0; k < 9; k++) { // シャッターの落書き風ステッカー
    const sx = 6 + Math.floor(hash(k, 4, seed) * 30), sy = 92 + Math.floor(hash(k, 5, seed) * 20);
    rect(sx, sy, 2 + (k % 3), 2, [C('#c84a4a'), C('#e8e0c8'), C('#4a8ac8')][k % 3], T.PROP, 120, 66);
  }
  const stairG = group(MODE.FLUOR, 0.31);
  rect(43, 86, 22, 32, C('#18181e'), T.WALL, 70, 68);
  for (let y = 88; y < BASE; y++) for (let x = 45; x < 63; x++) {
    const step = y > 100 && (y - 100) % 3 === 0 && x > 44 + (y - 100) / 1.5;
    const c = step ? C('#7a8a98') : mixc(C('#c8dce8'), C('#8aa0b0'), (y - 88) / 30);
    px(x, y, c, T.GLASS, 150, 68); setEmis(x, y, C('#a8e0f0'), stairG, step ? 0.35 : 0.55 - (y - 88) * 0.008);
  }
  rect(46, 92, 6, 8, C('#8a909a'), T.PROP, 150, 68); // 集合ポスト
  for (let k = 0; k < 4; k++) rect(47, 93 + k * 2, 4, 1, C('#5a606a'), T.PROP, 150, 68);
  light(54, 96, C('#a8e0f0'), 30, 0.55, stairG, BASE + 4);

  // ==================================================================
  // 4) コンビニの入るビル x 72..234（上階は事務所、屋上に広告塔）
  // ==================================================================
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
  rect(197, 77, 35, 8, indigo, T.PROP, 150, 50); emitRect(197, 77, 35, 8, indigo, signG, 0.5);
  text('24H', 200, 79, 1, (x, y) => { px(x, y, C('#ffffff'), T.PROP, 150, 50); setEmis(x, y, C('#ffffff'), signG, 1); });
  text('OPEN', 215, 79, 1, (x, y) => { px(x, y, yellow, T.PROP, 150, 50); setEmis(x, y, C('#ffd030'), signG, 1); });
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
      const i = (y * W + x) * 4;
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

  // ==================================================================
  // 5) 右のオフィスビル（帯窓）x 240..320 + ビル間の隙間
  // ==================================================================
  rect(SR, 20, 6, BASE - 20, C('#16161e'), T.WALL, 40, 150);
  for (let y = 12; y < BASE; y++) for (let x = 240; x < W; x++) {
    let c = mixc(C('#3a4256'), C('#465068'), fbm(x * 0.12, y * 0.05, seed + 71, 3));
    if ((x - 240) % 16 === 0) c = mul(c, 0.82); // パネル目地
    px(x, y, mul(c, 0.95 + hash(x, y, 5) * 0.08), T.WALL, 80, 60);
  }
  rect(239, 9, 82, 3, C('#2a3040'), T.ROOF, 140, 60); rect(239, 9, 82, 1, C('#6a7488'), T.ROOF, 140, 60);
  const officeR = group(MODE.FLUOR, 0.42);
  for (const [y0, lit] of [[16, [1, 1, 0, 1, 0]], [42, [0, 1, 1, 1, 0]], [66, [1, 0, 0, 1, 1]]]) {
    rect(240, y0 - 1, 80, 1, C('#262a36'), T.WALL, 80, 60);
    for (let y = y0; y < y0 + 14; y++) for (let x = 240; x < W; x++) {
      const bay = Math.floor((x - 240) / 16);
      if ((x - 240) % 8 === 0) { px(x, y, C('#2a2e3a'), T.WALL, 80, 60); continue; }
      if (lit[bay]) {
        const ceil = y === y0;
        const desk = y > y0 + 9;
        px(x, y, desk ? C('#6a7a8a') : C('#d0e8f4'), T.GLASS, 230, 60);
        setEmis(x, y, C('#c0e4ff'), officeR, ceil ? 1.0 : desk ? 0.3 : 0.6);
      } else px(x, y, (y % 2) ? C('#232a3c') : C('#2e3650'), T.GLASS, 230, 60);
    }
    rect(240, y0 + 14, 80, 1, C('#8a94a8'), T.WALL, 80, 60);
  }
  light(272, 50, C('#c0e4ff'), 36, 0.45, officeR, BASE + 2);
  rect(240, 84, 80, 2, C('#262a36'), T.WALL, 80, 60);

  // ==================================================================
  // 6) 地面：歩道・縁石・アスファルト・横断歩道（水たまり高さ R を同時生成）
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
  // 7) 歩道の小物：のぼり・ゴミ箱・傘立て・スクーター・傘の人・自販機・猫
  // ==================================================================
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
  // スクーター（左のビルの前）
  const scooter = C('#d8d0b8');
  ellipse(10, 116, 3, 3, (x, y, v) => px(x, y, v > 0.45 ? C('#14161a') : C('#6a6e78'), T.PROP, 120, 32));
  ellipse(30, 116, 3, 3, (x, y, v) => px(x, y, v > 0.45 ? C('#14161a') : C('#6a6e78'), T.PROP, 120, 32));
  for (let y = 108; y < 115; y++) for (let x = 8; x < 33; x++) {
    const body = (y >= 111 && x > 9 && x < 32) || (y < 111 && x > 13 && x < 25 + (y - 108));
    if (body) px(x, y, y === 111 ? mul(scooter, 0.8) : scooter, T.PROP, 200, 32);
  }
  rect(14, 106, 9, 2, C('#2a2a30'), T.PROP, 120, 32); // シート
  line(28, 108, 30, 100, C('#4a4e58'), T.PROP, 160, 32); rect(28, 99, 5, 1, C('#2a2e38'), T.PROP, 160, 32);
  px(32, 101, C('#ffe8b0'), T.PROP, 160, 32);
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
  // 自販機 2 台（右のビルの前）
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
  vend(244, '#d8dde6', '#c8323a', group(MODE.FLUOR));
  vend(266, '#2a5ab0', '#e8ecf0', group(MODE.FLUOR));
  // 黒猫（自販機の横で雨宿り、目が光る）
  const catG = group(MODE.STEADY);
  const cat = ['.x...x..', '.xx.xx..', '.xxxxx..', 'xxxxxxx.', '.xxxxx..', '.xxxxxx.', 'xxxxxxx.', 'xxxxxxxx', 'xxxxxxxx', '.xxxxxx.x', '..xxxxxxx'];
  cat.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === 'x') px(287 + i, 107 + j, C('#141218'), T.PROP, 60, 34); }));
  px(289, 110, C('#d8ff60'), T.PROP, 60, 34); px(291, 110, C('#d8ff60'), T.PROP, 60, 34);
  setEmis(289, 110, C('#c8ff40'), catG, 0.9); setEmis(291, 110, C('#c8ff40'), catG, 0.9);

  // ==================================================================
  // 8) 街灯と歩行者用信号（右手前）
  // ==================================================================
  const lampG = group(MODE.FLUOR, 0.9);
  rect(300, 30, 2, BASE + 3 - 30, C('#3a3e48'), T.PROP, 150, 30);
  rect(301, 30, 1, BASE + 3 - 30, C('#5a606c'), T.PROP, 150, 30);
  rect(299, BASE - 3, 4, 6, C('#2a2e38'), T.PROP, 150, 30);
  line(300, 32, 292, 28, C('#3a3e48'), T.PROP, 150, 30);
  rect(285, 27, 9, 2, C('#4a4f5a'), T.PROP, 150, 30);
  rect(286, 29, 7, 1, C('#f0fbff'), T.PROP, 150, 30); emitRect(286, 29, 7, 1, C('#d8f4ff'), lampG, 1.0);
  light(289, 31, C('#c8ecff'), 76, 1.2, lampG, BASE + 26);
  // 歩行者用信号（赤の人型が点灯）
  const sigG = group(MODE.STEADY);
  rect(313, 60, 2, BASE + 4 - 60, C('#5a606c'), T.PROP, 150, 28);
  rect(308, 62, 11, 22, C('#2a2e38'), T.PROP, 150, 28);
  rect(309, 63, 9, 9, C('#1a1414'), T.PROP, 150, 28); rect(309, 73, 9, 9, C('#141a16'), T.PROP, 150, 28);
  const man = ['..x..', '.xxx.', 'xxxxx', '.xxx.', '.x.x.', '.x.x.', 'x...x'];
  man.forEach((row, j) => [...row].forEach((ch, i) => {
    if (ch === 'x') { px(311 + i, 64 + j, C('#ff6050'), T.PROP, 150, 28); setEmis(311 + i, 64 + j, C('#ff3020'), sigG, 1); }
  }));
  man.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === 'x') px(311 + i, 74 + j, C('#2a4a3a'), T.PROP, 150, 28); }));
  light(313, 67, C('#ff3020'), 26, 0.55, sigG, BASE + 10);

  // ==================================================================
  // 9) 電柱と電線（最前面）
  // ==================================================================
  for (let y = 0; y < BASE + 2; y++) for (let x = 36; x < 41; x++) {
    const shade = x === 36 ? 0.7 : x === 40 ? 0.6 : x === 37 ? 1.1 : 0.95;
    px(x, y, mul(C('#6a6660'), shade * (0.92 + hash(x, y, 61) * 0.12)), T.PROP, 60, 20);
  }
  for (let y = 40; y < BASE; y += 9) rect(41, y, 2, 1, C('#2a2a2c'), T.PROP, 120, 20); // 足場ボルト
  rect(26, 14, 26, 2, C('#4a4640'), T.PROP, 90, 20);
  [28, 33, 44, 49].forEach((x) => rect(x, 12, 2, 2, C('#d8d0c0'), T.PROP, 160, 20));
  for (let y = 24; y < 40; y++) for (let x = 41; x < 49; x++) { // 変圧器
    const s = 1 - Math.abs(x - 44) / 8;
    px(x, y, mul(C('#8a9098'), 0.6 + s * 0.5), T.PROP, 180, 20);
  }
  rect(41, 27, 8, 1, C('#5a606a'), T.PROP, 180, 20); rect(41, 36, 8, 1, C('#5a606a'), T.PROP, 180, 20);
  rect(36, 92, 5, 8, C('#2a6aa8'), T.PROP, 120, 20); rect(37, 94, 3, 1, C('#e8ecf0'), T.PROP, 120, 20); rect(37, 97, 3, 1, C('#e8ecf0'), T.PROP, 120, 20);
  const wc = C('#101216');
  wire(29, 13, 240, 12, 16, wc);
  wire(34, 13, 300, 31, 30, wc);
  wire(45, 13, 300, 33, 38, wc);
  wire(50, 13, 234, 42, 14, wc);
  wire(0, 20, 28, 13, 2, wc);
  wire(0, 26, 33, 14, 3, wc);
  wire(300, 31, 320, 27, 2, wc);

  return { albedo, emis, mat, lights, groups, W, H, BASE, ALLEY_FLOOR };
}
