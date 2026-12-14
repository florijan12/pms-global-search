#!/usr/bin/env python3
"""Daily check that every data source behind PMS Global Search still answers as expected.

Runs one known query per source. Writes a Markdown report to health_report.md and exits
with code 1 if any check fails, so the workflow can open a GitHub issue.
Standard library only.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

UA = "pms-global-search-health/1.0 (+github.com/florijan12/pms-global-search)"
SITE = "https://florijan12.github.io/pms-global-search/"
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")


def get(url, timeout=60, tries=3):
    """GET with retries: large downloads are sometimes cut off mid-transfer."""
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json, text/html"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(10 * (i + 1))


def fda(kind, search):
    q = urllib.parse.urlencode({"search": search, "limit": 1})
    _, body = get("https://api.fda.gov/device/%s.json?%s" % (kind, q))
    d = json.loads(body)
    total = d["meta"]["results"]["total"]
    updated = d["meta"].get("last_updated", "?")
    return total > 0, "%d matches, openFDA updated %s" % (total, updated)


def mhra():
    q = urllib.parse.urlencode({"filter_format": "medical_safety_alert", "filter_alert_type": "field-safety-notices",
                                "count": 1, "order": "-public_timestamp", "fields": "title,public_timestamp"})
    _, body = get("https://www.gov.uk/api/search.json?" + q)
    d = json.loads(body)
    newest = d["results"][0]
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(newest["public_timestamp"].replace("Z", "+00:00"))).days
    return d["total"] > 100 and age <= 21, "%d FSN lists; newest %s (%d days old)" % (d["total"], newest["title"], age)


def eudamed():
    q = urllib.parse.urlencode({"page": 0, "pageSize": 1, "tradeName": "implantation", "iso2Code": "en", "languageIso2Code": "en"})
    _, body = get("https://ec.europa.eu/tools/eudamed/api/devices/udiDiData?" + q, timeout=90)
    d = json.loads(body)
    return d.get("totalElements", 0) > 0, "%s devices match 'implantation'" % d.get("totalElements", 0)


def canada_feed():
    status, body = get("https://recalls-rappels.canada.ca/sites/default/files/opendata-donneesouvertes/HCRSAMOpenData.json", timeout=120)
    rows = json.loads(body.decode("utf-8-sig"))
    dev = [r for r in rows if "medical device" in str(r.get("Organization", "")).lower()]
    return len(dev) > 1000, "%d rows, %d medical-device notices" % (len(rows), len(dev))


def snapshot(name, max_days):
    path = os.path.join(DATA, name)
    if not os.path.exists(path):
        return False, "file missing"
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    stamp = datetime.strptime(d.get("fetched", "1970-01-01 00:00 UTC"), "%Y-%m-%d %H:%M UTC").replace(tzinfo=timezone.utc)
    age = (datetime.now(timezone.utc) - stamp).days
    return age <= max_days, "%s records, last changed %d days ago" % (d.get("count", "?"), age)


def reconciliation():
    path = os.path.join(DATA, "validation.json")
    if not os.path.exists(path):
        return False, "no reconciliation published"
    with open(path, encoding="utf-8") as f:
        v = json.load(f)
    age = (datetime.now(timezone.utc) - datetime.strptime(v["run_at"], "%Y-%m-%d %H:%M UTC").replace(tzinfo=timezone.utc)).days
    bad = [c["source"] + " " + c["check"] for c in v["checks"] if c["status"] != "pass"] + \
          [s["source"] + " sample " + s["ref"] for s in v["samples"] if s["status"] != "pass"]
    return not bad and age <= 2, "run %s (%d days ago); %s" % (v["run_at"], age, ("differences: " + "; ".join(bad[:6])) if bad else "copies match the sources")


def feeds():
    path = os.path.join(HERE, "..", "feeds", "index.json")
    if not os.path.exists(path):
        return False, "feeds not built"
    with open(path, encoding="utf-8") as f:
        ix = json.load(f)
    age = (datetime.now(timezone.utc) - datetime.strptime(ix["built"], "%Y-%m-%d %H:%M UTC").replace(tzinfo=timezone.utc)).days
    return age <= 2 and not ix.get("errors"), "%d feeds built %s (%d days ago)%s" % (
        len(ix["feeds"]), ix["built"], age, ("; errors: " + "; ".join(ix["errors"])) if ix.get("errors") else "")


def relay():
    path = os.path.join(HERE, "..", "relay.json")
    if not os.path.exists(path):
        return True, "not deployed yet (optional)"
    with open(path, encoding="utf-8") as f:
        url = json.load(f).get("url", "")
    status, body = get(url.rstrip("/") + "/api/eudamed?tradeName=implantation&pageSize=1")
    d = json.loads(body)
    return status == 200 and d.get("totalElements", 0) > 0, "%s: EUDAMED through the relay, %s devices match 'implantation'" % (url, d.get("totalElements"))


def site():
    status, body = get(SITE)
    ok = status == 200 and b"PMS Global Search" in body
    return ok, "HTTP %d, %d bytes" % (status, len(body))


CHECKS = [
    ("FDA MAUDE (openFDA device/event)", lambda: fda("event", 'device.brand_name:"hemosphere"')),
    ("FDA recalls (openFDA device/recall)", lambda: fda("recall", "recalling_firm:medtronic")),
    ("FDA enforcement (openFDA device/enforcement)", lambda: fda("enforcement", "recalling_firm:medtronic")),
    ("MHRA FSN lists (GOV.UK search API)", mhra),
    ("Health Canada recalls feed", canada_feed),
    ("Health Canada snapshot in repo", lambda: snapshot("canada_devices.json", 10)),
    ("MHRA FSN snapshot in repo", lambda: snapshot("mhra_fsn.json", 21)),
    ("ANSM snapshot in repo", lambda: snapshot("ansm.json", 14)),
    ("Swissmedic snapshot in repo", lambda: snapshot("swissmedic.json", 10)),
    ("EUDAMED device API (PC app)", eudamed),
    ("Reconciliation of copies vs sources", reconciliation),
    ("RSS feeds", feeds),
    ("Relay server (Cloudflare Worker)", relay),
    ("Website (GitHub Pages)", site),
]


def main():
    rows, failed = [], 0
    for name, fn in CHECKS:
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, str(e)[:200])
        failed += 0 if ok else 1
        rows.append("| %s | %s | %s |" % ("OK" if ok else "**FAILED**", name, detail.replace("|", "/")))
        print(("OK    " if ok else "FAIL  ") + name + " - " + detail)
    when = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    report = "Source health check, %s: %d of %d checks failed.\n\n| Result | Source | Detail |\n| --- | --- | --- |\n%s\n" % (
        when, failed, len(CHECKS), "\n".join(rows))
    with open("health_report.md", "w", encoding="utf-8") as f:
        f.write(report)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
