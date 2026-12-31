#!/usr/bin/env python3
"""Download the Health Canada Recalls & Safety Alerts open data feed and keep medical-device notices.

Writes data/canada_devices.json for the static site. Run daily by .github/workflows/pages.yml.
Standard library only.
"""
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone

SOURCE = "https://recalls-rappels.canada.ca/sites/default/files/opendata-donneesouvertes/HCRSAMOpenData.json"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "canada_devices.json")


def ymd(s):
    m = re.match(r"^(\d{4})-?(\d{2})-?(\d{2})", str(s or ""))
    return "%s-%s-%s" % m.groups() if m else ""


def source_url():
    """Health Canada's CDN caches this file for more than a day (x-cache TCP_HIT).

    Requesting the bare URL can therefore return yesterday's feed while reconciliation,
    on a different edge, sees today's. The changing query string forces a fresh object.
    """
    return SOURCE + "?v=" + str(int(time.time()))


def download():
    for i in range(3):  # the 16 MB feed is sometimes cut off mid-transfer
        try:
            req = urllib.request.Request(source_url(), headers={"User-Agent": "pms-global-search/1.0 (+github.com/florijan12/pms-global-search)",
                                                                "Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read().decode("utf-8-sig"))
        except Exception:
            if i == 2:
                raise
            time.sleep(10 * (i + 1))


def parse(rows):
    if isinstance(rows, dict):
        rows = next((v for v in rows.values() if isinstance(v, list)), [])
    out = []
    for r in rows:
        org = (str(r.get("Organization", "")) + " " + str(r.get("Category", ""))).lower()
        if "medical device" not in org:
            continue
        out.append({
            "nid": str(r.get("NID", "")),
            "title": r.get("Title", ""),
            "product": r.get("Product", ""),
            "issue": r.get("Issue", ""),
            "todo": r.get("What you should do", ""),
            "category": r.get("Category", ""),
            "cls": r.get("Recall class", ""),
            "date": ymd(r.get("Last updated")),
            "archived": str(r.get("Archived", "0")) == "1",
            "url": r.get("URL", ""),
        })
    return out


def main():
    old_rows = None
    if os.path.exists(OUT):
        try:
            with open(OUT, encoding="utf-8") as f:
                old_rows = json.load(f).get("rows")
        except Exception:
            old_rows = None

    out = parse(download())
    # A stale CDN edge can return fewer notices than the copy already holds; ask again.
    if old_rows and len(out) < len(old_rows):
        print("Feed returned %d rows, copy has %d: refetching." % (len(out), len(old_rows)))
        time.sleep(3)
        fresher = parse(download())
        if len(fresher) > len(out):
            out = fresher

    if len(out) < 100:
        sys.exit("Only %d medical-device rows found; feed format may have changed. Not overwriting." % len(out))
    out.sort(key=lambda x: x["date"], reverse=True)

    if old_rows == out:
        print("No change in %d medical-device notices." % len(out))
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    payload = {
        "source": SOURCE,
        "fetched": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "count": len(out),
        "rows": out,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("Wrote %d medical-device notices." % len(out))


if __name__ == "__main__":
    main()
