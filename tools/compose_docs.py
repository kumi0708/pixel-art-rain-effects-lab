"""
tools/compose_docs.py — capture.mjs が撮ったフレームから README 用の画像/GIF を合成する。
すべて最近傍拡大（NEAREST）でピクセルを潰さない。
  python3 tools/compose_docs.py
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FR = ROOT / "docs" / "_frames"
OUT = ROOT / "docs" / "images"
OUT.mkdir(parents=True, exist_ok=True)

try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", 22, index=1)
    FONT_S = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", 16, index=0)
except OSError:
    FONT = ImageFont.load_default(22)
    FONT_S = ImageFont.load_default(16)

BG = (7, 10, 22)
WARM = (255, 180, 90)


def load(name):
    return Image.open(FR / f"{name}.png").convert("RGB")


def up(im, k):
    return im.resize((im.width * k, im.height * k), Image.NEAREST)


def label(im, text, sub=None):
    d = ImageDraw.Draw(im)
    w = d.textlength(text, font=FONT)
    if sub:
        w = max(w, d.textlength(sub, font=FONT_S))
    h = 34 if not sub else 56
    d.rounded_rectangle((10, 10, 10 + w + 20, 10 + h), 8, fill=(8, 12, 26))
    d.text((20, 14), text, font=FONT, fill=WARM)
    if sub:
        d.text((20, 40), sub, font=FONT_S, fill=(200, 208, 232))
    return im


def grid(ims, cols, gap=8):
    w, h = ims[0].size
    rows = (len(ims) + cols - 1) // cols
    g = Image.new("RGB", (cols * w + (cols + 1) * gap, rows * h + (rows + 1) * gap), BG)
    for i, im in enumerate(ims):
        g.paste(im, (gap + (i % cols) * (w + gap), gap + (i // cols) * (h + gap)))
    return g


def save_gif(frames, path, ms):
    # 全フレーム共通のパレットを作ってちらつきを抑える
    sheet = Image.new("RGB", (frames[0].width, frames[0].height * 4))
    for i, f in enumerate(frames[:: max(1, len(frames) // 4)][:4]):
        sheet.paste(f, (0, i * frames[0].height))
    pal = sheet.quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    q = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    q[0].save(path, save_all=True, append_images=q[1:], duration=ms, loop=0, optimize=True, disposal=1)


# 1) ヒーロー
up(load("hero"), 4).save(OUT / "hero.png")
anim = sorted(FR.glob("anim_*.png"))
save_gif([up(Image.open(p).convert("RGB"), 2) for p in anim], OUT / "hero.gif", 33)

# 2) バッファ一覧
names = [
    (0, "FINAL", "5-pass composite"),
    (1, "ALBEDO", "procedural pixel art (JS)"),
    (2, "EMISSION", "RGB colour + A flicker group"),
    (3, "PUDDLE HEIGHT", "mat.R < level -> water"),
    (4, "IRRADIANCE E", "ambient + 24 point lights"),
    (5, "RIPPLE SIM", "2D wave equation on GPU"),
    (6, "RAIN BUFFER", "R drops / G splash / B bolt"),
    (7, "REFLECTION", "planar mirror + wet streaks"),
    (8, "DEPTH", "mat.A -> fog density"),
]
grid([label(up(load(f"view_{v}"), 2), t, s) for v, t, s in names], 3).save(OUT / "buffers.png")

# 3) レイヤー積み上げ
stages = [
    ("s0_albedo", "0  ALBEDO", "the painted material colours"),
    ("s1_lit", "1  NIGHT LIGHTING", "ambient + point lights + emission"),
    ("s2_wet", "2  WET MATERIALS", "darken, saturate, specular sheen"),
    ("s3_puddle", "3  PUDDLE REFLECTIONS", "planar mirror + light streaks"),
    ("s4_ripple", "4  RIPPLE REFRACTION", "pixel-locked offsets from sim"),
    ("s5_rain", "5  LIT RAIN & SPLASHES", "3 depth layers, eave drips"),
    ("s6_full", "6  FOG, GLOW, DITHER", "final look"),
]
st = [label(up(load(n), 2), t, s) for n, t, s in stages]
grid(st, 2).save(OUT / "steps.png")
save_gif([up(load(n), 2) for n, _, _ in stages for _ in range(1)], OUT / "steps.gif", 1100)
for (n, t, s), im in zip(stages, st):
    im.save(OUT / f"step_{n.split('_')[0][1]}.png")

# 4) ワイプ比較
up(load("wipe"), 3).save(OUT / "wipe.png")

# 5) 水たまりの成長
lv = ["0.25", "0.45", "0.65"]
cells = [label(up(load(f"puddle_h_{l}"), 2), f"LEVEL {l}", "height field") for l in lv]
cells += [label(up(load(f"puddle_f_{l}"), 2), f"LEVEL {l}", "result") for l in lv]
grid(cells, 3).save(OUT / "puddles.png")

# 6) 波紋 GIF（コンビニ前の水たまりを 4 倍でクロップ、最終画｜高さ場）
box = (36, 126, 164, 180)
fr = []
for i in range(60):
    a = up(load(f"ripple_f_{i:03d}").crop(box), 4)
    b = up(load(f"ripple_h_{i:03d}").crop(box), 4)
    g = Image.new("RGB", (a.width * 2 + 24, a.height + 16), BG)
    g.paste(a, (8, 8)); g.paste(b, (a.width + 16, 8))
    fr.append(g)
save_gif(fr, OUT / "ripple.gif", 40)

# 7) 稲妻
up(load("lightning"), 3).save(OUT / "lightning.png")

# 8) ディザ比較（看板と店頭まわりを 6 倍）
box = (76, 72, 156, 122)
a = label(up(load("dither_off").crop(box), 6), "DITHER OFF")
b = label(up(load("dither_on").crop(box), 6), "5-BIT BAYER ON")
grid([a, b], 2).save(OUT / "dither.png")

# 9) UI
Image.open(FR / "ui.png").convert("RGB").save(OUT / "ui.png")

for p in sorted(OUT.iterdir()):
    print(f"{p.name:16s} {p.stat().st_size / 1024:8.0f} KB")
