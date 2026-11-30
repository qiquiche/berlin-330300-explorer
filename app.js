/* Berlin 3-30-300 Interactive Web Explorer — MapLibre GL JS + PMTiles + Turf.js */

const BERLIN_CENTER = [13.405, 52.52];
const BERLIN_ZOOM = 10.6;
const INSPECT_MIN_ZOOM = 15.0;
const RADIUS_KM = 0.025; // 25 meters

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const EMPTY_FC = { type: "FeatureCollection", features: [] };

// Application state
let currentMode = "rule3";       // "rule3" | "rule30" | "rule300" | "combined" | "street3d"
let rule300View = "lors";        // "lors" (default) | "buildings"
let street3dMetric = "vol";      // "vol" | "trunk" | "giants"
let street3dStory = "inequality";// "inequality" | "sections" | "bezirke"
let showAllTrees = true;
let showCanopyRaster = false;
let showWalkshed = false;
let showParks = true;
let showAccessPoints = false;
let showThermalOverlay = false;
let hideInspectorMode = false;
let rule3Threshold = 3;          // 1..10 trees within 25 m

let summaryData = null;
let street3dData = null;
let lockedFeature = null;
let lastHoverId = null;
let deficitIdx = 0;

// Paint expressions for buildings across modes
function buildRule3Paint(threshold) {
  return [
    "case",
    ["<", ["get", "tree_count"], threshold],
    "#d73027",
    [
      "interpolate",
      ["linear"],
      ["get", "tree_count"],
      threshold, "#e6f5d0",
      15, "#ceeba3",
      30, "#96d386",
      45, "#41ab5d",
      60, "#1b7a4a",
      75, "#006837",
    ],
  ];
}

const PAINT_BUILDINGS_RULE300 = [
  "case",
  ["==", ["get", "meets_300"], 1],
  "#1d91c0",
  "#d73027",
];

function buildCombinedPaint(threshold) {
  return [
    "match",
    [
      "+",
      ["case", [">=", ["get", "tree_count"], threshold], 1, 0],
      ["get", "meets_30"],
      ["get", "meets_300"],
    ],
    0, "#b2182b",
    1, "#f46d43",
    2, "#96d386",
    3, "#006837",
    "#cccccc",
  ];
}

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

const PAINT_LORS_ST_VOL = [
  "case",
  ["==", ["get", "st_vol_med"], null],
  "#e6e6e6",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "st_vol_med"], 0],
    60, "#d73027",
    120, "#f46d43",
    175, "#fee08b",
    240, "#a6d96a",
    320, "#1a9850",
    420, "#005a28",
  ],
];

const PAINT_LORS_ST_TRUNK = [
  "case",
  ["==", ["get", "st_trunk_med"], null],
  "#e6e6e6",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "st_trunk_med"], 0],
    1.0, "#e6f5d0",
    1.8, "#a1d99b",
    2.5, "#fee08b",
    3.2, "#f46d43",
    4.0, "#9c1458",
  ],
];

const PAINT_LORS_ST_GIANTS = [
  "case",
  ["==", ["get", "st_giant_pct"], null],
  "#e6e6e6",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "st_giant_pct"], 0],
    0, "#f2efe9",
    6, "#d9f0a3",
    14, "#78c679",
    22, "#238443",
    32, "#004529",
  ],
];

// DOM elements
const inspector = document.getElementById("inspector");
const inspBadge = document.getElementById("insp-badge");
const inspLock = document.getElementById("insp-lock");
const inspCount = document.getElementById("insp-count");
const inspUnit = document.getElementById("insp-unit");
const inspScorecard = document.getElementById("insp-scorecard");
const inspTreeViz = document.getElementById("insp-tree-viz");
const inspMeta = document.getElementById("insp-meta");
const inspExtra = document.getElementById("insp-extra");
const storyDrawer = document.getElementById("story-drawer");
const storyBody = document.getElementById("story-body");

// Initialize MapLibre map after loading summary.json (and street_3d.json)
Promise.all([
  fetch("data/summary.json").then((r) => r.json()),
  fetch("data/street_3d.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
])
  .then(([data, s3d]) => {
    summaryData = data;
    street3dData = s3d;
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
        "non-residential": {
          type: "vector",
          url: "pmtiles://data/non_residential.pmtiles",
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

        // Non-residential Buildings (neutral grey context)
        {
          id: "non-residential-fill",
          type: "fill",
          source: "non-residential",
          "source-layer": "non_residential",
          paint: {
            "fill-color": "#c8cdcb",
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 10, 0.72, 15, 0.78],
          },
        },
        {
          id: "non-residential-outline",
          type: "line",
          source: "non-residential",
          "source-layer": "non_residential",
          minzoom: 14,
          paint: {
            "line-color": "#8f9894",
            "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.25, 17, 0.75],
            "line-opacity": 0.45,
          },
        },

        // Unified Residential Buildings
        {
          id: "buildings-fill",
          type: "fill",
          source: "buildings",
          "source-layer": "buildings",
          paint: {
            "fill-color": buildRule3Paint(rule3Threshold),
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
            "circle-color": "#003d1b",
            "circle-opacity": 0.52,
          },
        },
        // {
        // id: "highlighted-trees-core",
        //type: "circle",
        // source: "highlighted-trees",
        // paint: {
        //   "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 2.8, 18, 4.8],
        //   "circle-color": "#003d1b",
        // },
        //},
      ],
    },
  });

  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

  map.on("load", () => {
    addThermalOverlayLayers();
    bindMapInteractions();
    setMode("rule3");
  });
}

function addThermalOverlayLayers() {
  const size = 16;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.strokeStyle = "rgba(156, 20, 88, 0.85)";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-4, 4);
  ctx.lineTo(4, -4);
  ctx.moveTo(0, size);
  ctx.lineTo(size, 0);
  ctx.moveTo(size - 4, size + 4);
  ctx.lineTo(size + 4, size - 4);
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, size, size);
  map.addImage("thermal-hatch", { width: size, height: size, data: imgData.data }, { pixelRatio: 2 });

  map.addLayer(
    {
      id: "thermal-high-fill",
      type: "fill",
      source: "lors",
      filter: ["==", ["get", "thermal_burden"], "high"],
      layout: { visibility: "none" },
      paint: {
        "fill-pattern": "thermal-hatch",
        "fill-opacity": 0.62,
      },
    },
    "access-points-circle"
  );

  map.addLayer(
    {
      id: "thermal-high-outline",
      type: "line",
      source: "lors",
      filter: ["==", ["get", "thermal_burden"], "high"],
      layout: { visibility: "none" },
      paint: {
        "line-color": "#9c1458",
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.3, 15, 2.2],
        "line-opacity": 0.88,
      },
    },
    "access-points-circle"
  );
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

function syncLayerVisibility() {
  const showBldgs =
    currentMode === "rule3" ||
    currentMode === "combined" ||
    (currentMode === "rule300" && rule300View === "buildings");

  const showLors =
    currentMode === "rule30" ||
    currentMode === "street3d" ||
    (currentMode === "rule300" && rule300View === "lors");

  setVis("non-residential-fill", showBldgs);
  setVis("non-residential-outline", showBldgs);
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
  setVis("thermal-high-fill", showThermalOverlay);
  setVis("thermal-high-outline", showThermalOverlay);

  if (currentMode === "rule3") {
    map.setPaintProperty("buildings-fill", "fill-color", buildRule3Paint(rule3Threshold));
  } else if (currentMode === "rule300") {
    map.setPaintProperty("buildings-fill", "fill-color", PAINT_BUILDINGS_RULE300);
    map.setPaintProperty("lors-fill", "fill-color", PAINT_LORS_RULE300);
    map.setPaintProperty("lors-fill", "fill-opacity", 0.58);
  } else if (currentMode === "combined") {
    map.setPaintProperty("buildings-fill", "fill-color", buildCombinedPaint(rule3Threshold));
  } else if (currentMode === "rule30") {
    map.setPaintProperty("lors-fill", "fill-color", PAINT_LORS_RULE30);
    map.setPaintProperty("lors-fill", "fill-opacity", 0.58);
  } else if (currentMode === "street3d") {
    const paint =
      street3dMetric === "trunk"
        ? PAINT_LORS_ST_TRUNK
        : street3dMetric === "giants"
          ? PAINT_LORS_ST_GIANTS
          : PAINT_LORS_ST_VOL;
    map.setPaintProperty("lors-fill", "fill-color", paint);
    map.setPaintProperty("lors-fill", "fill-opacity", 0.68);
  }

  storyDrawer.classList.toggle("hidden", currentMode !== "street3d" || !street3dData);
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
  if (mode === "street3d" && street3dData) {
    renderStoryDrawer();
  }
}

function renderSidebarForMode(mode) {
  const s = summaryData;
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
    const tStats = (s.rule3_thresholds && s.rule3_thresholds[String(rule3Threshold)]?.rule3) || {
      pct: s.rule3.pct,
      below: s.rule3.below_3,
      median_trees: s.rule3.median_trees,
    };
    const treeWord = rule3Threshold === 1 ? "tree" : "trees";
    s1v.textContent = `${tStats.pct}%`;
    s1l.textContent = `≥ ${rule3Threshold} ${treeWord}`;
    s2c.classList.add("stat-card--red");
    s2v.textContent = tStats.below.toLocaleString();
    s2l.textContent = `< ${rule3Threshold} ${treeWord}`;
    s3v.textContent = tStats.median_trees;
    s3l.textContent = "Median trees";

    legend.innerHTML = `
      <div class="section-title">Trees within 25 m radius</div>
      <div class="legend-row"><span class="swatch" style="background:#d73027"></span><span><strong>&lt; ${rule3Threshold} ${treeWord}</strong> — below threshold</span></div>
      <div class="ramp-bar ramp-bar--rule3"></div>
      <div class="ramp-ticks"><span>${rule3Threshold}</span><span>20</span><span>40</span><span>60</span><span>75+</span></div>
      <div class="legend-row" style="margin-top:8px"><span class="swatch" style="background:#c8cdcb"></span><span>Non-residential building</span></div>
    `;

    controls.innerHTML = `
      <div class="controls-stack">
        <div class="slider-control">
          <div class="slider-header">
            <span>Rule 3 threshold</span>
            <span class="slider-value" id="rule3-slider-val">≥ ${rule3Threshold} ${treeWord}</span>
          </div>
          <input type="range" class="slider-input" id="slider-rule3" min="1" max="10" step="1" value="${rule3Threshold}" />
          <div class="slider-ticks"><span>1</span><span>3</span><span>5</span><span>7</span><span>10</span></div>
        </div>
        <label class="toggle"><input type="checkbox" id="chk-all-trees" ${showAllTrees ? "checked" : ""}/><span>Show background trees (z15+)</span></label>
      </div>
    `;
    document.getElementById("slider-rule3").addEventListener("input", (e) => {
      applyRule3Threshold(Number(e.target.value));
    });
    document.getElementById("chk-all-trees").addEventListener("change", (e) => {
      showAllTrees = e.target.checked;
      syncLayerVisibility();
    });

    btnPrimary.textContent = "Next Red Building (<3)";
    btnPrimary.classList.remove("hidden");
    listLabel.textContent = "Lowest-scoring LOR neighborhoods";
    populateLorList(s.jumps.rule3_worst_lors, (l) => `${l.below3} red`, 15.5);
  } else if (mode === "rule30") {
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
        <div class="legend-row"><span class="swatch" style="background:#1d91c0"></span><span>Building within 300 m walk</span></div>
        <div class="legend-row"><span class="swatch" style="background:#d73027"></span><span>Building outside 300 m walk</span></div>
        <div class="legend-row"><span class="swatch" style="background:#c8cdcb"></span><span>Non-residential building</span></div>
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
    const cStats = (s.rule3_thresholds && s.rule3_thresholds[String(rule3Threshold)]?.combined) || s.combined;
    const treeWord = rule3Threshold === 1 ? "tree" : "trees";
    s1v.textContent = `${cStats.all3_pct_buildings}%`;
    s1l.textContent = "Meet all 3 (bldg)";
    s2v.textContent = `${cStats.all3_pct_residents}%`;
    s2l.textContent = "Meet all 3 (res)";
    s3v.textContent = cStats.all3_buildings.toLocaleString();
    s3l.textContent = "3/3 buildings";

    const d = cStats.distribution;
    legend.innerHTML = `
      <div class="section-title">Rules Met per Residential Building</div>
      <div class="legend-row"><span class="swatch" style="background:#006837"></span><span><strong>3 / 3 rules</strong> (${Number(d["3"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#96d386"></span><span><strong>2 / 3 rules</strong> (${Number(d["2"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#f46d43"></span><span><strong>1 / 3 rules</strong> (${Number(d["1"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#b2182b"></span><span><strong>0 / 3 rules</strong> (${Number(d["0"]).toLocaleString()})</span></div>
      <div class="legend-row"><span class="swatch" style="background:#c8cdcb"></span><span>Non-residential building</span></div>
    `;

    controls.innerHTML = `
      <div class="controls-stack">
        <div class="slider-control">
          <div class="slider-header">
            <span>Rule 3 threshold</span>
            <span class="slider-value" id="rule3-slider-val">≥ ${rule3Threshold} ${treeWord}</span>
          </div>
          <input type="range" class="slider-input" id="slider-rule3-c" min="1" max="10" step="1" value="${rule3Threshold}" />
          <div class="slider-ticks"><span>1</span><span>3</span><span>5</span><span>7</span><span>10</span></div>
        </div>
        <label class="toggle"><input type="checkbox" id="chk-all-trees-c" ${showAllTrees ? "checked" : ""}/><span>Show background trees (z15+)</span></label>
      </div>
    `;
    document.getElementById("slider-rule3-c").addEventListener("input", (e) => {
      applyRule3Threshold(Number(e.target.value));
    });
    document.getElementById("chk-all-trees-c").addEventListener("change", (e) => {
      showAllTrees = e.target.checked;
      syncLayerVisibility();
    });

    listLabel.textContent = "Lowest park-access LOR neighborhoods";
    populateLorList(s.jumps.rule300_worst_lors, (l) => `${l.access_pct.toFixed(0)}% park`, 14.8);
  } else if (mode === "street3d" && street3dData) {
    const c = street3dData.citywide;
    s1v.textContent = `1 = ${Math.round(c.mature_to_young_vol_ratio)}×`;
    s1l.textContent = "Mature vs young vol";
    s2v.textContent = `${c.inequality.top10_pct}%`;
    s2l.textContent = "Vol in top 10%";
    s3v.textContent = `${Math.round(c.vol_med)} m³`;
    s3l.textContent = "Median street vol";

    if (street3dMetric === "vol") {
      legend.innerHTML = `
        <div class="section-title">Median Street-Tree Crown Volume (m³)</div>
        <div class="ramp-bar ramp-bar--st-vol"></div>
        <div class="ramp-ticks"><span>60</span><span>140</span><span>220</span><span>320</span><span>420+ m³</span></div>
      `;
    } else if (street3dMetric === "trunk") {
      legend.innerHTML = `
        <div class="section-title">Median Street-Tree Trunk Clearance (m)</div>
        <div class="ramp-bar ramp-bar--st-trunk"></div>
        <div class="ramp-ticks"><span>1.0 m</span><span>1.8</span><span>2.5</span><span>3.2</span><span>4.0+ m</span></div>
      `;
    } else {
      legend.innerHTML = `
        <div class="section-title">Mature Street Giants (≥ 18 m tall, %)</div>
        <div class="ramp-bar ramp-bar--st-giants"></div>
        <div class="ramp-ticks"><span>0%</span><span>8%</span><span>16%</span><span>24%</span><span>32%+</span></div>
      `;
    }

    controls.innerHTML = `
      <div class="section-title">LOR Street-Tree Metric (Forests Excluded)</div>
      <div class="sub-toggle sub-toggle--3">
        <button id="sub-s3d-vol" class="${street3dMetric === "vol" ? "active" : ""}">Volume</button>
        <button id="sub-s3d-trunk" class="${street3dMetric === "trunk" ? "active" : ""}">Trunk</button>
        <button id="sub-s3d-giants" class="${street3dMetric === "giants" ? "active" : ""}">Giants</button>
      </div>
      <div class="lor-list-label" style="margin:2px 0 0">
        ${c.count.toLocaleString()} street trees (≥ 5 m, within 14 m of roads). Hover any LOR for its to-scale tree silhouette.
      </div>
    `;

    document.getElementById("sub-s3d-vol").addEventListener("click", () => {
      street3dMetric = "vol";
      renderSidebarForMode("street3d");
      syncLayerVisibility();
    });
    document.getElementById("sub-s3d-trunk").addEventListener("click", () => {
      street3dMetric = "trunk";
      renderSidebarForMode("street3d");
      syncLayerVisibility();
    });
    document.getElementById("sub-s3d-giants").addEventListener("click", () => {
      street3dMetric = "giants";
      renderSidebarForMode("street3d");
      syncLayerVisibility();
    });

    listLabel.textContent = "Smallest street-tree volume LORs";
    populateLorList(street3dData.worst_lors, (l) => `${Math.round(l.vol_med)} m³`, 14.0);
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

function formatThermalTag(level) {
  if (!level) return "";
  const key = String(level).toLowerCase();
  const label = key === "high" ? "High" : key === "medium" ? "Medium" : key === "low" ? "Low" : level;
  return `<br><span class="thermal-tag thermal-tag--${key}">Thermal burden: ${label}</span>`;
}

function applyRule3Threshold(val) {
  rule3Threshold = val;
  const s = summaryData;
  const treeWord = val === 1 ? "tree" : "trees";
  const valEl = document.getElementById("rule3-slider-val");
  if (valEl) valEl.textContent = `≥ ${val} ${treeWord}`;

  if (currentMode === "rule3") {
    map.setPaintProperty("buildings-fill", "fill-color", buildRule3Paint(val));
    const tStats = s?.rule3_thresholds?.[String(val)]?.rule3;
    if (tStats) {
      document.getElementById("stat-1-val").textContent = `${tStats.pct}%`;
      document.getElementById("stat-1-lbl").textContent = `≥ ${val} ${treeWord}`;
      document.getElementById("stat-2-val").textContent = tStats.below.toLocaleString();
      document.getElementById("stat-2-lbl").textContent = `< ${val} ${treeWord}`;
      document.getElementById("stat-3-val").textContent = tStats.median_trees;
    }
    document.getElementById("legend-section").innerHTML = `
      <div class="section-title">Trees within 25 m radius</div>
      <div class="legend-row"><span class="swatch" style="background:#d73027"></span><span><strong>&lt; ${val} ${treeWord}</strong> — below threshold</span></div>
      <div class="ramp-bar ramp-bar--rule3"></div>
      <div class="ramp-ticks"><span>${val}</span><span>20</span><span>40</span><span>60</span><span>75+</span></div>
      <div class="legend-row" style="margin-top:8px"><span class="swatch" style="background:#c8cdcb"></span><span>Non-residential building</span></div>
    `;
  } else if (currentMode === "combined") {
    map.setPaintProperty("buildings-fill", "fill-color", buildCombinedPaint(val));
    const cStats = s?.rule3_thresholds?.[String(val)]?.combined;
    if (cStats) {
      document.getElementById("stat-1-val").textContent = `${cStats.all3_pct_buildings}%`;
      document.getElementById("stat-2-val").textContent = `${cStats.all3_pct_residents}%`;
      document.getElementById("stat-3-val").textContent = cStats.all3_buildings.toLocaleString();
      const d = cStats.distribution;
      document.getElementById("legend-section").innerHTML = `
        <div class="section-title">Rules Met per Residential Building</div>
        <div class="legend-row"><span class="swatch" style="background:#006837"></span><span><strong>3 / 3 rules</strong> (${Number(d["3"]).toLocaleString()})</span></div>
        <div class="legend-row"><span class="swatch" style="background:#96d386"></span><span><strong>2 / 3 rules</strong> (${Number(d["2"]).toLocaleString()})</span></div>
        <div class="legend-row"><span class="swatch" style="background:#f46d43"></span><span><strong>1 / 3 rules</strong> (${Number(d["1"]).toLocaleString()})</span></div>
        <div class="legend-row"><span class="swatch" style="background:#b2182b"></span><span><strong>0 / 3 rules</strong> (${Number(d["0"]).toLocaleString()})</span></div>
        <div class="legend-row"><span class="swatch" style="background:#c8cdcb"></span><span>Non-residential building</span></div>
      `;
    }
  }

  if (lockedFeature && (currentMode === "rule3" || currentMode === "combined")) {
    highlightBuilding(lockedFeature, true);
  }
}

function renderScorecardPills(p) {
  const m3 = Number(p.tree_count ?? 0) >= rule3Threshold;
  const m30 = Number(p.meets_30) === 1;
  const m300 = Number(p.meets_300) === 1;
  inspScorecard.classList.remove("hidden");
  inspScorecard.innerHTML = `
    <div class="score-pill ${m3 ? "" : "fail"}">Rule ${rule3Threshold} ${m3 ? "✓" : "✗"}<span>${p.tree_count} trees</span></div>
    <div class="score-pill ${m30 ? "" : "fail"}">Rule 30 ${m30 ? "✓" : "✗"}<span>${Number(p.canopy_pct).toFixed(1)}%</span></div>
    <div class="score-pill ${m300 ? "" : "fail"}">Rule 300 ${m300 ? "✓" : "✗"}<span>${m300 ? "≤ 300m" : "> 300m"}</span></div>
  `;
}

function highlightBuilding(feature, isLocked = false) {
  const p = feature.properties;
  const count = Number(p.tree_count ?? 0);
  const m3 = count >= rule3Threshold;
  const m30 = Number(p.meets_30) === 1;
  const m300 = Number(p.meets_300) === 1;
  const rulesMet = (m3 ? 1 : 0) + (m30 ? 1 : 0) + (m300 ? 1 : 0);

  inspector.classList.remove("hidden");
  inspLock.classList.toggle("hidden", !isLocked);
  inspTreeViz.classList.add("hidden");
  inspBadge.className = "badge";
  inspCount.className = "big-num";

  if (currentMode === "rule3") {
    const treeWord = rule3Threshold === 1 ? "TREE" : "TREES";
    inspBadge.textContent = m3
      ? (rule3Threshold === 3 ? "MEETS RULE 3" : `MEETS ≥ ${rule3Threshold} ${treeWord}`)
      : `BELOW ${rule3Threshold} ${treeWord}`;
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
  const thermalLine = formatThermalTag(p.thermal_burden);
  inspMeta.innerHTML = `<strong>${bType}</strong><br>${[storeys, residents].filter(Boolean).join(" · ")}${lorLine}${thermalLine}`;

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
  inspTreeViz.classList.add("hidden");
  inspBadge.className = "badge";
  inspCount.className = "big-num";

  map.getSource("hover-building").setData(EMPTY_FC);
  map.getSource("hover-buffer").setData(EMPTY_FC);
  map.getSource("highlighted-trees").setData(EMPTY_FC);
  map.getSource("hover-lor").setData({
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: feature.geometry, properties: {} }],
  });

  if (currentMode === "street3d") {
    const hasSt = p.st_vol_med !== null && p.st_vol_med !== undefined && p.st_vol_med !== "" && Number(p.st_count || 0) > 0;
    const vol = hasSt ? Number(p.st_vol_med) : null;
    const h = hasSt ? Number(p.st_h_med) : null;
    const tr = hasSt ? Number(p.st_trunk_med) : null;
    const cd = hasSt ? Number(p.st_crown_d_med) : null;
    const giants = hasSt ? Number(p.st_giant_pct) : null;
    const top10 = hasSt ? Number(p.st_top10_vol_pct) : null;

    if (!hasSt) {
      inspBadge.textContent = "NO STREET TREES";
      inspCount.textContent = "N/A";
      inspUnit.textContent = "street trees (≥ 5 m)";
    } else if (street3dMetric === "trunk") {
      inspBadge.textContent = tr >= 3.0 ? "HIGH PRUNING CLEARANCE" : tr >= 2.0 ? "MODERATE CLEARANCE" : "LOW BRANCHING";
      if (tr >= 3.0) { inspBadge.classList.add("warn"); inspCount.classList.add("warn"); }
      inspCount.textContent = `${tr.toFixed(1)} m`;
      inspUnit.textContent = "median trunk height";
    } else if (street3dMetric === "giants") {
      inspBadge.textContent = giants >= 18 ? "MATURE CANOPY" : giants >= 8 ? "MIXED AGE" : "FEW MATURE GIANTS";
      if (giants < 8) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
      inspCount.textContent = `${giants.toFixed(1)}%`;
      inspUnit.textContent = "street trees ≥ 18 m";
    } else {
      inspBadge.textContent = vol >= 240 ? "LARGE STREET TREES" : vol >= 140 ? "AVERAGE STREET TREES" : "SMALL STREET TREES";
      if (vol < 140) { inspBadge.classList.add("fail"); inspCount.classList.add("fail"); }
      inspCount.textContent = `${Math.round(vol)} m³`;
      inspUnit.textContent = "median crown volume";
    }

    if (hasSt && street3dData) {
      inspTreeViz.classList.remove("hidden");
      inspTreeViz.innerHTML = renderHoverLorTreeSVG(
        { h, tr, cd, vol },
        street3dData.citywide
      );
    }

    inspMeta.innerHTML = `<strong>${p.plr_name}</strong><br>Bezirksregion: ${p.bzr_name}<br>Street trees (≥ 5 m): <strong>${Number(p.st_count || 0).toLocaleString()}</strong>${formatThermalTag(p.thermal_burden)}`;
    inspExtra.classList.remove("hidden");
    inspExtra.innerHTML = hasSt
      ? `Height <strong>${h.toFixed(1)} m</strong> · Trunk <strong>${tr.toFixed(1)} m</strong> · Crown Ø <strong>${cd.toFixed(1)} m</strong><br>` +
        `Giants ≥ 18 m: <strong>${giants.toFixed(1)}%</strong> · Top 10% hold <strong>${top10.toFixed(0)}%</strong> of vol`
      : "No street trees (≥ 5 m within 14 m of roads) detected in this LOR.";
    return;
  }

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

  inspMeta.innerHTML = `<strong>${p.plr_name}</strong><br>Bezirksregion: ${p.bzr_name}<br>Est. residents: ${Number(p.est_residents || 0).toLocaleString()}${formatThermalTag(p.thermal_burden)}`;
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
  inspTreeViz.classList.add("hidden");
  inspBadge.className = "badge";
  inspCount.className = "big-num";
  inspBadge.textContent = "QUALIFYING PARK ≥ 1 HA";
  inspCount.textContent = `${Number(p.area_ha).toFixed(1)} ha`;
  inspUnit.textContent = "public green space";
  inspMeta.innerHTML = `<strong>${p.namenr || "Public Park"}</strong><br>District: ${p.bezirkname || "Berlin"}`;
  inspExtra.classList.add("hidden");
}

function bindMapInteractions() {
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
  } else if (e.code === "Space") {
    const tag = e.target && e.target.tagName;
    const isTextInput =
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      (tag === "INPUT" && e.target.type !== "checkbox" && e.target.type !== "radio" && e.target.type !== "range") ||
      (e.target && e.target.isContentEditable);
    if (isTextInput) return;
    e.preventDefault();
    if (e.repeat) return;
    hideInspectorMode = !hideInspectorMode;
    inspector.classList.toggle("inspector--suppressed", hideInspectorMode);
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

document.getElementById("toggle-thermal").addEventListener("change", (e) => {
  showThermalOverlay = e.target.checked;
  syncLayerVisibility();
});

document.getElementById("toggle-basemap").addEventListener("change", (e) => {
  setVis("basemap", e.target.checked);
});

document.getElementById("toggle-boundaries").addEventListener("change", (e) => {
  setVis("boundaries-line", e.target.checked);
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


/* =========================================================
   3D Street Trees Mode — Data-Driven Botanical SVG Engine
   ========================================================= */

/**
 * Generates an organic, broadleaf botanical crown path scaled exactly to
 * (cx, crownTopY, crownBaseY, crownWidthPx).
 */
function buildBotanicalCrownPath(cx, topY, baseY, widthPx, seed = 1) {
  const rx = Math.max(3, widthPx / 2);
  const ry = Math.max(4, (baseY - topY) / 2);
  const cy = (topY + baseY) / 2;
  const pts = [];
  const steps = 28;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2 - Math.PI / 2;
    // Slight broadleaf taper: fuller in middle/lower crown, gently narrower at apex
    const verticalBias = 0.92 + 0.12 * Math.sin(a);
    const lobe =
      1 +
      0.085 * Math.sin(a * 5 + seed * 1.7) +
      0.055 * Math.cos(a * 9 - seed * 2.3) +
      0.03 * Math.sin(a * 13 + seed);
    const x = cx + Math.cos(a) * rx * lobe * verticalBias;
    const y = cy + Math.sin(a) * ry * (0.96 + 0.06 * Math.cos(a * 7 + seed));
    pts.push([x, y]);
  }
  // Smooth closed quadratic spline through midpoints
  let d = "";
  for (let i = 0; i < steps; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % steps];
    const mx = (p0[0] + p1[0]) / 2;
    const my = (p0[1] + p1[1]) / 2;
    if (i === 0) {
      const prev = pts[steps - 1];
      const smx = (prev[0] + p0[0]) / 2;
      const smy = (prev[1] + p0[1]) / 2;
      d += `M ${smx.toFixed(1)} ${smy.toFixed(1)} `;
    }
    d += `Q ${p0[0].toFixed(1)} ${p0[1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)} `;
  }
  return d + "Z";
}

function renderTreeGroup({
  cx,
  groundY,
  h,
  tr,
  cd,
  pxPerM,
  fill = "#198c44",
  trunkFill = "#1a6e38",
  opacity = 1,
  dashed = false,
  seed = 1,
}) {
  const hPx = h * pxPerM;
  const trPx = Math.min(tr * pxPerM, hPx * 0.72);
  const wPx = Math.max(4, cd * pxPerM);
  const topY = groundY - hPx;
  const crownBaseY = groundY - trPx;
  const trunkW = Math.max(1.8, Math.min(7, hPx * 0.045));
  const crownPath = buildBotanicalCrownPath(cx, topY, crownBaseY, wPx, seed);

  if (dashed) {
    return `
      <g opacity="${opacity}">
        <path d="${crownPath}" fill="none" stroke="${fill}" stroke-width="1.2" stroke-dasharray="3 2.2"/>
        <line x1="${cx.toFixed(1)}" y1="${groundY.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${crownBaseY.toFixed(1)}" stroke="${fill}" stroke-width="1.2" stroke-dasharray="2.5 2"/>
      </g>
    `;
  }

  return `
    <g opacity="${opacity}">
      <path d="M ${(cx - trunkW * 0.62).toFixed(1)} ${groundY.toFixed(1)}
               L ${(cx - trunkW * 0.36).toFixed(1)} ${(crownBaseY - 2).toFixed(1)}
               L ${(cx + trunkW * 0.36).toFixed(1)} ${(crownBaseY - 2).toFixed(1)}
               L ${(cx + trunkW * 0.62).toFixed(1)} ${groundY.toFixed(1)} Z"
            fill="${trunkFill}"/>
      <path d="${crownPath}" fill="${fill}"/>
    </g>
  `;
}

function renderHumanFigure(x, groundY, pxPerM, color = "#243028") {
  const h = 1.8 * pxPerM;
  const headR = Math.max(1.1, h * 0.13);
  const headY = groundY - h + headR;
  const bodyTop = headY + headR + 0.5;
  const waistY = groundY - h * 0.42;
  return `
    <g fill="${color}" stroke="${color}" stroke-linecap="round">
      <circle cx="${x.toFixed(1)}" cy="${headY.toFixed(1)}" r="${headR.toFixed(1)}" stroke="none"/>
      <line x1="${x.toFixed(1)}" y1="${bodyTop.toFixed(1)}" x2="${x.toFixed(1)}" y2="${waistY.toFixed(1)}" stroke-width="${Math.max(1.2, h * 0.14).toFixed(1)}"/>
      <line x1="${x.toFixed(1)}" y1="${waistY.toFixed(1)}" x2="${(x - h * 0.13).toFixed(1)}" y2="${groundY.toFixed(1)}" stroke-width="${Math.max(1, h * 0.1).toFixed(1)}"/>
      <line x1="${x.toFixed(1)}" y1="${waistY.toFixed(1)}" x2="${(x + h * 0.13).toFixed(1)}" y2="${groundY.toFixed(1)}" stroke-width="${Math.max(1, h * 0.1).toFixed(1)}"/>
    </g>
  `;
}

function renderDimLineV(x, y1, y2, label, side = "left", color = "#3d4a42") {
  const tx = side === "left" ? x - 4 : x + 4;
  const anchor = side === "left" ? "end" : "start";
  const midY = (y1 + y2) / 2 + 3;
  return `
    <g stroke="${color}" stroke-width="0.9" fill="${color}">
      <line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}"/>
      <line x1="${x - 3}" y1="${y1}" x2="${x + 3}" y2="${y1}"/>
      <line x1="${x - 3}" y1="${y2}" x2="${x + 3}" y2="${y2}"/>
      <text x="${tx}" y="${midY.toFixed(1)}" text-anchor="${anchor}" stroke="none" font-size="9.5" font-weight="600">${label}</text>
    </g>
  `;
}

function renderDimLineH(x1, x2, y, label, color = "#3d4a42") {
  const midX = (x1 + x2) / 2;
  return `
    <g stroke="${color}" stroke-width="0.9" fill="${color}">
      <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/>
      <line x1="${x1}" y1="${y - 3}" x2="${x1}" y2="${y + 3}"/>
      <line x1="${x2}" y1="${y - 3}" x2="${x2}" y2="${y + 3}"/>
      <rect x="${(midX - 18).toFixed(1)}" y="${(y - 6).toFixed(1)}" width="36" height="11" fill="#f4f3ee" stroke="none"/>
      <text x="${midX.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" stroke="none" font-size="9.5" font-weight="600">${label}</text>
    </g>
  `;
}

/** Live hover SVG inside the top-right inspector card for any LOR */
function renderHoverLorTreeSVG(lor, city) {
  const W = 236;
  const H = 114;
  const groundY = 98;
  const maxH = Math.max(20, lor.h + 2, city.h_med + 2);
  const pxPerM = 78 / maxH;
  const cx = 110;

  const cityGhost = renderTreeGroup({
    cx,
    groundY,
    h: city.h_med,
    tr: city.trunk_med,
    cd: city.crown_d_med,
    pxPerM,
    fill: "#5b6961",
    opacity: 0.72,
    dashed: true,
    seed: 2,
  });

  const lorColor = lor.vol >= 240 ? "#006837" : lor.vol >= 140 ? "#238b45" : "#c74e32";
  const lorTree = renderTreeGroup({
    cx,
    groundY,
    h: lor.h,
    tr: lor.tr,
    cd: lor.cd,
    pxPerM,
    fill: lorColor,
    trunkFill: lorColor,
    opacity: 0.88,
    seed: Math.round(lor.vol) % 11 + 1,
  });

  const topY = groundY - lor.h * pxPerM;
  const crownBaseY = groundY - lor.tr * pxPerM;
  const humanX = cx + Math.max(lor.cd, city.crown_d_med) * pxPerM * 0.5 + 16;

  return `
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Typical street tree silhouette">
      <line x1="14" y1="${groundY}" x2="${W - 14}" y2="${groundY}" stroke="#7e8881" stroke-width="1"/>
      ${cityGhost}
      ${lorTree}
      ${renderHumanFigure(Math.min(W - 22, humanX), groundY, pxPerM)}
      ${renderDimLineV(cx - Math.max(lor.cd, city.crown_d_med) * pxPerM * 0.5 - 12, topY, groundY, `${lor.h.toFixed(1)}m`, "left")}
      ${lor.tr >= 1.2 ? `<text x="${(cx + Math.max(lor.cd, city.crown_d_med) * pxPerM * 0.5 + 4).toFixed(1)}" y="${(crownBaseY + 3).toFixed(1)}" font-size="8.5" fill="#536058">trunk ${lor.tr.toFixed(1)}m</text>` : ""}
      <text x="${Math.min(W - 22, humanX).toFixed(1)}" y="${groundY + 11}" text-anchor="middle" font-size="8.5" fill="#5a665f">1.8m</text>
    </svg>
    <div class="insp-tree-caption">Solid: this LOR median · Dashed: Berlin street median (${city.h_med.toFixed(1)} m, ${Math.round(city.vol_med)} m³)</div>
  `;
}

/** Main dispatcher for the 3-tab NYC-style editorial story drawer */
function renderStoryDrawer() {
  if (!street3dData) return;
  document.querySelectorAll(".story-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.story === street3dStory);
  });

  if (street3dStory === "inequality") {
    renderStoryInequality(street3dData);
  } else if (street3dStory === "sections") {
    renderStorySections(street3dData);
  } else {
    renderStoryBezirke(street3dData);
  }
}

/** Story Tab 1: 1 Mature Street Tree = ~43 Young Street Trees (Image 1 aesthetic) */
function renderStoryInequality(d) {
  const c = d.citywide;
  const m = c.mature;
  const y = c.young;
  const ratio = Math.round(c.mature_to_young_vol_ratio);
  const ineq = c.inequality;

  const W = 840;
  const H = 176;
  const groundY = 148;
  const pxPerM = 5.6; // 20m tree = 112px tall

  // Left: 1 Mature Giant with NYC-style dimension callouts
  const mCx = 135;
  const mTopY = groundY - m.h_med * pxPerM;
  const mBaseY = groundY - m.trunk_med * pxPerM;
  const mHalfW = (m.crown_d_med * pxPerM) / 2;

  const matureSvg = `
    ${renderTreeGroup({
      cx: mCx,
      groundY,
      h: m.h_med,
      tr: m.trunk_med,
      cd: m.crown_d_med,
      pxPerM,
      fill: "#006837",
      trunkFill: "#00522b",
      seed: 3,
    })}
    ${renderDimLineV(mCx - mHalfW - 14, mTopY, groundY, `${m.h_med.toFixed(1)} m`, "left")}
    ${renderDimLineH(mCx - mHalfW, mCx + mHalfW, mTopY - 11, `${m.crown_d_med.toFixed(1)} m Ø`)}
    ${renderDimLineV(mCx + mHalfW + 12, mTopY, mBaseY, `${m.crown_h_med.toFixed(1)} m`, "right")}
    ${renderHumanFigure(mCx + mHalfW + 48, groundY, pxPerM)}
    <text x="${(mCx + mHalfW + 48).toFixed(1)}" y="${groundY + 13}" text-anchor="middle" font-size="9" fill="#55625a">1.8 m</text>
    <text x="${mCx}" y="${groundY + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#18231d">1 Mature Street Tree (≥ 18 m)</text>
    <text x="${mCx}" y="${groundY + 26}" text-anchor="middle" font-size="9.5" fill="#4f5d55">Median ${Math.round(m.vol_med).toLocaleString()} m³ crown volume</text>
  `;

  // Equals sign
  const eqSvg = `
    <text x="292" y="102" text-anchor="middle" font-size="26" font-weight="800" fill="#1b2420">=</text>
    <text x="292" y="119" text-anchor="middle" font-size="9.5" font-weight="600" fill="#55625a">same crown</text>
    <text x="292" y="130" text-anchor="middle" font-size="9.5" font-weight="600" fill="#55625a">volume</text>
  `;

  // Right: 43 Young Street Trees (< 8 m) arranged in 2 neat staggered rows to exact scale!
  const count = Math.min(50, Math.max(10, ratio));
  const row1Count = Math.ceil(count / 2);
  const row2Count = count - row1Count;
  const startX = 342;
  const endX = W - 26;
  const spanX = endX - startX;

  let youngTreesSvg = "";
  // Back row (slightly lighter green, raised baseline for clear depth)
  for (let i = 0; i < row2Count; i++) {
    const cx = startX + (spanX / Math.max(1, row2Count - 1)) * i;
    youngTreesSvg += renderTreeGroup({
      cx,
      groundY: 82,
      h: y.h_med,
      tr: y.trunk_med,
      cd: y.crown_d_med,
      pxPerM,
      fill: "#74c476",
      trunkFill: "#4e9a54",
      opacity: 0.92,
      seed: (i % 7) + 1,
    });
  }
  // Front row on main ground line
  for (let i = 0; i < row1Count; i++) {
    const cx = startX + (spanX / Math.max(1, row1Count - 1)) * i;
    youngTreesSvg += renderTreeGroup({
      cx,
      groundY,
      h: y.h_med,
      tr: y.trunk_med,
      cd: y.crown_d_med,
      pxPerM,
      fill: "#31a354",
      trunkFill: "#237a3d",
      seed: ((i + 3) % 7) + 1,
    });
  }

  const youngCenterX = (startX + endX) / 2;
  const youngLabels = `
    <line x1="${startX - 10}" y1="82" x2="${endX + 10}" y2="82" stroke="#c8c7be" stroke-width="0.8" stroke-dasharray="2 2"/>
    <text x="${youngCenterX.toFixed(1)}" y="${groundY + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#18231d">${ratio} Young Street Trees (&lt; 8 m tall)</text>
    <text x="${youngCenterX.toFixed(1)}" y="${groundY + 26}" text-anchor="middle" font-size="9.5" fill="#4f5d55">Each median ${y.h_med.toFixed(1)} m tall · ${y.crown_d_med.toFixed(1)} m Ø · ${Math.round(y.vol_med)} m³ volume</text>
  `;

  const top10 = ineq.top10_pct;
  const next10 = Math.max(0, +(ineq.top20_pct - ineq.top10_pct).toFixed(1));
  const mid30 = Math.max(0, +(ineq.top50_pct - ineq.top20_pct).toFixed(1));
  const bot50 = ineq.bottom50_pct;

  storyBody.innerHTML = `
    <div class="story-headline-row">
      <h2 class="story-headline">Why 1-for-1 replacement planting is a math illusion</h2>
      <span class="story-sub">All ${c.count.toLocaleString()} Berlin street trees (≥ 5 m, forests &amp; parks excluded)</span>
    </div>
    <div class="story-svg-wrap">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:620px;display:block">
        <line x1="16" y1="${groundY}" x2="${W - 16}" y2="${groundY}" stroke="#6c766f" stroke-width="1.1"/>
        ${matureSvg}
        ${eqSvg}
        ${youngTreesSvg}
        ${youngLabels}
      </svg>
    </div>
    <div class="conc-bar-wrap">
      <div class="conc-bar" title="Share of total Berlin street-tree crown volume">
        <div class="conc-seg" style="width:${top10}%;background:#005a28">Top 10%: ${top10}%</div>
        <div class="conc-seg" style="width:${next10}%;background:#238b45">${next10}%</div>
        <div class="conc-seg" style="width:${mid30}%;background:#74c476;color:#14351e">${mid30}%</div>
        <div class="conc-seg" style="width:${bot50}%;background:#d9f0a3;color:#27442d">${bot50}%</div>
      </div>
      <div class="conc-legend">
        <span><i class="conc-dot" style="background:#005a28"></i>Top 10% trees = <strong>${top10}%</strong> vol</span>
        <span><i class="conc-dot" style="background:#238b45"></i>Next 10% = ${next10}%</span>
        <span><i class="conc-dot" style="background:#74c476"></i>Mid 30% = ${mid30}%</span>
        <span><i class="conc-dot" style="background:#d9f0a3"></i>Bottom 50% = <strong>${bot50}%</strong> vol</span>
      </div>
    </div>
  `;
}

/** Story Tab 2: Forest vs Residential vs Arterial Lichtraumprofil + Thermal Stress (Image 2 aesthetic) */
function renderStorySections(d) {
  const f = d.habitats.forest;
  const r = d.road_classes.residential;
  const s = d.road_classes.secondary;
  const p = d.road_classes.primary;
  const th = d.thermal;

  const W = 840;
  const H = 180;
  const groundY = 148;
  const pxPerM = 5.2; // 21.7m forest tree = 113px

  const panels = [
    {
      cx: 105,
      title: "Berlin Forest",
      sub: `${f.h_med.toFixed(1)} m · ${Math.round(f.vol_med)} m³ (${f.share_vol_pct}% city vol)`,
      data: f,
      fill: "#0b5d2a",
      trunkFill: "#07421e",
      seed: 1,
      extra: (cx) => renderHumanFigure(cx + 38, groundY, pxPerM),
    },
    {
      cx: 325,
      title: "Residential Street",
      sub: `Trunk ${r.trunk_med.toFixed(1)} m · Crown ratio ${Math.round(r.crown_ratio * 100)}% · ${Math.round(r.vol_med)} m³`,
      data: r,
      fill: "#238b45",
      trunkFill: "#1b6b35",
      seed: 4,
      extra: (cx) => `
        ${renderHumanFigure(cx - 28, groundY, pxPerM)}
        <!-- Cyclist silhouette -->
        <g stroke="#3d4942" stroke-width="1" fill="none">
          <circle cx="${cx + 28}" cy="${groundY - 3}" r="3"/>
          <circle cx="${cx + 40}" cy="${groundY - 3}" r="3"/>
          <path d="M ${cx + 28} ${groundY - 3} L ${cx + 34} ${groundY - 8} L ${cx + 40} ${groundY - 3}"/>
          <circle cx="${cx + 35}" cy="${groundY - 12}" r="1.6" fill="#3d4942" stroke="none"/>
        </g>
      `,
    },
    {
      cx: 545,
      title: "Secondary Road",
      sub: `Trunk ${s.trunk_med.toFixed(1)} m · Crown ratio ${Math.round(s.crown_ratio * 100)}% · ${Math.round(s.vol_med)} m³`,
      data: s,
      fill: "#66a64f",
      trunkFill: "#4d7f3b",
      seed: 6,
      extra: (cx) => `
        <!-- Car silhouette (~1.5m tall) -->
        <g stroke="#4b554f" stroke-width="1" fill="#e6e5de">
          <path d="M ${cx + 24} ${groundY - 2} L ${cx + 24} ${groundY - 7} L ${cx + 29} ${groundY - 10} L ${cx + 42} ${groundY - 10} L ${cx + 47} ${groundY - 7} L ${cx + 49} ${groundY - 2} Z"/>
          <circle cx="${cx + 29}" cy="${groundY - 2}" r="2.1" fill="#4b554f"/>
          <circle cx="${cx + 44}" cy="${groundY - 2}" r="2.1" fill="#4b554f"/>
        </g>
      `,
    },
    {
      cx: 745,
      title: "Primary Arterial",
      sub: `Trunk ${p.trunk_med.toFixed(1)} m · Crown ratio ${Math.round(p.crown_ratio * 100)}% · ${Math.round(p.vol_med)} m³`,
      data: p,
      fill: "#c76838",
      trunkFill: "#8e4522",
      seed: 9,
      extra: (cx) => {
        const clearY = groundY - 4.5 * pxPerM;
        return `
          <!-- Bus/truck Lichtraumprofil (4.5m clearance) -->
          <line x1="${cx - 46}" y1="${clearY.toFixed(1)}" x2="${cx + 56}" y2="${clearY.toFixed(1)}" stroke="#9c1458" stroke-width="1" stroke-dasharray="3 2"/>
          <text x="${cx + 56}" y="${(clearY - 3).toFixed(1)}" text-anchor="end" font-size="8.5" font-weight="700" fill="#9c1458">4.5m clearance</text>
          <g stroke="#5b454c" stroke-width="1" fill="#efe6e9">
            <rect x="${cx + 22}" y="${(groundY - 3.6 * pxPerM).toFixed(1)}" width="32" height="${(3.3 * pxPerM).toFixed(1)}" rx="2"/>
            <circle cx="${cx + 28}" cy="${groundY - 2}" r="2.3" fill="#5b454c"/>
            <circle cx="${cx + 48}" cy="${groundY - 2}" r="2.3" fill="#5b454c"/>
          </g>
        `;
      },
    },
  ];

  const svgContent = panels
    .map((pan) => {
      const topY = groundY - pan.data.h_med * pxPerM;
      const baseY = groundY - pan.data.trunk_med * pxPerM;
      const halfW = (pan.data.crown_d_med * pxPerM) / 2;
      return `
        ${renderTreeGroup({
          cx: pan.cx,
          groundY,
          h: pan.data.h_med,
          tr: pan.data.trunk_med,
          cd: pan.data.crown_d_med,
          pxPerM,
          fill: pan.fill,
          trunkFill: pan.trunkFill,
          seed: pan.seed,
        })}
        ${pan.extra(pan.cx)}
        ${renderDimLineV(pan.cx - halfW - 9, topY, groundY, `${pan.data.h_med.toFixed(1)}m`, "left")}
        ${pan.data.trunk_med >= 2.2 ? `<line x1="${(pan.cx - halfW - 2).toFixed(1)}" y1="${baseY.toFixed(1)}" x2="${(pan.cx + 12).toFixed(1)}" y2="${baseY.toFixed(1)}" stroke="#5c665f" stroke-width="0.7" stroke-dasharray="2 2"/>` : ""}
        <text x="${pan.cx}" y="${groundY + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#18231d">${pan.title}</text>
        <text x="${pan.cx}" y="${groundY + 26}" text-anchor="middle" font-size="8.8" fill="#4f5d55">${pan.sub}</text>
      `;
    })
    .join("");

  storyBody.innerHTML = `
    <div class="story-headline-row">
      <h2 class="story-headline">How road clearance (Lichtraumprofil) reshapes Berlin's street trees</h2>
      <span class="story-sub">Trunk height rises from ${r.trunk_med.toFixed(1)} m on residential streets to ${p.trunk_med.toFixed(1)} m on primary arterials</span>
    </div>
    <div class="story-svg-wrap">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:640px;display:block">
        <line x1="16" y1="${groundY}" x2="${W - 16}" y2="${groundY}" stroke="#6c766f" stroke-width="1.1"/>
        ${svgContent}
      </svg>
    </div>
    <div class="thermal-strip">
      <span><strong>Heat Equity Gap:</strong> Street trees in Berlin's hottest neighborhoods carry nearly half the average canopy volume:</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <span class="thermal-pill-stat thermal-pill-stat--low">Low heat: ${Math.round(th.low.vol_mean)} m³ avg (${Math.round(th.low.vol_med)} med)</span>
        <span class="thermal-pill-stat thermal-pill-stat--med">Medium: ${Math.round(th.medium.vol_mean)} m³ avg</span>
        <span class="thermal-pill-stat thermal-pill-stat--high">High heat: ${Math.round(th.high.vol_mean)} m³ avg (${Math.round(th.high.vol_med)} med)</span>
      </div>
    </div>
  `;
}

/** Story Tab 3: All 12 Bezirke Street-Tree Silhouettes (Forests Excluded, Clickable) */
function renderStoryBezirke(d) {
  const pxPerM = 3.2; // 21m P90 giant = 67px
  const W = 104;
  const H = 82;
  const groundY = 74;

  const cards = d.bezirke
    .map((b, idx) => {
      const cx = 48;
      const ghostP90 = renderTreeGroup({
        cx,
        groundY,
        h: b.h_p90,
        tr: Math.max(1.5, b.trunk_med * 1.15),
        cd: b.crown_d_p90,
        pxPerM,
        fill: "#7c8a81",
        opacity: 0.55,
        dashed: true,
        seed: idx + 2,
      });
      const fill = b.vol_med >= 210 ? "#006837" : b.vol_med >= 160 ? "#238b45" : "#66a64f";
      const medTree = renderTreeGroup({
        cx,
        groundY,
        h: b.h_med,
        tr: b.trunk_med,
        cd: b.crown_d_med,
        pxPerM,
        fill,
        trunkFill: fill,
        seed: idx + 1,
      });

      const shortName = b.name
        .replace("Charlottenburg-Wilmersdorf", "Charl.-Wilmersdorf")
        .replace("Friedrichshain-Kreuzberg", "Fhain-Kreuzberg")
        .replace("Tempelhof-Schöneberg", "Tempelh.-Schöneb.")
        .replace("Marzahn-Hellersdorf", "Marzahn-Hellersd.")
        .replace("Steglitz-Zehlendorf", "Steglitz-Zehlend.");

      return `
        <div class="bezirk-card" data-lon="${b.lon}" data-lat="${b.lat}" title="${b.name}: ${b.count.toLocaleString()} street trees · Median ${b.h_med.toFixed(1)} m tall, trunk ${b.trunk_med.toFixed(1)} m, ${Math.round(b.vol_med)} m³ · Click to fly">
          <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">
            <line x1="8" y1="${groundY}" x2="${W - 8}" y2="${groundY}" stroke="#8c9690" stroke-width="0.9"/>
            ${ghostP90}
            ${medTree}
            ${renderHumanFigure(84, groundY, pxPerM)}
          </svg>
          <div class="bezirk-card-name">${shortName}</div>
          <div class="bezirk-card-stat"><strong>${Math.round(b.vol_med)} m³</strong> · ${b.h_med.toFixed(1)}m · tr ${b.trunk_med.toFixed(1)}m</div>
        </div>
      `;
    })
    .join("");

  storyBody.innerHTML = `
    <div class="story-headline-row">
      <h2 class="story-headline">The typical street tree of each Berlin Bezirk (forests &amp; parks excluded)</h2>
      <span class="story-sub">Solid: median · Dashed: 90th-percentile giant · Click any Bezirk to fly there</span>
    </div>
    <div class="bezirk-grid">${cards}</div>
  `;

  storyBody.querySelectorAll(".bezirk-card").forEach((card) => {
    card.addEventListener("click", () => {
      const lon = Number(card.dataset.lon);
      const lat = Number(card.dataset.lat);
      map.flyTo({ center: [lon, lat], zoom: 12.2, duration: 900 });
    });
  });
}

// Story drawer UI listeners
document.querySelectorAll(".story-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    street3dStory = btn.dataset.story;
    if (storyDrawer.classList.contains("collapsed")) {
      storyDrawer.classList.remove("collapsed");
      document.getElementById("story-toggle-btn").textContent = "−";
    }
    renderStoryDrawer();
  });
});

document.getElementById("story-toggle-btn").addEventListener("click", () => {
  const collapsed = storyDrawer.classList.toggle("collapsed");
  document.getElementById("story-toggle-btn").textContent = collapsed ? "+" : "−";
});
