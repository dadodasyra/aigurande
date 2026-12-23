Builders for the slopes and 3D files of the Heissenstein project (other projects: project-data.js), from a topoexport.com folder (Lambert-93 GeoJSON + satellite JPEG).
Need python3 + numpy, scipy, Pillow (run on a workstation, not needed on the server).

  python3 -I build_slope_raster.py "<export>/courbes_de_niveau_RGE Alti®_1m_IGN.geojson" out.webp slope.json slope.png
      -> data/heissenstein/slope.png + slope.json   (slope layer, 2D map)
  python3 -I build_3d.py "<export dir>" outdir
      -> data/heissenstein/3d/{meta.json,terrain.bin,satellite.jpg,vectors.json}  (3D view)
build_contours.py holds the Lambert-93 projection + camp constants used by both.

Sources and licences of the generated files (data/heissenstein, on the server only):
  IGN: BD TOPO, RGE Alti 1 m, BD ORTHO, Parcellaire Express / Etalab cadastre  - Licence Ouverte Etalab 2.0
  TopoExport: trees, hedges, canopy (AI-processed from IGN LiDAR HD)          - CC BY 4.0
  Overture Maps Foundation: green areas                                      - ODbL
