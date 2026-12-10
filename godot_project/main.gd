extends Node2D

@onready var sprite: Sprite2D = $AlleySprite
var mat: ShaderMaterial

var s1_puddles := true
var s2_reflections := true
var s3_warm_glow := true
var s4_rain := true
var s5_ripples := true
var s6_atmosphere := true
var show_wipe := false
var wipe_pos := 0.42
var paused := false


func _load_png(res_path: String) -> ImageTexture:
	var abs_path := ProjectSettings.globalize_path(res_path)
	var img := Image.load_from_file(abs_path)
	if img == null or img.is_empty():
		push_error("Failed to load texture: " + abs_path)
		return null
	return ImageTexture.create_from_image(img)


func _ready() -> void:
	var master_tex := _load_png("res://alley_master_320.png")
	var dry_tex := _load_png("res://alley_dry_320.png")
	var data_tex := _load_png("res://alley_data_320.png")
	var light_tex := _load_png("res://alley_light_320.png")

	sprite.texture = master_tex
	sprite.texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	sprite.centered = false
	sprite.scale = Vector2(3.0, 3.0)

	mat = ShaderMaterial.new()
	mat.shader = load("res://rainy_alley.gdshader")
	mat.set_shader_parameter("dry_tex", dry_tex)
	mat.set_shader_parameter("data_tex", data_tex)
	mat.set_shader_parameter("light_tex", light_tex)
	sprite.material = mat
	_sync_params()
	print("RainyAlleyReady: 320x320 single-pass shader loaded cleanly.")


func _sync_params() -> void:
	if mat == null:
		return
	mat.set_shader_parameter("enable_puddles", s1_puddles)
	mat.set_shader_parameter("enable_reflections", s2_reflections)
	mat.set_shader_parameter("enable_warm_glow", s3_warm_glow)
	mat.set_shader_parameter("enable_rain", s4_rain)
	mat.set_shader_parameter("enable_ripples", s5_ripples)
	mat.set_shader_parameter("enable_atmosphere", s6_atmosphere)
	mat.set_shader_parameter("show_wipe", show_wipe)
	mat.set_shader_parameter("wipe_x", wipe_pos)
	mat.set_shader_parameter("speed", 0.0 if paused else 1.0)


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		match event.keycode:
			KEY_1:
				s1_puddles = not s1_puddles
			KEY_2:
				s2_reflections = not s2_reflections
			KEY_3:
				s3_warm_glow = not s3_warm_glow
			KEY_4:
				s4_rain = not s4_rain
			KEY_5:
				s5_ripples = not s5_ripples
			KEY_6:
				s6_atmosphere = not s6_atmosphere
			KEY_W:
				show_wipe = not show_wipe
			KEY_SPACE:
				paused = not paused
		_sync_params()
	elif event is InputEventMouseMotion and show_wipe and Input.is_mouse_button_pressed(MOUSE_BUTTON_LEFT):
		wipe_pos = clampf(event.position.x / 960.0, 0.0, 1.0)
		_sync_params()
