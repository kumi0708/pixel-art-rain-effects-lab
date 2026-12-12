// =====================================================================
//  shaders.js — WebGL2 (GLSL ES 3.00) シェーダー群
//  パイプライン:
//    [1] LIT     : G-Buffer + 点光源 → 照明済みシーン(HDR) と 放射照度E を MRT 出力
//    [2] RIPPLE  : 波動方程式で水面の高さ場をシミュレーション（ピンポン）
//    [3] RAIN    : CPU で動かした雨粒・飛沫・稲妻を 1px の線/点で描画
//    [4] COMPOSE : 水たまり反射・濡れ路面の光の筋・雨の照り返し・霧・
//                  ピクセルグロー・トーンマップ・Bayer量子化
//    [5] PRESENT : 320x180 を整数倍で画面へ（任意で CRT 風走査線）
// =====================================================================

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
const int W = 320;
const int H = 180;
const int BASE = 118;
const int ALLEY_FLOOR = 95;
const int SIM_Y0 = 92;       // 波紋シミュレーションが扱う地面の最上段
uniform float uEnc;          // float FBO が無い環境用の HDR エンコード係数

// シーン座標（左上原点・y下向き）でテクスチャを読む
vec4 F(sampler2D t, ivec2 sp) {
  sp = clamp(sp, ivec2(0), ivec2(W - 1, H - 1));
  return texelFetch(t, ivec2(sp.x, H - 1 - sp.y), 0);
}
ivec2 scenePx() { return ivec2(int(gl_FragCoord.x), H - 1 - int(gl_FragCoord.y)); }

// 4x4 Bayer 行列（順序付きディザ）
float bayer4(ivec2 p) {
  int i = (p.y & 3) * 4 + (p.x & 3);
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[i]) + 0.5) / 16.0;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x),
             mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += vnoise(p) * a; p = p * 2.03 + 7.1; a *= 0.5; }
  return s / 0.9375;
}
`;

export const VS_FULL = /* glsl */ `#version 300 es
// 画面全体を覆う1枚の三角形（頂点バッファ不要）
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const LIGHT_UNIFORMS = /* glsl */ `
const int MAX_LIGHTS = 24;
uniform vec4 uLightPos[MAX_LIGHTS];  // x, y, 地面基準ライン gy, 半径
uniform vec4 uLightCol[MAX_LIGHTS];  // rgb, 強さ
uniform int uLightGrp[MAX_LIGHTS];
uniform int uLightCount;
uniform float uFlick[32];            // 点滅グループごとの明るさ（CPUで毎フレーム計算）
`;

// ---------------------------------------------------------------------
// [1] LIT : 照明パス
// ---------------------------------------------------------------------
export const FS_LIT = COMMON + LIGHT_UNIFORMS + /* glsl */ `
uniform sampler2D uAlbedo, uEmis, uMat;
uniform vec3 uAmbient;
uniform float uWet;      // 0..1 路面の濡れ具合
uniform float uWipeX;    // この x より左は「乾いた夜」として描く
uniform float uFlash;    // 稲妻の閃光
uniform int uWetOn;
layout(location = 0) out vec4 oLit;
layout(location = 1) out vec4 oLight;

void main() {
  ivec2 sp = scenePx();
  vec3 alb = F(uAlbedo, sp).rgb;
  vec4 em  = F(uEmis, sp);
  vec4 m   = F(uMat, sp);
  float type = m.g;
  bool sky = type < 0.08;
  bool far = type > 0.1 && type < 0.2;
  bool ground = type > 0.7;
  bool roof = type > 0.44 && type < 0.5;
  bool dry = float(sp.x) < uWipeX || uWetOn == 0;
  float wet = dry ? 0.0 : uWet;

  // 濡れると素材は暗く・彩度が上がる（水膜で拡散反射が減るため）
  float darken = ground ? 0.48 : (roof ? 0.35 : 0.16);
  alb *= 1.0 - darken * wet;
  alb = mix(alb, alb * alb * 2.2, 0.25 * wet * (ground ? 1.0 : 0.4));

  vec2 P = vec2(sp) + 0.5;
  vec3 E = uAmbient * (ground ? 1.1 : 1.0) * (1.0 + uFlash * 3.5);
  vec3 spec = vec3(0.0);
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uLightCount) break;
    vec4 lp = uLightPos[i];
    vec4 lc = uLightCol[i];
    float f = uFlick[uLightGrp[i]];
    float d;
    if (ground) {
      // 地面：光源の真下（gy）を中心に横長の光だまり。高さ分の距離も足す
      float dyg = (P.y - lp.z) * 2.3;
      float hgt = (lp.z - lp.y) * 0.45;
      d = length(vec3(P.x - lp.x, dyg, hgt));
    } else {
      d = length(P - lp.xy);
    }
    float a = clamp(1.0 - d / lp.w, 0.0, 1.0);
    a *= a;
    vec3 L = lc.rgb * lc.a * f * a;
    E += L;
    spec += L * a * a;
  }
  vec3 lit = alb * E;
  // 濡れた面のスペキュラ（自販機・看板・路面がテカる）
  lit += spec * m.b * wet * 1.8;

  if (sky) lit = alb * (0.9 + uFlash * 2.2);
  else if (far) lit = alb * (0.75 + uFlash * 1.5) + alb * E * 0.25;

  int g = int(em.a * 255.0 + 0.5);
  if (g > 0) lit += em.rgb * uFlick[g] * 1.3;

  oLit = vec4(lit / uEnc, 1.0);
  oLight = vec4(E / uEnc, 1.0);
}`;

// ---------------------------------------------------------------------
// [2] RIPPLE : 2D 波動方程式（ピンポンバッファ）
//   縦方向を2倍解像度で持つことで、画面上では 2:1 に潰れた楕円波紋になる
// ---------------------------------------------------------------------
export const FS_RIPPLE = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uPrev;   // r = 現在の高さ, g = 1ステップ前の高さ
uniform vec4 uDrops[24];   // x, y(シミュ座標), 半径, 強さ
uniform int uDropCount;
uniform float uDamp;
uniform ivec2 uSize;
uniform sampler2D uMat;    // 水たまり判定用
uniform float uLevel;
out vec4 o;
float h(ivec2 p) { return texelFetch(uPrev, clamp(p, ivec2(0), uSize - 1), 0).r; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  // シミュ座標 → シーン座標。水たまりの外は高さ0に固定（＝縁で波が反射する固定端）
  int sy = 92 + p.y / 2;
  vec4 m = texelFetch(uMat, ivec2(p.x, 179 - sy), 0);
  if (!(m.g > 0.7 && m.r < uLevel)) { o = vec4(0.0); return; }
  vec2 c = texelFetch(uPrev, p, 0).rg;
  float n = (h(p + ivec2(-1, 0)) + h(p + ivec2(1, 0)) + h(p + ivec2(0, -1)) + h(p + ivec2(0, 1))) * 0.5 - c.g;
  n *= uDamp;
  for (int i = 0; i < 24; i++) {
    if (i >= uDropCount) break;
    float d = length(vec2(p) + 0.5 - uDrops[i].xy);
    if (d < uDrops[i].z) n += uDrops[i].w * (1.0 - d / uDrops[i].z);
  }
  o = vec4(clamp(n, -4.0, 4.0), c.r, 0.0, 1.0);
}`;

// ---------------------------------------------------------------------
// [3] RAIN : 雨粒(R)・飛沫(G)・稲妻(B) を加算描画
// ---------------------------------------------------------------------
export const VS_RAIN = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPos;   // シーン座標(px)
layout(location = 1) in vec3 aCol;
out vec3 vCol;
void main() {
  vCol = aCol;
  gl_PointSize = 1.0;
  gl_Position = vec4((aPos.x + 0.5) / 320.0 * 2.0 - 1.0, 1.0 - (aPos.y + 0.5) / 180.0 * 2.0, 0.0, 1.0);
}`;
export const FS_RAIN = /* glsl */ `#version 300 es
precision highp float;
in vec3 vCol;
out vec4 o;
void main() { o = vec4(vCol, 1.0); }`;

// ---------------------------------------------------------------------
// [4] COMPOSE : 合成パス
// ---------------------------------------------------------------------
export const FS_COMPOSE = COMMON + LIGHT_UNIFORMS + /* glsl */ `
uniform sampler2D uLit, uLight, uMat, uEmis, uAlbedo, uRipple, uRain;
uniform float uLevel;    // 水たまり水位（mat.R がこれ未満なら水面）
uniform float uWet;
uniform float uTime;
uniform float uWipeX;
uniform float uFore;     // 反射の遠近圧縮
uniform float uRippleK;  // 波紋の傾き → 屈折ずれ(px) の係数
uniform float uFlash;
uniform int uPuddleOn, uReflOn, uRippleOn, uRainOn, uFogOn, uGlowOn, uDitherOn;
uniform int uView;
out vec4 o;

vec3 LIT(ivec2 p) { return F(uLit, p).rgb * uEnc; }
float rip(int x, int ry) { return texelFetch(uRipple, ivec2(clamp(x, 0, W - 1), clamp(ry, 0, (H - SIM_Y0) * 2 - 1)), 0).r; }

void main() {
  ivec2 sp = scenePx();
  vec2 P = vec2(sp) + 0.5;
  vec4 m = F(uMat, sp);
  float type = m.g;
  bool sky = type < 0.08;
  bool ground = type > 0.7;
  bool dry = float(sp.x) < uWipeX;
  float b = bayer4(sp);

  vec3 col = LIT(sp);
  vec3 E = F(uLight, sp).rgb * uEnc;
  vec3 reflOnly = vec3(0.0);

  bool wetOK = ground && !dry && uPuddleOn == 1;
  bool puddle = wetOK && m.r < uLevel;
  bool rim = wetOK && !puddle && m.r < uLevel + 0.035;

  // --- 波紋：高さ場の勾配 → 整数ピクセルのずれ（ピクセルロック屈折） ---
  ivec2 off = ivec2(0);
  float crest = 0.0;
  if (puddle && uRippleOn == 1 && sp.y >= SIM_Y0) {
    int ry = (sp.y - SIM_Y0) * 2;
    float hc = rip(sp.x, ry);
    float hl = rip(sp.x - 1, ry), hr = rip(sp.x + 1, ry), hu = rip(sp.x, ry - 2), hd = rip(sp.x, ry + 2);
    vec2 g = vec2(hr - hl, hd - hu);
    off = ivec2(clamp(round(g * uRippleK), vec2(-2.0), vec2(2.0)));
    // 波頭の等高線（h = 0.18）を 1px の輪郭として抽出 → ドット絵的な楕円リング
    const float TH = 0.18;
    bool c = hc > TH;
    bool edge = c && (hl <= TH || hr <= TH || hu <= TH || hd <= TH);
    bool trough = hc < -TH && (hl >= -TH || hr >= -TH || hu >= -TH || hd >= -TH);
    crest = edge ? 1.0 : (trough ? -0.5 : 0.0);
  }

  float line = sp.y < BASE ? float(ALLEY_FLOOR) : float(BASE - 1);
  float dy = float(sp.y) - line;

  if (puddle) {
    // --- 平面鏡反射：建物の足元ラインを軸に上下反転して参照 ---
    int srcY = int(round(line - dy * uFore)) + off.y;
    int srcX = sp.x + off.x;
    vec3 refl = LIT(ivec2(srcX, srcY));
    // 反射元がさらに地面なら空の色で代替（鏡の外を参照しない）
    if (F(uMat, ivec2(srcX, srcY)).g > 0.7) refl = vec3(0.10, 0.12, 0.22);
    float fres = mix(0.95, 0.62, clamp(dy / 60.0, 0.0, 1.0)); // 遠い＝浅い角度ほど強く映る
    vec3 water = vec3(0.035, 0.05, 0.09) + E * 0.06;
    if (uReflOn == 1) {
      col = mix(water, refl * vec3(0.9, 0.95, 1.0), fres);
      reflOnly = refl;
    } else {
      col = mix(col * 0.55, water, 0.6);
    }
    col += crest > 0.0 ? (vec3(0.16, 0.2, 0.32) + E * 0.6) : vec3(0.0);
    if (crest < 0.0) col *= 0.7;
  } else if (rim) {
    col *= 0.78; // 水たまりの縁は濡れて一段暗い
  } else if (ground && !dry && uReflOn == 1 && uWet > 0.01) {
    // --- 濡れた路面の「縦に伸びる光の筋」：鏡像位置の周りを縦方向にジッターして平均 ---
    vec3 acc = vec3(0.0);
    for (int k = 0; k < 6; k++) {
      float jit = (hash12(vec2(float(sp.x) * 0.37 + float(sp.y) * 0.011, float(k) * 3.1)) - 0.5) * (6.0 + dy * 0.8);
      int sy = int(round(line - dy * uFore + jit));
      acc += max(LIT(ivec2(sp.x, sy)) - 0.6, 0.0);
    }
    acc /= 6.0;
    vec3 streak = acc * uWet * m.b * 0.55 * (1.0 - clamp(dy / 80.0, 0.0, 0.8));
    col += streak;
    reflOnly = streak;
  }

  // --- 雨粒・飛沫：周囲の光を拾って光る（照らされた雨） ---
  vec4 rn = F(uRain, sp);
  if (uRainOn == 1 && !dry) {
    vec3 rc = vec3(0.26, 0.32, 0.46) * (1.0 + uFlash * 4.0) + E * 1.15;
    col += rn.r * rc + rn.g * (rc * 1.3 + 0.05);
  }
  if (sky) col += rn.b * vec3(0.85, 0.9, 1.25) * 2.2;

  // --- 霧：奥行き(mat.A)と地表付近で濃く、光源の色を帯びる ---
  if (uFogOn == 1) {
    float n = fbm(vec2(P.x * 0.035 + uTime * 0.04, P.y * 0.09));
    float gm = exp(-pow((P.y - 114.0) / 14.0, 2.0)) * 0.32;
    float amt = clamp(m.a * 0.55 + gm, 0.0, 0.85) * (0.45 + 0.75 * n);
    if (sky) amt *= 0.35;
    if (dry) amt *= 0.5;
    amt = floor(amt * 6.0 + b) / 6.0 * 0.45;   // 段階化＋ディザ
    // 強い光源（店頭など）の近くで霧が白く飛ばないよう E をソフトに飽和させる
    vec3 fogC = vec3(0.10, 0.12, 0.22) + E / (1.0 + E) * 0.34;
    col = mix(col, fogC, amt);
  }

  // --- ピクセルグロー：ブラーではなく距離関数を量子化した光のにじみ ---
  if (uGlowOn == 1) {
    vec3 gs = vec3(0.0);
    for (int i = 0; i < MAX_LIGHTS; i++) {
      if (i >= uLightCount) break;
      vec4 lp = uLightPos[i];
      vec4 lc = uLightCol[i];
      float d = length(P - lp.xy);
      float r = lp.w * 0.24;
      gs += lc.rgb * lc.a * uFlick[uLightGrp[i]] * exp(-(d * d) / (r * r));
    }
    gs = floor(gs * 6.0 + b) / 6.0;
    col += gs * (dry ? 0.16 : 0.16 + uWet * 0.16);
  }

  // --- トーンマップ：0.75 以上だけをソフトに圧縮し、溢れた分は白へ逃がす ---
  float L = dot(col, vec3(0.299, 0.587, 0.114));
  if (L > 0.75) { float Lc = 0.75 + (L - 0.75) / (1.0 + (L - 0.75) * 1.3); col *= Lc / L; }
  float mx = max(col.r, max(col.g, col.b));
  if (mx > 1.0) col = mix(col / mx, vec3(1.0), clamp((mx - 1.0) * 0.22, 0.0, 0.5));

  // --- デバッグビュー（README の解説図にも使用） ---
  if (uView == 1) col = F(uAlbedo, sp).rgb;
  else if (uView == 2) { vec4 em = F(uEmis, sp); int g = int(em.a * 255.0 + 0.5); col = g > 0 ? em.rgb * uFlick[g] : vec3(0.0); }
  else if (uView == 3) {
    if (ground) {
      col = vec3(m.r * 0.8 + 0.1);
      if (m.r < uLevel) col = mix(vec3(0.1, 0.35, 0.9), vec3(0.5, 0.85, 1.0), m.r / max(uLevel, 0.01));
    } else col = vec3(type * 0.5, m.b * 0.5, m.a * 0.6) * 0.8;
  }
  else if (uView == 4) col = E * 0.55;
  else if (uView == 5) {
    float v = 0.0;
    if (ground && sp.y >= SIM_Y0) v = rip(sp.x, (sp.y - SIM_Y0) * 2);
    col = vec3(0.04, 0.05, 0.08) + vec3(max(v, 0.0) * 1.2, abs(v) * 0.5, max(-v, 0.0) * 1.4);
    if (ground && m.r < uLevel) col += vec3(0.03, 0.06, 0.12);
  }
  else if (uView == 6) col = rn.rgb;
  else if (uView == 7) col = reflOnly;
  else if (uView == 8) col = vec3(m.a);

  if (uDitherOn == 1) col = floor(col * 31.0 + b) / 31.0;   // 5bit/ch に Bayer 量子化
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

// ---------------------------------------------------------------------
// [5] PRESENT : 整数倍拡大 + CRT 風
// ---------------------------------------------------------------------
export const FS_PRESENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uFrame;
uniform float uScale;
uniform ivec2 uOut;
uniform int uCrt;
out vec4 o;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, float(uOut.y) - gl_FragCoord.y);
  ivec2 sp = ivec2(floor(fc / uScale));
  sp = clamp(sp, ivec2(0), ivec2(319, 179));
  vec3 c = texelFetch(uFrame, ivec2(sp.x, 179 - sp.y), 0).rgb;
  if (uCrt == 1) {
    float sub = fract(fc.y / uScale);
    c *= sub > 0.72 ? 0.72 : 1.0;                    // 走査線
    vec2 uv = fc / vec2(uOut) - 0.5;
    c *= 1.0 - dot(uv, uv) * 0.55;                    // ビネット
    c = pow(c, vec3(0.95));
  }
  o = vec4(c, 1.0);
}`;
