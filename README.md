# Berlin 3-30-300 Interactive Web Explorer

A 100% static **MapLibre GL JS + PMTiles + Turf.js** web application for exploring all three **3-30-300** urban forestry rules across Berlin — no API key or backend server required.

## Modes
- **Rule 3 (3 Trees within 25 m)**: 308,420 residential buildings (green scale `3 → 75+`, red `< 3`), with street-level hover (`z15+`) drawing the exact **25 m radius** and highlighting every counted IOER LiDAR tree (out of 8.95M trees).
- **Rule 30 (≥ 30% Canopy Cover)**: 542 LOR Planungsräume colored around the 30% canopy threshold (`196 / 542` pass), plus a toggleable 20 m LiDAR canopy raster overlay.
- **Rule 300 (Park ≥ 1 ha within 300 m Walk)**: Defaults to the LOR % residents served choropleth overlaid with 853 qualifying public parks, with a 1-click switch to **Buildings** view + 300 m network walkshed + 11,570 park entrance access points.
- **3-30-300 Combined**: Every residential building scored `0/3` to `3/3` across all three rules with a unified hover scorecard.
- **3D Trees (Street-Tree Morphology)**: Full-dataset analysis of 963,594 Berlin street trees (≥ 5 m, forests & parks excluded). Switch LOR choropleths between **Crown Volume (m³)**, **Trunk Clearance (m)**, and **Mature Giants (% ≥ 18 m)**, hover any LOR for a live to-scale botanical tree silhouette, and explore the collapsible 3-tab visual story drawer (*1 Giant = 43 Young*, *Cars & Pruning / Lichtraumprofil*, and *12 Bezirke Lineup*).

## Run Locally

PMTiles requires HTTP `Range` requests, so use the included `serve.py`:

```bash
python3 berlin-330300-web/serve.py 8080
```

Then open **http://127.0.0.1:8080** in your browser.

## Rebuild Static Assets

After re-running any of the analysis notebooks, regenerate the tiles & JSON assets:

```bash
.venv/bin/python berlin-330300-web/build_tiles.py
```

By default, `data/trees.pmtiles` (155 MB) is reused if already present; pass `--rebuild-trees` to regenerate it from scratch.

## Static Deployment

Upload the `berlin-330300-web/` folder to any static host supporting HTTP Range requests (Cloudflare Pages/R2, Netlify, Vercel, S3 + CloudFront, or GitHub Pages). The CARTO Positron street basemap requires no API key.
