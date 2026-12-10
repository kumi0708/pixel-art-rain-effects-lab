# Pixel Rainy Alley — Planar Puddle Reflections, HDR Bayer Warm Glow & Depth Rain (Godot 4 · WebGL2)

**Live Interactive Browser Playground:** https://dominonotesexpert.github.io/pixel-rainy-alley/

![Preview](preview.jpg)

A cozy `320×320` 16-bit rainy night Kyoto storefront & receding back-alley rendered with a single-pass GPU pixel shader that turns a dry matte cobblestone street into organic puddles, whole-pixel rippling lantern reflections, HDR-clamped warm lantern glow, lantern-lit rain streaks, arc-breaking elliptical puddle ripples, and deep-alley night mist.

## 16-Frame 6-Step Breakdown

![16-Frame Rainy Alley Breakdown](cheatsheet.gif)

## Live Browser Playground

Try it live at **https://dominonotesexpert.github.io/pixel-rainy-alley/** or open [`index.html`](index.html) locally in any desktop or mobile browser (zero dependencies, 60 FPS WebGL2):
- **Drag horizontally across the street** to wipe between the dry base alley and living rainy night
- **Toggle each of the 6 layers individually** (`Wet Puddles` / `Planar Reflections` / `HDR Warm Glow` / `Depth Rain & Lit Drops` / `Arc Ripples` / `Steam & Mist`) or click quick presets `0 → 6`
- Adjust rain cycle speed and copy the Godot 4 shader in 1 click

## How It Works (6 Pixel-Locked Layers)

1. **Wet Cobbles & Organic Puddles**: Darken wet stones with top-bevel sky sheen, add a soaked damp rim around stone-hugging organic puddle basins, and preserve dry framing props (potted fern, utility pole).
2. **Planar Rippled Reflections**: Flip the art vertically across the level stone curb (`0.52×` foreshortening) with whole-pixel horizontal line-scroll waves (steady near curb, `1px` mid, `2px` foreground) and distance mist attenuation down the receding side alley.
3. **HDR-Clamped Warm Lantern Glow**: Accumulate linear warm light from every lantern and shoji window, compress softly via `V = m / (1 + 0.68m)` to prevent white channel clipping where lanterns overlap, then quantize with `4×4` Bayer ordered dithering.
4. **2-Layer Depth Rain & Lit Drops**: Sparse slanted rain (`slope = -0.25` for exact seamless wrapping) in cool silver-blue that dynamically turns luminous honey-gold whenever drops slice through a lantern's halo.
5. **5-Stage Arc-Breaking Elliptical Ripples**: Perspective-flattened elliptical rings `(1,0) → (2,1) → (4,2) → (6,3) → (8,4)` that break into top/bottom arcs (`|dy| >= ry/2`) in their final two frames and automatically tint gold inside warm reflections or steel-blue in dark water.
6. **Ramen Steam & Deep-Alley Mist**: Gentle warm pixel steam wisps rising from the doorway plus drifting cool midnight atmospheric haze down the receding right alley.

## What's Inside

- `index.html` — Single-file offline WebGL2 interactive playground (GitHub Pages entry)
- `godot_project/` — Runnable Godot 4.3–4.7 project (`rainy_alley.gdshader`, `main.tscn`, `main.gd`, verified zero-error on Godot 4.7.2)
  - Keys `1–6`: toggle each layer · `W`: toggle wipe bar · `Space`: pause
- `cheatsheet.gif` — 16-frame living 6-panel tutorial cheat-sheet (`960×768`)

## License

MIT License.
