"""Download low clearances from the federal National Bridge Inventory (NBI), via the US DOT's
public copy (BTS National Transportation Atlas Database), into tools/.cache/nbi.json.
Then run tools/fetch_heights.py, which adds them to the heights/ files next to the
OpenStreetMap ones.

Run from the repo root:  python tools/fetch_nbi.py

Two kinds of clearance are kept, both under 5.5 m (18 ft):
  under: a road passes UNDER the bridge (item 54A = H); the height is item 54B.
         The low road is the one named in "features intersected" (item 6A).
  over:  the bridge itself has something overhead, like a truss (item 53).
         The low road is the one the bridge carries (item 7).
"""
import json, os, sys, time, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "tools", ".cache")
URL = ("https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/"
       "NTAD_National_Bridge_Inventory/FeatureServer/0/query")
FIELDS = ("STATE_CODE_001,STRUCTURE_NUMBER_008,FEATURES_DESC_006A,FACILITY_CARRIED_007,"
          "VERT_CLR_UND_REF_054A,VERT_CLR_UND_054B,VERT_CLR_OVER_MT_053,LATDD,LONGDD")
WHERE = ("(VERT_CLR_UND_REF_054A='H' AND VERT_CLR_UND_054B>0 AND VERT_CLR_UND_054B<5.5) OR "
         "(VERT_CLR_OVER_MT_053>0 AND VERT_CLR_OVER_MT_053<5.5)")
PAGE = 2000


def get(params):
    q = URL + "?" + urllib.parse.urlencode(params)
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(q, headers={"User-Agent": "truck-router"}), timeout=120) as r:
                j = json.load(r)
            if "error" in j:
                raise RuntimeError(j["error"])
            return j
        except Exception as e:
            print("  retry:", e, flush=True)
            time.sleep(10 * (attempt + 1))
    raise SystemExit("gave up")


def main():
    os.makedirs(CACHE, exist_ok=True)
    total = get({"where": WHERE, "returnCountOnly": "true", "f": "json"})["count"]
    rows, off = [], 0
    while off < total:
        j = get({"where": WHERE, "outFields": FIELDS, "returnGeometry": "false",
                 "orderByFields": "OBJECTID", "resultOffset": off, "resultRecordCount": PAGE, "f": "json"})
        feats = j.get("features", [])
        if not feats:
            break
        rows += [f["attributes"] for f in feats]
        off += len(feats)
        print(f"{off}/{total}", flush=True)
        time.sleep(1)
    with open(os.path.join(CACHE, "nbi.json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh)
    print(f"saved {len(rows)} bridges", flush=True)


if __name__ == "__main__":
    sys.exit(main())
