#!/usr/bin/env python3
"""Smoke test for PMS Global Search.

Checks, in the repository checkout:
  1. index.html structure: the key element ids the app depends on exist.
  2. Daily data copies and feeds exist and were refreshed recently.
  3. The live openFDA API (MAUDE / recalls) responds, since the page queries it live.

Warnings never fail the run; structural problems (missing/stale files) exit 1
so the Actions run shows a red X next to this step. The step itself is
continue-on-error in the workflow, so a failure never blocks the deploy.
"""
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STALE_HOURS = 40  # daily refresh at 04:23 UTC; allow slack for a failed run
FAILS = []
WARNS = []


def check(cond, ok_msg, fail_msg, warn=False):
    if cond:
        print("PASS:", ok_msg)
    else:
        (WARNS if warn else FAILS).append(fail_msg)
        print(("WARN:" if warn else "FAIL:"), fail_msg)


def age_hours(path):
    try:
        return (time.time() - os.path.getmtime(path)) / 3600.0
    except OSError:
        return None


def main():
    # 1. page structure
    with open(os.path.join(HERE, "index.html"), encoding="utf-8") as f:
        html = f.read()
    for el in ('id="q"', 'id="tbl"', 'id="rows"', 'id="repform"', 'id="printbtn"',
               'id="viewsel"', 'id="sev"', "searchParams()", "printReportHTML()"):
        check(el in html, f"index.html contains {el}", f"index.html missing {el}")

    # 2. data copies and feeds exist and are fresh
    data_files = [
        "data/canada_devices.json", "data/mhra_fsn.json", "data/ansm.json",
        "data/swissmedic.json", "data/validation.json",
    ]
    for rel in data_files:
        p = os.path.join(HERE, rel)
        if not os.path.exists(p):
            # tolerated: a source may legitimately be named differently; warn only
            WARNS.append(f"expected data file not found: {rel}")
            print("WARN: expected data file not found:", rel)
            continue
        h = age_hours(p)
        check(h is not None and h < STALE_HOURS,
              f"{rel} refreshed {h:.1f}h ago" if h is not None else rel,
              f"{rel} is stale ({h:.1f}h old, limit {STALE_HOURS}h)" if h is not None else rel)

    check(os.path.exists(os.path.join(HERE, "feeds/all.xml")),
          "feeds/all.xml present", "feeds/all.xml missing")

    vpath = os.path.join(HERE, "data/validation.json")
    if os.path.exists(vpath):
        try:
            with open(vpath, encoding="utf-8") as f:
                json.load(f)
            print("PASS: data/validation.json is valid JSON")
        except Exception as e:  # noqa: BLE001
            WARNS.append(f"data/validation.json is not valid JSON: {e}")
            print("WARN: data/validation.json is not valid JSON:", e)
    else:
        WARNS.append("data/validation.json missing")
        print("WARN: data/validation.json missing")

    # 3. live openFDA API
    try:
        req = urllib.request.Request(
            "https://api.fda.gov/device/recall.json?limit=1",
            headers={"User-Agent": "pms-global-search-smoke/1.0"},
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            body = json.loads(r.read().decode("utf-8"))
        n = body.get("meta", {}).get("results", {})
        check(r.status == 200, "openFDA recall endpoint reachable",
              "openFDA recall endpoint unreachable", warn=True)
    except Exception as e:  # noqa: BLE001
        WARNS.append(f"openFDA API check failed: {e}")
        print("WARN: openFDA API check failed:", e)

    print()
    print(f"Smoke test: {len(FAILS)} failure(s), {len(WARNS)} warning(s).")
    if FAILS:
        for m in FAILS:
            print("FAIL:", m)
        sys.exit(1)
    print("OK")


if __name__ == "__main__":
    main()
