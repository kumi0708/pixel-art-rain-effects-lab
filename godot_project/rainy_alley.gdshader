shader_type canvas_item;

// Commercial-Grade 320x320 Single-Pass Rainy Night Warm-Lantern Alley Shader (Godot 4.3-4.7)
// MIT License — Pixel-locked planar reflections, HDR-clamped Bayer warm glow,
// 2-layer lantern-lit rain, @asynkimo arc-breaking elliptical ripples & alley mist.

uniform sampler2D dry_tex : filter_nearest, repeat_disable;
uniform sampler2D data_tex : filter_nearest, repeat_disable;   // R=puddle_depth, G=road/damp, B=bevel, A=alley_depth
uniform sampler2D light_tex : filter_nearest, repeat_disable;  // RGB=HDR light/2.5, A=emit_strength

uniform float speed : hint_range(0.0, 3.0) = 1.0;
uniform float wipe_x : hint_range(0.0, 1.0) = 0.0;
uniform bool show_wipe = false;

uniform bool enable_puddles = true;
uniform bool enable_reflections = true;
uniform bool enable_warm_glow = true;
uniform bool enable_rain = true;
uniform bool enable_ripples = true;
uniform bool enable_atmosphere = true;

const vec2 GRID = vec2(320.0, 320.0);
const float LOOP_SEC = 2.0;
const float TAU_F = 6.28318530718;

float bayer4(ivec2 p) {
	int idx = (p.y & 3) * 4 + (p.x & 3);
	const float M[16] = float[16](
		0.0, 8.0, 2.0, 10.0,
		12.0, 4.0, 14.0, 6.0,
		3.0, 11.0, 1.0, 9.0,
		15.0, 7.0, 13.0, 5.0
	);
	return M[idx] / 16.0;
}

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

float get_curb_y(float x) {
	if (x < 224.0) {
		return 256.0;
	}
	float t = (x - 224.0) / 95.0;
	return mix(199.0, 232.0, clamp(t, 0.0, 1.0));
}

void fragment() {
	ivec2 px = clamp(ivec2(floor(UV * GRID)), ivec2(0), ivec2(319));
	vec2 p = vec2(px);
	float t = mod(TIME * speed, LOOP_SEC);
	float ph1 = TAU_F * (t / LOOP_SEC);
	float ph2 = TAU_F * 2.0 * (t / LOOP_SEC);
	float b4 = bayer4(px);

	vec3 dry_col = texelFetch(dry_tex, px, 0).rgb;
	vec3 master_col = texelFetch(TEXTURE, px, 0).rgb;
	vec4 dat = texelFetch(data_tex, px, 0);
	vec4 lgt = texelFetch(light_tex, px, 0);

	float p_depth_px = dat.r * 12.0;
	bool in_puddle = dat.r > 0.04;
	bool in_road = dat.g > 0.25;
	bool in_damp = dat.g > 0.75;
	float bevel = dat.b;
	float alley_depth = dat.a;
	vec3 light_rgb = lgt.rgb * 2.5;
	float emit = lgt.a;
	float light_luma = dot(light_rgb, vec3(0.35, 0.45, 0.20));

	if (show_wipe && UV.x < wipe_x) {
		COLOR = vec4(dry_col, 1.0);
	} else {
		vec3 col = enable_warm_glow ? master_col : dry_col;
		float flicker = 1.0 + 0.055 * sin(ph1) + 0.025 * sin(ph2 + 1.3);
		float curb = get_curb_y(p.x);
		float refl_dy = max(1.0, p.y - curb);
		int src_y = clamp(int(round(curb - refl_dy / 0.52)), 0, 319);

		// STEP 1: Wet Cobblestones, Damp Rim & Organic Puddles
		if (enable_puddles) {
			if (in_road && !in_puddle) {
				col *= vec3(0.72, 0.77, 0.86);
				col += bevel * vec3(11.0, 19.0, 34.0) / 255.0;
				if (in_damp) {
					col *= vec3(0.78, 0.80, 0.85);
				}
			} else if (in_puddle) {
				float d_norm = clamp(p_depth_px / 7.5, 0.0, 1.0);
				vec3 stone_under = col * vec3(0.44, 0.50, 0.62);
				vec3 water_base = vec3(14.0, 25.0, 44.0) / 255.0;
				if (p_depth_px <= 2.3) {
					water_base = vec3(28.0, 45.0, 72.0) / 255.0;
				} else if (p_depth_px <= 5.5) {
					water_base = vec3(19.0, 33.0, 56.0) / 255.0;
				}
				col = mix(water_base, stone_under, 0.30 * (1.0 - d_norm));
			}
		}

		// STEP 2: Planar Upside-Down Puddle Reflections w/ Whole-Pixel Line Scroll
		if (enable_reflections && enable_puddles) {
			if (in_puddle) {
				float amp = (refl_dy < 5.0) ? 0.0 : ((p.x >= 232.0 || refl_dy < 28.0) ? 1.0 : 2.0);
				float w1 = sin(p.y * 0.56 - ph2);
				float w2 = sin(p.y * 1.12 + p.x * 0.11 + ph1);
				int dx = int(round(amp * (0.68 * w1 + 0.32 * w2)));
				int src_x = clamp(px.x + dx, 0, 319);

				vec3 r_rgb = texelFetch(TEXTURE, ivec2(src_x, src_y), 0).rgb;
				float r_emit = texelFetch(light_tex, ivec2(src_x, src_y), 0).a;

				int sy_u = clamp(src_y - 2, 0, 319);
				int sy_d = clamp(src_y + 2, 0, 319);
				float e_nb = max(texelFetch(light_tex, ivec2(src_x, sy_u), 0).a, texelFetch(light_tex, ivec2(src_x, sy_d), 0).a);
				if (r_emit < 0.25 && e_nb > 0.30 && sin(p.y * 0.85 - ph2 + p.x * 0.08) > 0.08) {
					r_rgb = max(texelFetch(TEXTURE, ivec2(src_x, sy_u), 0).rgb, texelFetch(TEXTURE, ivec2(src_x, sy_d), 0).rgb) * 0.90;
					r_emit = e_nb * 0.78;
				}

				float flk = enable_warm_glow ? flicker : 1.0;
				float non_e = 1.0 - clamp(r_emit * 1.4, 0.0, 1.0);
				r_rgb = mix(r_rgb, vec3(14.0, 26.0, 48.0) / 255.0, 0.34 * non_e);
				r_rgb += clamp(r_emit * 1.25, 0.0, 1.0) * flk * vec3(30.0, 16.0, 3.0) / 255.0;

				float far_fade = clamp((p.x - 224.0) / 85.0, 0.0, 1.0) * clamp((260.0 - p.y) / 50.0, 0.0, 1.0);
				r_rgb = mix(r_rgb, vec3(26.0, 44.0, 74.0) / 255.0, 0.24 * far_fade);

				float depth_w = clamp((p_depth_px - 0.5) / 3.5, 0.28, 1.0);
				float r_alpha = clamp((0.48 + 0.40 * clamp(r_emit * 1.5, 0.0, 1.0)) * depth_w, 0.0, 0.90);
				col = mix(col, r_rgb, r_alpha);
			} else if (in_road) {
				vec3 rw = texelFetch(light_tex, ivec2(px.x, src_y), 0).rgb * 2.5;
				vec3 rw_s = clamp(rw / (vec3(1.0) + 0.75 * rw), 0.0, 1.0);
				float flk = enable_warm_glow ? flicker : 1.0;
				col += rw_s * (0.30 + 0.70 * bevel) * (vec3(50.0, 31.0, 11.0) / 255.0) * flk;
			}
		}

		// STEP 3: Linear HDR Warm Lantern Glow -> V=m/(1+0.68m) + 4x4 Bayer Dither
		if (enable_warm_glow) {
			vec3 hdr = light_rgb * (1.28 * flicker);
			float m_val = max(hdr.r, max(hdr.g, hdr.b));
			float v_comp = m_val / (1.0 + 0.68 * m_val);
			float q_val = clamp(floor(v_comp * 8.0 + b4) / 8.0, 0.0, 1.0);
			vec3 norm_rgb = hdr / max(0.0001, m_val);
			float hw = in_puddle ? 0.58 : (in_road ? 0.52 : 0.94);
			hw *= 1.0 - 0.72 * clamp(emit * 1.5, 0.0, 1.0);
			col += norm_rgb * (q_val * hw) * (vec3(98.0, 60.0, 22.0) / 255.0);
			col += emit * (0.18 * flicker) * (vec3(115.0, 74.0, 22.0) / 255.0);
		}

		vec3 puddle_ref = col;

		// STEP 6A: Deep-Alley Atmospheric Rain Mist
		if (enable_atmosphere && alley_depth > 0.01) {
			float drift = 0.5 + 0.5 * sin(p.y * 0.08 + p.x * 0.035 - ph1);
			float mist_k = alley_depth * (0.34 + 0.16 * drift) * (1.0 - 0.85 * clamp(emit * 2.0, 0.0, 1.0));
			float mist_q = floor(mist_k * 8.0 + b4) / 8.0;
			col = mix(col, vec3(26.0, 44.0, 74.0) / 255.0, mist_q);
		}

		// STEP 5: @asynkimo 5-Stage Arc-Breaking Elliptical Puddle Ripples
		if (enable_ripples && in_puddle) {
			vec2 cell = floor(p / vec2(32.0, 18.0));
			for (int oy = -1; oy <= 1; oy++) {
				for (int ox = -1; ox <= 1; ox++) {
					vec2 cid = cell + vec2(float(ox), float(oy));
					float h1 = hash12(cid + vec2(11.3, 7.1));
					float h2 = hash12(cid + vec2(31.7, 19.4));
					float h3 = hash12(cid + vec2(53.1, 41.9));
					if (h1 > 0.62) {
						vec2 ctr = (cid + vec2(0.2 + 0.6 * h2, 0.25 + 0.5 * h3)) * vec2(32.0, 18.0);
						float age = fract(t / LOOP_SEC + h1 * 1.7);
						if (age < 0.52) {
							int st = min(4, int((age / 0.52) * 5.0));
							float rx = (st == 0) ? 1.0 : ((st == 1) ? 2.0 : ((st == 2) ? 4.0 : ((st == 3) ? 6.0 : 8.0)));
							float ry = (st == 0) ? 0.5 : ((st == 1) ? 1.0 : ((st == 2) ? 2.0 : ((st == 3) ? 3.0 : 4.0)));
							vec2 dp = p - floor(ctr);
							bool arc_ok = (st < 3) || (abs(dp.y) >= max(1.0, round(ry * 0.5)));
							if (arc_ok) {
								float e = length(vec2(dp.x / rx, dp.y / ry));
								bool hit = (st == 0) ? (abs(dp.x) <= 1.0 && abs(dp.y) < 0.6) : (abs(e - 1.0) <= 0.24);
								if (hit) {
									bool warm_r = (puddle_ref.r > 0.36) && (puddle_ref.r > puddle_ref.b + 0.05);
									vec3 rc = warm_r
										? ((st <= 2) ? vec3(1.0, 0.88, 0.60) : vec3(0.83, 0.57, 0.31))
										: ((st <= 2) ? vec3(0.53, 0.71, 0.85) : vec3(0.30, 0.45, 0.60));
									float ra = (st <= 1) ? 0.66 : ((st == 2) ? 0.55 : ((st == 3) ? 0.40 : 0.25));
									col = mix(col, rc, ra);
								}
							}
						}
					}
				}
			}
		}

		// STEP 6B: Curling Ramen Steam near Doorway
		if (enable_atmosphere && p.x >= 145.0 && p.x <= 182.0 && p.y >= 208.0 && p.y <= 242.0) {
			float rise = (240.0 - p.y) / 28.0;
			if (rise > 0.0 && rise < 1.0) {
				float sway1 = -2.2 * rise + 1.8 * sin(rise * TAU_F * 0.9 - ph1) * rise;
				float sway2 = -2.2 * rise + 1.8 * sin(rise * TAU_F * 0.9 - ph1 + 0.5) * rise;
				float d1 = abs(p.x - (156.0 + sway1));
				float d2 = abs(p.x - (170.0 + sway2));
				float dmin = min(d1, d2);
				float env = sin(rise * 3.14159265);
				if (dmin <= 1.2) {
					float sa = 0.22 * env * ((dmin < 0.6) ? 1.0 : 0.5);
					col = mix(col, vec3(245.0, 224.0, 188.0) / 255.0, sa);
				}
			}
		}

		// STEP 4: 2-Layer Slanted Depth Rain (slope=-0.25 exact wrap) + Warm-Lit Drops
		if (enable_rain) {
			float lit_k = enable_warm_glow ? clamp(light_luma * 2.0, 0.0, 1.0) : 0.0;
			vec3 cool_r = vec3(164.0, 208.0, 242.0) / 255.0;
			vec3 warm_r = vec3(255.0, 234.0, 158.0) / 255.0;
			vec3 rain_col = mix(cool_r, warm_r, lit_k);

			// Slanted coordinate along slope = -0.25 (exact periodic over 320px!)
			float sx_near = mod(p.x + p.y * 0.25, 320.0);
			float col_id = floor(sx_near / 5.0);
			float in_col = fract(sx_near / 5.0);
			if (in_col < 0.22) {
				float rh = hash12(vec2(col_id, 7.3));
				if (rh > 0.34) {
					float y_scroll = mod(p.y - (t / LOOP_SEC) * 4.0 * 320.0 + rh * 320.0, 160.0);
					float len_r = 9.0 + floor(hash12(vec2(col_id, 19.1)) * 6.0);
					if (y_scroll < len_r) {
						float fade = (1.0 - y_scroll / len_r) * 0.54 * (1.0 + 0.50 * lit_k);
						col = mix(col, rain_col, clamp(fade, 0.0, 0.85));
					}
				}
			}
			// Subtle far rain layer
			float sx_far = mod(p.x + p.y * 0.25 + 2.5, 160.0);
			float fcol = floor(sx_far / 6.0);
			if (fract(sx_far / 6.0) < 0.18) {
				float fh = hash12(vec2(fcol, 43.7));
				if (fh > 0.45) {
					float y_far = mod(p.y - (t / LOOP_SEC) * 2.0 * 320.0 + fh * 320.0, 160.0);
					if (y_far < 6.0) {
						float vis_w = (p.y < 130.0 || alley_depth > 0.08) ? 0.34 : 0.16;
						col = mix(col, rain_col, (1.0 - y_far / 6.0) * vis_w);
					}
				}
			}
		}

		// Optional crisp 1px wipe bar highlight
		if (show_wipe && abs(UV.x - wipe_x) < 0.0032) {
			col = vec3(0.97, 0.98, 1.0);
		}

		COLOR = vec4(clamp(col, 0.0, 1.0), 1.0);
	}
}
