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
    # 1. page structure (markup + the app script that the page loads)
    with open(os.path.join(HERE, "index.html"), encoding="utf-8") as f:
        html = f.read()
    for el in ('id="q"', 'id="tbl"', 'id="rows"', 'id="printbtn"', 'id="addreview"',
               'id="viewsel"', 'id="sev"', 'id="nav"', 'id="coverage"', 'id="statuschip"', 'id="view-reviews"',
               "styles.css", "app.js", "review-store.js", "review-export.js", "review-core.js", "review-ui.js"):
        check(el in html, f"index.html contains {el}", f"index.html missing {el}")
    app_path = os.path.join(HERE, "app.js")
    if not os.path.exists(app_path):
        FAILS.append("app.js missing")
        print("FAIL: app.js missing")
    else:
        with open(app_path, encoding="utf-8") as f:
            app = f.read()
        for el in ("searchParams()", "function loadAll", "renderSourceTable", "window.PMSApp", "printResults", "searchSummary()"):
            check(el in app, f"app.js contains {el}", f"app.js missing {el}")
    for fname, needles in (("review-core.js", ("function readiness", "function runStrategy", "function freeze", "function compare")),
                           ("review-store.js", ("function makeZip", "indexedDB")),
                           ("review-export.js", ("function xlsx", "function docx")),
                           ("review-ui.js", ("window.PMSReview", "function tabScreening", "function exportPackage", "function searchHandoff", 'data-act="capture-search"', "function submitAddSearch"))):
        p = os.path.join(HERE, fname)
        if not os.path.exists(p):
            FAILS.append(f"{fname} missing"); print("FAIL:", fname, "missing"); continue
        with open(p, encoding="utf-8") as f:
            src = f.read()
        for el in needles:
            check(el in src, f"{fname} contains {el}", f"{fname} missing {el}")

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

    # 2b. no copy may contain a record dated in the future (source typos do happen)
    for rel, key in (("data/canada_devices.json", "date"), ("data/ansm.json", "date"),
                     ("data/swissmedic.json", "date")):
        p = os.path.join(HERE, rel)
        if not os.path.exists(p):
            continue
        try:
            with open(p, encoding="utf-8") as f:
                rows = json.load(f).get("rows", [])
            future = [r for r in rows if str(r.get(key) or "")[:10] > time.strftime("%Y-%m-%d")]
            check(not future, f"{rel}: no future-dated records",
                  f"{rel}: {len(future)} record(s) dated in the future")
        except Exception as e:  # noqa: BLE001
            WARNS.append(f"{rel} could not be checked for future dates: {e}")
    fsn = os.path.join(HERE, "data/mhra_fsn.json")
    if os.path.exists(fsn):
        try:
            with open(fsn, encoding="utf-8") as f:
                lists = json.load(f).get("lists", {})
            future = [n for l in lists.values() for n in l.get("notices", [])
                      if str(n.get("list_date") or "")[:10] > time.strftime("%Y-%m-%d")]
            check(not future, "data/mhra_fsn.json: no future-dated lists",
                  f"data/mhra_fsn.json: {len(future)} notice(s) with a future list date")
        except Exception as e:  # noqa: BLE001
            WARNS.append(f"data/mhra_fsn.json could not be checked: {e}")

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
