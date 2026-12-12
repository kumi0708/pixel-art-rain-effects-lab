<div align="center">

# 🏪 Rainy Night Konbini — Pixel Art Rain Effects Lab

**Zero image files. Every pixel is drawn by code, and the rainy night is rendered in real time with WebGL2.**

[**▶ Play in your browser (GitHub Pages)**](https://kumi0708.github.io/pixel-art-rain-effects-lab/?lang=en) ・ [日本語 README](README.md)

![Rainy Night Konbini](docs/images/hero.gif)

`320×180` ・ WebGL2 ・ no dependencies ・ no build step ・ ~1,800 lines of plain JavaScript / GLSL

</div>

---

## What is this?

A tech demo for rendering a rain-soaked night street corner — a brightly lit convenience store on the left, a lantern-and-neon back alley receding on the right — in real time **without breaking the pixel-art look**.

- 🎨 **All art is procedural** — the convenience store interior (fridges, shelves, magazine rack, register, clerk) and its sign, a one-point-perspective alley (izakaya, red lanterns, CAFE and BAR neon, snack bars, a back door), a vending machine, crosswalk, a person with an umbrella, a black cat, the utility pole and wires… every one of the 320×180 pixels is drawn by `src/scene.js`. Not a single PNG is loaded.
- 💡 **The night comes from shaders** — only the *daylight material colours* are painted. Darkness, the white light spilling from the store onto the sidewalk and the lantern/neon glow in the alley are all GPU lighting.
- 🌧️ **Water and rain physics** — puddles grow out of a road height field, ripples spread by solving the wave equation on the GPU, and raindrops glow with the light around them.
- 🔬 **Everything is inspectable** — switch between 9 intermediate buffers (G-Buffer, irradiance, ripple field, rain buffer…) with one click.

| Dry night ↔ rainy night (drag to compare) | Lightning |
|:---:|:---:|
| ![Wipe](docs/images/wipe.png) | ![Lightning](docs/images/lightning.png) |

## How to play

**▶ https://kumi0708.github.io/pixel-art-rain-effects-lab/?lang=en**

![UI](docs/images/ui.png)

| Input | Action |
|---|---|
| Click the canvas | Drop water there (ripples spread if it lands in a puddle) |
| `0`–`8` | Switch view (final / albedo / emission / puddle height / irradiance / ripple / rain / reflection / depth) |
| `L` | Lightning strike |
| `W` | Wipe comparison with the dry night (drag to move) |
| `Space` | Pause |
| Sliders | Rain amount, wind, puddle water level |
| Checkboxes | Toggle 10 effects individually |

State can also be set via URL, e.g. `?rain=1&wind=-0.6&puddle=0.7&view=5&lang=en`.

---

## Rendering pipeline

A frame is drawn in 5 passes. All heavy work happens at 320×180 and is upscaled by an integer factor at the very end.

```mermaid
flowchart LR
  subgraph CPU["CPU (JavaScript)"]
    S["scene.js<br/>procedural art<br/>3 G-Buffers + 24 lights"]
    WX["weather.js<br/>drops, splashes, drips, lightning<br/>impacts → ripple impulses"]
    FL["flicker groups<br/>fluorescent / neon / lantern / TV"]
  end
  subgraph GPU["GPU (WebGL2 / GLSL ES 3.00)"]
    L["① LIT<br/>lighting & wetness<br/>MRT: lit colour + irradiance E"]
    R["② RIPPLE<br/>wave equation<br/>ping-pong RGBA16F"]
    RN["③ RAIN<br/>additive 1px lines / points"]
    C["④ COMPOSE<br/>reflection, refraction, lit rain<br/>fog, glow, tone map, Bayer"]
    P["⑤ PRESENT<br/>integer upscale + CRT"]
  end
  S --> L
  FL --> L
  WX -- impulses --> R
  WX -- vertices --> RN
  L --> C
  R --> C
  RN --> C
  C --> P
```

### Intermediate buffers

Each of these can be shown live with the buttons under the canvas (or keys `0`–`8`).

![Buffers](docs/images/buffers.png)

### Stacking the layers one by one

![Steps](docs/images/steps.png)

---

## Technical notes

### 1. Procedural pixel art (`src/scene.js`)

The scene is painted pixel by pixel into 320×180 `Uint8ClampedArray`s using tiny primitives — rects, lines, ellipses, ordered dithering and fbm noise. No `Math.random()`: only **deterministic integer-hash noise**, so the picture is identical on every load (change it with `?seed=`).

Each draw call writes not just colour but **three G-Buffers** at once:

| Texture | R | G | B | A |
|---|---|---|---|---|
| `albedo` | colour R | colour G | colour B | – |
| `emis` | emissive R | emissive G | emissive B | **flicker group id** |
| `mat` | **puddle height** | material type (sky/far/wall/prop/roof/glass/sidewalk/road) | gloss | depth (fog) |

Some details:

- **The store interior is drawn as emission**: ceiling tubes, back fridges, shelf products and the magazine rack go into `emis`, while their albedo is scaled ×0.3 with low gloss — otherwise the storefront lights would hit the glass and wash the interior out to white
- The browsing customer and the clerk are **pixels with dimmed emission**, so they read as back-lit silhouettes against the bright store
- The window glass gets diagonal bands where emission is nudged toward white — **fake reflections**
- Below the facade windows: hash-length **rain-stain streaks**
- **The alley is a one-point-perspective box**: floor, left wall and right wall converge on the vanishing point (238, 90.4). For every pixel we compute the inverse distance `s = 1/d` to each plane and draw **the nearest one (largest s)**. From s we can recover alley coordinates `(u, v, d)`, so floor seams and the windows, noren and shoji drawn in that space get perspective for free. Seam width is set from "how many units one pixel covers" (d across the floor, d²/27.6 in depth) so lines stay exactly 1px even far away
- Signs and lanterns are **depth sprites**: rectangles in `(u, v, d)` projected to the screen and painted far-to-near, so they shrink and fog up (`mat.A` derived from d) with distance
- Crosswalk stripes get thinner and closer with distance, and their puddle height is raised by the paint thickness so **water pools less on the paint**
- Skyscrapers of random width/height mix gridded office windows with sparse homes, and the tower top has a blinking aviation light

### 2. Lighting pass (① LIT)

Albedo is multiplied by "night ambient + sum of point lights", then emission is added.

```
E   = ambient + Σ color_i · intensity_i · flicker_i · (1 − d/radius)²
lit = albedo · E  +  emission · flicker_group  +  specular · gloss · wet
```

- **Ground pixels measure distance differently**: the vertical distance from the light's ground line `gy` is stretched ×2.3 and the light's height is added, so light lands as a **wide pool in front of the store and under the street lamp** (see irradiance view `4`).
- Up to 24 lights are passed as uniform arrays; MRT (`drawBuffers`) writes the **lit colour** and the **irradiance E** in one go. E is reused later to tint rain and fog.
- With `EXT_color_buffer_float` everything stays HDR in `RGBA16F`; otherwise it falls back to `RGBA8` packed at 1/4 scale (`uEnc`).

**Flicker groups**: the emission alpha stores a group id; every frame the CPU computes a brightness per group and uploads `uFlick[32]`. Alley lanterns waver, neon occasionally *snaps* off, the store and street-lamp tubes stutter now and then, the TV steps through brightness levels and the aviation light blinks. The key point: **the glowing pixels and the walls/road they illuminate share the same value**, so they stay in sync.

### 3. Wet materials

While it rains, `wet` rises 0 → 1 (and slowly dries when it stops), which does three things:

1. **Darkens** — a water film reduces diffuse reflection: road up to 48%, roof 35%, walls 16%
2. **Saturates** — `mix(c, c²·2.2, 0.25·wet)` deepens colours
3. **Shines** — gloss `mat.B` × wet adds specular (vending machines, signs and road start to glint)

![Wet](docs/images/step_2.png)

### 4. Puddles that *grow* (height field × water level)

The road height is built as:

```
h = fbm(x·0.035, y·0.11)      ← compressed vertically for perspective
  + sin(π·fy)·0.10            ← road crown
  − gutter dip − two wheel ruts
```

and a pixel is water when `h < level`. Since `level = puddle slider × wet`, puddles **start in the lowest spots (gutter, ruts) and merge as the rain continues**. It's a single comparison in the shader, so puddle edges stay pixel-crisp. The ring of pixels just outside the water is darkened as a damp rim.

![Puddle growth](docs/images/puddles.png)

### 5. Planar reflections and vertical light streaks

**Puddles** sample the lit image mirrored about the facade base line (y=117; inside the alley, the far floor at y=95):

```
srcY  = line − (y − line) · fore + rippleOffset.y
color = mix(waterColor, reflection, fresnel)   // grazing (distant) angles reflect more
```

If the mirrored sample lands on ground again it's replaced by sky colour, so the mirror never shows what's outside it.

**Wet asphalt outside puddles** averages 6 mirror samples **jittered only vertically**, keeping only the bright part (> 0.6). That produces the classic rainy-night look of street lights stretching into long vertical streaks.

![Reflections](docs/images/step_3.png)

### 6. Ripples: solving the wave equation on the GPU (② RIPPLE)

The classic 2D water algorithm, ping-ponged between two `RGBA16F` textures:

```
h_next = (h_left + h_right + h_up + h_down) / 2 − h_prev
h_next *= 0.985   // damping
```

- Stored at **2× vertical resolution** (320×176) and mapped to every other screen row: circular waves in the sim become **2:1 perspective-flattened ellipses** on screen.
- **Height is pinned to 0 outside puddles** (fixed boundary): waves bounce off the puddle edge and never leak onto dry land.
- When a drop lands in a puddle the CPU emits an impulse (position, radius, strength); up to 24 per step are injected via uniforms. Invisible small drops also hit the water, so the surface is always alive.
- **Pixel-locked refraction**: the height gradient is `round()`ed to whole pixels (±2px) to offset the reflection lookup. No sub-pixel filtering, so the pixel art never smears while it wobbles.
- **Iso-line rings**: the `h = 0.18` contour is extracted as a 1px outline ("I'm above the threshold, one of my 4 neighbours isn't") and used as a highlight; troughs get a dark outline the same way — thin, pixel-art elliptical rings.

![Ripples](docs/images/ripple.gif)

*Left: final image (4× crop). Right: ripple height field (red = crest, blue = trough).*

### 7. Lit rain (③ RAIN + ④ COMPOSE)

Raindrops are a few hundred CPU particles in three depth layers:

| Layer | Share | Length | Speed | Brightness | Lands at y |
|---|---|---|---|---|---|
| Far | 45% | 3–4px | 150px/s | 0.16 | 96–128 (sidewalk) |
| Mid | 35% | 6–8px | 235px/s | 0.32 | 126–154 |
| Near | 20% | 10–15px | 340px/s | 0.55 | 150–184 |

- Wind changes the slant; spawn positions are back-solved from the slope so **every drop lands on screen**.
- Landing on ground spawns **splash particles** (with gravity); landing in a puddle emits a **ripple impulse**.
- The store canopy, the izakaya eave, the vending machine and the street lamp release **big drips** that slowly bead up, fall and splash hard.
- Everything is drawn with `gl.LINES` / `gl.POINTS` at 1px into a 320×180 buffer, additively (R = rain, G = splashes, B = bolt). During compositing it is **multiplied by the local irradiance E**, so rain in front of the store glows white, near the neon pink, and red by the lanterns.

![Rain](docs/images/step_5.png)

### 8. Lightning

The bolt is a top-down random walk (each segment has an 18% chance to spawn a single branch). The flash follows a **double-pulse curve** `1.0 → 0.15 → 0.75 → exponential decay` that drives ambient light, sky and rain brightness together, so the whole street flashes bluish-white for an instant.

### 9. Fog, pixel glow, tone mapping and dithering (second half of ④ COMPOSE)

- **Fog** density comes from `mat.A` (depth) plus a band near the ground, drifted with fbm noise. Its colour is `ambient + E·0.32`, so **fog near a light takes on its colour**. Density is quantized to 6 steps and bridged with Bayer dithering.
- **Pixel glow** uses no blur at all: the Gaussian falloff from each light is summed and **quantized to 6 steps** — stepped light rings instead of a soft smear, which keeps the pixel-art texture.
- **Tone mapping** leaves luminance below 0.75 untouched and softly compresses above it; channels still over 1 bleed only slightly toward white so neon and lanterns keep their hue.
- **5-bit Bayer quantization**: finally each channel is quantized to 32 levels with `floor(c·31 + bayer4)/31`, turning gradients into Bayer patterns for a retro feel.

![Dither](docs/images/dither.png)

### 10. Present (⑤ PRESENT)

The 320×180 frame is upscaled by an **integer factor** using `texelFetch`. The canvas backing size is `floor(display width × devicePixelRatio / 320)` × 320, so pixels stay uniform even on Retina displays. CRT mode adds scanlines and a vignette.

### 11. Fixed timestep & reproducibility

Simulation runs on a fixed 60Hz step and the rain RNG is seeded (mulberry32). `lab.step(n)` always yields the same picture — every image in this README is generated by script.

---

## Files

```
index.html            UI (Japanese / English) & GitHub Pages entry
src/
  scene.js            procedural art → 3 G-Buffers + lights + flicker groups
  shaders.js          GLSL for the 5 passes (LIT / RIPPLE / RAIN / COMPOSE / PRESENT)
  renderer.js         WebGL2 textures, FBOs, MRT and draw order
  weather.js          3-layer rain, splashes, drips, lightning, ripple impulses
  main.js             fixed timestep, flicker, UI, capture API (window.lab)
tools/
  capture.mjs         auto-captures README frames with Playwright + Chrome
  compose_docs.py     composes PNG / GIF with Pillow
docs/images/          README images
```

## Run locally

It uses ES Modules, so open it through an HTTP server rather than `file://`:

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765/.

To regenerate the README images (requires Google Chrome):

```bash
npm i -D playwright-core
```

```bash
node tools/capture.mjs && python3 tools/compose_docs.py
```

## Requirements

Any WebGL2 browser (Chrome / Edge / Firefox / Safari 15+), desktop or mobile. On GPUs without `EXT_color_buffer_float`, only the ripple simulation is disabled automatically.

## License

MIT License.
The theme of rainy pixel-art rendering was inspired by [dominonotesexpert/pixel-rainy-alley](https://github.com/dominonotesexpert/pixel-rainy-alley); all art, code and the pipeline here were rebuilt from scratch.
