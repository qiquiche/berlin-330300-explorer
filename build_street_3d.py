"""Build 3D street-tree morphology statistics for the Berlin 3-30-300 Web Explorer.

Processes all 8.95M IOER LiDAR trees (in memory-safe chunks) and classifies each
tree >= 5 m into: forest, park, street (within 14 m of OSM road), or courtyard/private.

Outputs:
  - data/street_3d.json  (citywide inequality, habitats, 12 Bezirke, road classes, thermal, worst LORs)
  - updates data/lors.geojson in place with per-LOR street-tree 3D metrics (forests & parks excluded)
"""

import json
import sqlite3
import time
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely import points as shp_points

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = Path(__file__).resolve().parent
DATA_DIR = WEB_DIR / "data"

TREES_GPKG = ROOT / "parameterized_tree_positions_berlin_lidar_2021.gpkg"
TREES_TABLE = "parameterized_tree_positions_berlin_lidar_2021_epsg25833"
LORS_GPKG = ROOT / "a_lor_plr_2021.gpkg"
PARKS_GPKG = ROOT / "gruenanlagen.gpkg"
OSM_PBF = ROOT / "berlin-latest.osm.pbf"
THERMAL_GEOJSON = ROOT / "Kernindikator Thermische Belastung.geojson"

BEZIRK_NAMES = {
    "01": "Mitte",
    "02": "Friedrichshain-Kreuzberg",
    "03": "Pankow",
    "04": "Charlottenburg-Wilmersdorf",
    "05": "Spandau",
    "06": "Steglitz-Zehlendorf",
    "07": "Tempelhof-Schöneberg",
    "08": "Neukölln",
    "09": "Treptow-Köpenick",
    "10": "Marzahn-Hellersdorf",
    "11": "Lichtenberg",
    "12": "Reinickendorf",
}

MIN_TREE_HEIGHT = 5.0
ROAD_MAX_DIST = 14.0
CHUNK_SIZE = 1_500_000


def summarize_group(df: pd.DataFrame) -> dict:
    if len(df) == 0:
        return {}
    h = df["tree_height"].values
    tr = df["trunk_height"].values
    ch = df["crown_height"].values
    cd = df["crown_diameter"].values
    vol = df["crown_volume"].values
    cr = ch / np.where(h > 0, h, np.nan)

    v_sorted = np.sort(vol)
    total_v = float(v_sorted.sum())
    k10 = max(1, int(np.ceil(len(v_sorted) * 0.10)))
    top10_pct = float(v_sorted[-k10:].sum() / total_v * 100.0) if total_v > 0 else 0.0

    return {
        "count": int(len(df)),
        "h_med": round(float(np.median(h)), 2),
        "h_p90": round(float(np.percentile(h, 90)), 2),
        "trunk_med": round(float(np.median(tr)), 2),
        "crown_h_med": round(float(np.median(ch)), 2),
        "crown_d_med": round(float(np.median(cd)), 2),
        "crown_d_p90": round(float(np.percentile(cd, 90)), 2),
        "vol_med": round(float(np.median(vol)), 1),
        "vol_mean": round(float(np.mean(vol)), 1),
        "vol_p90": round(float(np.percentile(vol, 90)), 1),
        "crown_ratio": round(float(np.nanmedian(cr)), 3),
        "giant_pct": round(float((h >= 18.0).mean() * 100.0), 1),
        "young_pct": round(float((h < 8.0).mean() * 100.0), 1),
        "top10_vol_pct": round(top10_pct, 1),
        "total_vol": round(total_v, 0),
    }


def main():
    t0 = time.time()
    print("1. Loading LORs, Thermal Stress, Parks, OSM Forests, and OSM Roads...")
    lors = gpd.read_file(LORS_GPKG)[["plr_id", "plr_name", "bzr_name", "geometry"]].to_crs("EPSG:25833")
    lors["plr_id"] = lors["plr_id"].astype(str).str.zfill(8)
    lors["bez_code"] = lors["plr_id"].str[:2]
    lors["bezirk"] = lors["bez_code"].map(BEZIRK_NAMES)

    with open(THERMAL_GEOJSON, encoding="utf-8") as f:
        therm_gj = json.load(f)
    therm_df = pd.DataFrame([feat["properties"] for feat in therm_gj["features"]])
    therm_df["plr_id"] = therm_df["plr"].astype(str).str.zfill(8)
    lors = lors.merge(
        therm_df[["plr_id", "ekategorie"]].drop_duplicates("plr_id").rename(columns={"ekategorie": "thermal"}),
        on="plr_id",
        how="left",
    )
    lors["thermal"] = lors["thermal"].fillna("")

    # Representative points for Bezirke & LORs (WGS84)
    lor_pts = lors.geometry.representative_point().to_crs("EPSG:4326")
    lors["lon"] = lor_pts.x.round(5)
    lors["lat"] = lor_pts.y.round(5)

    bez_geom = lors.dissolve(by="bez_code")[["geometry"]].reset_index()
    bez_pts = bez_geom.geometry.representative_point().to_crs("EPSG:4326")
    bez_centers = {
        row["bez_code"]: (round(float(pt.x), 5), round(float(pt.y), 5))
        for (_, row), pt in zip(bez_geom.iterrows(), bez_pts)
    }

    parks = gpd.read_file(PARKS_GPKG)[["geometry"]].to_crs("EPSG:25833")

    t_osm = time.time()
    forests = gpd.read_file(
        OSM_PBF,
        layer="multipolygons",
        where="landuse IN ('forest') OR \"natural\" IN ('wood')",
        columns=["landuse", "natural"],
    ).to_crs("EPSG:25833")
    roads = gpd.read_file(
        OSM_PBF,
        layer="lines",
        where="highway IN ('primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified')",
        columns=["highway"],
    ).to_crs("EPSG:25833")
    print(f"   Loaded {len(forests):,} forests & {len(roads):,} roads in {time.time()-t_osm:.1f}s")

    print(f"2. Streaming all trees >= {MIN_TREE_HEIGHT} m from {TREES_GPKG.name} in chunks of {CHUNK_SIZE:,}...")
    conn = sqlite3.connect(TREES_GPKG)
    cur = conn.cursor()
    max_id = cur.execute(f"SELECT MAX(id) FROM {TREES_TABLE}").fetchone()[0]

    # Collect compact DataFrames for street trees (full) + habitat summaries (via chunked concat of essential cols)
    hab_chunks = []
    street_chunks = []

    for start_id in range(1, max_id + 1, CHUNK_SIZE):
        end_id = start_id + CHUNK_SIZE - 1
        tc = time.time()
        chunk = pd.read_sql_query(
            f"""
            SELECT tree_height, crown_diameter, crown_height, crown_volume, trunk_height, x, y
            FROM {TREES_TABLE}
            WHERE id BETWEEN {start_id} AND {end_id}
              AND tree_height >= {MIN_TREE_HEIGHT}
            """,
            conn,
        )
        if len(chunk) == 0:
            continue

        gdf = gpd.GeoDataFrame(
            chunk,
            geometry=shp_points(chunk["x"].values, chunk["y"].values),
            crs="EPSG:25833",
        )
        # Spatial join with LORs (keeps only trees inside Berlin)
        gdf = gpd.sjoin(
            gdf,
            lors[["plr_id", "bez_code", "thermal", "geometry"]],
            how="inner",
            predicate="within",
        ).drop(columns=["index_right"])
        gdf = gdf.reset_index(drop=True)

        # Forest & Park flags
        in_forest = gpd.sjoin(gdf[["geometry"]], forests[["geometry"]], how="inner", predicate="within").index.unique()
        is_forest = np.zeros(len(gdf), dtype=bool)
        is_forest[in_forest] = True

        in_park = gpd.sjoin(gdf[["geometry"]], parks[["geometry"]], how="inner", predicate="within").index.unique()
        is_park = np.zeros(len(gdf), dtype=bool)
        is_park[in_park] = True

        # Nearest road within 14 m for non-forest, non-park trees
        cand_idx = np.where((~is_forest) & (~is_park))[0]
        cand = gdf.iloc[cand_idx][["geometry"]]
        near = gpd.sjoin_nearest(cand, roads[["highway", "geometry"]], how="left", max_distance=ROAD_MAX_DIST)
        near = near[~near.index.duplicated(keep="first")]

        highway = pd.Series(index=gdf.index, dtype="object")
        highway.loc[near.index] = near["highway"]

        habitat = np.full(len(gdf), "courtyard_private", dtype="object")
        habitat[highway.notna().values] = "street"
        habitat[is_park] = "park"
        habitat[is_forest] = "forest"

        gdf["habitat"] = habitat
        gdf["highway"] = highway.values

        # Keep compact columns for habitats (drop geometry, x, y)
        hab_chunks.append(
            gdf[["habitat", "tree_height", "trunk_height", "crown_height", "crown_diameter", "crown_volume"]].copy()
        )
        st_sub = gdf[gdf["habitat"] == "street"][
            ["plr_id", "bez_code", "thermal", "highway", "tree_height", "trunk_height", "crown_height", "crown_diameter", "crown_volume"]
        ].copy()
        street_chunks.append(st_sub)
        print(f"   Chunk {start_id:,}..{end_id:,}: {len(gdf):,} Berlin trees >=5m ({len(st_sub):,} street) in {time.time()-tc:.1f}s")

    conn.close()

    all_hab = pd.concat(hab_chunks, ignore_index=True)
    st = pd.concat(street_chunks, ignore_index=True)
    del hab_chunks, street_chunks
    print(f"3. Aggregating {len(all_hab):,} Berlin trees (>=5m) and {len(st):,} street trees...")

    # 3A. Habitats
    total_trees_5m = len(all_hab)
    total_vol_5m = float(all_hab["crown_volume"].sum())
    habitats = {}
    for h_key in ["forest", "park", "street", "courtyard_private"]:
        sub = all_hab[all_hab["habitat"] == h_key]
        s = summarize_group(sub)
        s["share_trees_pct"] = round(len(sub) / total_trees_5m * 100.0, 1)
        s["share_vol_pct"] = round(s["total_vol"] / total_vol_5m * 100.0, 1)
        habitats[h_key] = s

    # 3B. Citywide street trees & inequality
    city_st = summarize_group(st)
    v_sorted = np.sort(st["crown_volume"].values)
    v_total = float(v_sorted.sum())
    n_st = len(v_sorted)
    inequality = {}
    for pct in [1, 5, 10, 20, 50]:
        k = max(1, int(np.ceil(n_st * pct / 100.0)))
        inequality[f"top{pct}_pct"] = round(float(v_sorted[-k:].sum() / v_total * 100.0), 1)
        inequality[f"bottom{pct}_pct"] = round(float(v_sorted[:k].sum() / v_total * 100.0), 1)

    young = st[st["tree_height"] < 8.0]
    mature = st[st["tree_height"] >= 18.0]
    young_stats = summarize_group(young)
    mature_stats = summarize_group(mature)
    vol_ratio = round(mature_stats["vol_med"] / young_stats["vol_med"], 1)

    # 3C. 12 Bezirke (street trees only)
    bezirke = []
    for code, name in BEZIRK_NAMES.items():
        sub = st[st["bez_code"] == code]
        s = summarize_group(sub)
        lon, lat = bez_centers[code]
        bezirke.append({"code": code, "name": name, "lon": lon, "lat": lat, **s})
    bezirke.sort(key=lambda d: d["vol_med"], reverse=True)

    # 3D. Road classes (Lichtraumprofil)
    road_classes = {}
    for hw in ["residential", "tertiary", "secondary", "primary"]:
        road_classes[hw] = summarize_group(st[st["highway"] == hw])

    # 3E. Thermal stress
    thermal = {}
    for th in ["low", "medium", "high"]:
        thermal[th] = summarize_group(st[st["thermal"] == th])

    # 3F. Per-LOR street-tree stats
    lor_rows = []
    for plr_id, grp in st.groupby("plr_id"):
        s = summarize_group(grp)
        lor_rows.append({"plr_id": plr_id, **s})
    lor_st_df = pd.DataFrame(lor_rows).set_index("plr_id")

    # Update data/lors.geojson in place with st_* properties
    lors_gj_path = DATA_DIR / "lors.geojson"
    with open(lors_gj_path, encoding="utf-8") as f:
        lors_gj = json.load(f)

    lor_lookup = lors.set_index("plr_id")[["plr_name", "bzr_name", "lon", "lat"]].to_dict("index")
    for feat in lors_gj["features"]:
        pid = str(feat["properties"]["plr_id"]).zfill(8)
        if pid in lor_st_df.index:
            r = lor_st_df.loc[pid]
            feat["properties"]["st_count"] = int(r["count"])
            feat["properties"]["st_vol_med"] = float(r["vol_med"])
            feat["properties"]["st_h_med"] = float(r["h_med"])
            feat["properties"]["st_trunk_med"] = float(r["trunk_med"])
            feat["properties"]["st_crown_h_med"] = float(r["crown_h_med"])
            feat["properties"]["st_crown_d_med"] = float(r["crown_d_med"])
            feat["properties"]["st_crown_ratio"] = float(r["crown_ratio"])
            feat["properties"]["st_giant_pct"] = float(r["giant_pct"])
            feat["properties"]["st_young_pct"] = float(r["young_pct"])
            feat["properties"]["st_top10_vol_pct"] = float(r["top10_vol_pct"])
        else:
            feat["properties"]["st_count"] = 0
            feat["properties"]["st_vol_med"] = None
            feat["properties"]["st_h_med"] = None
            feat["properties"]["st_trunk_med"] = None
            feat["properties"]["st_crown_h_med"] = None
            feat["properties"]["st_crown_d_med"] = None
            feat["properties"]["st_crown_ratio"] = None
            feat["properties"]["st_giant_pct"] = None
            feat["properties"]["st_young_pct"] = None
            feat["properties"]["st_top10_vol_pct"] = None

    with open(lors_gj_path, "w", encoding="utf-8") as f:
        json.dump(lors_gj, f)
    print(f"   Updated {lors_gj_path} with per-LOR street-tree 3D metrics")

    # Lowest-volume populated street-tree LORs (at least 100 street trees)
    elig = lor_st_df[lor_st_df["count"] >= 100].sort_values("vol_med").head(15)
    worst_lors = []
    for pid, r in elig.iterrows():
        meta = lor_lookup.get(pid, {})
        worst_lors.append({
            "plr_id": pid,
            "name": meta.get("plr_name", pid),
            "bzr": meta.get("bzr_name", ""),
            "vol_med": float(r["vol_med"]),
            "h_med": float(r["h_med"]),
            "trunk_med": float(r["trunk_med"]),
            "giant_pct": float(r["giant_pct"]),
            "lon": float(meta.get("lon", 13.405)),
            "lat": float(meta.get("lat", 52.52)),
        })

    out = {
        "meta": {
            "min_tree_height_m": MIN_TREE_HEIGHT,
            "road_buffer_m": ROAD_MAX_DIST,
            "total_trees_5m": int(total_trees_5m),
        },
        "citywide": {
            **city_st,
            "inequality": inequality,
            "young": young_stats,
            "mature": mature_stats,
            "mature_to_young_vol_ratio": vol_ratio,
        },
        "habitats": habitats,
        "bezirke": bezirke,
        "road_classes": road_classes,
        "thermal": thermal,
        "worst_lors": worst_lors,
    }

    out_path = DATA_DIR / "street_3d.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)

    print(f"\nDone in {time.time()-t0:.1f}s -> saved {out_path} ({out_path.stat().st_size/1024:.1f} KB)")
    print(f"Citywide street trees (>=5m): {city_st['count']:,} | med vol={city_st['vol_med']} m³ | top10%={inequality['top10_pct']}% | 1 mature = {vol_ratio}x young")


if __name__ == "__main__":
    main()
