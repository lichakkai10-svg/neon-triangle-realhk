#!/usr/bin/env /usr/bin/python3
"""
Neon Triangle — 100% Legal Official Hong Kong Government Open-Data Spatial Grid Baker.

Sources (HKSAR Government Open Data, data.gov.hk / CSDI):
  1. Transport Department Road Network v2 (RdNet_IRNP.gdb, CENTERLINE layer, EPSG:2326 HK1980)
     - All 36,650 real Hong Kong road centerlines across HK Island, Kowloon, New Territories & Lantau.
  2. Lands Department CSDI Building Footprints & Roof Heights (csdi:Building WFS GeoJSON)
     - Real 1:1 building footprints, BaseHeight, TopHeight, Storeys, BuildingNameTC/EN.

Outputs compact binary spatial grid chunks (`public/hk-grid/c_<cx>_<cz>.bin`) + `manifest.json`
for dynamic on-the-fly streaming (`地圖沿途自動載入`) in Three.js with <= 250 draw calls.
"""

import concurrent.futures
import json
import math
import os
import struct
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from osgeo import ogr, osr

ogr.UseExceptions()

SCRATCH_DIR = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7e45c79c-fd23-47de-b45b-179543e4b382/scratch/hkdata"
GDB_PATH = os.path.join(SCRATCH_DIR, "RdNet_IRNP.gdb")
TILE_CACHE_DIR = os.path.join(SCRATCH_DIR, "csdi_tiles")
OUT_DIR = "/home/antigravity/neon-triangle/public/hk-grid"

# World origin anchored in Central HK (Connaught Rd Central / Chater House / Statue Sq)
ORIGIN_E = 834500.0
ORIGIN_N = 815900.0
CHUNK_SIZE = 500.0
LAND_CELL_RES = 25.0  # 20x20 grid per 500m chunk

WFS_URL = (
    "https://portal.csdi.gov.hk/server/services/common/"
    "landsd_rcd_1637211194312_35158/MapServer/WFSServer"
)

# Coordinate transform: WGS84 (EPSG:4326) <-> HK1980 Grid (EPSG:2326)
srs_wgs84 = osr.SpatialReference()
srs_wgs84.ImportFromEPSG(4326)
srs_wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)  # lon, lat

srs_hk80 = osr.SpatialReference()
srs_hk80.ImportFromEPSG(2326)
srs_hk80.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)  # E, N

tx_wgs_to_hk80 = osr.CoordinateTransformation(srs_wgs84, srs_hk80)
tx_hk80_to_wgs = osr.CoordinateTransformation(srs_hk80, srs_wgs84)


def hk80_to_world(e: float, n: float):
    return (e - ORIGIN_E, -(n - ORIGIN_N))


def simplify_ring(pts, tol=0.9, max_pts=16):
    """Iterative Douglas-Peucker polygon ring simplification in meters."""
    if len(pts) <= 4:
        return pts
    # Remove duplicate closing vertex if present
    if math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.05:
        pts = pts[:-1]
    if len(pts) < 3:
        return pts

    def dp(seq, eps):
        if len(seq) <= 2:
            return seq
        x1, z1 = seq[0]
        x2, z2 = seq[-1]
        dx, dz = x2 - x1, z2 - z1
        denom = math.hypot(dx, dz)
        max_d = -1.0
        idx = 0
        for i in range(1, len(seq) - 1):
            px, pz = seq[i]
            if denom < 1e-6:
                d = math.hypot(px - x1, pz - z1)
            else:
                d = abs(dz * px - dx * pz + x2 * z1 - z2 * x1) / denom
            if d > max_d:
                max_d = d
                idx = i
        if max_d > eps:
            left = dp(seq[: idx + 1], eps)
            right = dp(seq[idx:], eps)
            return left[:-1] + right
        return [seq[0], seq[-1]]

    # Close ring for simplification around perimeter
    closed = pts + [pts[0]]
    cur_tol = tol
    res = dp(closed, cur_tol)[:-1]
    while len(res) > max_pts and cur_tol < 8.0:
        cur_tol *= 1.5
        res = dp(closed, cur_tol)[:-1]
    if len(res) > max_pts:
        step = len(res) / max_pts
        res = [res[int(i * step)] for i in range(max_pts)]
    return res if len(res) >= 3 else pts[:3]


def simplify_line(pts, tol=1.2):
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
        d = (
            math.hypot(px - x1, pz - z1)
            if denom < 1e-6
            else abs(dz * px - dx * pz + x2 * z1 - z2 * x1) / denom
        )
        if d > max_d:
            max_d = d
            idx = i
    if max_d > tol:
        return simplify_line(pts[: idx + 1], tol)[:-1] + simplify_line(pts[idx:], tol)
    return [pts[0], pts[-1]]


def classify_building_style(wx: float, wz: float, height: float, name_en: str, name_tc: str) -> int:
    """
    0 = hk_glass (CBD skyscrapers, commercial towers, hotels, modern malls)
    1 = hk_tonglau (historic Kowloon/HK Island mid-rises, shophouses, older urban blocks)
    2 = hk_hblock (public housing estates / residential towers)
    3 = hk_industrial (Kwai Chung, Kwun Tong, Tuen Mun, Tsuen Wan, Airport cargo/hangars)
    """
    n_up = (name_en or "").upper()
    n_tc = name_tc or ""
    if any(k in n_up for k in ("INDUSTRIAL", "FACTORY", "GODOWN", "WAREHOUSE", "CARGO", "TERMINAL", "CONTAINER", "POWER", "DEPOT")) or any(
        k in n_tc for k in ("工業", "工廠", "貨倉", "貨櫃", "碼頭", "機庫", "車廠")
    ):
        return 3
    if any(k in n_up for k in ("HOUSE", "ESTATE", "COURT", "GARDEN", "MANSION")) and any(
        k in n_tc for k in ("邨", "樓", "苑", "居")
    ):
        if height >= 42:
            return 2
    if any(k in n_up for k in ("TOWER", "CENTRE", "CENTER", "PLAZA", "FINANCIAL", "BANK", "EXCHANGE", "HOTEL", "COMMERCIAL", "PACIFIC")) or any(
        k in n_tc for k in ("中心", "廣場", "銀行", "金融", "酒店", "商場", "大廈")
    ):
        if height >= 50:
            return 0
    # Geographic + height fallback
    # Kwai Chung / Tsuen Wan / Tuen Mun industrial belts
    if (-5500 <= wx <= -2200 and -7800 <= wz <= -4200) or (-21000 <= wx <= -16500 and -14000 <= wz <= -10000):
        return 3 if height < 48 else 2
    # Central / Admiralty / Wan Chai / Causeway Bay / TST / West Kowloon high-rise core
    if height >= 68:
        return 0
    if height <= 28:
        return 1
    # Mid-height residential / commercial blend
    return 2 if (int(abs(wx * 7 + wz * 13)) % 3 == 0) else 1


def build_fetch_tiles():
    """
    Defines bounding boxes (in HK1980 meters) covering:
      - Full Hong Kong Island (Kennedy Town -> Chai Wan, North Shore -> Aberdeen/Peak)
      - Full Kowloon + Kwai Chung + Tsing Yi + Tsuen Wan
      - All 6 Specified NT Districts (Sha Tin, Tuen Mun, Yuen Long, Hung Shui Kiu, Lau Fau Shan, North District)
      - Chek Lap Kok Airport + Tung Chung + Tai O
    """
    zones = [
        # (name, minE, maxE, minN, maxN, step)
        ("hk_island_north", 830500, 844500, 813000, 817500, 2000),
        ("hk_island_south", 832000, 843000, 809000, 813000, 2500),
        ("kowloon_full", 831500, 843500, 817500, 823500, 2000),
        ("kwaichung_tsuenwan", 827500, 833500, 820000, 826000, 2000),
        ("nt_shatin", 835500, 841500, 825500, 830500, 2500),
        ("nt_tuenmun", 813500, 818500, 826000, 831000, 2500),
        ("nt_yuenlong_hsk", 816500, 823500, 831000, 835500, 2500),
        ("nt_laufausan", 815500, 818500, 835500, 838000, 2500),
        ("nt_north", 829500, 834500, 838000, 841500, 2500),
        ("lantau_airport_taio", 803000, 814500, 812500, 820500, 3000),
    ]
    tiles = []
    for zname, e0, e1, n0, n1, step in zones:
        e = e0
        while e < e1:
            n = n0
            while n < n1:
                tiles.append((zname, e, min(e + step, e1), n, min(n + step, n1)))
                n += step
            e += step
    return tiles


def fetch_tile(tile):
    zname, e0, e1, n0, n1 = tile
    key = f"{zname}_{e0}_{n0}_{e1}_{n1}"
    cache_path = os.path.join(TILE_CACHE_DIR, f"{key}.json")
    if os.path.exists(cache_path) and os.path.getsize(cache_path) > 20:
        return cache_path, True

    lon0, lat0, _ = tx_hk80_to_wgs.TransformPoint(e0, n0)
    lon1, lat1, _ = tx_hk80_to_wgs.TransformPoint(e1, n1)
    min_lat, max_lat = min(lat0, lat1), max(lat0, lat1)
    min_lon, max_lon = min(lon0, lon1), max(lon0, lon1)

    params = urllib.parse.urlencode(
        {
            "service": "WFS",
            "version": "2.0.0",
            "request": "GetFeature",
            "typeNames": "csdi:Building",
            "outputFormat": "GEOJSON",
            "bbox": f"{min_lat:.6f},{min_lon:.6f},{max_lat:.6f},{max_lon:.6f},urn:ogc:def:crs:EPSG::4326",
        }
    )
    url = f"{WFS_URL}?{params}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "NeonTriangleOpenDataBaker/1.0"})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
            if data.startswith(b"{"):
                with open(cache_path, "wb") as f:
                    f.write(data)
                return cache_path, False
        except Exception as ex:
            if attempt == 2:
                print(f"[WARN] Tile {key} failed: {ex}")
                return None, False
            time.sleep(1.0 + attempt)
    return None, False


def load_all_roads():
    """Extracts ALL 36,650 real HK road centerlines from Transport Dept RdNet_IRNP.gdb."""
    ds = ogr.Open(GDB_PATH)
    lyr = ds.GetLayerByName("CENTERLINE")
    chunk_roads = defaultdict(list)
    chunk_land = defaultdict(set)
    total_segs = 0

    for feat in lyr:
        geom = feat.GetGeometryRef()
        if geom is None:
            continue
        ename = (feat.GetField("STREET_ENAME") or "").strip()
        cname = (feat.GetField("STREET_CNAME") or "").strip()
        elev = int(feat.GetField("ELEVATION") or 0)
        route_num = feat.GetField("ROUTE_NUM")
        travel_dir = int(feat.GetField("TRAVEL_DIRECTION") or 0)

        is_highway = 1 if (route_num is not None and int(route_num) > 0) else 0
        en_up = ename.upper()
        if any(k in en_up for k in ("EXPRESSWAY", "HIGHWAY", "CORRIDOR", "BYPASS", "BRIDGE", "TUNNEL", "CROSSING", "CONNAUGHT", "GLOUCESTER", "NATHAN", "HENNESSY", "ARGYLE", "QUEENSWAY")):
            is_highway = 1

        # Determine realistic road width in decimeters
        if any(k in en_up for k in ("EXPRESSWAY", "HIGHWAY", "CORRIDOR", "CONNAUGHT", "GLOUCESTER", "TSING MA", "STONECUTTERS", "HONG KONG-ZHUHAI", "TUEN MUN ROAD", "TOLO HIGHWAY")):
            width_dm = 180  # 18m arterial/expressway
        elif is_highway or any(k in en_up for k in ("ROAD", "AVENUE", "BOULEVARD", "PARADE", "WATERFRONT")):
            width_dm = 130  # 13m major road
        else:
            width_dm = 85   # 8.5m street/lane

        is_water_crossing = any(
            k in en_up
            for k in (
                "CROSS-HARBOUR TUNNEL",
                "WESTERN HARBOUR CROSSING",
                "EASTERN HARBOUR CROSSING",
                "TSING MA BRIDGE",
                "TING KAU BRIDGE",
                "STONECUTTERS BRIDGE",
                "KAP SHUI MUN BRIDGE",
                "HONG KONG-ZHUHAI-MACAO",
                "TSEUNG KWAN O CROSS BAY",
                "ABERDEEN PRAYA",
            )
        )

        flags = (1 if is_highway else 0) | (2 if travel_dir in (1, 2) else 0)
        label = f"{cname}|{ename}" if (cname or ename) else ""

        gtype = geom.GetGeometryType() & 0xFF
        lines = []
        if gtype == ogr.wkbLineString:
            lines.append([geom.GetPoint_2D(i) for i in range(geom.GetPointCount())])
        elif gtype == ogr.wkbMultiLineString:
            for gidx in range(geom.GetGeometryCount()):
                sub = geom.GetGeometryRef(gidx)
                lines.append([sub.GetPoint_2D(i) for i in range(sub.GetPointCount())])

        for raw_pts in lines:
            if len(raw_pts) < 2:
                continue
            wpts = [hk80_to_world(p[0], p[1]) for p in raw_pts]
            wpts = simplify_line(wpts, tol=1.4)
            if len(wpts) < 2:
                continue

            # Assign to chunk of midpoint (and also touch endpoints' chunks if crossing border)
            mid = wpts[len(wpts) // 2]
            cx = math.floor(mid[0] / CHUNK_SIZE)
            cz = math.floor(mid[1] / CHUNK_SIZE)

            # Skip far remote outlying islands only if outside 40km box
            if abs(cx) > 70 or abs(cz) > 65:
                continue

            chunk_roads[(cx, cz)].append((label, width_dm, elev, flags, wpts))
            total_segs += 1

            # Stamp urban land cells around ground-level non-crossing roads
            if elev == 0 and not is_water_crossing:
                for i in range(len(wpts) - 1):
                    x0, z0 = wpts[i]
                    x1, z1 = wpts[i + 1]
                    dist = math.hypot(x1 - x0, z1 - z0)
                    steps = max(1, int(dist / 20.0))
                    for s in range(steps + 1):
                        t = s / steps
                        px = x0 + (x1 - x0) * t
                        pz = z0 + (z1 - z0) * t
                        pcx = math.floor(px / CHUNK_SIZE)
                        pcz = math.floor(pz / CHUNK_SIZE)
                        gx = int((px - pcx * CHUNK_SIZE) / LAND_CELL_RES)
                        gz = int((pz - pcz * CHUNK_SIZE) / LAND_CELL_RES)
                        for ox in (-1, 0, 1):
                            for oz in (-1, 0, 1):
                                ngx, ngz = gx + ox, gz + oz
                                tcx, tcz = pcx, pcz
                                if ngx < 0:
                                    ngx += 20
                                    tcx -= 1
                                elif ngx >= 20:
                                    ngx -= 20
                                    tcx += 1
                                if ngz < 0:
                                    ngz += 20
                                    tcz -= 1
                                elif ngz >= 20:
                                    ngz -= 20
                                    tcz += 1
                                chunk_land[(tcx, tcz)].add((ngx, ngz))

    return chunk_roads, chunk_land, total_segs


def load_buildings_into_chunks(tile_paths, chunk_land):
    chunk_bldgs = defaultdict(list)
    seen_ids = set()
    total_bldgs = 0

    for path in tile_paths:
        if not path:
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                fc = json.load(f)
        except Exception:
            continue

        for feat in fc.get("features", []):
            props = feat.get("properties") or {}
            bid = props.get("BuildingID") or props.get("OBJECTID")
            if bid in seen_ids:
                continue
            seen_ids.add(bid)

            geom = feat.get("geometry")
            if not geom:
                continue
            gtype = geom.get("type")
            coords = geom.get("coordinates")
            if not coords:
                continue

            rings = []
            if gtype == "Polygon":
                rings.append(coords[0])
            elif gtype == "MultiPolygon":
                for poly in coords:
                    if poly and poly[0]:
                        rings.append(poly[0])
            else:
                continue

            base_h = props.get("BaseHeight")
            top_h = props.get("TopHeight")
            storeys = props.get("Storeys")
            try:
                bh = float(base_h) if base_h is not None else 0.0
                th = float(top_h) if top_h is not None else (bh + float(storeys or 5) * 3.4)
            except (TypeError, ValueError):
                bh, th = 0.0, 18.0

            height = max(5.0, min(490.0, th - bh))
            name_tc = (props.get("BuildingNameTC") or "").strip()
            name_en = (props.get("BuildingNameEN") or "").strip()
            label = f"{name_tc}|{name_en}" if (name_tc or name_en) else ""

            for ring in rings:
                if len(ring) < 3:
                    continue
                wpts = []
                for pt in ring:
                    e, n, _ = tx_wgs_to_hk80.TransformPoint(pt[0], pt[1])
                    wpts.append(hk80_to_world(e, n))
                wpts = simplify_ring(wpts, tol=0.9, max_pts=14)
                if len(wpts) < 3:
                    continue

                # Compute centroid & quick area check (skip tiny 2m sheds)
                cx_sum = sum(p[0] for p in wpts) / len(wpts)
                cz_sum = sum(p[1] for p in wpts) / len(wpts)
                minx = min(p[0] for p in wpts)
                maxx = max(p[0] for p in wpts)
                minz = min(p[1] for p in wpts)
                maxz = max(p[1] for p in wpts)
                if (maxx - minx) < 4.0 and (maxz - minz) < 4.0:
                    continue

                chx = math.floor(cx_sum / CHUNK_SIZE)
                chz = math.floor(cz_sum / CHUNK_SIZE)
                style = classify_building_style(cx_sum, cz_sum, height, name_en, name_tc)

                chunk_bldgs[(chx, chz)].append((style, 0, int(round(height * 10)), label, wpts))
                total_bldgs += 1

                # Stamp land cells under building
                gx0 = max(0, int((minx - chx * CHUNK_SIZE) / LAND_CELL_RES))
                gx1 = min(19, int((maxx - chx * CHUNK_SIZE) / LAND_CELL_RES))
                gz0 = max(0, int((minz - chz * CHUNK_SIZE) / LAND_CELL_RES))
                gz1 = min(19, int((maxz - chz * CHUNK_SIZE) / LAND_CELL_RES))
                for gx in range(gx0, gx1 + 1):
                    for gz in range(gz0, gz1 + 1):
                        chunk_land[(chx, chz)].add((gx, gz))

    return chunk_bldgs, total_bldgs


def write_chunk_bin(cx: int, cz: int, roads, bldgs, land_cells):
    origin_x = cx * CHUNK_SIZE
    origin_z = cz * CHUNK_SIZE

    # Build deduplicated string table for street & landmark names
    str_to_idx = {}
    strings = []

    def intern(s: str) -> int:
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

    # Pre-intern all strings
    enc_roads = []
    for label, width_dm, elev, flags, wpts in roads:
        nidx = intern(label)
        pts_dm = []
        for wx, wz in wpts:
            dx = max(-32000, min(32000, int(round((wx - origin_x) * 10))))
            dz = max(-32000, min(32000, int(round((wz - origin_z) * 10))))
            pts_dm.append((dx, dz))
        if len(pts_dm) >= 2:
            enc_roads.append((nidx, min(255, width_dm), max(-120, min(120, elev)), flags, pts_dm))

    enc_bldgs = []
    for style, base_dm, height_dm, label, wpts in bldgs:
        # Only intern names of notable taller buildings (>= 28m) to keep string tables super compact
        nidx = intern(label) if (label and height_dm >= 280) else 0xFFFF
        pts_dm = []
        for wx, wz in wpts:
            dx = max(-32000, min(32000, int(round((wx - origin_x) * 10))))
            dz = max(-32000, min(32000, int(round((wz - origin_z) * 10))))
            pts_dm.append((dx, dz))
        if len(pts_dm) >= 3:
            enc_bldgs.append((style, base_dm, min(65000, height_dm), nidx, pts_dm))

    buf = bytearray()
    # Header: magic (4), version (2), cx (2), cz (2), roadCount (2), bldgCount (2), landCount (2), strCount (2)
    buf += struct.pack(
        "<IHhhHHHH",
        0x4B48544E,  # 'NTHK'
        1,
        cx,
        cz,
        len(enc_roads),
        len(enc_bldgs),
        len(land_cells),
        len(strings),
    )

    # String table
    for s in strings:
        raw = s.encode("utf-8")[:250]
        buf += struct.pack("<B", len(raw))
        buf += raw

    # Roads
    for nidx, width_dm, elev, flags, pts_dm in enc_roads:
        buf += struct.pack("<HBbBH", nidx, width_dm, elev, flags, len(pts_dm))
        for dx, dz in pts_dm:
            buf += struct.pack("<hh", dx, dz)

    # Buildings
    for style, base_dm, height_dm, nidx, pts_dm in enc_bldgs:
        buf += struct.pack("<BhHHB", style, base_dm, height_dm, nidx, len(pts_dm))
        for dx, dz in pts_dm:
            buf += struct.pack("<hh", dx, dz)

    # Land cells (25m x 25m mask)
    for gx, gz in sorted(land_cells):
        buf += struct.pack("<BB", gx, gz)

    out_path = os.path.join(OUT_DIR, f"c_{cx}_{cz}.bin")
    with open(out_path, "wb") as f:
        f.write(buf)
    return len(buf)


def main():
    t0 = time.time()
    os.makedirs(TILE_CACHE_DIR, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    # Clean old chunks
    for fn in os.listdir(OUT_DIR):
        if fn.endswith(".bin") or fn == "manifest.json":
            os.remove(os.path.join(OUT_DIR, fn))

    print("[1/3] Parsing ALL 36,650 real Hong Kong road centerlines from Transport Dept RdNet_IRNP.gdb...")
    chunk_roads, chunk_land, total_roads = load_all_roads()
    print(f"      -> Extracted {total_roads:,} real HK road segments across {len(chunk_roads):,} chunks ({time.time()-t0:.1f}s)")

    tiles = build_fetch_tiles()
    print(f"[2/3] Fetching real LandsD CSDI buildings across {len(tiles)} HK tiles (parallel x8, cached)...")
    t1 = time.time()
    tile_paths = []
    cached = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
        for path, from_cache in ex.map(fetch_tile, tiles):
            if path:
                tile_paths.append(path)
                if from_cache:
                    cached += 1
    print(f"      -> Fetched {len(tile_paths)}/{len(tiles)} tiles ({cached} cached) in {time.time()-t1:.1f}s")

    t2 = time.time()
    chunk_bldgs, total_bldgs = load_buildings_into_chunks(tile_paths, chunk_land)
    print(f"      -> Parsed {total_bldgs:,} real 1:1 HK buildings across {len(chunk_bldgs):,} chunks ({time.time()-t2:.1f}s)")

    print("[3/3] Packing compact binary spatial grid chunks into public/hk-grid/ ...")
    all_keys = sorted(set(chunk_roads.keys()) | set(chunk_bldgs.keys()))
    total_bytes = 0
    manifest_chunks = []
    for cx, cz in all_keys:
        roads = chunk_roads.get((cx, cz), [])
        bldgs = chunk_bldgs.get((cx, cz), [])
        land = chunk_land.get((cx, cz), set())
        if not roads and not bldgs:
            continue
        sz = write_chunk_bin(cx, cz, roads, bldgs, land)
        total_bytes += sz
        manifest_chunks.append(f"{cx}_{cz}")

    manifest = {
        "version": 1,
        "originE": ORIGIN_E,
        "originN": ORIGIN_N,
        "chunkSize": CHUNK_SIZE,
        "landCellRes": LAND_CELL_RES,
        "stats": {
            "chunks": len(manifest_chunks),
            "roads": total_roads,
            "buildings": total_bldgs,
            "totalKB": round(total_bytes / 1024, 1),
        },
        "attribution": "Hong Kong Road Network v2 (Transport Department) & 3D Building Footprints/Heights (Lands Department CSDI), HKSAR Government Open Data (data.gov.hk)",
        "chunks": manifest_chunks,
    }
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))

    print(
        f"DONE! Baked {len(manifest_chunks)} chunks | {total_roads:,} real roads | "
        f"{total_bldgs:,} real HK buildings | {total_bytes / (1024*1024):.2f} MB total in {time.time()-t0:.1f}s!"
    )


if __name__ == "__main__":
    main()
