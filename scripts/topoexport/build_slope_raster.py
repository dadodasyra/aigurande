"""Continuous slope map (image overlay) from topoexport contour lines.

The export's contours are every 0.1 m, dense enough to rebuild a 1 m DEM:
vertices (densified to <=0.5 m) are binned on a regular lon/lat grid (~1 m),
gaps are filled with the nearest value, the DEM is lightly smoothed, slope is
taken from its gradient, and coloured green (flat) -> yellow -> red (steep).

usage: python3 -I build_slope_raster.py <courbes.geojson> <out.webp> <out-meta.json>
"""
import json, math, sys, os, importlib.util
import numpy as np
from scipy import ndimage
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("bc", os.path.join(here, "build_contours.py"))
bc = importlib.util.module_from_spec(spec); spec.loader.exec_module(bc)

LON0, LAT0 = bc.CAMP
R_OUT = 500.0          # visible radius (m)
PAD = 30.0             # extra DEM margin so the gradient is valid at the edge
CELL = 1.0             # metres
MAX_DEG = 20.0         # default red at and above this (client can change it)
ALPHA = 0.6
FEATHER = 8.0          # m, soft edge of the circle

# precise metres per degree (GRS80) at the camp latitude
a, e2 = 6378137.0, 0.00669438002290
phi = math.radians(LAT0)
w = math.sqrt(1 - e2 * math.sin(phi) ** 2)
M_LAT = math.pi / 180 * a * (1 - e2) / w ** 3
M_LON = math.pi / 180 * a * math.cos(phi) / w

def main():
    src, out_img, out_meta = sys.argv[1:4]
    j = json.load(open(src))
    assert "2154" in j["crs"]["properties"]["name"]
    xs, ys, zs = [], [], []
    for f in j["features"]:
        z = f["properties"]["elevation"]
        g = f["geometry"]
        for line in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]):
            prev = None
            for c in line:
                lon, lat = bc.l93_to_wgs(c[0], c[1])
                x, y = (lon - LON0) * M_LON, (lat - LAT0) * M_LAT
                if prev is not None:
                    d = math.hypot(x - prev[0], y - prev[1])
                    n = int(d / 0.5)
                    for k in range(1, n):
                        t = k / n
                        xs.append(prev[0] + t * (x - prev[0])); ys.append(prev[1] + t * (y - prev[1])); zs.append(z)
                xs.append(x); ys.append(y); zs.append(z)
                prev = (x, y)
    xs, ys, zs = np.array(xs), np.array(ys), np.array(zs)
    print(f"{len(xs)} DEM samples, elevation {zs.min():.1f}..{zs.max():.1f} m")

    half = R_OUT + PAD
    n = int(round(2 * half / CELL))
    ix = np.floor((xs + half) / CELL).astype(int)
    iy = np.floor((half - ys) / CELL).astype(int)          # row 0 = north
    ok = (ix >= 0) & (ix < n) & (iy >= 0) & (iy < n)
    ix, iy, zz = ix[ok], iy[ok], zs[ok]
    s = np.zeros((n, n)); c = np.zeros((n, n))
    np.add.at(s, (iy, ix), zz); np.add.at(c, (iy, ix), 1)
    dem = np.where(c > 0, s / np.maximum(c, 1), np.nan)
    missing = np.isnan(dem)
    print(f"grid {n}x{n}, empty cells {missing.mean() * 100:.1f}% (filled from nearest)")
    _, (ri, ci) = ndimage.distance_transform_edt(missing, return_indices=True)
    dem = dem[ri, ci]
    dem = ndimage.gaussian_filter(dem, 1.5)

    gy, gx = np.gradient(dem, CELL)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    slope = ndimage.gaussian_filter(slope, 2.0)

    # colour: hue 120 (green) -> 0 (red), continuous
    t = np.clip(slope / MAX_DEG, 0, 1)
    h = (120 * (1 - t)) / 60.0                       # 0..2 sectors (red..green)
    S, Lg = 0.85, 0.40 + 0.08 * np.sin(np.pi * t)
    C = (1 - np.abs(2 * Lg - 1)) * S
    X = C * (1 - np.abs(h % 2 - 1))
    m = Lg - C / 2
    r = np.where(h < 1, C, X) + m
    g = np.where(h < 1, X, C) + m
    b = m
    yy, xx = np.mgrid[0:n, 0:n]
    px = (xx + 0.5) * CELL - half; py = half - (yy + 0.5) * CELL
    dist = np.hypot(px, py)
    alpha = ALPHA * np.clip((R_OUT - dist) / FEATHER, 0, 1)
    rgba = np.dstack([r, g, np.broadcast_to(b, r.shape), alpha])
    rgba = (np.clip(rgba, 0, 1) * 255).round().astype(np.uint8)
    # crop the padding: image covers exactly [-R_OUT, R_OUT]
    p = int(round(PAD / CELL))
    rgba = rgba[p:n - p, p:n - p]
    Image.fromarray(rgba, "RGBA").save(out_img, "WEBP", quality=82, method=6)
    if len(sys.argv) > 4:
        # raw slope for client-side colouring: grey = degrees * 4 (0.25 deg steps, 63.75 deg max), opaque, lossless
        raw = np.clip(np.round(slope[p:n - p, p:n - p] * 4), 0, 255).astype(np.uint8)
        Image.fromarray(raw, "L").save(sys.argv[4], "PNG", optimize=True)

    bounds = [[LAT0 - R_OUT / M_LAT, LON0 - R_OUT / M_LON], [LAT0 + R_OUT / M_LAT, LON0 + R_OUT / M_LON]]
    inside = slope[p:n - p, p:n - p][dist[p:n - p, p:n - p] <= R_OUT]
    meta = {"bounds": [[round(v, 7) for v in bb] for bb in bounds], "maxDeg": MAX_DEG, "degScale": 4, "featherPx": FEATHER / CELL,
            "source": "topoexport.com, IGN RGE Alti 1 m contours"}
    json.dump(meta, open(out_meta, "w"))
    q = np.percentile(inside, [5, 25, 50, 75, 95, 99])
    print("slope deg p5/25/50/75/95/99:", " ".join(f"{v:.1f}" for v in q), "max", f"{inside.max():.1f}")
    print("image", rgba.shape, "bounds", meta["bounds"])

if __name__ == "__main__":
    main()
