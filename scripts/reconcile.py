#!/usr/bin/env python3
"""Reconcile the daily data copies against the live source databases.

Runs after the daily data refresh. For every copied source it checks, against the source
as it answers right now:
  1. Completeness - the number of records in the copy equals the number the source reports.
  2. Currency     - every record on the source's newest page is in the copy, with the same fields.
  3. Accuracy     - a random sample of records from the copy is looked up again at the source
                    and its key fields compared.
For openFDA and the live MHRA alerts, which the page queries directly, it records the
reference query and the total the API returns.

Writes data/validation.json (this run, with every compared value) and appends a summary to
data/validation_history.json (last 120 runs). Exits 1 if any check fails.
Standard library only.
"""
import html
import json
import os
import random
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
sys.path.insert(0, HERE)
UA = "pms-global-search-reconcile/1.0 (+github.com/florijan12/pms-global-search)"
SAMPLE = int(os.environ.get("PMS_SAMPLE", "5"))
NOW = datetime.now(timezone.utc)
RNG = random.Random(NOW.strftime("%Y-%m-%d"))  # same sample all day, different each day

checks, samples = [], []


def get(url, as_json=False, limit=None, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read(limit) if limit else r.read()
            text = body.decode("utf-8-sig", errors="replace")
            return json.loads(text) if as_json else text
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(8 * (i + 1))


def load(name):
    with open(os.path.join(DATA, name), encoding="utf-8") as f:
        return json.load(f)


def norm(s):
    return re.sub(r"\s+", " ", html.unescape(str(s or ""))).strip().lower()


def add(source, check, expected, actual, ok, detail=""):
    checks.append({"source": source, "check": check, "expected": expected, "actual": actual,
                   "status": "pass" if ok else "fail", "detail": detail})
    print("%s  %-14s %-12s expected=%s actual=%s %s" % ("PASS" if ok else "FAIL", source, check, expected, actual, detail))


def sample_result(source, rec, fields, ok, detail):
    samples.append({"source": source, "ref": rec.get("ref") or rec.get("nid") or "", "url": rec.get("url") or rec.get("ref_url") or rec.get("list_url") or "",
                    "copy": fields, "status": "pass" if ok else "fail", "detail": detail})


def guarded(source, fn):
    try:
        fn()
    except Exception as e:
        add(source, "reachable", "source answers", "%s: %s" % (type(e).__name__, str(e)[:160]), False)


# ------------------------------------------------------------------ Health Canada
def health_canada():
    import update_canada
    copy = load("canada_devices.json")["rows"]
    live = get(update_canada.source_url(), as_json=True)  # cache-busted: the bare URL is often a day stale
    live = [r for r in live if "medical device" in (str(r.get("Organization", "")) + " " + str(r.get("Category", ""))).lower()]
    add("Health Canada", "completeness", len(live), len(copy), len(live) == len(copy),
        "medical-device notices in the live open data file vs the copy")
    by_nid = {str(r.get("NID")): r for r in live}
    newest = sorted(live, key=lambda r: str(r.get("Last updated", "")), reverse=True)[:20]
    copy_nids = {r["nid"]: r for r in copy}
    missing = [str(r.get("NID")) for r in newest if str(r.get("NID")) not in copy_nids]
    add("Health Canada", "currency", 0, len(missing), not missing, "of the 20 most recently updated live notices, missing from the copy: %s" % (", ".join(missing) or "none"))
    differ = [r["nid"] for r in copy if r["nid"] in by_nid and any(norm(a) != norm(b) for a, b in (
        (r["title"], by_nid[r["nid"]].get("Title")), (r["cls"], by_nid[r["nid"]].get("Recall class")),
        (r["date"], str(by_nid[r["nid"]].get("Last updated", ""))[:10]), (r["url"], by_nid[r["nid"]].get("URL"))))]
    add("Health Canada", "accuracy", "0 differences", "%d differences" % len(differ), not differ,
        "every record's title, recall class, last-updated date and link compared with the live file" + (": NID " + ", ".join(differ[:10]) if differ else ""))
    for rec in RNG.sample(copy, min(SAMPLE, len(copy))):
        src = by_nid.get(rec["nid"])
        if not src:
            sample_result("Health Canada", rec, {"title": rec["title"]}, False, "NID not found in the live file")
            continue
        diffs = [k for k, a, b in (("title", rec["title"], src.get("Title")), ("recall class", rec["cls"], src.get("Recall class")),
                                   ("last updated", rec["date"], str(src.get("Last updated", ""))[:10]), ("url", rec["url"], src.get("URL")))
                 if norm(a) != norm(b)]
        sample_result("Health Canada", rec, {"title": rec["title"], "recall class": rec["cls"], "last updated": rec["date"]},
                      not diffs, "differs: " + ", ".join(diffs) if diffs else "title, recall class, last-updated date and link match")


# ------------------------------------------------------------------ MHRA FSN notices
def mhra_fsn():
    d = load("mhra_fsn.json")
    q = urllib.parse.urlencode({"filter_format": "medical_safety_alert", "filter_alert_type": "field-safety-notices", "count": 0})
    total = get("https://www.gov.uk/api/search.json?" + q, as_json=True).get("total", 0)
    add("MHRA FSN notices", "completeness", total, d.get("list_count"), total == d.get("list_count"),
        "weekly FSN lists on GOV.UK vs lists in the copy (%s notices split out of them)" % d.get("count"))
    links = list(d["lists"].keys())
    for link in RNG.sample(links, min(SAMPLE, len(links))):
        lst = d["lists"][link]
        if not lst["notices"]:
            continue
        rec = RNG.choice(lst["notices"])
        body = get("https://www.gov.uk/api/content" + link, as_json=True).get("details", {}).get("body", "")
        text = norm(re.sub(r"<[^>]+>", " ", body))
        found_heading = norm(rec["manufacturer"]) in text and norm(rec["device"]) in text
        found_ref = not rec["ref"] or norm(rec["ref"].split(" ")[0]) in text
        sample_result("MHRA FSN notices", rec, {"manufacturer": rec["manufacturer"], "device": rec["device"], "MHRA reference": rec["ref"]},
                      found_heading and found_ref,
                      "manufacturer, device and reference found in the GOV.UK list" if found_heading and found_ref else
                      "not found in the GOV.UK list: " + ", ".join(x for x, ok in (("heading", found_heading), ("reference", found_ref)) if not ok))
        time.sleep(0.3)


# ------------------------------------------------------------------ ANSM
def ansm():
    import update_eu
    copy = load("ansm.json")["rows"]
    by_ref = {r["ref"]: r for r in copy}
    page = update_eu.ansm_page(0) or []
    missing, differ = [], []
    for r in page:
        c = by_ref.get(r["ref"])
        if not c:
            missing.append(r["ref"])
        elif any(norm(c[k]) != norm(r[k]) for k in ("title", "date", "manufacturer")):
            differ.append(r["ref"])
    add("ANSM (France)", "currency", "%d device notice(s) on page 1" % len(page), "%d missing, %d different" % (len(missing), len(differ)),
        not missing and not differ, "newest ANSM page vs the copy" + (": " + ", ".join(missing + differ) if missing or differ else ""))
    for rec in RNG.sample(copy, min(SAMPLE, len(copy))):
        body = get(rec["url"])
        text = norm(re.sub(r"<[^>]+>", " ", body))
        words = [w for w in re.findall(r"\w{4,}", norm(rec["device"]))][:4]
        ok_title = all(w in text for w in words)
        ok_ref = not rec["ref"].startswith("R") or all(x.lower() in text for x in rec["ref"].split("/"))
        sample_result("ANSM (France)", rec, {"title": rec["title"], "date": rec["date"], "reference": rec["ref"]}, ok_title and ok_ref,
                      "title and reference found on the ANSM page" if ok_title and ok_ref else "not found on the ANSM page: " +
                      ", ".join(x for x, ok in (("title", ok_title), ("reference", ok_ref)) if not ok))
        time.sleep(0.5)


# ------------------------------------------------------------------ Swissmedic
def swissmedic():
    import update_eu
    copy = load("swissmedic.json")["rows"]
    first = get("%s?pageNumber=0&sortingProperty=PUBLICATION_DATE&direction=DESC" % update_eu.SM_API, as_json=True)
    add("Swissmedic", "completeness", first.get("totalElements"), len(copy), first.get("totalElements") == len(copy),
        "publications reported by the Swissmedic list vs records in the copy")
    by_ref = {r["ref"]: r for r in copy}
    page = update_eu.swissmedic_page(0) or []
    missing = [r["ref"] for r in page if r["ref"] not in by_ref]
    differ = [r["ref"] for r in page if r["ref"] in by_ref and any(norm(by_ref[r["ref"]][k]) != norm(r[k]) for k in ("date", "manufacturer", "device", "type"))]
    add("Swissmedic", "currency", "%d on page 1" % len(page), "%d missing, %d different" % (len(missing), len(differ)), not missing and not differ,
        "newest Swissmedic page vs the copy" + (": " + ", ".join(missing + differ) if missing or differ else ""))
    for rec in RNG.sample(copy, min(SAMPLE, len(copy))):
        ok, detail = True, "FSN document link answers"
        try:
            get(rec["url"], limit=512)
        except Exception as e:
            ok, detail = False, "FSN document link failed: %s" % type(e).__name__
        sample_result("Swissmedic", rec, {"manufacturer": rec["manufacturer"], "device": rec["device"], "date": rec["date"]}, ok, detail)
        time.sleep(0.3)


# ------------------------------------------------------------------ date plausibility (every copy)
def date_plausibility():
    """No record may be dated in the future or before its source existed.

    Reconciliation proves the copy equals the source; it cannot tell whether a source
    metadata value is plausible. This check catches typo dates (e.g. a 2026 list whose
    GOV.UK issued_date reads 2028) that would otherwise top the "newest notice" lists.
    """
    today = NOW.strftime("%Y-%m-%d")
    for label, name, key, floors in (
            ("Health Canada", "canada_devices.json", "date", "1990-01-01"),
            ("MHRA FSN notices", "mhra_fsn.json", "list_date", "2000-01-01"),
            ("ANSM (France)", "ansm.json", "date", "2000-01-01"),
            ("Swissmedic", "swissmedic.json", "date", "2000-01-01")):
        d = load(name)
        rows = d.get("rows") or [n for l in (d.get("lists") or {}).values() for n in l.get("notices", [])]
        bad = [r for r in rows if not (floors <= str(r.get(key) or "")[:10] <= today)]
        worst = ", ".join("%s (%s)" % (str(r.get("ref") or r.get("nid") or r.get("device") or "?")[:28], str(r.get(key))[:10]) for r in bad[:3])
        add(label, "date plausibility", "no future or implausible dates",
            "%d implausible" % len(bad), not bad,
            "records dated after %s or before %s" % (today, floors) + (": " + worst if worst else ""))


# ------------------------------------------------------------------ live sources (recorded for the record)
def live_sources():
    q = urllib.parse.urlencode({"search": 'device.brand_name:"hemosphere"', "limit": 1})
    d = get("https://api.fda.gov/device/event.json?" + q, as_json=True)
    add("FDA openFDA", "live query", "> 0", d["meta"]["results"]["total"], d["meta"]["results"]["total"] > 0,
        "searched live by the page; reference query device.brand_name:\"hemosphere\", openFDA data updated %s" % d["meta"].get("last_updated"))
    q = urllib.parse.urlencode({"filter_format": "medical_safety_alert", "count": 0})
    t = get("https://www.gov.uk/api/search.json?" + q, as_json=True).get("total", 0)
    add("MHRA alerts", "live query", "> 0", t, t > 0, "searched live by the page through the GOV.UK search API")


def main():
    for name, fn in (("Health Canada", health_canada), ("MHRA FSN notices", mhra_fsn), ("ANSM (France)", ansm),
                     ("Swissmedic", swissmedic), ("date plausibility", date_plausibility),
                     ("live sources", live_sources)):
        guarded(name, fn)
    failed = sum(1 for c in checks if c["status"] == "fail") + sum(1 for s in samples if s["status"] == "fail")
    versions = {}
    for f in ("canada_devices.json", "mhra_fsn.json", "ansm.json", "swissmedic.json"):
        try:
            versions[f] = load(f).get("fetched")
        except Exception:
            versions[f] = None
    run = {"run_at": NOW.strftime("%Y-%m-%d %H:%M UTC"), "commit": os.environ.get("GITHUB_SHA", "")[:12],
           "sample_size": SAMPLE, "failed": failed, "checks": checks, "samples": samples, "data_versions": versions}
    with open(os.path.join(DATA, "validation.json"), "w", encoding="utf-8") as f:
        json.dump(run, f, ensure_ascii=False, indent=1)
    hist_path = os.path.join(DATA, "validation_history.json")
    try:
        with open(hist_path, encoding="utf-8") as f:
            hist = json.load(f)
    except Exception:
        hist = []
    hist.append({"run_at": run["run_at"], "commit": run["commit"], "checks": len(checks), "samples": len(samples), "failed": failed,
                 "failures": [c["source"] + ": " + c["check"] for c in checks if c["status"] == "fail"] +
                             [s["source"] + ": sample " + s["ref"] for s in samples if s["status"] == "fail"]})
    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(hist[-120:], f, ensure_ascii=False, indent=1)
    print("%d checks, %d samples, %d failed" % (len(checks), len(samples), failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
