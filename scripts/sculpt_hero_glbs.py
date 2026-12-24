"""
Blender 4.0 Headless SubD Hero Model Sculptor for Neon Triangle (霓虹三角).
Generates genuine smooth-shaded, Subdivision-Surface sculpted 1:1 scale .glb models:
  - public/models/nightwolf_r34.glb  (~10k tris, widebody R34 GT-R, quad crimson taillights, intercooler, interior cabin, 5-spoke alloys)
  - public/models/red_crown_taxi.glb (~9k tris, HK Red Crown Taxi, curved roof, glowing TAXI lantern, chrome bumpers, fender mirrors)
  - public/models/police_cruiser.glb (~9k tris, HK Police Cruiser, LED roof lightbar, battenburg stripe, pushbar)
  - public/models/protagonist_kit.glb / protagonist_fai.glb / protagonist_wentao.glb (1.80m SubD humanoids)
And writes public/models/manifest.json automatically.
"""
import os
import json
import math
import bpy
import bmesh
from mathutils import Vector

OUT_DIR = "/home/antigravity/neon-triangle/public/models"
os.makedirs(OUT_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.4, clearcoat=0.0, emission=None, emission_strength=0.0, alpha=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = 0.06
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    return mat


def set_smooth(obj):
    if obj.type != "MESH":
        return
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_subsurf(obj, levels=2):
    mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    set_smooth(obj)


def loft_car_shell(name, sections, mat, subsurf_levels=2):
    """
    Lofts a closed 3D car body shell along the length axis (+Y forward in Blender -> +Z forward in glTF!).
    Wait: Blender glTF exporter maps Blender +Y -> glTF -Z and Blender -Y -> glTF +Z.
    So we build car nose pointing along -Y (which exports cleanly to Three.js +Z forward!).
    Each section: (y_blender, [(x_half, z_height), ...]) from bottom-center -> outer side -> top-center.
    We mirror left/right symmetrically for crisp automotive surface flow!
    """
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()

    rings = []
    for y_pos, half_profile in sections:
        ring_verts = []
        # Right side (bottom -> top)
        for xh, zh in half_profile:
            ring_verts.append(bm.verts.new((xh, y_pos, zh)))
        # Left side mirrored (top -> bottom, skipping duplicate center points if x==0)
        for xh, zh in reversed(half_profile):
            if abs(xh) < 1e-4:
                continue
            ring_verts.append(bm.verts.new((-xh, y_pos, zh)))
        rings.append(ring_verts)

    n_per_ring = len(rings[0])
    for r_idx in range(len(rings) - 1):
        r0 = rings[r_idx]
        r1 = rings[r_idx + 1]
        for i in range(n_per_ring):
            j = (i + 1) % n_per_ring
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))

    # Cap front & rear cleanly
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.data.materials.append(mat)
    add_subsurf(obj, levels=subsurf_levels)
    return obj


def add_box(name, loc, scale, mat, bevel=0.0, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_cylinder(name, loc, radius, depth, mat, rot=(0, 0, 0), segs=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=segs, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_detailed_wheel(prefix, x, y, z, radius, width, tire_mat, alloy_mat, rotor_mat, caliper_mat):
    # Rounded tire torus-like profile (SubD beveled cylinder)
    tire = add_cylinder(f"{prefix}_tire", (x, y, z), radius, width, tire_mat, rot=(0, math.pi / 2, 0), segs=24)
    mod = tire.modifiers.new("Bevel", "BEVEL")
    mod.width = 0.055
    mod.segments = 3
    bpy.context.view_layer.objects.active = tire
    bpy.ops.object.modifier_apply(modifier=mod.name)
    set_smooth(tire)

    # Outer alloy lip & concave hub
    add_cylinder(f"{prefix}_rim", (x, y, z), radius * 0.72, width * 0.96, alloy_mat, rot=(0, math.pi / 2, 0), segs=20)
    # 5 sculpted spokes
    out_x = x + (width * 0.44 if x > 0 else -width * 0.44)
    for k in range(5):
        ang = (k / 5.0) * math.pi * 2.0
        sy = y + math.cos(ang) * radius * 0.34
        sz = z + math.sin(ang) * radius * 0.34
        add_box(f"{prefix}_sp_{k}", (out_x, sy, sz), (0.04, radius * 0.62, 0.06), alloy_mat, bevel=0.008, rot=(ang, 0, 0))
    # Brake rotor & crimson caliper
    add_cylinder(f"{prefix}_rotor", (x, y, z), radius * 0.56, width * 0.55, rotor_mat, rot=(0, math.pi / 2, 0), segs=18)
    cal_x = x + (width * 0.28 if x > 0 else -width * 0.28)
    add_box(f"{prefix}_caliper", (cal_x, y + radius * 0.32, z + 0.04), (0.09, 0.14, 0.16), caliper_mat, bevel=0.015)


def merge_by_material():
    by_mat = {}
    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or not obj.data.materials:
            continue
        m_name = obj.data.materials[0].name
        by_mat.setdefault(m_name, []).append(obj)
    for m_name, objs in by_mat.items():
        if len(objs) <= 1:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        set_smooth(objs[0])


def export_glb(filename):
    merge_by_material()
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_materials="EXPORT",
        export_normals=True,
        export_apply=True,
    )
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    tri_count = sum(len(o.data.polygons) for o in meshes)
    print(f"Exported {filename} ({len(meshes)} draw batches, {tri_count} faces, {os.path.getsize(path)//1024} KB)")


def build_nightwolf_r34():
    reset_scene()
    paint = make_mat("R34_MidnightBlue", (0.04, 0.11, 0.28), metallic=0.88, roughness=0.14, clearcoat=1.0)
    carbon = make_mat("Carbon", (0.04, 0.045, 0.055), metallic=0.35, roughness=0.32, clearcoat=0.6)
    glass = make_mat("SmokedGlass", (0.03, 0.06, 0.10), metallic=0.2, roughness=0.05, clearcoat=1.0, alpha=0.82)
    chrome = make_mat("Chrome", (0.85, 0.88, 0.92), metallic=0.98, roughness=0.1)
    alloy = make_mat("BronzeAlloy", (0.68, 0.58, 0.42), metallic=0.92, roughness=0.18)
    tire = make_mat("Tire", (0.04, 0.045, 0.05), metallic=0.05, roughness=0.82)
    rotor = make_mat("Rotor", (0.55, 0.57, 0.6), metallic=0.9, roughness=0.3)
    caliper = make_mat("Caliper", (0.85, 0.08, 0.12), metallic=0.5, roughness=0.25, clearcoat=0.8)
    headlight = make_mat("Headlight", (1.0, 0.98, 0.92), roughness=0.08, emission=(0.88, 0.96, 1.0), emission_strength=4.5)
    taillight = make_mat("R34Taillight", (0.95, 0.04, 0.08), roughness=0.1, emission=(1.0, 0.06, 0.10), emission_strength=5.2)
    interior = make_mat("Interior", (0.06, 0.065, 0.08), roughness=0.75)

    # Note: -Y is forward (Three.js +Z), +Y is rear (Three.js -Z), +Z is UP (Three.js +Y)
    # 4.46m long, 1.98m wide widebody GT coupe
    sections = [
        # Front splitter nose (-2.23)
        (-2.23, [(0.0, 0.20), (0.78, 0.22), (0.86, 0.42), (0.76, 0.62), (0.0, 0.66)]),
        # Front fenders & hood (-1.65)
        (-1.65, [(0.0, 0.21), (0.94, 0.24), (1.02, 0.52), (0.94, 0.82), (0.0, 0.86)]),
        # Hood cowl / A-pillar base (-0.90)
        (-0.90, [(0.0, 0.21), (0.96, 0.24), (0.98, 0.58), (0.90, 0.90), (0.0, 0.94)]),
        # Cabin windshield peak (-0.15)
        (-0.15, [(0.0, 0.21), (0.95, 0.24), (0.97, 0.60), (0.84, 0.94), (0.68, 1.32), (0.0, 1.36)]),
        # Cabin roof mid (+0.55)
        (0.55, [(0.0, 0.21), (0.95, 0.24), (0.99, 0.62), (0.86, 0.96), (0.68, 1.31), (0.0, 1.35)]),
        # Fastback C-pillar / wide rear haunches (+1.45)
        (1.45, [(0.0, 0.23), (0.98, 0.26), (1.03, 0.64), (0.94, 0.96), (0.76, 0.98), (0.0, 0.99)]),
        # Rear deck & bumper (+2.20)
        (2.20, [(0.0, 0.28), (0.88, 0.30), (0.92, 0.64), (0.84, 0.90), (0.0, 0.92)]),
    ]
    # Normalize every section to 5 points so loft connects cleanly
    norm_sections = []
    for y, pts in sections:
        if len(pts) == 5:
            pts = [pts[0], pts[1], pts[2], pts[3], (pts[3][0] * 0.72, pts[3][1] + 0.03), pts[4]]
        norm_sections.append((y, pts))

    loft_car_shell("R34_Body", norm_sections, paint, subsurf_levels=2)

    # Smoked glass greenhouse + visible racing interior cabin (seats & dashboard)
    add_box("R34_Windshield", (0, -0.56, 1.13), (1.42, 0.85, 0.05), glass, bevel=0.015, rot=(0.48, 0, 0))
    add_box("R34_RearGlass", (0, 0.98, 1.12), (1.38, 0.78, 0.05), glass, bevel=0.015, rot=(-0.44, 0, 0))
    add_box("R34_SideGlassL", (-0.82, 0.22, 1.11), (0.04, 1.48, 0.34), glass, bevel=0.01, rot=(0, -0.22, 0))
    add_box("R34_SideGlassR", (0.82, 0.22, 1.11), (0.04, 1.48, 0.34), glass, bevel=0.01, rot=(0, 0.22, 0))
    for sx in (-0.36, 0.36):
        add_box(f"R34_Seat_{sx}", (sx, 0.28, 0.85), (0.44, 0.42, 0.62), interior, bevel=0.06)
    add_box("R34_Dash", (0, -0.45, 0.88), (1.35, 0.38, 0.26), interior, bevel=0.04)

    # Front carbon splitter, recessed intercooler & side skirts
    add_box("R34_Splitter", (0, -2.20, 0.21), (1.92, 0.44, 0.06), carbon, bevel=0.015)
    add_box("R34_Intercooler", (0, -2.21, 0.37), (0.98, 0.14, 0.22), chrome, bevel=0.01)
    add_box("R34_Diffuser", (0, 2.18, 0.27), (1.68, 0.28, 0.18), carbon, bevel=0.02)

    # Sculpted twin projector headlights
    for sx in (-0.64, 0.64):
        add_box(f"R34_HL_{sx}", (sx, -2.14, 0.64), (0.44, 0.18, 0.14), headlight, bevel=0.03)

    # Iconic R34 Quad Circular Glowing Crimson Taillights!
    add_box("R34_RearFascia", (0, 2.21, 0.72), (1.72, 0.08, 0.26), carbon, bevel=0.02)
    for tx, rad in [(-0.66, 0.088), (-0.42, 0.072), (0.42, 0.072), (0.66, 0.088)]:
        add_cylinder(f"R34_TL_{tx}", (tx, 2.24, 0.72), rad, 0.06, taillight, rot=(math.pi / 2, 0, 0), segs=20)

    # Carbon GT Rear Wing + Wing Mirrors + Twin Titanium Exhausts
    add_box("R34_WingBlade", (0, 2.02, 1.24), (1.94, 0.34, 0.05), carbon, bevel=0.015)
    for sx in (-0.97, 0.97):
        add_box(f"R34_WingEnd_{sx}", (sx, 2.02, 1.24), (0.04, 0.40, 0.22), carbon, bevel=0.01)
    for sx in (-0.56, 0.56):
        add_box(f"R34_WingStrut_{sx}", (sx, 1.98, 1.07), (0.05, 0.22, 0.34), carbon, bevel=0.01)
    for sx in (-1.02, 1.02):
        add_box(f"R34_Mirror_{sx}", (sx, -0.58, 0.94), (0.20, 0.13, 0.10), paint, bevel=0.03)
    for ex in (-0.52, -0.34):
        add_cylinder(f"R34_Exhaust_{ex}", (ex, 2.26, 0.28), 0.058, 0.24, chrome, rot=(math.pi / 2, 0, 0), segs=16)

    # 4 detailed wheels (X=+-0.92, Y=-1.36/+1.36, Z=0.35)
    for wx, wy, tag in [(-0.90, -1.36, "FL"), (0.90, -1.36, "FR"), (-0.90, 1.36, "RL"), (0.90, 1.36, "RR")]:
        add_detailed_wheel(tag, wx, wy, 0.35, 0.35, 0.28, tire, alloy, rotor, caliper)

    export_glb("nightwolf_r34.glb")


def build_sedan_variant(filename, primary_rgb, roof_rgb, is_police=False):
    reset_scene()
    paint = make_mat("BodyPaint", primary_rgb, metallic=0.65, roughness=0.18, clearcoat=0.95)
    roof_mat = make_mat("RoofPaint", roof_rgb, metallic=0.72, roughness=0.20, clearcoat=0.9)
    chrome = make_mat("Chrome", (0.86, 0.90, 0.94), metallic=0.96, roughness=0.12)
    carbon = make_mat("DarkTrim", (0.08, 0.09, 0.11), metallic=0.25, roughness=0.55)
    glass = make_mat("Glass", (0.04, 0.08, 0.12), metallic=0.2, roughness=0.05, clearcoat=1.0, alpha=0.84)
    tire = make_mat("Tire", (0.04, 0.045, 0.05), roughness=0.84)
    alloy = make_mat("Alloy", (0.76, 0.79, 0.84), metallic=0.9, roughness=0.2)
    rotor = make_mat("Rotor", (0.55, 0.57, 0.6), metallic=0.88, roughness=0.3)
    caliper = make_mat("Caliper", (0.28, 0.3, 0.35), metallic=0.6, roughness=0.35)
    headlight = make_mat("HL", (1.0, 0.97, 0.88), emission=(1.0, 0.95, 0.85), emission_strength=3.8)
    taillight = make_mat("TL", (0.9, 0.08, 0.1), emission=(1.0, 0.1, 0.12), emission_strength=3.6)

    # Classic Hong Kong Toyota-Comfort / Patrol Cruiser 3-box sculpted sedan (4.42m x 1.88m x 1.44m)
    sections = [
        (-2.21, [(0.0, 0.24), (0.82, 0.26), (0.86, 0.56), (0.80, 0.78), (0.58, 0.80), (0.0, 0.82)]),
        (-1.45, [(0.0, 0.24), (0.90, 0.26), (0.94, 0.62), (0.88, 0.86), (0.64, 0.88), (0.0, 0.90)]),
        (-0.78, [(0.0, 0.24), (0.90, 0.26), (0.94, 0.64), (0.86, 0.92), (0.66, 0.94), (0.0, 0.95)]),
        (-0.22, [(0.0, 0.24), (0.90, 0.26), (0.93, 0.64), (0.84, 0.94), (0.68, 1.40), (0.0, 1.44)]),
        (0.76, [(0.0, 0.24), (0.90, 0.26), (0.93, 0.64), (0.84, 0.94), (0.68, 1.40), (0.0, 1.43)]),
        (1.38, [(0.0, 0.25), (0.90, 0.27), (0.93, 0.64), (0.86, 0.92), (0.68, 0.93), (0.0, 0.94)]),
        (2.18, [(0.0, 0.27), (0.84, 0.29), (0.88, 0.60), (0.82, 0.86), (0.60, 0.87), (0.0, 0.88)]),
    ]
    loft_car_shell("Sedan_Body", sections, paint, subsurf_levels=2)

    # Distinct roof cap (silver for HK Red Crown Taxi)
    add_box("RoofCap", (0, 0.26, 1.41), (1.36, 1.15, 0.08), roof_mat, bevel=0.03)
    add_box("Windshield", (0, -0.52, 1.17), (1.40, 0.72, 0.05), glass, bevel=0.015, rot=(0.56, 0, 0))
    add_box("RearWindow", (0, 1.06, 1.16), (1.38, 0.68, 0.05), glass, bevel=0.015, rot=(-0.54, 0, 0))
    add_box("SideGlassL", (-0.82, 0.26, 1.16), (0.04, 1.42, 0.38), glass, bevel=0.01)
    add_box("SideGlassR", (0.82, 0.26, 1.16), (0.04, 1.42, 0.38), glass, bevel=0.01)

    # Chrome bumpers & horizontal grille
    add_box("FrontBumper", (0, -2.22, 0.40), (1.82, 0.18, 0.22), chrome if not is_police else carbon, bevel=0.04)
    add_box("RearBumper", (0, 2.20, 0.42), (1.82, 0.18, 0.22), chrome if not is_police else carbon, bevel=0.04)
    add_box("Grille", (0, -2.20, 0.66), (0.98, 0.08, 0.20), chrome, bevel=0.02)

    for sx in (-0.64, 0.64):
        add_box(f"HL_{sx}", (sx, -2.18, 0.66), (0.34, 0.12, 0.18), headlight, bevel=0.025)
        add_box(f"TL_{sx}", (sx, 2.18, 0.68), (0.38, 0.12, 0.18), taillight, bevel=0.025)
        # Iconic HK Taxi fender mirrors!
        mirror_y = -1.45 if not is_police else -0.62
        add_box(f"Mirror_{sx}", (sx * 1.42, mirror_y, 0.94), (0.14, 0.12, 0.09), chrome if not is_police else carbon, bevel=0.02)

    if is_police:
        blue_stripe = make_mat("PoliceBlue", (0.08, 0.24, 0.62), metallic=0.5, roughness=0.25)
        red_led = make_mat("SirenRed", (1.0, 0.08, 0.12), emission=(1.0, 0.08, 0.12), emission_strength=6.0)
        blue_led = make_mat("SirenBlue", (0.1, 0.45, 1.0), emission=(0.1, 0.48, 1.0), emission_strength=6.0)
        for sx in (-0.93, 0.93):
            add_box(f"SideStripe_{sx}", (sx, 0.0, 0.64), (0.04, 3.6, 0.16), blue_stripe, bevel=0.01)
        add_box("LightbarBase", (0, 0.15, 1.49), (1.24, 0.26, 0.08), carbon, bevel=0.02)
        add_box("LedL", (-0.34, 0.15, 1.54), (0.48, 0.22, 0.12), red_led, bevel=0.03)
        add_box("LedR", (0.34, 0.15, 1.54), (0.48, 0.22, 0.12), blue_led, bevel=0.03)
        add_box("Pushbar", (0, -2.32, 0.56), (1.10, 0.14, 0.42), carbon, bevel=0.02)
    else:
        # Iconic glowing HK TAXI roof lantern
        lantern = make_mat("TaxiSign", (1.0, 0.94, 0.72), emission=(1.0, 0.88, 0.45), emission_strength=3.6)
        add_box("TaxiLantern", (0, 0.08, 1.54), (0.64, 0.22, 0.18), lantern, bevel=0.04)

    for wx, wy, tag in [(-0.86, -1.34, "FL"), (0.86, -1.34, "FR"), (-0.86, 1.34, "RL"), (0.86, 1.34, "RR")]:
        add_detailed_wheel(tag, wx, wy, 0.34, 0.34, 0.24, tire, alloy, rotor, caliper)

    export_glb(filename)


def loft_ellipse_limb(name, rings, mat, segs=18, subsurf=1):
    """Lofts a smooth organic anatomical mesh from [(cx, cy, cz, rx, ry), ...] rings."""
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    ring_verts = []
    for cx, cy, cz, rx, ry in rings:
        verts = []
        for i in range(segs):
            a = (i / segs) * math.pi * 2.0
            verts.append(bm.verts.new((cx + math.cos(a) * rx, cy + math.sin(a) * ry, cz)))
        ring_verts.append(verts)
    for r in range(len(ring_verts) - 1):
        r0, r1 = ring_verts[r], ring_verts[r + 1]
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
    # Cap ends
    bm.faces.new(list(reversed(ring_verts[0])))
    bm.faces.new(ring_verts[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj.data.materials.append(mat)
    set_smooth(obj)
    if subsurf > 0:
        add_subsurf(obj, levels=subsurf)
    return obj


def build_protagonist_glb(filename, jacket_rgb, shirt_rgb, pants_rgb):
    reset_scene()
    skin = make_mat("Skin", (0.76, 0.55, 0.40), roughness=0.50)
    jacket = make_mat("Jacket", jacket_rgb, metallic=0.14, roughness=0.44, clearcoat=0.15)
    shirt = make_mat("Shirt", shirt_rgb, roughness=0.68)
    pants = make_mat("Pants", pants_rgb, roughness=0.65)
    belt_mat = make_mat("Belt", (0.06, 0.06, 0.07), metallic=0.3, roughness=0.4)
    shoe = make_mat("Shoe", (0.08, 0.09, 0.11), roughness=0.42, clearcoat=0.35)
    hair = make_mat("Hair", (0.04, 0.04, 0.05), roughness=0.62)

    # 1. Athletic tapered human torso + fitted streetwear/tactical jacket (pelvis -> waist -> chest -> sloped shoulders)
    torso_rings = [
        (0.0, 0.0, 0.77, 0.168, 0.118),   # Lower jacket hem overlapping pelvis cleanly
        (0.0, 0.0, 0.85, 0.165, 0.115),   # Hips / hem
        (0.0, 0.0, 0.96, 0.155, 0.108),   # Tapered waist
        (0.0, -0.005, 1.12, 0.178, 0.122), # Ribcage
        (0.0, -0.008, 1.28, 0.215, 0.132), # Broad athletic chest
        (0.0, 0.0, 1.38, 0.220, 0.118),   # Upper chest / shoulder line
        (0.0, 0.004, 1.43, 0.145, 0.092), # Sloped trapezius into neck!
        (0.0, 0.004, 1.46, 0.078, 0.075), # Jacket collar base
    ]
    loft_ellipse_limb("Torso_Jacket", torso_rings, jacket, segs=22, subsurf=1)

    # Raised tailored jacket collar & front undershirt V-panel & leather belt
    loft_ellipse_limb(
        "Collar",
        [(0, 0.01, 1.44, 0.088, 0.084), (0, 0.015, 1.50, 0.082, 0.078)],
        jacket,
        segs=18,
        subsurf=1,
    )
    loft_ellipse_limb(
        "ShirtFront",
        [
            (0, -0.085, 0.94, 0.055, 0.036),
            (0, -0.098, 1.18, 0.068, 0.042),
            (0, -0.078, 1.40, 0.052, 0.038),
        ],
        shirt,
        segs=14,
        subsurf=1,
    )
    loft_ellipse_limb(
        "Belt",
        [(0, 0, 0.84, 0.172, 0.122), (0, 0, 0.90, 0.168, 0.118)],
        belt_mat,
        segs=18,
        subsurf=0,
    )

    # 2. Natural neck, sculpted head with jawline & styled Hong Kong hair (exact 1.80m total height!)
    loft_ellipse_limb(
        "Neck",
        [(0, 0.004, 1.44, 0.056, 0.058), (0, 0.002, 1.54, 0.052, 0.054)],
        skin,
        segs=16,
        subsurf=1,
    )
    loft_ellipse_limb(
        "Head",
        [
            (0, -0.012, 1.525, 0.058, 0.068), # Chin / jaw
            (0, -0.008, 1.575, 0.082, 0.096), # Cheeks
            (0, 0.0, 1.645, 0.092, 0.106),    # Brow / temples
            (0, 0.006, 1.725, 0.086, 0.098),  # Upper cranium
            (0, 0.010, 1.775, 0.052, 0.060),  # Crown
        ],
        skin,
        segs=20,
        subsurf=1,
    )
    loft_ellipse_limb(
        "Hair",
        [
            (0, 0.018, 1.62, 0.095, 0.102),
            (0, 0.014, 1.69, 0.099, 0.110),
            (0, 0.010, 1.76, 0.086, 0.098),
            (0, 0.005, 1.80, 0.044, 0.052),
        ],
        hair,
        segs=20,
        subsurf=1,
    )

    # 3. Seamless organic arms (deltoid joined directly into torso -> tapered bicep -> relaxed elbow bend -> cuff -> hand)
    for side in (-1, 1):
        arm_rings = [
            (side * 0.185, 0.005, 1.36, 0.068, 0.068), # Deltoid socket tucked into shoulder!
            (side * 0.228, 0.005, 1.28, 0.058, 0.060), # Upper deltoid
            (side * 0.242, 0.008, 1.15, 0.050, 0.052), # Bicep
            (side * 0.248, 0.014, 1.03, 0.045, 0.047), # Natural slight elbow bend back
            (side * 0.244, -0.010, 0.90, 0.041, 0.042), # Forearm angled slightly forward
            (side * 0.238, -0.024, 0.83, 0.036, 0.036), # Jacket sleeve cuff
        ]
        loft_ellipse_limb(f"Arm_{side}", arm_rings, jacket, segs=16, subsurf=1)
        loft_ellipse_limb(
            f"Hand_{side}",
            [
                (side * 0.236, -0.026, 0.835, 0.030, 0.034),
                (side * 0.234, -0.034, 0.775, 0.028, 0.040),
                (side * 0.232, -0.038, 0.735, 0.018, 0.026),
            ],
            skin,
            segs=12,
            subsurf=1,
        )

    # 4. Tailored athletic trousers (pelvis -> thigh -> knee -> calf -> ankle) + sculpted sneakers
    loft_ellipse_limb(
        "Pelvis",
        [
            (0, 0.0, 0.74, 0.158, 0.108),
            (0, 0.0, 0.84, 0.164, 0.114),
            (0, 0.0, 0.92, 0.160, 0.110),
        ],
        pants,
        segs=18,
        subsurf=1,
    )
    for side in (-1, 1):
        leg_rings = [
            (side * 0.088, 0.0, 0.86, 0.084, 0.088),   # Upper thigh joined deeply into pelvis
            (side * 0.095, -0.004, 0.64, 0.072, 0.076), # Mid thigh
            (side * 0.098, -0.008, 0.46, 0.060, 0.064), # Knee
            (side * 0.098, 0.004, 0.28, 0.056, 0.060),  # Calf
            (side * 0.098, 0.0, 0.11, 0.046, 0.050),    # Ankle hem
        ]
        loft_ellipse_limb(f"Leg_{side}", leg_rings, pants, segs=16, subsurf=1)
        loft_ellipse_limb(
            f"Shoe_{side}",
            [
                (side * 0.098, -0.042, 0.01, 0.056, 0.132),
                (side * 0.098, -0.044, 0.06, 0.054, 0.125),
                (side * 0.098, -0.018, 0.11, 0.048, 0.072),
            ],
            shoe,
            segs=14,
            subsurf=1,
        )

    export_glb(filename)


if __name__ == "__main__":
    build_nightwolf_r34()
    build_sedan_variant("red_crown_taxi.glb", (0.62, 0.04, 0.06), (0.78, 0.81, 0.85), is_police=False)
    build_sedan_variant("police_cruiser.glb", (0.90, 0.92, 0.95), (0.90, 0.92, 0.95), is_police=True)
    build_protagonist_glb("protagonist_kit.glb", (0.07, 0.13, 0.26), (0.10, 0.11, 0.14), (0.07, 0.08, 0.11))
    build_protagonist_glb("protagonist_fai.glb", (0.36, 0.06, 0.09), (0.08, 0.07, 0.07), (0.10, 0.09, 0.09))
    build_protagonist_glb("protagonist_wentao.glb", (0.11, 0.15, 0.19), (0.82, 0.86, 0.90), (0.06, 0.08, 0.11))

    manifest = {
        "version": 2,
        "models": {
            "nightwolf_r34": {"url": "./models/nightwolf_r34.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
            "red_crown_taxi": {"url": "./models/red_crown_taxi.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
            "police_cruiser": {"url": "./models/police_cruiser.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
            "protagonist_kit": {"url": "./models/protagonist_kit.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
            "protagonist_fai": {"url": "./models/protagonist_fai.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
            "protagonist_wentao": {"url": "./models/protagonist_wentao.glb", "scale": 1.0, "credit": "Neon Triangle Original Blender SubD Sculpt"},
        },
    }
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    print("Updated manifest.json with 6 Blender SubD GLB hero models!")
