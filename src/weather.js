// =====================================================================
//  weather.js — CPU 側の天候シミュレーション
//   ・3層の奥行きを持つ雨粒（遠・中・近で長さ/速度/明るさ/着地帯が違う）
//   ・着地判定：地面なら飛沫パーティクル、水たまりなら波紋インパルスを発行
//   ・軒先から落ちる大粒のしずく
//   ・稲妻（ランダムウォークの稲光 + 2段階の閃光カーブ）
//  結果は 1px の線/点の頂点配列として GPU に渡す。
// =====================================================================
import { W, H, T } from './scene.js';

export const SIM_Y0 = 92;               // 波紋シミュレーションの最上段（シーン座標）
export const SIM_H = (H - SIM_Y0) * 2;  // 縦2倍解像度

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 奥行きレイヤーの定義
const LAYERS = [
  { share: 0.45, len: [3, 4], vy: 150, bright: 0.16, land: [96, 128], splash: 1, impact: 0.8 },  // 遠
  { share: 0.35, len: [6, 8], vy: 235, bright: 0.32, land: [126, 154], splash: 2, impact: 1.2 }, // 中
  { share: 0.20, len: [10, 15], vy: 340, bright: 0.55, land: [150, 184], splash: 3, impact: 1.8 }, // 近
];
const MAX_DROPS = 560;

// 軒先のしずくの落下点 [x, 落ち始めy, 着地y]（コンビニの庇・自販機・街灯・階段口）
const DRIP_SPOTS = [
  [76, 89, 121], [97, 89, 123], [118, 89, 122], [143, 89, 124], [158, 89, 121], [181, 89, 123], [214, 89, 122], [231, 89, 121],
  [247, 86, 121], [271, 86, 122], [289, 29, 120], [52, 86, 122],
];

export class Weather {
  constructor(scene, seed = 1) {
    this.scene = scene;
    this.rng = mulberry32(seed);
    this.drops = [];
    this.splashes = [];
    this.impacts = [];
    this.drips = DRIP_SPOTS.map(([x, y0, gy]) => ({ x, y0, gy, timer: this.rng() * 2, y: -1, vy: 0, bead: 0 }));
    this.bolt = null;
    this.boltT = 99;
    this.nextBolt = 4 + this.rng() * 6;
    this.flash = 0;
  }

  matAt(x, y) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= W || y >= H) return null;
    const i = (y * W + x) * 4;
    return { h: this.scene.mat[i] / 255, type: this.scene.mat[i + 1] };
  }
  isGround(m) { return m && m.type >= T.WALK; }

  spawnDrop(p, anywhere) {
    const r = this.rng();
    let li = r < LAYERS[0].share ? 0 : r < LAYERS[0].share + LAYERS[1].share ? 1 : 2;
    const L = LAYERS[li];
    const len = L.len[0] + this.rng() * (L.len[1] - L.len[0]);
    const landY = L.land[0] + this.rng() * (L.land[1] - L.land[0]);
    const slope = p.wind * 0.42 + 0.06;
    const y = anywhere ? this.rng() * landY : -len - this.rng() * 40;
    // 着地点が画面内に収まるよう、傾きから逆算して出現 x を決める
    const x = this.rng() * (W + 40) - 20 - slope * (landY - y);
    this.drops.push({ x, y, li, len, landY, vy: L.vy * (0.9 + this.rng() * 0.2), slope });
  }

  addImpact(x, y, radius, strength) {
    if (y < SIM_Y0) return;
    this.impacts.push([x + 0.5, (y - SIM_Y0) * 2 + 1, radius, strength]);
  }

  // 水たまり上の点か？
  inPuddle(x, y, level) {
    const m = this.matAt(x, y);
    return this.isGround(m) && m.h < level;
  }

  splash(x, y, n, level, strength) {
    const puddle = this.inPuddle(x, y, level);
    if (puddle) this.addImpact(x | 0, y | 0, 1.2 + strength * 0.4, strength * 0.8);
    for (let k = 0; k < n; k++) {
      const dir = (this.rng() - 0.5) * 2;
      this.splashes.push({
        x, y: y - 1,
        vx: dir * (18 + this.rng() * 26),
        vy: -(puddle ? 40 : 28) - this.rng() * 40,
        life: 0.12 + this.rng() * 0.16,
        b: puddle ? 0.75 : 0.55,
      });
    }
  }

  strike() {
    // 稲光：上から下へのランダムウォーク + 枝分かれ1本
    const pts = [];
    let x = 70 + this.rng() * 200, y = -2;
    const segs = [];
    while (y < 34 + this.rng() * 24) {
      const nx = x + (this.rng() - 0.5) * 9, ny = y + 2 + this.rng() * 5;
      segs.push([x, y, nx, ny, 1]);
      if (!pts.branched && y > 12 && this.rng() < 0.18) {
        pts.branched = true;
        let bx = nx, by = ny;
        for (let k = 0; k < 5; k++) {
          const ax = bx + (this.rng() < 0.5 ? -1 : 1) * (2 + this.rng() * 5), ay = by + 2 + this.rng() * 4;
          segs.push([bx, by, ax, ay, 0.55]); bx = ax; by = ay;
        }
      }
      x = nx; y = ny;
    }
    this.bolt = segs;
    this.boltT = 0;
  }

  step(dt, p) {
    // ---- 雨粒 -------------------------------------------------------
    const target = Math.round(MAX_DROPS * p.intensity);
    const alive = [];
    for (const d of this.drops) {
      d.slope += ((p.wind * 0.42 + 0.06) - d.slope) * Math.min(1, dt * 2);
      d.y += d.vy * dt;
      d.x += d.vy * d.slope * dt;
      if (d.y >= d.landY) {
        const L = LAYERS[d.li];
        if (this.isGround(this.matAt(d.x, d.landY))) this.splash(d.x, d.landY, L.splash, p.level, L.impact);
        continue;
      }
      alive.push(d);
    }
    this.drops = alive.slice(0, target);
    const deficit = target - this.drops.length;
    const initial = alive.length === 0;
    for (let i = 0; i < (initial ? deficit : Math.min(deficit, 40)); i++) this.spawnDrop(p, initial);

    // 画面に描かない細かい雨も水面を叩く（波紋を豊かにする）
    const extra = p.intensity * 70 * dt;
    let budget = Math.floor(extra) + (this.rng() < extra % 1 ? 1 : 0);
    for (let tries = 0; budget > 0 && tries < 40; tries++) {
      const x = (this.rng() * W) | 0, y = SIM_Y0 + ((this.rng() * (H - SIM_Y0)) | 0);
      if (this.inPuddle(x, y, p.level)) { this.addImpact(x, y, 1.3, 0.5 + this.rng() * 0.6); budget--; }
    }

    // ---- 飛沫 -------------------------------------------------------
    for (const s of this.splashes) { s.vy += 420 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt; }
    this.splashes = this.splashes.filter((s) => s.life > 0);

    // ---- 軒先のしずく ------------------------------------------------
    for (const d of this.drips) {
      if (!p.drips || p.wet < 0.15) { d.y = -1; d.bead = 0; continue; }
      if (d.y < 0) {
        d.timer -= dt * (0.4 + p.intensity);
        d.bead = Math.max(0, 1 - d.timer / 1.2);
        if (d.timer <= 0) { d.y = d.y0 + 1; d.vy = 10; d.bead = 0; }
      } else {
        d.vy += 380 * dt; d.y += d.vy * dt;
        if (d.y >= d.gy) {
          this.splash(d.x, d.gy, 4, p.level, 2.2);
          d.y = -1; d.timer = 0.5 + this.rng() * 1.8;
        }
      }
    }

    // ---- 稲妻 -------------------------------------------------------
    if (p.lightning && p.intensity > 0.2) {
      this.nextBolt -= dt;
      if (this.nextBolt <= 0) { this.strike(); this.nextBolt = 7 + this.rng() * 12; }
    }
    this.boltT += dt;
    const t = this.boltT;
    // 2回光る閃光カーブ
    this.flash = t < 0.07 ? 1.0 : t < 0.13 ? 0.15 : t < 0.2 ? 0.75 : Math.max(0, 0.75 * Math.exp(-(t - 0.2) * 9));
  }

  // 波紋インパルスを1ステップ分取り出す（シェーダー上限 24）
  takeImpacts() { return this.impacts.splice(0, 24); }

  buildGeometry(p) {
    const lines = [], points = [];
    if (p.rain) {
      for (const d of this.drops) {
        const b = LAYERS[d.li].bright * (0.85 + 0.3 * ((d.x * 7.13) % 1));
        lines.push(d.x, d.y, b, 0, 0, d.x - d.slope * d.len, d.y - d.len, b * 0.35, 0, 0);
      }
      for (const s of this.splashes) points.push(s.x, s.y, 0, s.b * Math.min(1, s.life * 8), 0);
    }
    if (p.drips) {
      for (const d of this.drips) {
        if (d.y >= 0) { points.push(d.x, d.y, 0.9, 0, 0); points.push(d.x, d.y - 1, 0.5, 0, 0); }
        else if (d.bead > 0.3) points.push(d.x, d.y0 + 1, d.bead * 0.7, 0, 0);
      }
    }
    if (this.bolt && this.boltT < 0.24) {
      const a = this.boltT < 0.07 || (this.boltT > 0.13 && this.boltT < 0.2) ? 1 : 0.35;
      for (const [x0, y0, x1, y1, w] of this.bolt) lines.push(x0, y0, 0, 0, a * w, x1, y1, 0, 0, a * w);
    }
    return { lines: new Float32Array(lines), points: new Float32Array(points) };
  }
}
