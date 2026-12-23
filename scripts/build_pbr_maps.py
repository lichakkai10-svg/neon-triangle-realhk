#!/usr/bin/env python3
"""
Converts photorealistic seamless albedo images into complete 4-map PBR suites:
- <name>_albedo.jpg     (1024x1024 sRGB)
- <name>_normal.jpg     (1024x1024 tangent-space Sobel normal map)
- <name>_roughness.jpg  (1024x1024 physically tuned roughness / wet puddle map)
- <name>_emissive.jpg   (1024x1024 extracted lit interior window mask for facades)
"""
import os
import glob
import numpy as np
from PIL import Image, ImageFilter

BRAIN_DIR = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7e45c79c-fd23-47de-b45b-179543e4b382"
OUT_DIR = "/home/antigravity/neon-triangle/public/textures"
os.makedirs(OUT_DIR, exist_ok=True)

TARGETS = [
    ("pbr_hk_wet_asphalt", "hk_wet_asphalt", "asphalt"),
    ("pbr_hk_glass_facade", "hk_glass_facade", "glass"),
    ("pbr_hk_tonglau_facade", "hk_tonglau_facade", "tonglau"),
    ("pbr_macau_cobble", "macau_cobble", "cobble"),
    ("pbr_macau_gold_facade", "macau_gold_facade", "macau_gold"),
    ("pbr_tw_tile_facade", "tw_tile_facade", "tw_tile"),
]

def compute_normal_map(gray: np.ndarray, strength: float = 2.6) -> Image.Image:
    # Periodic (tileable) Sobel gradients via np.roll
    gx = (
        -np.roll(np.roll(gray, 1, 0), 1, 1)
        - 2.0 * np.roll(gray, 1, 1)
        - np.roll(np.roll(gray, -1, 0), 1, 1)
        + np.roll(np.roll(gray, 1, 0), -1, 1)
        + 2.0 * np.roll(gray, -1, 1)
        + np.roll(np.roll(gray, -1, 0), -1, 1)
    ) / 8.0
    gy = (
        -np.roll(np.roll(gray, 1, 0), 1, 1)
        - 2.0 * np.roll(gray, 1, 0)
        - np.roll(np.roll(gray, 1, 0), -1, 1)
        + np.roll(np.roll(gray, -1, 0), 1, 1)
        + 2.0 * np.roll(gray, -1, 0)
        + np.roll(np.roll(gray, -1, 0), -1, 1)
    ) / 8.0

    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(gray)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    r = np.clip((nx / norm * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    g = np.clip((ny / norm * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    b = np.clip((nz / norm * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(np.stack([r, g, b], axis=-1), mode="RGB")

def build_suite(prefix: str, out_name: str, kind: str) -> None:
    matches = sorted(glob.glob(os.path.join(BRAIN_DIR, f"{prefix}_*.jpg")))
    if not matches:
        raise FileNotFoundError(f"No generated image found for {prefix}")
    src_path = matches[-1]
    img = Image.open(src_path).convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)

    # Save clean albedo
    img.save(os.path.join(OUT_DIR, f"{out_name}_albedo.jpg"), quality=90, optimize=True)

    arr = np.asarray(img, dtype=np.float32) / 255.0
    gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]

    # 1. Normal map
    strength = 3.4 if kind in ("cobble", "tonglau", "tw_tile") else 2.2
    normal_img = compute_normal_map(gray, strength=strength)
    normal_img.save(os.path.join(OUT_DIR, f"{out_name}_normal.jpg"), quality=90, optimize=True)

    # 2. Physically tuned Roughness map
    if kind == "asphalt":
        # Smooth organic puddles baked into roughness + glossy tire wear
        yy, xx = np.mgrid[0:1024, 0:1024] / 1024.0 * 2.0 * np.pi
        puddle = (
            np.sin(xx * 2.0 + 0.4) * np.cos(yy * 2.0 - 0.7) * 0.5
            + np.sin(xx * 4.0 - yy * 3.0) * 0.35
            + np.cos(xx * 6.0 + yy * 5.0) * 0.15
        )
        puddle_mask = np.clip((puddle - 0.12) * 2.2, 0.0, 1.0)
        rough = np.clip(0.56 - puddle_mask * 0.48 + (gray - 0.22) * 0.35, 0.05, 0.85)
    elif kind == "glass":
        # Glass panes ultra-smooth (0.12), steel mullions rougher (0.48)
        rough = np.clip(0.12 + np.abs(gray - 0.35) * 0.45, 0.08, 0.55)
    elif kind == "macau_gold":
        rough = np.clip(0.18 + (1.0 - gray) * 0.32, 0.12, 0.62)
    elif kind == "cobble":
        rough = np.clip(0.22 + gray * 0.36, 0.14, 0.72)
    else:
        rough = np.clip(0.55 + (0.5 - gray) * 0.4, 0.25, 0.92)

    rough_img = Image.fromarray((rough * 255.0).astype(np.uint8), mode="L")
    rough_img.save(os.path.join(OUT_DIR, f"{out_name}_roughness.jpg"), quality=88, optimize=True)

    # 3. Emissive map for architectural facades (extract warm/bright interior windows!)
    if kind in ("glass", "macau_gold", "tonglau", "tw_tile"):
        r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
        warmth = np.clip((r - b) * 1.4 + (g - b) * 0.5, 0.0, 1.0)
        if kind == "glass":
            mask = np.clip((gray - 0.38) * 3.2, 0.0, 1.0) * np.clip(warmth * 2.5 + 0.35, 0.0, 1.0)
        elif kind == "macau_gold":
            mask = np.clip((gray - 0.48) * 3.0, 0.0, 1.0) * np.clip(warmth * 2.2 + 0.25, 0.0, 1.0)
        else:
            # Subtle selective warm window glow for Tong Lau / Taiwan tiles
            mask = np.clip((warmth - 0.16) * 3.5, 0.0, 1.0) * np.clip((0.55 - np.abs(gray - 0.45)) * 2.2, 0.0, 1.0)
        emissive = np.clip(arr * mask[:, :, None] * 1.65, 0.0, 1.0)
        em_img = Image.fromarray((emissive * 255.0).astype(np.uint8), mode="RGB").filter(ImageFilter.GaussianBlur(radius=0.8))
        em_img.save(os.path.join(OUT_DIR, f"{out_name}_emissive.jpg"), quality=88, optimize=True)

    print(f"Built PBR suite: {out_name}")

if __name__ == "__main__":
    for prefix, out_name, kind in TARGETS:
        build_suite(prefix, out_name, kind)
    print("All photorealistic PBR suites generated in", OUT_DIR)
