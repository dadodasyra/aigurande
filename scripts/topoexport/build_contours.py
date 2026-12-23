"""Build a light contour-line GeoJSON (WGS84) around the camp from a topoexport
'courbes_de_niveau' GeoJSON in Lambert-93 (EPSG:2154).

usage: python3 -I build_contours.py <in.geojson> <out.geojson> [step_m=1] [radius_m=500]
"""
import json, math, sys

CAMP = (7.3973128, 48.3516708)  # lon, lat

# --- Lambert-93 (LCC 2SP, GRS80) inverse ---------------------------------
A = 6378137.0
F = 1 / 298.257222101
E = math.sqrt(2 * F - F * F)
LAT1, LAT2, LAT0, LON0 = map(math.radians, (49.0, 44.0, 46.5, 3.0))
X0, Y0 = 700000.0, 6600000.0

def _m(phi): return math.cos(phi) / math.sqrt(1 - (E * math.sin(phi)) ** 2)
def _t(phi):
    s = E * math.sin(phi)
    return math.tan(math.pi / 4 - phi / 2) / ((1 - s) / (1 + s)) ** (E / 2)

N = (math.log(_m(LAT1)) - math.log(_m(LAT2))) / (math.log(_t(LAT1)) - math.log(_t(LAT2)))
FF = _m(LAT1) / (N * _t(LAT1) ** N)
R0 = A * FF * _t(LAT0) ** N

def l93_to_wgs(x, y):
    dx, dy = x - X0, R0 - (y - Y0)
    r = math.copysign(math.hypot(dx, dy), N)
    t = (r / (A * FF)) ** (1 / N)
    theta = math.atan2(dx, dy)
    phi = math.pi / 2 - 2 * math.atan(t)
    for _ in range(15):
        s = E * math.sin(phi)
        phi = math.pi / 2 - 2 * math.atan(t * ((1 - s) / (1 + s)) ** (E / 2))
    return math.degrees(theta / N + LON0), math.degrees(phi)

# --- local metric frame around the camp -----------------------------------
KX = math.cos(math.radians(CAMP[1])) * 111320.0
KY = 110540.0
def to_local(lon, lat): return ((lon - CAMP[0]) * KX, (lat - CAMP[1]) * KY)

def dp(pts, tol):
    """Douglas-Peucker on [(x,y,lon,lat)] using x,y in metres."""
    if len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i][0], pts[i][1]; bx, by = pts[j][0], pts[j][1]
        dx, dy = bx - ax, by - ay; L = math.hypot(dx, dy)
        best, bi = -1, -1
        for k in range(i + 1, j):
            px, py = pts[k][0], pts[k][1]
            d = abs(dy * (px - ax) - dx * (py - ay)) / L if L else math.hypot(px - ax, py - ay)
            if d > best: best, bi = d, k
        if best > tol:
            keep[bi] = True; stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]

def main():
    src, dst = sys.argv[1], sys.argv[2]
    step = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
    radius = float(sys.argv[4]) if len(sys.argv) > 4 else 500.0
    tol = 0.5  # metres
    j = json.load(open(src))
    crs = (j.get("crs") or {}).get("properties", {}).get("name", "")
    assert "2154" in crs, crs
    by_elev = {}
    n_in = n_pts_out = 0
    for f in j["features"]:
        e = f["properties"]["elevation"]
        q = round(e / step) * step
        if abs(e - q) > 1e-6: continue          # drop the 0.1 m intermediate lines
        n_in += 1
        g = f["geometry"]
        lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for line in lines:
            pts = []
            for c in line:
                lon, lat = l93_to_wgs(c[0], c[1])
                x, y = to_local(lon, lat)
                pts.append((x, y, lon, lat, math.hypot(x, y) <= radius))
            # split into runs inside the circle (keep one point beyond each end so lines reach the edge)
            run = []
            for k, p in enumerate(pts):
                if p[4] or (k + 1 < len(pts) and pts[k + 1][4]) or (k > 0 and pts[k - 1][4]):
                    run.append(p)
                elif run:
                    by_elev.setdefault(round(q, 1), []).append(run); run = []
            if run: by_elev.setdefault(round(q, 1), []).append(run)
    feats = []
    for e in sorted(by_elev):
        parts = []
        for run in by_elev[e]:
            s = dp(run, tol)
            if len(s) < 2: continue
            parts.append([[round(p[2], 6), round(p[3], 6)] for p in s])
            n_pts_out += len(s)
        if parts:
            ei = int(round(e)) if step >= 1 else e
            feats.append({"type": "Feature", "properties": {"e": ei},
                          "geometry": {"type": "MultiLineString", "coordinates": parts}})
    json.dump({"type": "FeatureCollection", "features": feats}, open(dst, "w"), separators=(",", ":"))
    el = [f["properties"]["e"] for f in feats]
    print(f"kept {n_in} source lines at {step} m step -> {len(feats)} levels ({min(el)}..{max(el)} m), {n_pts_out} points")

if __name__ == "__main__":
    main()
