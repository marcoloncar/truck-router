"""Download every OpenStreetMap clearance height (maxheight) in the US and nearby
border areas from Overpass, and write them as small per-region files the page loads.

Run from the repo root:  python tools/fetch_heights.py
Fetch some areas first:  python tools/fetch_heights.py --only 40,-77 36,-77
  (south-west corners of 4-degree chunks; writes files from whatever is downloaded so far)
Downloads are cached per chunk in tools/.cache, so a stopped run resumes where it left off.
Delete that folder to fetch everything fresh.

Output:
  heights/index.json        {"date": "...", "tiles": ["41_-88", ...]}
  heights/<lat>_<lon>.json  [[lon, lat, metres, "w123"], ...] for a 1x1 degree square
                            (lat/lon = the square's south-west corner, rounded down)
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "heights")
CACHE = os.path.join(ROOT, "tools", ".cache")
SERVERS = ["https://overpass-api.de/api/interpreter",
           "https://overpass.private.coffee/api/interpreter"]
UA = "truck-router-heights/1.0"

# Areas to cover: (south, west, north, east), cut into CHUNK-degree squares.
AREAS = [(24, -125, 50, -66),    # lower 48 (+ border strips of Canada and Mexico)
         (51, -180, 72, -129),   # Alaska
         (18, -161, 23, -154)]   # Hawaii
CHUNK = 4


def parse_h(v):
    """Same rules as parseH() in index.html. Returns metres or None."""
    if not v:
        return None
    v = v.strip().replace("\u2019", "'").replace("\u2032", "'")
    v = v.replace("\u201d", '"').replace("\u2033", '"').replace("''", '"')
    m = re.match(r"^(\d+(?:\.\d+)?)\s*m?$", v)
    if m:
        return float(m.group(1))
    m = re.match(r"^(\d+)\s*(?:'|ft)\s*(?:(\d+(?:\.\d+)?)\s*(?:\"|in)?)?$", v)
    if m:
        return (int(m.group(1)) * 12 + float(m.group(2) or 0)) * 0.0254
    return None


def query(s, w, n, e):
    bb = f"{s},{w},{n},{e}"
    q = (f'[out:json][timeout:300];(way["maxheight"]({bb});way["maxheight:physical"]({bb});'
         f'node["maxheight"]({bb}););out center tags;')
    body = urllib.parse.urlencode({"data": q}).encode()
    wait = 30
    for attempt in range(12):
        url = SERVERS[0] if attempt % 3 < 2 else SERVERS[1]  # mostly the main server; the backup's data is older
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=360) as r:
                j = json.loads(r.read())
            if isinstance(j.get("elements"), list) and "remark" not in j:
                return j
            print("   incomplete answer:", j.get("remark", "")[:120], flush=True)
        except Exception as ex:
            print(f"   {url.split('/')[2]}: {str(ex)[:100]}; retry in {wait}s", flush=True)
        time.sleep(wait)
        wait = min(wait * 2, 300)
    raise RuntimeError(f"no answer for {bb}")


def chunks():
    for s0, w0, n0, e0 in AREAS:
        for s in range(s0, n0, CHUNK):
            for w in range(w0, e0, CHUNK):
                yield s, w, min(s + CHUNK, n0), min(w + CHUNK, e0)


def main():
    os.makedirs(CACHE, exist_ok=True)
    todo = list(chunks())
    fetch = todo
    if "--only" in sys.argv:
        want = {tuple(int(v) for v in a.split(",")) for a in sys.argv[sys.argv.index("--only") + 1:]}
        fetch = [c for c in todo if c[:2] in want]
    for i, (s, w, n, e) in enumerate(fetch, 1):
        f = os.path.join(CACHE, f"{s}_{w}_{n}_{e}.json")
        if os.path.exists(f):
            continue
        t = time.time()
        j = query(s, w, n, e)
        with open(f, "w", encoding="utf-8") as fh:
            json.dump(j["elements"], fh)
        print(f"[{i}/{len(fetch)}] {s},{w}: {len(j['elements'])} in {time.time()-t:.0f}s", flush=True)
        time.sleep(5)  # be gentle with the shared server

    tiles, seen = {}, set()
    for s, w, n, e in todo:
        f = os.path.join(CACHE, f"{s}_{w}_{n}_{e}.json")
        if not os.path.exists(f):
            continue
        with open(f, encoding="utf-8") as fh:
            for el in json.load(fh):
                key = el["type"][0] + str(el["id"])
                if key in seen:
                    continue
                tags = el.get("tags", {})
                m = parse_h(tags.get("maxheight"))
                if m is None:
                    m = parse_h(tags.get("maxheight:physical"))
                lat = el.get("lat", el.get("center", {}).get("lat"))
                lon = el.get("lon", el.get("center", {}).get("lon"))
                if m is None or not (1.5 <= m <= 8) or lat is None:
                    continue
                seen.add(key)
                t = f"{math.floor(lat)}_{math.floor(lon)}"
                tiles.setdefault(t, []).append([round(lon, 5), round(lat, 5), round(m, 4), key])

    os.makedirs(OUT, exist_ok=True)
    for old in os.listdir(OUT):
        if old.endswith(".json"):
            os.remove(os.path.join(OUT, old))
    for t, rows in tiles.items():
        with open(os.path.join(OUT, t + ".json"), "w", encoding="utf-8") as fh:
            json.dump(rows, fh, separators=(",", ":"))
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"date": date.today().isoformat(), "count": len(seen), "tiles": sorted(tiles)}, fh)
    print(f"wrote {len(seen)} heights in {len(tiles)} files", flush=True)


if __name__ == "__main__":
    sys.exit(main())
