"""Build the data for the 3D view from a topoexport.com folder (Lambert-93).

Square of +-HALF m around the camp, in the same local frame as the slope raster:
  x = (lon - LON0) * M_LON (east), y = (lat - LAT0) * M_LAT (north).

Outputs (in <outdir>):
  terrain.bin    uint16 little-endian, N*N heights, row 0 = north, z = zBase + v / zScale
  satellite.jpg  satellite photo resampled to the square (row 0 = north)
  vectors.json   buildings, trees, roads, streams, water, hedges in local metres
  meta.json      grid / frame constants

usage: python3 -I build_3d.py <topoexport dir> <outdir>
"""
import json, math, os, sys, importlib.util
import numpy as np
from scipy import ndimage
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("bc", os.path.join(here, "build_contours.py"))
bc = importlib.util.module_from_spec(spec); spec.loader.exec_module(bc)

LON0, LAT0 = bc.CAMP
HALF = 500.0
STEP = 2.0                 # terrain grid spacing (m)
N = int(round(2 * HALF / STEP)) + 1
TEX = 2048
Z_SCALE = 50               # 2 cm resolution

a_, e2 = 6378137.0, 0.00669438002290
phi = math.radians(LAT0)
w = math.sqrt(1 - e2 * math.sin(phi) ** 2)
M_LAT = math.pi / 180 * a_ * (1 - e2) / w ** 3
M_LON = math.pi / 180 * a_ * math.cos(phi) / w

def l93_to_local(X, Y):
    lon, lat = bc.l93_to_wgs(X, Y)
    return (lon - LON0) * M_LON, (lat - LAT0) * M_LAT

# vectorised forward Lambert-93 (for resampling the satellite image)
def wgs_to_l93(lon, lat):
    phi = np.radians(lat); s = bc.E * np.sin(phi)
    t = np.tan(np.pi / 4 - phi / 2) / ((1 - s) / (1 + s)) ** (bc.E / 2)
    r = bc.A * bc.FF * t ** bc.N
    th = bc.N * (np.radians(lon) - bc.LON0)
    return bc.X0 + r * np.sin(th), bc.Y0 + bc.R0 - r * np.cos(th)

def load(d, name):
    j = json.load(open(os.path.join(d, name)))
    assert "2154" in j["crs"]["properties"]["name"], name
    return j["features"]

def inside(x, y, m=0.0): return abs(x) <= HALF + m and abs(y) <= HALF + m

def r1(v): return round(v, 1)

def lines_local(geom, margin=20.0):
    """LineString/MultiLineString -> list of local polylines clipped (loosely) to the square."""
    out = []
    parts = [geom["coordinates"]] if geom["type"] == "LineString" else geom["coordinates"]
    for part in parts:
        cur = []
        for c in part:
            x, y = l93_to_local(c[0], c[1])
            if inside(x, y, margin): cur.append([r1(x), r1(y)])
            elif cur:
                if len(cur) > 1: out.append(cur)
                cur = []
        if len(cur) > 1: out.append(cur)
    return out

def polys_local(geom):
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    out = []
    for pg in polys:
        rings = [[[r1(v) for v in l93_to_local(c[0], c[1])] for c in ring] for ring in pg]
        if any(inside(x, y, 50) for x, y in rings[0]): out.append(rings)
    return out

def main():
    src, outdir = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)

    # ---------- terrain from the 0.1 m contours ----------
    xs, ys, zs = [], [], []
    for f in load(src, "courbes_de_niveau_RGE Alti®_1m_IGN.geojson"):
        z = f["properties"]["elevation"]
        g = f["geometry"]
        for line in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]):
            prev = None
            for c in line:
                x, y = l93_to_local(c[0], c[1])
                if prev is not None:
                    d = math.hypot(x - prev[0], y - prev[1]); n = int(d / 0.5)
                    for k in range(1, n):
                        t = k / n; xs.append(prev[0] + t * (x - prev[0])); ys.append(prev[1] + t * (y - prev[1])); zs.append(z)
                xs.append(x); ys.append(y); zs.append(z); prev = (x, y)
    xs, ys, zs = map(np.array, (xs, ys, zs))
    col = np.round((xs + HALF) / STEP).astype(int)
    row = np.round((HALF - ys) / STEP).astype(int)
    ok = (col >= 0) & (col < N) & (row >= 0) & (row < N)
    s = np.zeros((N, N)); c = np.zeros((N, N))
    np.add.at(s, (row[ok], col[ok]), zs[ok]); np.add.at(c, (row[ok], col[ok]), 1)
    dem = np.where(c > 0, s / np.maximum(c, 1), np.nan)
    miss = np.isnan(dem)
    _, (ri, ci) = ndimage.distance_transform_edt(miss, return_indices=True)
    dem = ndimage.gaussian_filter(dem[ri, ci], 0.8)
    z_base = math.floor(dem.min())
    q = np.clip(np.round((dem - z_base) * Z_SCALE), 0, 65535).astype("<u2")
    q.tofile(os.path.join(outdir, "terrain.bin"))
    print(f"terrain {N}x{N}, {miss.mean()*100:.1f}% filled, z {dem.min():.1f}..{dem.max():.1f}")

    # ---------- satellite resampled to the square ----------
    frame = load(src, "cadre.geojson")[0]["geometry"]["coordinates"]
    fx = [p[0] for p in frame]; fy = [p[1] for p in frame]
    X0f, X1f, Y0f, Y1f = min(fx), max(fx), min(fy), max(fy)
    sat = np.asarray(Image.open(os.path.join(src, "topoexport_2D_satellite.jpeg")).convert("RGB"), dtype=np.float32)
    H, W = sat.shape[:2]
    jj, ii = np.meshgrid(np.arange(TEX), np.arange(TEX))
    lx = -HALF + (jj + 0.5) * (2 * HALF / TEX)
    ly = HALF - (ii + 0.5) * (2 * HALF / TEX)
    X, Y = wgs_to_l93(LON0 + lx / M_LON, LAT0 + ly / M_LAT)
    u = (X - X0f) / (X1f - X0f) * W - 0.5
    v = (Y1f - Y) / (Y1f - Y0f) * H - 0.5
    out = np.dstack([ndimage.map_coordinates(sat[..., k], [v, u], order=1, mode="nearest") for k in range(3)])
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(os.path.join(outdir, "satellite.jpg"), quality=82, optimize=True, progressive=True)
    print("satellite", TEX, "px, src", W, "x", H)

    # ---------- vectors ----------
    vec = {}
    vec["buildings"] = []
    for f in load(src, "batiments_2d_Parcellaire Express (PCI)_IGN.geojson"):
        for rings in polys_local(f["geometry"]):
            vec["buildings"].append({"h": f["properties"].get("height") or 4.0, "rings": rings})
    t = []
    for f in load(src, "arbres_AI-processed from IGN LiDAR HD_TPX.geojson"):
        c = f["geometry"]["coordinates"]; x, y = l93_to_local(c[0], c[1])
        if inside(x, y):
            t += [r1(x), r1(y), round(f["properties"]["height"], 1), round(f["properties"]["crown_diameter"], 1)]
    vec["trees"] = t
    vec["roads"] = []
    for f in load(src, "routes_BD TOPO®_IGN.geojson"):
        for line in lines_local(f["geometry"]):
            vec["roads"].append({"w": f["properties"].get("width") or 3.0, "t": f["properties"].get("type", ""), "p": line})
    vec["streams"] = [l for f in load(src, "cours_d_eau_BD TOPO®_IGN_2.geojson") for l in lines_local(f["geometry"])]
    vec["water"] = [p for f in load(src, "cours_d_eau_BD TOPO®_IGN_0.geojson") for p in polys_local(f["geometry"])]
    vec["hedges"] = [l for f in load(src, "haies_AI-processed from IGN LiDAR HD_TPX.geojson") for l in lines_local(f["geometry"], 0)]
    json.dump(vec, open(os.path.join(outdir, "vectors.json"), "w"), separators=(",", ":"))
    print(f"buildings {len(vec['buildings'])}, trees {len(t)//4}, roads {len(vec['roads'])}, streams {len(vec['streams'])}, water {len(vec['water'])}, hedges {len(vec['hedges'])}")

    meta = {"half": HALF, "n": N, "step": STEP, "zBase": z_base, "zScale": Z_SCALE,
            "lon0": LON0, "lat0": LAT0, "mLon": M_LON, "mLat": M_LAT,
            "source": "topoexport.com (IGN RGE Alti, BD TOPO, PCI, LiDAR HD/TPX, satellite)"}
    json.dump(meta, open(os.path.join(outdir, "meta.json"), "w"))

if __name__ == "__main__":
    main()
