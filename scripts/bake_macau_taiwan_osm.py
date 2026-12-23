#!/usr/bin/env /usr/bin/python3
"""
Neon Triangle — OpenStreetMap 1:1 Spatial Grid Baker for ALL of Macau & Taiwan 7 Cities.

Sources:
  - OpenStreetMap (© OpenStreetMap contributors, ODbL) via Geofabrik extracts:
    * guangdong.osm.pbf -> Full Macau (Peninsula, Guia, Sai Van Bridge, Taipa, Cotai, Coloane)
    * taiwan.osm.pbf -> 7 Taiwan Cities (Taipei, New Taipei, Taoyuan, Hsinchu/HSIP, Taichung, Tainan, Kaohsiung)

Outputs compact NTHK v1 binary spatial chunks into:
  - public/macau-grid/ (manifest.json + c_<cx>_<cz>.bin)
  - public/taiwan-grid/ (manifest.json + c_<cx>_<cz>.bin)
"""

import json
import math
import os
import struct
import subprocess
import time
from collections import defaultdict
from osgeo import ogr

ogr.UseExceptions()

SCRATCH = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7e45c79c-fd23-47de-b45b-179543e4b382/scratch/osmdata"
GD_PBF = os.path.join(SCRATCH, "guangdong.osm.pbf")
TW_PBF = os.path.join(SCRATCH, "taiwan.osm.pbf")

MACAU_OUT = "/home/antigravity/neon-triangle/public/macau-grid"
TAIWAN_OUT = "/home/antigravity/neon-triangle/public/taiwan-grid"

CHUNK_SIZE = 500.0
LAND_CELL_RES = 25.0

# Macau world anchor aligns Senado Square (113.5415, 22.1935) to (-33640, 2080)
MACAU_ANCHOR_LON = 113.5415
MACAU_ANCHOR_LAT = 22.1935
MACAU_WORLD_X = -33640.0
MACAU_WORLD_Z = 2080.0

# Taiwan 7 Cities laid out along a clean north-to-south corridor in TaiwanRegion (each real 1:1 meters inside its hub!)
TAIWAN_CITIES = [
    # (id, bbox [minLon, minLat, maxLon, maxLat], anchorLon, anchorLat, worldOffsetX, worldOffsetZ)
    ("taipei",     (121.500, 25.028, 121.570, 25.066), 121.5645, 25.0338, 0.0,     0.0),      # Taipei 101 / Xinyi / Ximending / Taipei Bridge
    ("new_taipei", (121.454, 25.004, 121.498, 25.042), 121.4640, 25.0140, -6000.0, 2000.0),   # Banqiao / Xinzhuang
    ("taoyuan",    (121.296, 24.982, 121.330, 25.010), 121.3130, 24.9930, -12000.0, 4000.0),  # Taoyuan City
    ("hsinchu",    (120.962, 24.778, 121.016, 24.812), 120.9960, 24.7960, -18000.0, 6000.0),  # Hsinchu / Science Park (竹科)
    ("taichung",   (120.638, 24.136, 120.692, 24.170), 120.6650, 24.1520, -24000.0, 8000.0),  # Taichung 7th Zone / Station
    ("tainan",     (120.184, 22.984, 120.222, 23.010), 120.2030, 22.9970, -30000.0, 10000.0), # Tainan Old Capital
    ("kaohsiung",  (120.284, 22.602, 120.326, 22.634), 120.3010, 22.6160, -36000.0, 12000.0), # Kaohsiung Port / 85 Tower
]


def ll_to_local_m(lon, lat, anchor_lon, anchor_lat, off_x, off_z):
    cos_lat = math.cos(math.radians(anchor_lat))
    wx = off_x + (lon - anchor_lon) * 111320.0 * cos_lat
    wz = off_z - (lat - anchor_lat) * 110540.0
    return (wx, wz)


def parse_other_tags(tag_str):
    out = {}
    if not tag_str:
        return out
    # GDAL OSM other_tags format: "key"=>"val","key2"=>"val2"
    parts = tag_str.split('","')
    for p in parts:
        p = p.strip('"')
        if '"=>"' in p:
            k, v = p.split('"=>"', 1)
            out[k] = v
    return out


def simplify_line(pts, tol=1.4):
    if len(pts) <= 2:
        return pts
    x1, z1 = pts[0]
    x2, z2 = pts[-1]
    dx, dz = x2 - x1, z2 - z1
    denom = math.hypot(dx, dz)
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        px, pz = pts[i]
        d = math.hypot(px - x1, pz - z1) if denom < 1e-6 else abs(dz * px - dx * pz + x2 * z1 - z2 * x1) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > tol:
        return simplify_line(pts[: idx + 1], tol)[:-1] + simplify_line(pts[idx:], tol)
    return [pts[0], pts[-1]]


def simplify_ring(pts, tol=1.0, max_pts=14):
    if len(pts) <= 4:
        return pts
    if math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.05:
        pts = pts[:-1]
    if len(pts) < 3:
        return pts
    closed = pts + [pts[0]]
    cur = tol
    res = simplify_line(closed, cur)[:-1]
    while len(res) > max_pts and cur < 8.0:
        cur *= 1.5
        res = simplify_line(closed, cur)[:-1]
    if len(res) > max_pts:
        step = len(res) / max_pts
        res = [res[int(i * step)] for i in range(max_pts)]
    return res if len(res) >= 3 else pts[:3]


def extract_osm_extract(src_pbf, bbox, dst_pbf):
    if os.path.exists(dst_pbf) and os.path.getsize(dst_pbf) > 1000:
        return
    bstr = f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]}"
    subprocess.run(["osmium", "extract", "-b", bstr, "-O", "-o", dst_pbf, src_pbf], check=True)


def ingest_pbf(pbf_path, anchor_lon, anchor_lat, off_x, off_z, region_kind, chunk_roads, chunk_bldgs, chunk_land):
    """Streams features via `osmium export -f geojsonseq` (zero GDAL multipolygon drops, 10x faster!)."""
    proc = subprocess.Popen(
        ["osmium", "export", "-f", "geojsonseq", pbf_path],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1024 * 1024,
    )
    road_cnt = 0
    bldg_cnt = 0

    skip_hw = {
        "footway", "path", "steps", "cycleway", "pedestrian", "track",
        "bridleway", "corridor", "proposed", "construction", "platform",
    }

    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.lstrip("\x1e").strip()
        if not line:
            continue
        try:
            feat = json.loads(line)
        except Exception:
            continue
        props = feat.get("properties")
        geom = feat.get("geometry")
        if not props or not geom:
            continue

        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if not coords:
            continue

        hw = props.get("highway")
        if hw and hw not in skip_hw and gtype in ("LineString", "MultiLineString"):
            name = (props.get("name") or "").strip()
            name_en = (props.get("name:en") or "").strip()
            label = f"{name}|{name_en or name}" if (name or name_en) else ""

            is_bridge = props.get("bridge") in ("yes", "viaduct", "cantilever", "suspension")
            is_tunnel = props.get("tunnel") in ("yes", "building_passage")
            try:
                layer_v = int(props.get("layer", "0"))
            except (ValueError, TypeError):
                layer_v = 0
            elev = 1 if (is_bridge or layer_v > 0) else (-1 if (is_tunnel or layer_v < 0) else 0)

            is_hwy = hw in ("motorway", "trunk", "primary", "motorway_link", "trunk_link", "primary_link")
            if hw in ("motorway", "trunk"):
                width_dm = 180
            elif hw in ("primary", "secondary"):
                width_dm = 135
            elif hw in ("tertiary", "unclassified", "residential"):
                width_dm = 90
            else:
                width_dm = 70

            flags = (1 if is_hwy else 0) | (2 if props.get("oneway") == "yes" else 0)
            lines_raw = [coords] if gtype == "LineString" else coords

            for raw_pts in lines_raw:
                if len(raw_pts) < 2:
                    continue
                wpts = [ll_to_local_m(p[0], p[1], anchor_lon, anchor_lat, off_x, off_z) for p in raw_pts]
                wpts = simplify_line(wpts, tol=1.5)
                if len(wpts) < 2:
                    continue
                mid = wpts[len(wpts) // 2]
                cx = math.floor(mid[0] / CHUNK_SIZE)
                cz = math.floor(mid[1] / CHUNK_SIZE)
                chunk_roads[(cx, cz)].append((label, width_dm, elev, flags, wpts))
                road_cnt += 1

                if elev == 0:
                    for i in range(len(wpts) - 1):
                        x0, z0 = wpts[i]
                        x1, z1 = wpts[i + 1]
                        dist = math.hypot(x1 - x0, z1 - z0)
                        steps = max(1, int(dist / 22.0))
                        for s in range(steps + 1):
                            t = s / steps
                            px = x0 + (x1 - x0) * t
                            pz = z0 + (z1 - z0) * t
                            pcx = math.floor(px / CHUNK_SIZE)
                            pcz = math.floor(pz / CHUNK_SIZE)
                            gx = int((px - pcx * CHUNK_SIZE) / LAND_CELL_RES)
                            gz = int((pz - pcz * CHUNK_SIZE) / LAND_CELL_RES)
                            for ox_i in (-1, 0, 1):
                                for oz_i in (-1, 0, 1):
                                    ngx, ngz = gx + ox_i, gz + oz_i
                                    tcx, tcz = pcx, pcz
                                    if ngx < 0: ngx += 20; tcx -= 1
                                    elif ngx >= 20: ngx -= 20; tcx += 1
                                    if ngz < 0: ngz += 20; tcz -= 1
                                    elif ngz >= 20: ngz -= 20; tcz += 1
                                    chunk_land[(tcx, tcz)].add((ngx, ngz))
            continue

        btag = props.get("building")
        if btag and btag != "no" and gtype in ("Polygon", "MultiPolygon"):
            name = (props.get("name") or "").strip()
            name_en = (props.get("name:en") or "").strip()
            label = f"{name}|{name_en or name}" if (name or name_en) else ""

            h = None
            raw_h = props.get("height") or props.get("building:height")
            if raw_h:
                try:
                    h = float(str(raw_h).lower().replace("m", "").strip().split()[0])
                except ValueError:
                    h = None
            if h is None:
                lv = props.get("building:levels")
                if lv:
                    try:
                        h = float(str(lv).split(";")[0].split("-")[0]) * 3.5
                    except ValueError:
                        h = None
            if h is None:
                if btag in ("commercial", "office", "hotel", "tower", "skyscraper"):
                    h = 38.0
                elif btag in ("apartments", "residential"):
                    h = 22.0
                elif btag in ("industrial", "warehouse", "factory"):
                    h = 14.0
                else:
                    h = 13.0
            h = max(5.0, min(508.0, h))

            rings = [coords[0]] if gtype == "Polygon" else [poly[0] for poly in coords if poly and poly[0]]
            for raw_ring in rings:
                if len(raw_ring) < 3:
                    continue
                wpts = [ll_to_local_m(p[0], p[1], anchor_lon, anchor_lat, off_x, off_z) for p in raw_ring]
                wpts = simplify_ring(wpts, tol=1.1, max_pts=12)
                if len(wpts) < 3:
                    continue
                xs = [p[0] for p in wpts]
                zs = [p[1] for p in wpts]
                minx, maxx, minz, maxz = min(xs), max(xs), min(zs), max(zs)
                if (maxx - minx) < 4.5 and (maxz - minz) < 4.5:
                    continue
                cx_m = (minx + maxx) * 0.5
                cz_m = (minz + maxz) * 0.5
                chx = math.floor(cx_m / CHUNK_SIZE)
                chz = math.floor(cz_m / CHUNK_SIZE)

                if region_kind == "macau":
                    if h >= 42 or btag in ("hotel", "casino", "commercial"):
                        style = 0
                    elif h <= 20:
                        style = 1
                    else:
                        style = 2
                else:
                    if h >= 55 or btag in ("commercial", "office", "hotel"):
                        style = 0
                    elif btag in ("industrial", "warehouse", "factory"):
                        style = 3
                    elif h <= 24:
                        style = 1
                    else:
                        style = 2

                chunk_bldgs[(chx, chz)].append((style, 0, int(round(h * 10)), label, wpts))
                bldg_cnt += 1

                gx0 = max(0, int((minx - chx * CHUNK_SIZE) / LAND_CELL_RES))
                gx1 = min(19, int((maxx - chx * CHUNK_SIZE) / LAND_CELL_RES))
                gz0 = max(0, int((minz - chz * CHUNK_SIZE) / LAND_CELL_RES))
                gz1 = min(19, int((maxz - chz * CHUNK_SIZE) / LAND_CELL_RES))
                for gx in range(gx0, gx1 + 1):
                    for gz in range(gz0, gz1 + 1):
                        chunk_land[(chx, chz)].add((gx, gz))

    proc.wait()
    return road_cnt, bldg_cnt


def write_grid(out_dir, chunk_roads, chunk_bldgs, chunk_land, total_roads, total_bldgs, attribution):
    os.makedirs(out_dir, exist_ok=True)
    for fn in os.listdir(out_dir):
        if fn.endswith(".bin") or fn == "manifest.json":
            os.remove(os.path.join(out_dir, fn))

    all_keys = sorted(set(chunk_roads.keys()) | set(chunk_bldgs.keys()))
    total_bytes = 0
    manifest_chunks = []

    for cx, cz in all_keys:
        roads = chunk_roads.get((cx, cz), [])
        bldgs = chunk_bldgs.get((cx, cz), [])
        land = chunk_land.get((cx, cz), set())
        if not roads and not bldgs:
            continue

        ox = cx * CHUNK_SIZE
        oz = cz * CHUNK_SIZE
        str_to_idx = {}
        strings = []

        def intern(s):
            if not s:
                return 0xFFFF
            idx = str_to_idx.get(s)
            if idx is None:
                if len(strings) >= 65530:
                    return 0xFFFF
                idx = len(strings)
                str_to_idx[s] = idx
                strings.append(s)
            return idx

        enc_roads = []
        for label, wdm, elev, flags, wpts in roads:
            nidx = intern(label)
            pts_dm = [(max(-32000, min(32000, int(round((wx - ox) * 10)))), max(-32000, min(32000, int(round((wz - oz) * 10))))) for wx, wz in wpts]
            if len(pts_dm) >= 2:
                enc_roads.append((nidx, min(255, wdm), max(-120, min(120, elev)), flags, pts_dm))

        enc_bldgs = []
        for style, bdm, hdm, label, wpts in bldgs:
            nidx = intern(label) if (label and hdm >= 200) else 0xFFFF
            pts_dm = [(max(-32000, min(32000, int(round((wx - ox) * 10)))), max(-32000, min(32000, int(round((wz - oz) * 10))))) for wx, wz in wpts]
            if len(pts_dm) >= 3:
                enc_bldgs.append((style, bdm, min(65000, hdm), nidx, pts_dm))

        buf = bytearray()
        buf += struct.pack("<IHhhHHHH", 0x4B48544E, 1, cx, cz, len(enc_roads), len(enc_bldgs), len(land), len(strings))
        for s in strings:
            raw = s.encode("utf-8")[:250]
            buf += struct.pack("<B", len(raw)) + raw
        for nidx, wdm, elev, flags, pts_dm in enc_roads:
            buf += struct.pack("<HBbBH", nidx, wdm, elev, flags, len(pts_dm))
            for dx, dz in pts_dm:
                buf += struct.pack("<hh", dx, dz)
        for style, bdm, hdm, nidx, pts_dm in enc_bldgs:
            buf += struct.pack("<BhHHB", style, bdm, hdm, nidx, len(pts_dm))
            for dx, dz in pts_dm:
                buf += struct.pack("<hh", dx, dz)
        for gx, gz in sorted(land):
            buf += struct.pack("<BB", gx, gz)

        with open(os.path.join(out_dir, f"c_{cx}_{cz}.bin"), "wb") as f:
            f.write(buf)
        total_bytes += len(buf)
        manifest_chunks.append(f"{cx}_{cz}")

    manifest = {
        "version": 1,
        "originE": 0,
        "originN": 0,
        "chunkSize": CHUNK_SIZE,
        "landCellRes": LAND_CELL_RES,
        "stats": {
            "chunks": len(manifest_chunks),
            "roads": total_roads,
            "buildings": total_bldgs,
            "totalKB": round(total_bytes / 1024, 1),
        },
        "attribution": attribution,
        "chunks": manifest_chunks,
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    return len(manifest_chunks), total_bytes


def main():
    t0 = time.time()

    # 1. FULL REAL MACAU
    print("[1/2] Extracting & baking ALL of real Macau (Peninsula, Taipa, Cotai, Coloane) from OSM...")
    macau_pbf = os.path.join(SCRATCH, "macau_clip.osm.pbf")
    extract_osm_extract(GD_PBF, (113.525, 22.105, 113.600, 22.220), macau_pbf)
    mr, mb, ml = defaultdict(list), defaultdict(list), defaultdict(set)
    r_cnt, b_cnt = ingest_pbf(macau_pbf, MACAU_ANCHOR_LON, MACAU_ANCHOR_LAT, MACAU_WORLD_X, MACAU_WORLD_Z, "macau", mr, mb, ml)
    mc, mbytes = write_grid(MACAU_OUT, mr, mb, ml, r_cnt, b_cnt, "Macau Roads & Buildings © OpenStreetMap contributors (ODbL)")
    print(f"      -> MACAU DONE: {mc} chunks | {r_cnt:,} real roads | {b_cnt:,} real buildings | {mbytes/1024:.1f} KB ({time.time()-t0:.1f}s)")

    # 2. ALL 7 REAL TAIWAN CITIES
    print("[2/2] Extracting & baking ALL 7 Taiwan Cities (Taipei, New Taipei, Taoyuan, Hsinchu, Taichung, Tainan, Kaohsiung)...")
    t1 = time.time()
    tr, tb, tl = defaultdict(list), defaultdict(list), defaultdict(set)
    tot_tr, tot_tb = 0, 0
    for cid, bbox, alon, alat, ox, oz in TAIWAN_CITIES:
        cpbf = os.path.join(SCRATCH, f"tw_{cid}.osm.pbf")
        extract_osm_extract(TW_PBF, bbox, cpbf)
        cr, cb = ingest_pbf(cpbf, alon, alat, ox, oz, "taiwan", tr, tb, tl)
        tot_tr += cr
        tot_tb += cb
        print(f"      - {cid:12s}: {cr:5,d} roads | {cb:6,d} buildings")

    tc, tbytes = write_grid(TAIWAN_OUT, tr, tb, tl, tot_tr, tot_tb, "Taiwan 7-City Roads & Buildings © OpenStreetMap contributors (ODbL)")
    print(f"      -> TAIWAN 7 CITIES DONE: {tc} chunks | {tot_tr:,} real roads | {tot_tb:,} real buildings | {tbytes/(1024*1024):.2f} MB ({time.time()-t1:.1f}s)")


if __name__ == "__main__":
    main()
