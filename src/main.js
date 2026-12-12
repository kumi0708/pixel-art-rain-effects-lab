// =====================================================================
//  main.js — 状態管理・固定タイムステップのループ・UI
// =====================================================================
import { buildScene, MODE, W, H } from './scene.js';
import { Weather, SIM_Y0 } from './weather.js';
import { Renderer } from './renderer.js';

const qs = new URLSearchParams(location.search);
const num = (k, d) => (qs.has(k) ? parseFloat(qs.get(k)) : d);

const scene = buildScene(num('seed', 7));
const canvas = document.getElementById('stage');
let renderer;
try {
  renderer = new Renderer(canvas, scene);
} catch (e) {
  document.getElementById('error').textContent = e.message;
  throw e;
}
const weather = new Weather(scene, num('rseed', 3));

// ---- アプリ状態 -------------------------------------------------------
const state = {
  time: 0,
  intensity: num('rain', 0.7),
  wind: num('wind', 0.25),
  puddle: num('puddle', 0.6),   // 水たまりの最大水位
  wet: num('wet', 1),           // 現在の濡れ具合（雨が続くと 1 へ）
  autoWet: !qs.has('wet'),
  lightning: qs.get('lightning') !== '0',
  view: num('view', 0) | 0,
  wipeOn: qs.has('wipe'),
  wipeX: num('wipe', 0.5),
  paused: qs.get('pause') === '1',
  fore: 1.0,
  rippleK: 2.4,
  ambient: [0.30, 0.34, 0.52],
  flash: 0,
  flick: new Float32Array(32),
  layers: { wet: true, puddle: true, reflect: true, ripple: true, rain: true, drips: true, fog: true, glow: true, dither: true, crt: false },
};
for (const k of Object.keys(state.layers)) if (qs.has(k)) state.layers[k] = qs.get(k) !== '0';
state.level = state.puddle * state.wet;

// ---- 点滅（フリッカー）: グループごとに CPU で計算 ----------------------
function h1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
function updateFlicker(t) {
  scene.groups.forEach((g, i) => {
    const ph = g.phase * 100;
    let v = 1;
    switch (g.mode) {
      case MODE.LANTERN: v = 0.9 + 0.06 * Math.sin(t * 6.1 + ph) + 0.05 * h1(Math.floor(t * 9 + ph)); break;
      case MODE.NEON: {
        const b = h1(Math.floor(t * 11 + ph));
        v = (b < 0.035 ? 0.12 : b < 0.06 ? 0.55 : 1) * (0.97 + 0.03 * Math.sin(t * 90));
        break;
      }
      case MODE.FLUOR: v = h1(Math.floor(t * 18 + ph)) < 0.012 ? 0.35 : 1; break;
      case MODE.TV: v = 0.5 + 0.5 * h1(Math.floor(t * 5 + ph)); break;
      case MODE.BLINK: v = ((t + ph) % 1.6) < 0.35 ? 1 : 0.05; break;
      case MODE.CANDLE: v = 0.93 + 0.05 * Math.sin(t * 2.3 + ph) + 0.03 * h1(Math.floor(t * 4 + ph)); break;
      default: v = 1;
    }
    state.flick[i] = v;
  });
}

// ---- 1 シミュレーションステップ（60Hz 固定） ----------------------------
const DT = 1 / 60;
function simStep() {
  state.time += DT;
  if (state.autoWet) {
    // 雨が強いほど早く濡れ、止むとゆっくり乾く
    const target = state.intensity > 0.02 ? 1 : 0;
    const rate = target ? 0.08 + state.intensity * 0.25 : 0.04;
    state.wet += Math.sign(target - state.wet) * Math.min(Math.abs(target - state.wet), rate * DT);
  }
  state.level = state.puddle * state.wet;
  weather.step(DT, {
    intensity: state.intensity, wind: state.wind, level: state.level,
    lightning: state.lightning, drips: state.layers.drips, wet: state.wet,
  });
  state.flash = state.lightning || weather.boltT < 1 ? weather.flash : 0;
  renderer.stepRipple(weather.takeImpacts(), 0.985, state.layers.puddle ? state.level : -1);
}
function draw() {
  updateFlicker(state.time);
  const geo = weather.buildGeometry({ rain: state.layers.rain, drips: state.layers.drips });
  renderer.render(state, geo);
}

// ---- メインループ ---------------------------------------------------
let last = performance.now(), acc = 0, fpsT = 0, fpsN = 0;
const fpsEl = document.getElementById('fps');
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!state.paused && !window.__manual) {
    acc += dt;
    let n = 0;
    while (acc >= DT && n < 4) { simStep(); acc -= DT; n++; }
    if (n === 4) acc = 0;
  }
  draw();
  fpsN++; fpsT += dt;
  if (fpsT > 0.5) { fpsEl.textContent = `${Math.round(fpsN / fpsT)} fps`; fpsN = 0; fpsT = 0; }
  requestAnimationFrame(frame);
}

// ---- キャンバスの整数倍スケーリング ----------------------------------
function resize() {
  const wrap = canvas.closest('.stage-box');
  const dpr = window.devicePixelRatio || 1;
  const cssW = wrap.clientWidth - 2;
  // 整数倍だと余白が大きすぎる場合は、内部は整数倍・表示は横幅いっぱい（pixelated）
  const s = Math.max(1, Math.floor((cssW * dpr) / W));
  canvas.width = W * s;
  canvas.height = H * s;
  // CSS 上も整数倍ちょうどにして、ピクセルの大きさを揃える
  const fill = (W * s) / (cssW * dpr);
  canvas.style.width = fill < 0.85 ? `${cssW}px` : `${(W * s) / dpr}px`;
}
window.addEventListener('resize', resize);
resize();

// 事前に数秒ぶん回して、雨と波紋が満ちた状態から始める
const warm = num('warm', 2.5);
for (let i = 0; i < warm * 60; i++) simStep();

// ---- UI --------------------------------------------------------------
const $ = (id) => document.getElementById(id);
function bindRange(id, key, fmt = (v) => v.toFixed(2)) {
  const el = $(id), out = $(id + 'Val');
  el.value = state[key];
  const upd = () => { state[key] = parseFloat(el.value); if (out) out.textContent = fmt(state[key]); };
  el.addEventListener('input', upd);
  upd();
}
bindRange('rain', 'intensity');
bindRange('wind', 'wind');
bindRange('puddle', 'puddle');

document.querySelectorAll('[data-layer]').forEach((el) => {
  const k = el.dataset.layer;
  el.checked = state.layers[k];
  el.addEventListener('change', () => { state.layers[k] = el.checked; if (k === 'ripple' && !el.checked) renderer.clearRipple(); });
});
$('lightning').checked = state.lightning;
$('lightning').addEventListener('change', (e) => { state.lightning = e.target.checked; });
$('strike').addEventListener('click', () => weather.strike());
$('dry').addEventListener('click', () => { state.wet = 0; });
$('wipeOn').checked = state.wipeOn;
$('wipeOn').addEventListener('change', (e) => { state.wipeOn = e.target.checked; updateWipeBar(); });
$('pause').addEventListener('click', () => { state.paused = !state.paused; $('pause').classList.toggle('on', state.paused); });
$('shot').addEventListener('click', () => {
  const a = document.createElement('a');
  a.download = `rain-konbini-${Date.now()}.png`;
  a.href = snapshot(4);
  a.click();
});

const viewBtns = document.querySelectorAll('[data-view]');
function setView(v) {
  state.view = v;
  viewBtns.forEach((b) => b.classList.toggle('on', +b.dataset.view === v));
  document.querySelectorAll('[data-viewdesc]').forEach((d) => { d.hidden = +d.dataset.viewdesc !== v; });
}
viewBtns.forEach((b) => b.addEventListener('click', () => setView(+b.dataset.view)));
setView(state.view);

// キャンバス操作：比較モード中はドラッグでワイプ、それ以外はクリックで水滴を落とす
const bar = $('wipeBar');
function updateWipeBar() {
  bar.hidden = !state.wipeOn;
  bar.style.left = `${state.wipeX * 100}%`;
  $('labelDry').hidden = $('labelWet').hidden = !state.wipeOn;
}
updateWipeBar();
function toScene(e) {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H, (e.clientX - r.left) / r.width];
}
let dragging = false;
canvas.addEventListener('pointerdown', (e) => {
  const [x, y, u] = toScene(e);
  if (state.wipeOn) { dragging = true; state.wipeX = u; updateWipeBar(); canvas.setPointerCapture(e.pointerId); }
  else {
    weather.addImpact(x | 0, y | 0, 2.5, 3.0);
    weather.splash(x, y, 5, state.level, 0);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  state.wipeX = Math.max(0, Math.min(1, toScene(e)[2]));
  updateWipeBar();
});
canvas.addEventListener('pointerup', () => { dragging = false; });

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'range') return;
  if (e.key === ' ') { e.preventDefault(); $('pause').click(); }
  else if (e.key >= '0' && e.key <= '8') setView(+e.key);
  else if (e.key === 'l') weather.strike();
  else if (e.key === 'w') { $('wipeOn').click(); }
});

// ---- スクリーンショット & 自動撮影用 API --------------------------------
function snapshot(scale = 1) {
  draw();
  const px = renderer.readFrame();
  const c = document.createElement('canvas');
  c.width = W * scale; c.height = H * scale;
  const g = c.getContext('2d');
  const tmp = document.createElement('canvas');
  tmp.width = W; tmp.height = H;
  tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), W, H), 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(tmp, 0, 0, W * scale, H * scale);
  return c.toDataURL('image/png');
}
window.lab = {
  state, weather, renderer,
  step(n = 1) { for (let i = 0; i < n; i++) simStep(); draw(); },
  set(obj) { const layers = { ...state.layers, ...(obj.layers || {}) }; Object.assign(state, obj); state.layers = layers; state.level = state.puddle * state.wet; draw(); },
  setView, snapshot, strike: () => weather.strike(),
  manual(on = true) { window.__manual = on; },
  drop(x, y, r = 2.5, s = 3) { weather.addImpact(x, y, r, s); },
};

if (!renderer.rippleOK) $('error').textContent = 'このGPUでは float FBO が使えないため、波紋シミュレーションを無効化しています。';
requestAnimationFrame(frame);
