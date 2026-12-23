Builders for the Heissenstein topo data, from a topoexport.com folder (Lambert-93 GeoJSON + satellite JPEG).
Need python3 + numpy, scipy, Pillow (run on a workstation, not needed on the server).

  python3 -I build_slope_raster.py "<export>/courbes_de_niveau_RGE Alti®_1m_IGN.geojson" out.webp topo_pente_500m.json topo_pente_500m_raw.png
      -> assets/topo_pente_500m_raw.png + assets/topo_pente_500m.json   (slope layer, 2D map)
  python3 -I build_3d.py "<export dir>" outdir
      -> assets/3d/{meta.json,terrain.bin,satellite.jpg,vectors.json}  (3D view)
build_contours.py holds the Lambert-93 projection + camp constants used by both.

Sources and licences of the generated files (assets/3d, assets/topo_pente_*, assets/cadastre_heissenstein_500m.json):
  IGN: BD TOPO, RGE Alti 1 m, BD ORTHO, Parcellaire Express / Etalab cadastre  - Licence Ouverte Etalab 2.0
  TopoExport: trees, hedges, canopy (AI-processed from IGN LiDAR HD)          - CC BY 4.0
  Overture Maps Foundation: green areas                                      - ODbL
