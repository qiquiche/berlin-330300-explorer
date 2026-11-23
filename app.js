/* Berlin 3-30-300 Interactive Web Explorer — MapLibre GL JS + PMTiles + Turf.js */

const BERLIN_CENTER = [13.405, 52.52];
const BERLIN_ZOOM = 10.6;
const INSPECT_MIN_ZOOM = 15.0;
const RADIUS_KM = 0.025; // 25 meters

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const EMPTY_FC = { type: "FeatureCollection", features: [] };

// Application state
let currentMode = "rule3";       // "rule3" | "rule30" | "rule300" | "combined"
let rule300View = "lors";        // "lors" (default) | "buildings"
let showAllTrees = true;
let showCanopyRaster = false;
let showWalkshed = false;
let showParks = true;
let showAccessPoints = false;

let summaryData = null;
let lockedFeature = null;
let lastHoverId = null;
let deficitIdx = 0;

// Paint expressions for buildings across modes
const PAINT_BUILDINGS_RULE3 = [
  "case",
  ["<", ["get", "tree_count"], 3],
  "#d73027",
  [
    "interpolate",
    ["linear"],
    ["get", "tree_count"],
    3, "#e6f5d0",
    15, "#ceeba3",
    30, "#96d386",
    45, "#41ab5d",
    60, "#1b7a4a",
    75, "#006837",
  ],
];

const PAINT_BUILDINGS_RULE300 = [
  "case",
  ["==", ["get", "meets_300"], 1],
  "#1b7a4a",
  "#d73027",
];

const PAINT_BUILDINGS_COMBINED = [
  "match",
  ["get", "rules_met"],
  0, "#b2182b",
  1, "#f46d43",
  2, "#96d386",
  3, "#006837",
  "#cccccc",
];

const PAINT_LORS_RULE30 = [
  "interpolate",
  ["linear"],
  ["coalesce", ["get", "canopy_pct"], 0],
  0, "#d73027",
  15, "#f46d43",
  25, "#fdae61",
  29.9, "#fee08b",
  30, "#a6d96a",
  40, "#66bd63",
  50, "#1a9850",
  60, "#006837",
];

const PAINT_LORS_RULE300 = [
  "case",
  ["==", ["get", "access_pct"], null],
  "#e6e6e6",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "access_pct"], 0],
    0, "#d73027",
    25, "#fdae61",
    50, "#ffffbf",
    75, "#78c679",
    100, "#006837",
  ],
];

// DOM elements
const inspector = document.getElementById("inspector");
const inspBadge = document.getElementById("insp-badge");
const inspLock = document.getElementById("insp-lock");
const inspCount = document.getElementById("insp-count");
const inspUnit = document.getElementById("insp-unit");
const inspScorecard = document.getElementById("insp-scorecard");
const inspMeta = document.getElementById("insp-meta");
const inspExtra = document.getElementById("insp-extra");
const zoomHint = document.getElementById("zoom-hint");

// Initialize MapLibre map after loading summary.json (needed for canopy image bounds)
fetch("data/summary.json")
  .then((r) => r.json())
  .then((data) => {
    summaryData = data;
    initMap(data.canopy_bounds);
  })
  .catch((err) => console.error("Failed to load data/summary.json:", err));

let map;

function initMap(canopyBounds) {
  map = new maplibregl.Map({
    container: "map",
    center: BERLIN_CENTER,
    zoom: BERLIN_ZOOM,
    minZoom: 9.5,
    maxZoom: 19,
    style: {
      version: 8,
      sources: {
        "osm-base": {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "&copy; OpenStreetMap contributors | IOER LiDAR 2021 | ALKIS &amp; ISU Berlin",
        },
        lors: {
          type: "geojson",
          data: "data/lors.geojson",
        },
        "canopy-raster": {
          type: "image",
          url: "data/canopy_overlay.png",
          coordinates: canopyBounds,
        },
        catchment: {
          type: "vector",
          url: "pmtiles://data/catchment.pmtiles",
        },
        "parks-1ha": {
          type: "geojson",
          data: "data/parks_1ha.geojson",
        },
        "access-points": {
          type: "vector",
          url: "pmtiles://data/access_points.pmtiles",
        },
        buildings: {
          type: "vector",
          url: "pmtiles://data/buildings.pmtiles",
        },
        trees: {
          type: "vector",
          url: "pmtiles://data/trees.pmtiles",
        },
        boundaries: {
          type: "geojson",
          data: "data/boundaries.geojson",
        },
        "hover-lor": { type: "geojson", data: EMPTY_FC },
        "hover-buffer": { type: "geojson", data: EMPTY_FC },
        "hover-building": { type: "geojson", data: EMPTY_FC },
        "highlighted-trees": { type: "geojson", data: EMPTY_FC },
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": "#ffffff" } },
        {
          id: "basemap",
          type: "raster",
          source: "osm-base",
          paint: {
            "raster-opacity": 0.85,
            "raster-saturation": -0.65,
            "raster-brightness-min": 0.12,
          },
        },

        // LOR Choropleth (Rule 30 & Rule 300 LOR mode)
        {
          id: "lors-fill",
          type: "fill",
          source: "lors",
          layout: { visibility: "none" },
          paint: {
            "fill-color": PAINT_LORS_RULE30,
            "fill-opacity": 0.58,
          },
        },
        {
          id: "lors-outline",
          type: "line",
          source: "lors",
          layout: { visibility: "none" },
          paint: {
            "line-color": "#444444",
            "line-width": 0.45,
            "line-opacity": 0.65,
          },
        },

        // Rule 30 Canopy Raster Overlay
        {
          id: "canopy-overlay",
          type: "raster",
          source: "canopy-raster",
          layout: { visibility: "none" },
          paint: { "raster-opacity": 0.75, "raster-resampling": "nearest" },
        },

        // Rule 300 300m Walkable Catchment
        {
          id: "catchment-fill",
          type: "fill",
          source: "catchment",
          "source-layer": "catchment",
          layout: { visibility: "none" },
          paint: { "fill-color": "#74c476", "fill-opacity": 0.32 },
        },

        // Rule 300 Qualifying Parks >= 1 ha
        {
          id: "parks-fill",
          type: "fill",
          source: "parks-1ha",
          layout: { visibility: "none" },
          paint: { "fill-color": "#005a28", "fill-opacity": 0.78 },
        },
        {
          id: "parks-outline",
          type: "line",
          source: "parks-1ha",
          layout: { visibility: "none" },
          paint: { "line-color": "#003d1b", "line-width": 0.8 },
        },

        // Bezirksregion boundaries
        {
          id: "boundaries-line",
          type: "line",
          source: "boundaries",
          paint: {
            "line-color": "#333333",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1.1],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 10, 0.85, 15, 0.3],
          },
        },

        // Unified Residential Buildings
        {
          id: "buildings-fill",
          type: "fill",
          source: "buildings",
          "source-layer": "buildings",
          paint: {
            "fill-color": PAINT_BUILDINGS_RULE3,
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 10, 0.9, 15, 0.88],
          },
        },
        {
          id: "buildings-outline",
          type: "line",
          source: "buildings",
          "source-layer": "buildings",
          minzoom: 14,
          paint: {
            "line-color": "#2d4a3a",
            "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.3, 17, 0.9],
            "line-opacity": 0.4,
          },
        },

        // Rule 300 Park Access Points (z13+)
        {
          id: "access-points-circle",
          type: "circle",
          source: "access-points",
          "source-layer": "access_points",
          minzoom: 13,
          layout: { visibility: "none" },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2, 16, 4.5],
            "circle-color": "#00441b",
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.2,
          },
        },

        // Rule 3 Background Trees (z15+)
        {
          id: "trees-all",
          type: "circle",
          source: "trees",
          "source-layer": "trees",
          minzoom: 15,
          paint: {
            "circle-radius": [
              "interpolate",
              ["exponential", 2],
              ["zoom"],
              15, ["max", 1.5, ["*", ["get", "d"], 0.14]],
              18, ["max", 3.5, ["*", ["get", "d"], 0.9]],
            ],
            "circle-color": "#2f7d4d",
            "circle-opacity": 0.24,
            "circle-stroke-color": "#1b5e37",
            "circle-stroke-width": 0.5,
            "circle-stroke-opacity": 0.3,
          },
        },

        // Hover / Selection Highlights
        {
          id: "hover-lor-line",
          type: "line",
          source: "hover-lor",
          paint: { "line-color": "#111111", "line-width": 2.4 },
        },
        {
          id: "hover-buffer-fill",
          type: "fill",
          source: "hover-buffer",
          paint: { "fill-color": ["get", "accent"], "fill-opacity": 0.12 },
        },
        {
          id: "hover-buffer-line",
          type: "line",
          source: "hover-buffer",
          paint: { "line-color": ["get", "accent"], "line-width": 2.2, "line-dasharray": [3, 2] },
        },
        {
          id: "hover-building-outline",
          type: "line",
          source: "hover-building",
          paint: { "line-color": "#111111", "line-width": 2.6 },
        },
        {
          id: "highlighted-trees-crown",
          type: "circle",
          source: "highlighted-trees",
          paint: {
            "circle-radius": [
              "interpolate",
              ["exponential", 2],
              ["zoom"],
              15, ["max", 3.5, ["*", ["get", "d"], 0.25]],
              18, ["max", 7, ["*", ["get", "d"], 1.3]],
            ],
            "circle-color": "#00c853",
            "circle-opacity": 0.32,
            "circle-stroke-color": "#006837",
            "circle-stroke-width": 1.2,
          },
        },
        {
          id: "highlighted-trees-core",
          type: "circle",
          source: "highlighted-trees",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 2.8, 18, 4.8],
            "circle-color": "#00a844",
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.4,
          },
        },
      ],
    },
  });

  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

  map.on("load", () => {
    bindMapInteractions();
    setMode("rule3");
  });
}

function setVis(layerId, visible) {
  if (map.getLayer(layerId)) {
    map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
  }
}

function clearHighlight() {
  lastHoverId = null;
  if (!map || !map.getSource("hover-buffer")) return;
  map.getSource("hover-lor").setData(EMPTY_FC);
  map.getSource("hover-buffer").setData(EMPTY_FC);
  map.getSource("hover-building").setData(EMPTY_FC);
  map.getSource("highlighted-trees").setData(EMPTY_FC);
  inspector.classList.add("hidden");
}

function updateZoomHint() {
  if (!map) return;
  const z = map.getZoom();
  if (currentMode === "rule3" || currentMode === "combined") {
    zoomHint.textContent = "Zoom in to street level (z15+) or click a building to highlight its 25 m tree radius";
    zoomHint.classList.toggle("hidden", z >= INSPECT_MIN_ZOOM);
  } else if (currentMode === "rule30") {
    zoomHint.textContent = "Hover any LOR neighborhood to inspect canopy cover vs. the 30% target";
    zoomHint.classList.toggle("hidden", z >= 13.5);
  } else if (currentMode === "rule300") {
    zoomHint.textContent = rule300View === "lors"
      ? "Hover any LOR or park (≥ 1 ha) · Switch to Buildings view to inspect individual homes"
      : "Hover any residential building or park (≥ 1 ha) to inspect 300 m walking access";
    zoomHint.classList.toggle("hidden", z >= 15);
  }
}

function syncLayerVisibility() {
  const showBldgs =
    currentMode === "rule3" ||
    currentMode === "combined" ||
    (currentMode === "rule300" && rule300View === "buildings");

  const showLors =
    currentMode === "rule30" ||
    (currentMode === "rule300" && rule300View === "lors");

  setVis("buildings-fill", showBldgs);
  setVis("buildings-outline", showBldgs);
  setVis("trees-all", (currentMode === "rule3" || currentMode === "combined") && showAllTrees);

  setVis("lors-fill", showLors);
  setVis("lors-outline", showLors);
  setVis("canopy-overlay", currentMode === "rule30" && showCanopyRaster);

  setVis("parks-fill", currentMode === "rule300" && showParks);
  setVis("parks-outline", currentMode === "rule300" && showParks);
  setVis("catchment-fill", currentMode === "rule300" && showWalkshed);
  setVis("access-points-circle", currentMode === "rule300" && showAccessPoints);

  if (currentMode === "rule3") {
    map.setPaintProperty("buildings-fill", "fill-color", PAINT_BUILDINGS_RULE3);
  } else if (currentMode === "rule300") {
    map.setPaintProperty("buildings-fill", "fill-color", PAINT_BUILDINGS_RULE300);
    map.setPaintProperty("lors-fill", "fill-color", PAINT_LORS_RULE300);
  } else if (currentMode === "combined") {
    map.setPaintProperty("buildings-fill", "fill-color", PAINT_BUILDINGS_COMBINED);
  } else if (currentMode === "rule30") {
    map.setPaintProperty("lors-fill", "fill-color", PAINT_LORS_RULE30);
  }

  updateZoomHint();
}

function setMode(mode) {
  currentMode = mode;
  lockedFeature = null;
  clearHighlight();

  document.querySelectorAll(".mode-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });

  renderSidebarForMode(mode);
  syncLayerVisibility();
}

function renderSidebarForMode(mode) {
  const s = summaryData;
  const sub = document.getElementById("mode-subtitle");
  const s1v = document.getElementById("stat-1-val");
  const s1l = document.getElementById("stat-1-lbl");
  const s2c = document.getElementById("stat-2-card");
  const s2v = document.getElementById("stat-2-val");
  const s2l = document.getElementById("stat-2-lbl");
  const s3v = document.getElementById("stat-3-val");
  const s3l = document.getElementById("stat-3-lbl");
  const legend = document.getElementById("legend-section");
  const controls = document.getElementById("mode-controls");
  const btnPrimary = document.getElementById("btn-primary-jump");
  const listLabel = document.getElementById("lor-list-label");
  const ul = document.getElementById("lor-list");
  ul.innerHTML = "";

  s2c.classList.remove("stat-card--red");
  btnPrimary.classList.add("hidden");

  if (mode === "rule3") {
    sub.innerHTML = "Residential buildings with <strong>≥ 3 trees within 25 m</strong> (green) vs. <strong>&lt; 3 trees</strong> (red). Zoom in and hover any building to highlight its counted trees.";
    s1v.textContent = `${s.rule3.pct}%`;
    s1l.textContent = "≥ 3 trees";
    s2c.classList.add("stat-card--red");
    s2v.textContent = s.rule3.below_3.toLocaleString();
    s2l.textContent = "< 3 trees";
    s3v.textContent = s.rule3.median_trees;
    s3l.textContent = "Median trees";

    legend.innerHTML = `
      <div class="section-title">Trees within 25 m radius</div>
      <div class="legend-row"><span class="swatch" style="background:#d73027"></span><span><strong>&lt; 3 trees</strong> — does not meet Rule 3</span></div>
      <div class="ramp-bar ramp-bar--rule3"></div>
      <div class="ramp-ticks"><span>3</span><span>20</span><span>40</span><span>60</span><span>75+</span></div>
    `;

    controls.innerHTML = `
      <div class="controls-stack">
        <label class="toggle"><input type="checkbox" id="chk-all-trees" ${showAllTrees ? "checked" : ""}/><span>Show background trees (z15+)</span></label>
      </div>
    `;
    document.getElementById("chk-all-trees").addEventListener("change", (e) => {
      showAllTrees = e.target.checked;
      syncLayerVisibility();
    });

    btnPrimary.textContent = "Next Red Building (<3)";
    btnPrimary.classList.remove("hidden");
    listLabel.textContent = "Lowest-scoring LOR neighborhoods";
    populateLorList(s.jumps.rule3_worst_lors, (l) => `${l.below3} red`, 15.5);
  } else if (mode === "rule30") {
    sub.innerHTML = "Tree canopy cover per LOR Planungsraum against the <strong>≥ 30% canopy</strong> target, derived from 1 m LiDAR crown footprints.";
    s1v.textContent = `${s.rule30.pct_lors}%`;
    s1l.textContent = "LORs ≥ 30%";
    s2c.classList.add("stat-card--red");
    s2v.textContent = `${s.rule30.total_lors - s.rule30.meets_lors}`;
    s2l.textContent = "LORs < 30%";
    s3v.textContent = `${s.rule30.median_canopy}%`;
    s3l.textContent = "Median canopy";

    legend.innerHTML = `
      <div class="section-title">LOR Tree Canopy Cover (%)</div>
      <div class="ramp-bar ramp-bar--rule30"></div>
      <div class="ramp-ticks"><span>0%</span><span>15%</span><span><strong>30%</strong></span><span>45%</span><span>60%+</span></div>
    `;

    controls.innerHTML = `
      <div class="controls-stack">
        <label class="toggle"><input type="checkbox" id="chk-canopy-raster" ${showCanopyRaster ? "checked" : ""}/><span>Overlay 20 m tree canopy raster</span></label>
      </div>
    `;
    document.getElementById("chk-canopy-raster").addEventListener("change", (e) => {
      showCanopyRaster = e.target.checked;
      syncLayerVisibility();
    });

    listLabel.textContent = "Lowest-canopy LOR neighborhoods";
    populateLorList(s.jumps.rule30_worst_lors, (l) => `${l.canopy_pct.toFixed(1)}%`, 13.5);
  } else if (mode === "rule300") {
    sub.innerHTML = "Residents &amp; buildings within a <strong>300 m network walk</strong> of a public park <strong>≥ 1 hectare</strong> (853 qualifying parks).";
    s1v.textContent = `${s.rule300.pct_residents}%`;
    s1l.textContent = "Residents served";
    s2v.textContent = `${s.rule300.pct_buildings}%`;
    s2l.textContent = "Buildings served";
    s3v.textContent = s.rule300.parks_1ha.toLocaleString();
    s3l.textContent = "Parks ≥ 1 ha";

    legend.innerHTML = rule300View === "lors"
      ? `
        <div class="section-title">Residents within 300 m Park Walk (%)</div>
        <div class="ramp-bar ramp-bar--rule300"></div>
        <div class="ramp-ticks"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
        <div class="legend-row" style="margin-top:8px"><span class="swatch" style="background:#005a28"></span><span>Qualifying public park (≥ 1 ha)</span></div>
      `
      : `
        <div class="section-title">300 m Walkable Park Access</div>
        <div class="legend-row"><span class="swatch" style="background:#1b7a4a"></span><span>Building within 300 m walk</span></div>
        <div class="legend-row"><span class="swatch" style="background:#d73027"></span><span>Building outside 300 m walk</span></div>
        <div class="legend-row"><span class="swatch" style="background:#005a28"></span><span>Qualifying public park (≥ 1 ha)</span></div>
        <div class="legend-row"><span class="swatch" style="background:rgba(116,196,118,0.45)"></span><span>300 m walkable catchment</span></div>
      `;

    controls.innerHTML = `
      <div class="sub-toggle">
        <button id="sub-r300-lors" class="${rule300View === "lors" ? "active" : ""}">LOR % Served</button>
        <button id="sub-r300-bldgs" class="${rule300View === "buildings" ? "active" : ""}">Buildings</button>
      </div>
      <div class="controls-stack">
        <label class="toggle"><input type="checkbox" id="chk-parks" ${showParks ? "checked" : ""}/><span>Qualifying parks (≥ 1 ha)</span></label>
        <label class="toggle"><input type="checkbox" id="chk-walkshed" ${showWalkshed ? "checked" : ""}/><span>300 m walkable catchment</span></label>
        <label class="toggle"><input type="checkbox" id="chk-access-pts" ${showAccessPoints ? "checked" : ""}/><span>Park access points (z13+)</span></label>
      </div>
    `;
    document.getElementById("sub-r300-lors").addEventListener("click", () => {
      rule300View = "lors";
      lockedFeature = null;
      clearHighlight();
      renderSidebarForMode("rule300");
      syncLayerVisibility();
    });
    document.getElementById("sub-r300-bldgs").addEventListener("click", () => {
      rule300View = "buildings";
      showWalkshed = true;
      lockedFeature = null;
      clearHighlight();
      renderSidebarForMode("rule300");
      syncLayerVisibility();
    });
    document.getElementById("chk-parks").addEventListener("change", (e) => {
      showParks = e.target.checked;
      syncLayerVisibility();
    });
    document.getElementById("chk-walkshed").addEventListener("change", (e) => {
      showWalkshed = e.target.checked;
      syncLayerVisibility();
    });
    document.getElementById("chk-access-pts").addEventListener("change", (e) => {
      showAccessPoints = e.target.checked;
      syncLayerVisibility();
    });

    listLabel.textContent = "Lowest park-access LOR neighborhoods";
    populateLorList(s.jumps.rule300_worst_lors, (l) => `${l.access_pct.toFixed(0)}%`, 14.0);
  } else if (mode === "combined") {
    sub.innerHTML = "Full <strong>3-30-300 scorecard</strong> for every residential building in Berlin. Hover any home to see how it scores across all three rules.";
    s1v.textContent = `${s.combined.all3_pct_buildings}%`;
    s1l.textContent = "Meet all 3 (bldg)";
    s2v.textContent = `${s.combined.all3_pct_residents}%`;
    s2l.textContent = "Meet all 3 (res)";
    s3v.textContent = s.combined.all3_buildings.toLocaleString();
    s3l.textContent = "3/3 buildings";

    const d = s.combined.distribution;
    legend.innerHTML = `
      <div class="section-title">Rules Met per Residential Building</div>
      <div class="legend-row"><span class="swatch" style="background:#006837"></span><span><strong>3 / 3 rules</strong> (${Number(d["3"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#96d386"></span><span><strong>2 / 3 rules</strong> (${Number(d["2"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#f46d43"></span><span><strong>1 / 3 rules</strong> (${Number(d["1"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#b2182b"></span><span><strong>0 / 3 rules</strong> (${Number(d["0"]).toLocaleString()})</span></div>
    `;

    controls.innerHTML = `
      <div class="controls-stack">
        <label class="toggle"><input type="checkbox" id="chk-all-trees-c" ${showAllTrees ? "checked" : ""}/><span>Show background trees (z15+)</span></label>
      </div>
    `;
    document.getElementById("chk-all-trees-c").addEventListener("change", (e) => {
      showAllTrees = e.target.checked;
      syncLayerVisibility();
    });

    listLabel.textContent = "Lowest park-access LOR neighborhoods";
    populateLorList(s.jumps.rule300_worst_lors, (l) => `${l.access_pct.toFixed(0)}% park`, 14.8);
  }
}

function populateLorList(items, formatStat, zoom) {
  const ul = document.getElementById("lor-list");
  for (const lor of items) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="lor-name" title="${lor.name} (${lor.bzr})">${lor.name}</span><span class="lor-stat">${formatStat(lor)}</span>`;
    li.addEventListener("click", () => {
      lockedFeature = null;
      clearHighlight();
      map.flyTo({ center: [lor.lon, lor.lat], zoom, duration: 950 });
    });
    ul.appendChild(li);
  }
}

function findTreesInBuffer(bufferPoly) {
  const bbox = turf.bbox(bufferPoly);
  const sw = map.project([bbox[0], bbox[1]]);
  const ne = map.project([bbox[2], bbox[3]]);
  const raw = map.queryRenderedFeatures([sw, ne], { layers: ["trees-all"] });

  const seen = new Set();
  const matched = [];
  for (const f of raw) {
    if (!f.geometry || f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates;
    const key = `${lon.toFixed(6)},${lat.toFixed(6)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (turf.booleanPointInPolygon(f.geometry, bufferPoly)) {
      matched.push({
        type: "Feature",
        geometry: f.geometry,
        properties: { h: Number(f.properties.h || 0), d: Number(f.properties.d || 0) },
      });
    }
  }
  return matched;
}

function renderScorecardPills(p) {
  const m3 = Number(p.meets_3) === 1;
  const m30 = Number(p.meets_30) === 1;
  const m300 = Number(p.meets_300) === 1;
  inspScorecard.classList.remove("hidden");
  inspScorecard.innerHTML = `
    <div class="score-pill ${m3 ? "" : "fail"}">Rule 3 ${m3 ? "✓" : "✗"}<span>${p.tree_count} trees</span></div>
    <div class="score-pill ${m30 ? "" : "fail"}">Rule 30 ${m30 ? "✓" : "✗"}<span>${Number(p.canopy_pct).toFixed(1)}%</span></div>
    <div class="score-pill ${m300 ? "" : "fail"}">Rule 300 ${m300 ? "✓" : "✗"}<span>${m300 ? "≤ 300m" : "> 300m"}</span></div>
  `;
}

function highlightBuilding(feature, isLocked = false) {
  const p = feature.properties;
  const count = Number(p.tree_count ?? 0);
  const m3 = Number(p.meets_3) === 1;
  const m300 = Number(p.meets_300) === 1;
  const rulesMet = Number(p.rules_met ?? 0);

  inspector.classList.remove("hidden");
  inspLock.classList.toggle("hidden", !isLocked);
  inspBadge.className = "badge";
  inspCount.className = "big-num";

  if (currentMode === "rule3") {
    inspBadge.textContent = m3 ? "MEETS RULE 3" : "BELOW 3 TREES";
    if (!m3) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
    inspCount.textContent = count.toLocaleString();
    inspUnit.textContent = "trees within 25 m";
  } else if (currentMode === "rule300") {
    inspBadge.textContent = m300 ? "WITHIN 300m PARK" : "OUTSIDE 300m WALK";
    if (!m300) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
    inspCount.textContent = m300 ? "≤ 300 m" : "> 300 m";
    inspUnit.textContent = "walk to park ≥ 1 ha";
  } else {
    inspBadge.textContent = rulesMet === 3 ? "ALL 3 RULES MET" : `${rulesMet} OF 3 RULES MET`;
    if (rulesMet === 0) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
    else if (rulesMet === 1) { inspBadge.classList.add("warn"); inspCount.classList.add("warn"); }
    inspCount.textContent = `${rulesMet} / 3`;
    inspUnit.textContent = "3-30-300 score";
  }

  renderScorecardPills(p);

  const bType = p.bldg_type || "Residential building";
  const storeys = p.storeys ? `${p.storeys} floor${p.storeys > 1 ? "s" : ""}` : "";
  const residents = p.est_residents != null ? `~${Math.round(p.est_residents)} est. residents` : "";
  const lorLine = p.plr_name ? `<br>LOR: ${p.plr_name}` : "";
  inspMeta.innerHTML = `<strong>${bType}</strong><br>${[storeys, residents].filter(Boolean).join(" · ")}${lorLine}`;

  map.getSource("hover-lor").setData(EMPTY_FC);
  map.getSource("hover-building").setData({
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: feature.geometry, properties: {} }],
  });

  // 25m buffer + tree highlighting for Rule 3 & Combined modes at z15+
  if ((currentMode === "rule3" || currentMode === "combined") && map.getZoom() >= INSPECT_MIN_ZOOM) {
    const accent = m3 ? "#008f4c" : "#d73027";
    const bufferPoly = turf.buffer({ type: "Feature", geometry: feature.geometry, properties: {} }, RADIUS_KM, { units: "kilometers", steps: 32 });
    bufferPoly.properties = { accent };
    map.getSource("hover-buffer").setData({ type: "FeatureCollection", features: [bufferPoly] });

    const trees = findTreesInBuffer(bufferPoly);
    map.getSource("highlighted-trees").setData({ type: "FeatureCollection", features: trees });
    inspExtra.classList.remove("hidden");
    if (trees.length > 0) {
      const avgH = trees.reduce((s, t) => s + t.properties.h, 0) / trees.length;
      const maxH = Math.max(...trees.map((t) => t.properties.h));
      const avgD = trees.reduce((s, t) => s + t.properties.d, 0) / trees.length;
      inspExtra.innerHTML =
        `Highlighted <strong>${trees.length}</strong> trees in view<br>` +
        `Avg height <strong>${avgH.toFixed(1)} m</strong> (max ${maxH.toFixed(1)} m) · Avg crown <strong>${avgD.toFixed(1)} m</strong>`;
    } else {
      inspExtra.textContent = count === 0
        ? "No IOER trees detected within 25 m of this building."
        : "Pan slightly or wait for tree tiles to finish loading.";
    }
  } else {
    map.getSource("hover-buffer").setData(EMPTY_FC);
    map.getSource("highlighted-trees").setData(EMPTY_FC);
    if (currentMode === "rule3" || currentMode === "combined") {
      inspExtra.classList.remove("hidden");
      inspExtra.textContent = "Zoom in to z15+ (or click this building) to highlight the 25 m radius and individual counted trees.";
    } else {
      inspExtra.classList.add("hidden");
    }
  }
}

function highlightLor(feature) {
  const p = feature.properties;
  inspector.classList.remove("hidden");
  inspLock.classList.add("hidden");
  inspScorecard.classList.add("hidden");
  inspBadge.className = "badge";
  inspCount.className = "big-num";

  map.getSource("hover-building").setData(EMPTY_FC);
  map.getSource("hover-buffer").setData(EMPTY_FC);
  map.getSource("highlighted-trees").setData(EMPTY_FC);
  map.getSource("hover-lor").setData({
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: feature.geometry, properties: {} }],
  });

  if (currentMode === "rule30") {
    const pct = Number(p.canopy_pct ?? 0);
    const ok = pct >= 30;
    inspBadge.textContent = ok ? "MEETS RULE 30" : "BELOW 30% CANOPY";
    if (!ok) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
    inspCount.textContent = `${pct.toFixed(1)}%`;
    inspUnit.textContent = "tree canopy cover";
  } else {
    const hasPop = p.access_pct !== null && p.access_pct !== undefined && p.access_pct !== "";
    const pct = hasPop ? Number(p.access_pct) : null;
    inspBadge.textContent = pct === null ? "NO RESIDENTS" : pct >= 75 ? "HIGH PARK ACCESS" : pct >= 40 ? "MODERATE ACCESS" : "LOW PARK ACCESS";
    if (pct !== null && pct < 40) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
    else if (pct !== null && pct < 75) { inspBadge.classList.add("warn"); inspCount.classList.add("warn"); }
    inspCount.textContent = pct === null ? "N/A" : `${pct.toFixed(1)}%`;
    inspUnit.textContent = "residents within 300 m";
  }

  inspMeta.innerHTML = `<strong>${p.plr_name}</strong><br>Bezirksregion: ${p.bzr_name}<br>Est. residents: ${Number(p.est_residents || 0).toLocaleString()}`;
  inspExtra.classList.remove("hidden");
  inspExtra.innerHTML =
    `Rule 3: <strong>${p.bldg_rule3_pct ?? "—"}%</strong> buildings ≥ 3 trees (median ${p.median_trees ?? 0})<br>` +
    `Rule 30: <strong>${Number(p.canopy_pct || 0).toFixed(1)}%</strong> canopy · Rule 300: <strong>${p.access_pct ?? "—"}%</strong> park access`;
}

function highlightPark(feature) {
  const p = feature.properties;
  inspector.classList.remove("hidden");
  inspLock.classList.add("hidden");
  inspScorecard.classList.add("hidden");
  inspBadge.className = "badge";
  inspCount.className = "big-num";
  inspBadge.textContent = "QUALIFYING PARK ≥ 1 HA";
  inspCount.textContent = `${Number(p.area_ha).toFixed(1)} ha`;
  inspUnit.textContent = "public green space";
  inspMeta.innerHTML = `<strong>${p.namenr || "Public Park"}</strong><br>District: ${p.bezirkname || "Berlin"}`;
  inspExtra.classList.add("hidden");
}

function bindMapInteractions() {
  map.on("zoom", updateZoomHint);

  // Building hover
  map.on("mousemove", "buildings-fill", (e) => {
    map.getCanvas().style.cursor = "pointer";
    if (lockedFeature) return;
    const f = e.features && e.features[0];
    if (!f) return;
    const fid = f.properties.id ?? f.id;
    if (fid === lastHoverId && map.getZoom() >= INSPECT_MIN_ZOOM) return;
    lastHoverId = fid;
    highlightBuilding(f, false);
  });

  map.on("mouseleave", "buildings-fill", () => {
    map.getCanvas().style.cursor = "";
    if (!lockedFeature) clearHighlight();
  });

  // Park hover (takes precedence over LOR in Rule 300)
  map.on("mousemove", "parks-fill", (e) => {
    if (currentMode !== "rule300" || lockedFeature) return;
    map.getCanvas().style.cursor = "pointer";
    const f = e.features && e.features[0];
    if (f) highlightPark(f);
  });

  map.on("mouseleave", "parks-fill", () => {
    map.getCanvas().style.cursor = "";
    if (!lockedFeature && currentMode === "rule300" && rule300View === "buildings") clearHighlight();
  });

  // LOR hover (Rule 30 & Rule 300 LOR view)
  map.on("mousemove", "lors-fill", (e) => {
    if (lockedFeature) return;
    if (currentMode === "rule300" && showParks) {
      const parkHits = map.queryRenderedFeatures(e.point, { layers: ["parks-fill"] });
      if (parkHits.length > 0) return;
    }
    const f = e.features && e.features[0];
    if (!f) return;
    if (f.properties.plr_id === lastHoverId) return;
    lastHoverId = f.properties.plr_id;
    highlightLor(f);
  });

  map.on("mouseleave", "lors-fill", () => {
    if (!lockedFeature) clearHighlight();
  });

  // Click building to lock (or zoom in + lock)
  map.on("click", "buildings-fill", (e) => {
    const f = e.features && e.features[0];
    if (!f) return;

    if ((currentMode === "rule3" || currentMode === "combined") && map.getZoom() < INSPECT_MIN_ZOOM) {
      const center = turf.centerOfMass(f.geometry).geometry.coordinates;
      map.flyTo({ center, zoom: 16.8, duration: 900 });
      map.once("idle", () => {
        const pt = map.project(center);
        const hits = map.queryRenderedFeatures(pt, { layers: ["buildings-fill"] });
        if (hits.length > 0) {
          lockedFeature = hits[0];
          highlightBuilding(lockedFeature, true);
        }
      });
      return;
    }

    lockedFeature = f;
    highlightBuilding(lockedFeature, true);
  });

  // Click empty area to unlock
  map.on("click", (e) => {
    if (!lockedFeature) return;
    const hits = map.getLayer("buildings-fill") && map.getLayoutProperty("buildings-fill", "visibility") !== "none"
      ? map.queryRenderedFeatures(e.point, { layers: ["buildings-fill"] })
      : [];
    if (hits.length === 0) {
      lockedFeature = null;
      clearHighlight();
    }
  });

  map.on("idle", () => {
    if (lockedFeature && (currentMode === "rule3" || currentMode === "combined") && map.getZoom() >= INSPECT_MIN_ZOOM) {
      highlightBuilding(lockedFeature, true);
    }
  });
}

// Global UI controls
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && lockedFeature) {
    lockedFeature = null;
    clearHighlight();
  }
});

document.querySelectorAll(".mode-tab").forEach((btn) => {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
});

document.getElementById("collapse-btn").addEventListener("click", () => {
  const panel = document.getElementById("panel");
  const collapsed = panel.classList.toggle("collapsed");
  document.getElementById("collapse-btn").textContent = collapsed ? "+" : "−";
});

document.getElementById("toggle-basemap").addEventListener("change", (e) => {
  setVis("basemap", e.target.checked);
});

document.getElementById("toggle-boundaries").addEventListener("change", (e) => {
  setVis("boundaries-line", e.target.checked);
});

document.getElementById("btn-reset").addEventListener("click", () => {
  lockedFeature = null;
  clearHighlight();
  map.flyTo({ center: BERLIN_CENTER, zoom: BERLIN_ZOOM, duration: 900 });
});

document.getElementById("btn-primary-jump").addEventListener("click", () => {
  if (!summaryData || !summaryData.jumps.rule3_top_deficits.length) return;
  const list = summaryData.jumps.rule3_top_deficits;
  const item = list[deficitIdx % list.length];
  deficitIdx += 1;
  lockedFeature = null;
  clearHighlight();
  map.flyTo({ center: [item.lon, item.lat], zoom: 17.2, duration: 1000 });
  map.once("idle", () => {
    const pt = map.project([item.lon, item.lat]);
    const hits = map.queryRenderedFeatures(
      [[pt.x - 10, pt.y - 10], [pt.x + 10, pt.y + 10]],
      { layers: ["buildings-fill"] }
    );
    const redHit = hits.find((h) => Number(h.properties.tree_count) < 3) || hits[0];
    if (redHit) {
      lockedFeature = redHit;
      highlightBuilding(lockedFeature, true);
    }
  });
});
