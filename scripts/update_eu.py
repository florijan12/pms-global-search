#!/usr/bin/env python3
"""Collect field safety corrective actions from the large European national databases.

Sources (each written to its own file in data/):
  bfarm.json       BfArM (Germany)  - only when run on a PC: BfArM refuses cloud servers (HTTP 403)
  ansm.json        ANSM (France)    - informations de securite, medical devices and IVDs only
  swissmedic.json  Swissmedic (CH)  - list of FSCAs and recalls (public JSON behind fsca.swissmedic.ch)

Only metadata is stored (title, device, manufacturer, date, reference, product group, link),
never the notices' own text: each record links to the authority's page or document.

Daily runs read the newest pages until a page holds only records already stored. A full
re-read happens when a file is missing, on Sundays (to catch updated notices), or with
PMS_FULL=1. Standard library only. Usage: python scripts/update_eu.py [bfarm] [ansm] [swissmedic]
"""
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
UA = "pms-global-search/1.0 (+github.com/florijan12/pms-global-search; daily index of public safety notices)"
PAUSE = 0.4  # seconds between requests to the same authority
MONTHS_EN = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                         "september", "october", "november", "december"], 1)}


def fetch(url, as_json=False, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json" if as_json else "text/html"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8", errors="replace")
            return json.loads(body) if as_json else body
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))


def grp(pattern, text):
    m = re.search(pattern, text, re.S)
    return m.group(1) if m else ""


def clean(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def load(name):
    path = os.path.join(DATA, name)
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save(name, source_url, rows, minimum):
    if len(rows) < minimum:
        raise SystemExit("%s: only %d records; format may have changed, not overwriting." % (name, len(rows)))
    rows.sort(key=lambda r: (r.get("date") or "", r.get("ref") or ""), reverse=True)
    old = load(name)
    if old and old.get("rows") == rows:
        print("%s: no change (%d records)." % (name, len(rows)))
        return
    payload = {"source": source_url, "fetched": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
               "count": len(rows), "rows": rows}
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("%s: wrote %d records." % (name, len(rows)))


def full_run(existing):
    return existing is None or os.environ.get("PMS_FULL") == "1" or datetime.now(timezone.utc).weekday() == 6


def crawl(existing_rows, page_rows, max_pages, full):
    """Read pages newest-first. Incremental runs stop at the first page with nothing new."""
    by_ref = {r["ref"]: r for r in (existing_rows or []) if r.get("ref")}
    seen_new = {}
    for page in range(max_pages):
        rows = page_rows(page)
        if rows is None:  # past the last page
            break
        fresh = [r for r in rows if r["ref"] not in by_ref or by_ref[r["ref"]] != r]
        for r in rows:
            seen_new[r["ref"]] = r
        if not full and rows and not fresh:
            break
        time.sleep(PAUSE)
    if full and seen_new:
        merged = dict(by_ref)  # keep records that left the public list only if never re-read
        merged.update(seen_new)
        return list(merged.values())
    by_ref.update(seen_new)
    return list(by_ref.values())


# ------------------------------------------------------------------ BfArM
BFARM_LIST = ("https://www.bfarm.de/SiteGlobals/Forms/Suche/EN/Expertensuche_Formular.html"
              "?cl2Categories_Format=kundeninfo&resultsPerPage=100&sortOrder=dateOfIssue_dt+desc")


def bfarm_date(s):
    m = re.search(r"(\d{1,2})\.\s*([A-Za-z]+)\s+(\d{4})", s)
    if not m or m.group(2).lower() not in MONTHS_EN:
        return ""
    return "%s-%02d-%02d" % (m.group(3), MONTHS_EN[m.group(2).lower()], int(m.group(1)))


def bfarm_page(page, query=""):
    url = BFARM_LIST + ("&templateQueryString=" + urllib.parse.quote_plus(query) if query else "") + \
        ("&gtp=469344_list%253D{}".format(page + 1) if page else "")
    return bfarm_parse(fetch(url))


def bfarm_total(body):
    m = re.search(r"([\d,.]+)\s+results?", body)
    return int(re.sub(r"[,.]", "", m.group(1))) if m else 0


def bfarm_search(query, page=0):
    """Live search of BfArM's own list (used by the PC version)."""
    url = BFARM_LIST + "&templateQueryString=" + urllib.parse.quote_plus(query) + \
        ("&gtp=469344_list%253D{}".format(page + 1) if page else "")
    body = fetch(url, tries=2)
    return {"total": bfarm_total(body), "rows": bfarm_parse(body) or []}


def bfarm_parse(body):
    blocks = re.split(r'<div class="c-icon-teaser">', body)[1:]
    if not blocks:
        return None
    rows = []
    for block in blocks:
        a = re.search(r'<a href="([^"]+)"[^>]*>\s*<span class="c-icon-teaser__headline">(.*?)</span>', block, re.S)
        if not a:
            continue
        link, title = html.unescape(a.group(1)), clean(a.group(2))
        dm = re.search(r"Date:\s*(\d{1,2}\.\s*[A-Za-z]+\s+\d{4})", clean(block))
        date = bfarm_date(dm.group(1)) if dm else ""
        group = clean(grp(r'Product group<span class="c-icon-teaser__number">(.*?)</span>', block))
        ref = clean(grp(r'Reference<span class="c-icon-teaser__number">(.*?)</span>', block))
        m = re.match(r"(?:Urgent )?(?:Field Safety Notice|Field Safety Corrective Action|Information)\s+(?:for|on)\s+(.*)\s+(?:by|from)\s+(.*)$", title, re.I)
        device, maker = (m.group(1).strip(), m.group(2).strip()) if m else (title, "")
        if link.endswith("publicationFile") and "_kundeninfo_" in link:
            link = re.sub(r"\.pdf\?__blob=publicationFile$", ".html", link)
        rows.append({"date": date, "title": title, "device": device, "manufacturer": maker,
                     "ref": ref or link, "type": "Customer information", "group": group, "info": "", "url": link})
    return rows


def update_bfarm():
    old = load("bfarm.json")
    rows = crawl(old and old["rows"], bfarm_page, 400, full_run(old))
    save("bfarm.json", "https://www.bfarm.de/EN/Medical-devices/Tasks/Risk-assessment-and-research/Field-corrective-actions/_node.html", rows, 5000)


# ------------------------------------------------------------------ ANSM
def ansm_page(page):
    body = fetch("https://ansm.sante.fr/informations-de-securite/?page=%d" % (page + 1))
    if 'article-security' not in body:
        return None
    rows = []
    for art in re.findall(r'<article class="article-item article-security"[^>]*>(.*?)</article>', body, re.S):
        product = clean(grp(r'article-health-product">(.*?)</span>', art))
        href = grp(r'<a href="([^"]+)"', art)
        rows.append({"_product": product, "_href": href, "_art": art})
    out = []
    for r in rows:
        art = r["_art"]
        if "dispositif" not in r["_product"].lower():
            continue
        datestr = clean(grp(r'article-date">(.*?)</span>', art))
        dates = re.findall(r"(\d{2})/(\d{2})/(\d{4})", datestr)
        date = "%s-%s-%s" % (dates[0][2], dates[0][1], dates[0][0]) if dates else ""
        updated = "%s-%s-%s" % (dates[-1][2], dates[-1][1], dates[-1][0]) if len(dates) > 1 else ""
        title = clean(grp(r'article-title[^"]*">(.*?)</span>', art))
        content = clean(grp(r'article-content">(.*?)</span>', art))
        kind = clean(grp(r'article-category">(.*?)</span>', art)).capitalize()
        refm = re.findall(r"R\d{7}", content + " " + title)
        parts = [p.strip() for p in re.split(r"\s+[–-]\s+", title) if p.strip()]
        maker = parts[-1] if len(parts) > 1 else ""
        device = " – ".join(parts[:-1]) if len(parts) > 1 else title
        out.append({"date": date, "title": title, "device": device, "manufacturer": maker,
                    "ref": "/".join(dict.fromkeys(refm)) or r["_href"], "type": kind, "group": r["_product"],
                    "info": ("Updated " + updated + ". " if updated else "") + content[:300],
                    "url": "https://ansm.sante.fr" + r["_href"] if r["_href"].startswith("/") else r["_href"]})
    return out


def update_ansm():
    old = load("ansm.json")
    known = old and old["rows"]
    rows = crawl(known, ansm_page, 600, full_run(old))
    save("ansm.json", "https://ansm.sante.fr/informations-de-securite/", rows, 1000)


# ------------------------------------------------------------------ Swissmedic
SM_API = "https://fsca.swissmedic.ch/mep/api/publications"


def swissmedic_page(page):
    d = fetch("%s?pageNumber=%d&sortingProperty=PUBLICATION_DATE&direction=DESC" % (SM_API, page), as_json=True)
    if not d.get("content"):
        return None
    rows = []
    for p in d.get("content") or []:
        if p.get("freigeschaltet") is False:
            continue
        ref = p.get("swissmedicRef", "")
        devs = p.get("devices") or []
        names = [x.get("handelsname", "").strip() for x in devs if x.get("handelsname")]
        info = []
        for x in devs[:8]:
            bits = [x.get("handelsname", "")]
            for k, lbl in (("model", "Model"), ("lot", "Lot"), ("sn", "SN"), ("swVersion", "SW")):
                if (x.get(k) or "").strip():
                    bits.append("%s: %s" % (lbl, x[k].strip()))
            info.append(", ".join(b for b in bits if b))
        classes = sorted({x.get("beschreibungKlasse", "").strip() for x in devs if x.get("beschreibungKlasse")})
        docs = p.get("documents") or []
        idx = next((i for i, x in enumerate(docs) if x.get("language") == "EN"), 0 if docs else None)
        status = p.get("status") or ""
        reason = (p.get("begruendung") or "").strip()
        rows.append({
            "date": p.get("publikationsDatum") or "",
            "title": "; ".join(names)[:300] or "(device not named)",
            "device": "; ".join(names)[:300],
            "manufacturer": p.get("hersteller") or "",
            "ref": ref,
            "type": "FSCA update" if status == "UPDATE" else "FSCA",
            "group": "; ".join(classes)[:200],
            "info": ((("Updated %s: %s. " % (p.get("statusDatum", ""), reason)) if status == "UPDATE" else "") + " | ".join(info))[:700],
            "url": "%s/%s/documents/%d" % (SM_API, ref, idx) if idx is not None and ref else "https://fsca.swissmedic.ch/mep/",
        })
    return rows


def update_swissmedic():
    old = load("swissmedic.json")
    rows = crawl(old and old["rows"], swissmedic_page, 1500, full_run(old))
    save("swissmedic.json", "https://fsca.swissmedic.ch/mep/", rows, 3000)


JOBS = {"bfarm": update_bfarm, "ansm": update_ansm, "swissmedic": update_swissmedic}
# BfArM answers HTTP 403 to cloud servers such as GitHub Actions, so the daily job skips it;
# the PC version searches BfArM live instead (see local/pms_local.py).
DEFAULT_JOBS = ["ansm", "swissmedic"]


def main():
    os.makedirs(DATA, exist_ok=True)
    wanted = [a for a in sys.argv[1:] if a in JOBS] or DEFAULT_JOBS
    failed = []
    for name in wanted:
        t0 = time.time()
        try:
            JOBS[name]()
        except (Exception, SystemExit) as e:
            failed.append(name)
            print("%s FAILED: %s" % (name, e))
        print("%s took %.0f s" % (name, time.time() - t0))
    if failed:
        sys.exit("Failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
