// =====================================================================
//  tools/capture.mjs — README 用の画像・GIF フレームを自動撮影
//  使い方:
//    python3 -m http.server 8765 &
//    npm i -D playwright-core && node tools/capture.mjs   （要 Google Chrome）
//    python3 tools/compose_docs.py                         （Pillow で合成）
// =====================================================================
import { chromium } from 'playwright-core';
import fs from 'fs';
import path from 'path';

const BASE = process.env.LAB_URL || 'http://localhost:8765/';
const OUT = path.resolve('docs/_frames');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));

async function open(query = '') {
  await page.goto(`${BASE}?lightning=0&warm=4&${query}`);
  await page.waitForFunction(() => window.lab);
  await page.evaluate(() => window.lab.manual(true));
}
async function shot(name, scale = 1) {
  const data = await page.evaluate((s) => window.lab.snapshot(s), scale);
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data.split(',')[1], 'base64'));
}
const ev = (fn, arg) => page.evaluate(fn, arg);

// 1) ヒーロー静止画 & アニメーション（2ステップ毎 = 30fps 相当）
await open();
await shot('hero');
for (let i = 0; i < 90; i++) { await ev(() => window.lab.step(2)); await shot(`anim_${String(i).padStart(3, '0')}`); }

// 2) G-Buffer / 中間バッファ
await open();
for (const v of [0, 1, 2, 3, 4, 5, 6, 7, 8]) { await ev((v) => window.lab.setView(v), v); await shot(`view_${v}`); }
await ev(() => window.lab.setView(0));

// 3) レイヤーを1枚ずつ積み上げる
const OFF = { wet: false, puddle: false, reflect: false, ripple: false, rain: false, drips: false, fog: false, glow: false, dither: false };
const stages = [
  ['s0_albedo', null],
  ['s1_lit', {}],
  ['s2_wet', { wet: true }],
  ['s3_puddle', { wet: true, puddle: true, reflect: true }],
  ['s4_ripple', { wet: true, puddle: true, reflect: true, ripple: true }],
  ['s5_rain', { wet: true, puddle: true, reflect: true, ripple: true, rain: true, drips: true }],
  ['s6_full', { wet: true, puddle: true, reflect: true, ripple: true, rain: true, drips: true, fog: true, glow: true, dither: true }],
];
await open();
for (const [name, on] of stages) {
  if (on === null) { await ev(() => window.lab.setView(1)); await shot(name); await ev(() => window.lab.setView(0)); continue; }
  await ev((l) => window.lab.set({ layers: l }), { ...OFF, ...on });
  await shot(name);
}

// 4) 乾いた夜 ↔ 雨の夜 ワイプ
await open('wipe=0.5');
await shot('wipe');

// 5) 水たまりが育つ（水位 0.2 → 0.65）
await open();
for (const lv of [0.25, 0.45, 0.65]) {
  await ev((lv) => window.lab.set({ puddle: lv, autoWet: false, wet: 1 }), lv);
  await ev(() => window.lab.step(1));
  await ev(() => window.lab.setView(3)); await shot(`puddle_h_${lv}`);
  await ev(() => window.lab.setView(0)); await shot(`puddle_f_${lv}`);
}

// 6) 波紋：雨を止めて手動で水滴を落とし、高さ場と最終画を並べて撮る
await open('rain=0.4');
// 雨の線は消して（雨粒の着水は続く）、波紋だけを見やすくする
await ev(() => window.lab.set({ intensity: 0.4, puddle: 0.62, autoWet: false, wet: 1, layers: { rain: false, fog: false } }));
await ev(() => window.lab.step(60));
const drops = [[70, 150], [104, 166], [128, 143], [86, 138], [116, 174]];
for (let i = 0; i < 60; i++) {
  if (i % 8 === 0) await ev(([x, y]) => window.lab.drop(x, y, 2.5, 3), drops[(i / 8) % drops.length]);
  await ev(() => window.lab.step(2));
  await ev(() => window.lab.setView(0)); await shot(`ripple_f_${String(i).padStart(3, '0')}`);
  await ev(() => window.lab.setView(5)); await shot(`ripple_h_${String(i).padStart(3, '0')}`);
}

// 7) 稲妻
await open();
await ev(() => { window.lab.strike(); window.lab.step(2); });
await shot('lightning');

// 8) Bayer 量子化 on/off
await open('pause=1');
await ev(() => window.lab.set({ layers: { dither: false } })); await shot('dither_off');
await ev(() => window.lab.set({ layers: { dither: true } })); await shot('dither_on');

// 9) UI 全体
await page.goto(`${BASE}?lightning=0&warm=4`);
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(OUT, 'ui.png') });

await browser.close();
console.log('frames ->', OUT);
