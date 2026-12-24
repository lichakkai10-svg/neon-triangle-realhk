#!/usr/bin/env /usr/bin/python3
"""
Neon Triangle — Official HKSAR LandsD 3D Visualisation Map (Individualised GLTF)
Selective HTTP-Range Importer & Mobile GLB Optimizer.

Source (100% Legal Official HKSAR Government Open Data, data.gov.hk / 3d.map.gov.hk):
  - Lands Department 3D Visualisation Map (Individualised photo-textured GLTF models)
  - Sheets:
      * 11-SW-9C, 11-SW-8D, 11-SW-9A (Central & Admiralty: BOC Tower, HSBC, IFC, Chater House,
        Jardine House, AIA Central, Cheung Kong Center, Bank of America Tower, Lippo Centre, etc.)
      * 11-SW-4B, 11-SW-5A (Tsim Sha Tsui: Nathan Rd, Haiphong Rd, Chungking Mansions, K11/iSQUARE)
      * 11-NW-19D (Mong Kok: Mong Kok Rd, Nathan Rd, Sai Yeung Choi St South, Langham Place)

Uses HTTP Range requests to extract ONLY selected landmark buildings (without downloading 2.6GB zips),
downscales raw 4K photo textures via Pillow to crisp 512px JPEG (~35-60KB), re-centers each GLTF node
matrix to local origin (preserving exact Z-up -> Y-up rotation), and packs each building into a single
self-contained binary .glb file in `public/hk-3d/` + `manifest.json`.
"""

import concurrent.futures
import io
import json
import math
import os
import struct
import time
import urllib.request
import zlib
from collections import defaultdict
from PIL import Image

OUT_DIR = "/home/antigravity/neon-triangle/public/hk-3d"
ORIGIN_E = 834500.0
ORIGIN_N = 815900.0
API_KEY = "ad5940a63bd344c48b0351ef1c7a905e"

# Target focus points in world (X, Z) meters + max buildings per sheet
SHEETS = [
    # (sheetNo, focusWorldX, focusWorldZ, maxRadiusM, maxBuildings)
    ("11-SW-9C", 242.0,    95.0,  520.0, 42),  # Central East / Admiralty (Kit spawn, Harcourt Rd, BOC, AIA, Lippo, BoA!)
    ("11-SW-9D", 920.0,   120.0,  580.0, 40),  # Harcourt Rd / Lung Wo Rd / Admiralty / Wan Chai North / HKCEC!
    ("11-SW-10C", 1620.0, 140.0,  560.0, 32),  # Wan Chai / Gloucester Rd / Causeway Bay!
    ("11-SW-8D", -120.0,   60.0,  520.0, 32),  # Central West (IFC, Chater House, Jardine House, HSBC, Cheung Kong!)
    ("11-SW-8C", -620.0,   40.0,  460.0, 22),  # Sheung Wan / Shun Tak / Connaught Rd West
    ("11-SW-9A", 260.0,  -220.0,  420.0, 12),  # Central Harbourfront / Tamar / CITIC
    ("11-SW-14A", 420.0,  520.0,  450.0, 18),  # Admiralty Pacific Place / Queen's Rd East
    ("11-SW-4B", 1215.0, -1790.0, 380.0, 18),  # Tsim Sha Tsui West (Haiphong Rd / Harbour City / TST MTR)
    ("11-SW-5A", 1320.0, -1760.0, 380.0, 16),  # Tsim Sha Tsui East (Chungking Mansions / Nathan Rd / iSQUARE)
    ("11-NW-24B", 1210.0, -3120.0, 400.0, 18), # Yau Ma Tei / Nathan Rd / Temple St
    ("11-NW-19D", 1185.0, -4300.0, 420.0, 24), # Mong Kok Core (Nathan Rd / Mong Kok Rd / Sai Yeung Choi St South)
]


def http_range(url: str, start: int, end: int) -> bytes:
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "Range": f"bytes={start}-{end}",
                    "User-Agent": "NeonTriangleLandsDImporter/1.0",
                },
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                return resp.read()
        except Exception:
            if attempt == 2:
                raise
            time.sleep(0.6 * (attempt + 1))
    return b""


def read_zip_directory(url: str):
    head_req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "NeonTriangleLandsDImporter/1.0"})
    with urllib.request.urlopen(head_req, timeout=15) as resp:
        size = int(resp.headers["Content-Length"])

    tail_len = min(size, 65536)
    tail = http_range(url, size - tail_len, size - 1)
    idx = tail.rfind(b"PK\x05\x06")
    if idx < 0:
        raise RuntimeError("ZIP EOCD not found")
    _, cd_size, cd_offset = struct.unpack_from("<HII", tail, idx + 10)
    cd = http_range(url, cd_offset, cd_offset + cd_size - 1)

    entries = {}
    off = 0
    while off + 46 <= len(cd) and cd[off : off + 4] == b"PK\x01\x02":
        method = struct.unpack_from("<H", cd, off + 10)[0]
        comp_sz, uncomp_sz, fn_len, ex_len, cm_len = struct.unpack_from("<IIHHH", cd, off + 20)
        lh_off = struct.unpack_from("<I", cd, off + 42)[0]
        fn = cd[off + 46 : off + 46 + fn_len].decode("utf-8", errors="ignore")
        entries[fn] = (method, comp_sz, uncomp_sz, lh_off)
        off += 46 + fn_len + ex_len + cm_len
    return entries


def extract_zip_member(url: str, entry) -> bytes:
    method, comp_sz, _uncomp_sz, lh_off = entry
    # Fetch local header + payload in one single Range call (header is 30 + fname + extra <= 300B)
    raw = http_range(url, lh_off, lh_off + 320 + comp_sz)
    if raw[:4] != b"PK\x03\x04":
        raise RuntimeError("Invalid local ZIP header")
    l_fn, l_ex = struct.unpack_from("<HH", raw, 26)
    start = 30 + l_fn + l_ex
    payload = raw[start : start + comp_sz]
    if method == 8:
        return zlib.decompress(payload, -15)
    return payload


def parse_bldg_coords_from_id(bid: str):
    """LandsD building folder ID format: B<EEEEE><NNNNN>... -> E=800000+EEEEE, N=800000+NNNNN (meters)."""
    if not bid.startswith("B") or len(bid) < 11 or not bid[1:11].isdigit():
        return None
    e = 800000.0 + int(bid[1:6])
    n = 800000.0 + int(bid[6:11])
    return (e - ORIGIN_E, -(n - ORIGIN_N))


def compress_image_bytes(raw_bytes: bytes, max_dim=512, quality=76):
    """Downscales 4K LandsD aerial facade photos into crisp ~35-55KB mobile-friendly JPEG."""
    im = Image.open(io.BytesIO(raw_bytes))
    has_alpha = im.mode in ("RGBA", "LA") or ("transparency" in im.info)
    if max(im.size) > max_dim:
        im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    if has_alpha:
        im = im.convert("RGBA")
        # Check if alpha actually has transparent pixels
        extrema = im.getchannel("A").getextrema()
        if extrema[0] < 245:
            im.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), "image/png"
    im = im.convert("RGB")
    im.save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue(), "image/jpeg"


def pack_gltf_to_glb(gltf_dict: dict, bin_bytes: bytes, img_blobs: list) -> bytes:
    """Packs GLTF JSON + geometry .bin + compressed image blobs into one standard binary GLB 2.0."""
    # Pad helper to 4-byte alignment
    def pad4(b: bytes, fill=b"\x00") -> bytes:
        rem = len(b) % 4
        return b if rem == 0 else b + fill * (4 - rem)

    # Combine geometry buffer + all embedded images into buffer 0
    combined = bytearray(pad4(bin_bytes))
    buffer_views = gltf_dict.setdefault("bufferViews", [])
    images = gltf_dict.get("images", [])

    for idx, (img_bytes, mime) in enumerate(img_blobs):
        if idx >= len(images):
            break
        byte_off = len(combined)
        combined.extend(img_bytes)
        while len(combined) % 4 != 0:
            combined.append(0)
        bv_idx = len(buffer_views)
        buffer_views.append(
            {
                "buffer": 0,
                "byteOffset": byte_off,
                "byteLength": len(img_bytes),
            }
        )
        images[idx] = {
            "bufferView": bv_idx,
            "mimeType": mime,
        }

    gltf_dict["buffers"] = [{"byteLength": len(combined)}]

    # Keep materials clean & slightly brighter under dusk/night lighting
    for mat in gltf_dict.get("materials", []):
        pbr = mat.get("pbrMetallicRoughness")
        if pbr is not None:
            pbr.setdefault("roughnessFactor", 0.78)
            pbr.setdefault("metallicFactor", 0.08)

    json_bytes = pad4(json.dumps(gltf_dict, separators=(",", ":")).encode("utf-8"), b" ")
    bin_chunk = pad4(bytes(combined), b"\x00")

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunk)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    j_hdr = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    b_hdr = struct.pack("<II", len(bin_chunk), 0x004E4942)
    return header + j_hdr + json_bytes + b_hdr + bin_chunk


def process_building(sheet_no: str, url: str, bid: str, files_map: dict):
    gltf_key = next((k for k in files_map if k.endswith(".gltf")), None)
    bin_key = next((k for k in files_map if k.endswith(".bin")), None)
    if not gltf_key or not bin_key:
        return None

    gltf_raw = extract_zip_member(url, files_map[gltf_key])
    g = json.loads(gltf_raw.decode("utf-8"))

    # Read exact HK1980 world coordinates from root node matrix [..., E, BaseH, -N, 1]
    nodes = g.get("nodes") or []
    if not nodes or "matrix" not in nodes[0]:
        return None
    mat = list(nodes[0]["matrix"])
    easting = float(mat[12])
    northing = -float(mat[14])
    wx = easting - ORIGIN_E
    wz = -(northing - ORIGIN_N)

    # Read local mesh bounding box (in local Z-up meters: X=east, Y=north, Z=height)
    acc0 = (g.get("accessors") or [{}])[0]
    mn = acc0.get("min") or [-10, -10, 0]
    mx = acc0.get("max") or [10, 10, 20]
    height = float(mx[2]) - float(mn[2])
    if height < 12.0:
        return None  # Focus on recognizable mid-rise & skyscraper landmarks

    # Re-center node translation to local (0, -minZ, 0) so building sits flush at Y=0 in Three.js!
    mat[12] = 0.0
    mat[13] = -float(mn[2])
    mat[14] = 0.0
    nodes[0]["matrix"] = mat

    bin_bytes = extract_zip_member(url, files_map[bin_key])

    # Extract & compress each referenced real aerial photo texture
    img_blobs = []
    max_dim = 768 if height >= 110.0 else 512
    for img in g.get("images", []):
        uri = img.get("uri", "")
        match_key = next((k for k in files_map if k.endswith("/" + uri) or k == uri), None)
        if not match_key:
            img_blobs.append((b"", "image/jpeg"))
            continue
        raw_img = extract_zip_member(url, files_map[match_key])
        comp_img, mime = compress_image_bytes(raw_img, max_dim=max_dim, quality=76)
        img_blobs.append((comp_img, mime))

    glb_bytes = pack_gltf_to_glb(g, bin_bytes, img_blobs)
    out_file = f"{bid}.glb"
    with open(os.path.join(OUT_DIR, out_file), "wb") as f:
        f.write(glb_bytes)

    # World AABB footprint (note local Y maps to -worldZ via matrix [0,0,-1] / [0,1,0])
    min_x = round(wx + float(mn[0]), 1)
    max_x = round(wx + float(mx[0]), 1)
    min_z = round(wz - float(mx[1]), 1)
    max_z = round(wz - float(mn[1]), 1)

    return {
        "id": bid,
        "sheet": sheet_no,
        "url": f"./hk-3d/{out_file}",
        "x": round(wx, 2),
        "z": round(wz, 2),
        "minX": min_x,
        "maxX": max_x,
        "minZ": min_z,
        "maxZ": max_z,
        "height": round(height, 1),
        "kb": round(len(glb_bytes) / 1024, 1),
    }


def main():
    t0 = time.time()
    os.makedirs(OUT_DIR, exist_ok=True)
    all_entries = []
    seen_bids = set()
    existing_sheets = set()
    manifest_path = os.path.join(OUT_DIR, "manifest.json")
    if os.path.exists(manifest_path):
        try:
            old = json.load(open(manifest_path, "r", encoding="utf-8"))
            for e in old.get("landmarks", []):
                glb_path = os.path.join(OUT_DIR, f"{e['id']}.glb")
                if os.path.exists(glb_path):
                    all_entries.append(e)
                    seen_bids.add(e["id"])
                    if "sheet" in e:
                        existing_sheets.add(e["sheet"])
            print(f"Loaded {len(all_entries)} existing photo-textured GLBs across {len(existing_sheets)} sheets.")
        except Exception:
            pass

    for sheet_no, fx, fz, max_r, max_cnt in SHEETS:
        if sheet_no in existing_sheets:
            print(f"[{sheet_no}] Already imported — skipping.")
            continue
        url = f"https://download.map.gov.hk/api/3d-zip/GLTF/{sheet_no}.zip?key={API_KEY}"
        print(f"[{sheet_no}] Reading remote ZIP central directory via HTTP Range...")
        try:
            cd = read_zip_directory(url)
        except Exception as ex:
            print(f"  [WARN] Failed to read {sheet_no}: {ex}")
            continue

        # Group files by building ID folder (BUILDING/<bid>/...)
        by_bid = defaultdict(dict)
        for fn, meta in cd.items():
            parts = fn.split("/")
            if len(parts) >= 3 and parts[0] == "BUILDING" and parts[2]:
                by_bid[parts[1]][fn] = meta

        # Rank candidate buildings by proximity to focus point + bin geometry complexity (proxy for landmark size!)
        candidates = []
        for bid, fmap in by_bid.items():
            if bid in seen_bids:
                continue
            pos = parse_bldg_coords_from_id(bid)
            if not pos:
                continue
            dist = math.hypot(pos[0] - fx, pos[1] - fz)
            if dist > max_r:
                continue
            bin_sz = sum(m[2] for k, m in fmap.items() if k.endswith(".bin"))
            # Favor large iconic towers (bigger .bin geometry) close to our streets!
            score = bin_sz / (1.0 + dist * 0.008)
            candidates.append((score, dist, bid, fmap))

        candidates.sort(key=lambda x: -x[0])
        selected = candidates[:max_cnt]
        print(f"  -> Found {len(by_bid)} buildings; extracting top {len(selected)} iconic landmarks in parallel...")

        def worker(item):
            _, _, bid, fmap = item
            try:
                return process_building(sheet_no, url, bid, fmap)
            except Exception as ex:
                print(f"  [WARN] {bid} skipped: {ex}")
                return None

        added = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            for res in ex.map(worker, selected):
                if res:
                    seen_bids.add(res["id"])
                    all_entries.append(res)
                    added += 1
        print(f"  -> Packed {added} photo-textured GLB landmarks from {sheet_no}!")

    total_kb = round(sum(e["kb"] for e in all_entries), 1)
    manifest = {
        "version": 1,
        "attribution": "3D Visualisation Map (Individualised Models) provided by Lands Department, HKSAR Government (3d.map.gov.hk / data.gov.hk)",
        "stats": {
            "count": len(all_entries),
            "totalMB": round(total_kb / 1024, 2),
        },
        "landmarks": all_entries,
    }
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))

    print(
        f"ALL DONE! Extracted & optimized {len(all_entries)} REAL photo-textured LandsD HK 3D buildings "
        f"({total_kb/1024:.2f} MB total) in {time.time()-t0:.1f}s!"
    )


if __name__ == "__main__":
    main()
