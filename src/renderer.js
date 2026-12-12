// =====================================================================
//  renderer.js — WebGL2 のリソース管理と5パスの描画
// =====================================================================
import { VS_FULL, FS_LIT, FS_RIPPLE, VS_RAIN, FS_RAIN, FS_COMPOSE, FS_PRESENT } from './shaders.js';
import { W, H } from './scene.js';
import { SIM_H } from './weather.js';

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    console.error(src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
    throw new Error('Shader compile error: ' + log);
  }
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link error: ' + gl.getProgramInfoLog(p));
  // uniform ロケーションを名前でキャッシュ
  const loc = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    loc[name] = gl.getUniformLocation(p, info.name);
  }
  return { p, loc };
}

// 行を上下反転（シーンは上原点、GL テクスチャは下原点）
function flipRows(src, w, h) {
  const out = new Uint8Array(src.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) out.set(src.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return out;
}

export class Renderer {
  constructor(canvas, scene) {
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, alpha: false });
    if (!gl) throw new Error('WebGL2 が使えないブラウザです / WebGL2 is not supported');
    this.gl = gl;
    this.canvas = canvas;
    this.scene = scene;
    this.hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    this.enc = this.hasFloat ? 1 : 4;

    this.progLit = program(gl, VS_FULL, FS_LIT);
    this.progRipple = program(gl, VS_FULL, FS_RIPPLE);
    this.progRain = program(gl, VS_RAIN, FS_RAIN);
    this.progCompose = program(gl, VS_FULL, FS_COMPOSE);
    this.progPresent = program(gl, VS_FULL, FS_PRESENT);

    this.texAlbedo = this.makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(scene.albedo, W, H));
    this.texEmis = this.makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(scene.emis, W, H));
    this.texMat = this.makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(scene.mat, W, H));

    const hdr = this.hasFloat ? [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT] : [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];
    this.texLit = this.makeTex(W, H, ...hdr, null);
    this.texLight = this.makeTex(W, H, ...hdr, null);
    this.fboLit = this.makeFbo([this.texLit, this.texLight]);

    // 波紋シミュレーション（float 必須。無ければ無効化）
    this.rippleOK = this.hasFloat;
    if (this.rippleOK) {
      this.texRip = [0, 1].map(() => this.makeTex(W, SIM_H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null));
      this.fboRip = this.texRip.map((t) => this.makeFbo([t]));
      this.ripIdx = 0;
      this.clearRipple();
    } else {
      this.texRip = [this.makeTex(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))];
      this.ripIdx = 0;
    }

    this.texRain = this.makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.fboRain = this.makeFbo([this.texRain]);
    this.texFrame = this.makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.fboFrame = this.makeFbo([this.texFrame]);

    this.vao = gl.createVertexArray();
    this.rainVao = gl.createVertexArray();
    this.rainBuf = gl.createBuffer();
    gl.bindVertexArray(this.rainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rainBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 20, 8);
    gl.bindVertexArray(null);

    // 点光源 uniform 配列を事前に詰める
    const L = scene.lights.slice(0, 24);
    this.lightCount = L.length;
    this.lightPos = new Float32Array(24 * 4);
    this.lightCol = new Float32Array(24 * 4);
    this.lightGrp = new Int32Array(24);
    L.forEach((l, i) => {
      this.lightPos.set([l.x + 0.5, l.y + 0.5, l.gy, l.radius], i * 4);
      this.lightCol.set([...l.col, l.intensity], i * 4);
      this.lightGrp[i] = l.group;
    });
  }

  makeTex(w, h, ifmt, fmt, type, data) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  makeFbo(texs) {
    const gl = this.gl;
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO incomplete: ' + st);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return f;
  }
  bindTex(prog, name, tex, unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (prog.loc[name]) gl.uniform1i(prog.loc[name], unit);
  }
  setLights(prog, flick) {
    const gl = this.gl, l = prog.loc;
    gl.uniform4fv(l.uLightPos, this.lightPos);
    gl.uniform4fv(l.uLightCol, this.lightCol);
    gl.uniform1iv(l.uLightGrp, this.lightGrp);
    gl.uniform1i(l.uLightCount, this.lightCount);
    gl.uniform1fv(l.uFlick, flick);
  }

  clearRipple() {
    if (!this.rippleOK) return;
    const gl = this.gl;
    for (const f of this.fboRip) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // [2] 波紋 1 ステップ
  stepRipple(drops, damp, level) {
    if (!this.rippleOK) return;
    const gl = this.gl, pr = this.progRipple;
    const src = this.ripIdx, dst = 1 - src;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboRip[dst]);
    gl.viewport(0, 0, W, SIM_H);
    gl.useProgram(pr.p);
    gl.bindVertexArray(this.vao);
    this.bindTex(pr, 'uPrev', this.texRip[src], 0);
    const arr = new Float32Array(24 * 4);
    drops.forEach((d, i) => arr.set(d, i * 4));
    gl.uniform4fv(pr.loc.uDrops, arr);
    gl.uniform1i(pr.loc.uDropCount, drops.length);
    gl.uniform1f(pr.loc.uDamp, damp);
    gl.uniform2i(pr.loc.uSize, W, SIM_H);
    this.bindTex(pr, 'uMat', this.texMat, 1);
    gl.uniform1f(pr.loc.uLevel, level);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.ripIdx = dst;
  }

  render(s, geo) {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    // [1] LIT
    const pl = this.progLit;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboLit);
    gl.viewport(0, 0, W, H);
    gl.useProgram(pl.p);
    this.bindTex(pl, 'uAlbedo', this.texAlbedo, 0);
    this.bindTex(pl, 'uEmis', this.texEmis, 1);
    this.bindTex(pl, 'uMat', this.texMat, 2);
    this.setLights(pl, s.flick);
    gl.uniform1f(pl.loc.uEnc, this.enc);
    gl.uniform3fv(pl.loc.uAmbient, s.ambient);
    gl.uniform1f(pl.loc.uWet, s.layers.wet ? s.wet : 0);
    gl.uniform1i(pl.loc.uWetOn, s.layers.wet ? 1 : 0);
    gl.uniform1f(pl.loc.uWipeX, s.wipeOn ? s.wipeX * W : -1);
    gl.uniform1f(pl.loc.uFlash, s.flash);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // [3] RAIN（加算合成）
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboRain);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.progRain.p);
    gl.bindVertexArray(this.rainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rainBuf);
    const nl = geo.lines.length / 5, np = geo.points.length / 5;
    const all = new Float32Array(geo.lines.length + geo.points.length);
    all.set(geo.lines, 0);
    all.set(geo.points, geo.lines.length);
    gl.bufferData(gl.ARRAY_BUFFER, all, gl.DYNAMIC_DRAW);
    if (nl) gl.drawArrays(gl.LINES, 0, nl);
    if (np) gl.drawArrays(gl.POINTS, nl, np);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);

    // [4] COMPOSE
    const pc = this.progCompose;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboFrame);
    gl.viewport(0, 0, W, H);
    gl.useProgram(pc.p);
    this.bindTex(pc, 'uLit', this.texLit, 0);
    this.bindTex(pc, 'uLight', this.texLight, 1);
    this.bindTex(pc, 'uMat', this.texMat, 2);
    this.bindTex(pc, 'uEmis', this.texEmis, 3);
    this.bindTex(pc, 'uAlbedo', this.texAlbedo, 4);
    this.bindTex(pc, 'uRipple', this.texRip[this.ripIdx], 5);
    this.bindTex(pc, 'uRain', this.texRain, 6);
    this.setLights(pc, s.flick);
    const u = pc.loc, Ly = s.layers;
    gl.uniform1f(u.uEnc, this.enc);
    gl.uniform1f(u.uLevel, Ly.puddle ? s.level : -1);
    gl.uniform1f(u.uWet, Ly.wet ? s.wet : 0);
    gl.uniform1f(u.uTime, s.time);
    gl.uniform1f(u.uWipeX, s.wipeOn ? s.wipeX * W : -1);
    gl.uniform1f(u.uFore, s.fore);
    gl.uniform1f(u.uRippleK, s.rippleK);
    gl.uniform1f(u.uFlash, s.flash);
    gl.uniform1i(u.uPuddleOn, Ly.puddle ? 1 : 0);
    gl.uniform1i(u.uReflOn, Ly.reflect ? 1 : 0);
    gl.uniform1i(u.uRippleOn, Ly.ripple && this.rippleOK ? 1 : 0);
    gl.uniform1i(u.uRainOn, Ly.rain ? 1 : 0);
    gl.uniform1i(u.uFogOn, Ly.fog ? 1 : 0);
    gl.uniform1i(u.uGlowOn, Ly.glow ? 1 : 0);
    gl.uniform1i(u.uDitherOn, Ly.dither ? 1 : 0);
    gl.uniform1i(u.uView, s.view);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // [5] PRESENT
    const pp = this.progPresent;
    const cw = this.canvas.width, ch = this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(pp.p);
    this.bindTex(pp, 'uFrame', this.texFrame, 0);
    gl.uniform1f(pp.loc.uScale, cw / W);
    gl.uniform2i(pp.loc.uOut, cw, ch);
    gl.uniform1i(pp.loc.uCrt, Ly.crt ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // 320x180 の最終フレームをそのまま読み出す（スクリーンショット用）
  readFrame() {
    const gl = this.gl;
    const buf = new Uint8Array(W * H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboFrame);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return flipRows(buf, W, H);
  }
}
