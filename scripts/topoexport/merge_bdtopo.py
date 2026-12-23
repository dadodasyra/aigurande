"""Replace the placeholder PCI buildings in vectors.json with IGN BD TOPO buildings
(real ground / gutter / ridge altitudes, floors, usage).

Fetch the BD TOPO layer first (public IGN Géoplateforme WFS), e.g.:
  curl -o batiment.json "https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:batiment&BBOX=48.3462,7.3892,48.3570,7.4090,urn:ogc:def:crs:EPSG::4326&OUTPUTFORMAT=application/json&COUNT=500"

usage: python3 -I merge_bdtopo.py <batiment.json (WGS84)> <vectors.json> <meta.json>
PCI buildings that no BD TOPO building overlaps are kept (flagged src=pci).
"""
import json, sys

def main():
    bd, vec_p, meta_p = sys.argv[1:4]
    meta = json.load(open(meta_p))
    vec = json.load(open(vec_p))
    loc = lambda lon, lat: [round((lon - meta["lon0"]) * meta["mLon"], 2), round((lat - meta["lat0"]) * meta["mLat"], 2)]
    half = meta["half"]
    out = []
    for f in json.load(open(bd))["features"]:
        p = f["properties"]; g = f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for pg in polys:
            rings = [[loc(c[0], c[1]) for c in ring] for ring in pg]
            if not all(abs(x) <= half and abs(y) <= half for x, y in rings[0]): continue
            b = {"rings": rings, "src": "bdtopo"}
            for k_out, k_in in [("zSol", "altitude_minimale_sol"), ("zSolMax", "altitude_maximale_sol"),
                                ("zEave", "altitude_minimale_toit"), ("zRidge", "altitude_maximale_toit"),
                                ("h", "hauteur"), ("etages", "nombre_d_etages"), ("logements", "nombre_de_logements"),
                                ("nature", "nature"), ("usage", "usage_1"), ("usage2", "usage_2"),
                                ("murs", "materiaux_des_murs"), ("toiture", "materiaux_de_la_toiture"),
                                ("leger", "construction_legere"), ("id", "cleabs")]:
                if p.get(k_in) not in (None, ""): b[k_out] = p[k_in]
            out.append(b)

    def centroid(r): return (sum(p[0] for p in r) / len(r), sum(p[1] for p in r) / len(r))
    def pip(x, y, r):
        c = False
        for i in range(len(r)):
            (xi, yi), (xj, yj) = r[i], r[i - 1]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi: c = not c
        return c
    kept = 0
    for b in vec["buildings"]:
        r = b["rings"][0]
        if not all(abs(x) <= half and abs(y) <= half for x, y in r): continue
        cx, cy = centroid(r)
        if any(pip(cx, cy, o["rings"][0]) for o in out): continue
        out.append({"rings": b["rings"], "src": "pci", "h": b.get("h")}); kept += 1
    vec["buildings"] = out
    json.dump(vec, open(vec_p, "w"), separators=(",", ":"))
    print(f"{len(out) - kept} BD TOPO buildings + {kept} PCI-only buildings")

if __name__ == "__main__":
    main()
