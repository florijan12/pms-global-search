#!/usr/bin/env python3
"""Split MHRA's weekly Field Safety Notice lists (GOV.UK) into individual notices.

Each weekly list on GOV.UK is a page whose body has one heading per notice,
"Manufacturer: device", followed by paragraphs with the date, a description,
model numbers and an "MHRA reference" link to the notice itself.

Writes data/mhra_fsn.json. Only lists that are new or changed since the last run
are downloaded again. Standard library only. Run daily by .github/workflows/pages.yml.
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
OUT = os.path.join(HERE, "..", "data", "mhra_fsn.json")
SEARCH = "https://www.gov.uk/api/search.json"
CONTENT = "https://www.gov.uk/api/content"
UA = "pms-global-search/1.0 (+github.com/florijan12/pms-global-search)"
SKIP_HEADINGS = {"overview", "latest fsns", "latest field safety notices", "contents", "further information"}
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july",
                                      "august", "september", "october", "november", "december"], 1)}


def get_json(url, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))


def text(fragment):
    t = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def parse_date(s):
    """'27 October 2026' -> 2026-10-27; 'November 2026' -> 2026-11-01; else ''."""
    m = re.search(r"(?:(\d{1,2})\s+)?(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})", s, re.I)
    if not m:
        return ""
    day = int(m.group(1) or 1)
    try:
        return datetime(int(m.group(3)), MONTHS[m.group(2).lower()], day).strftime("%Y-%m-%d")
    except ValueError:
        return ""


def today():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def plausible(d):
    """A notice date must be a real date between 2004 (BfArM/MHRA lists start) and today.

    GOV.UK metadata occasionally carries a typo (e.g. issued_date 2028-12-22 for a list
    published 2026-12-22). No record can be dated in the future, so such values are
    replaced by a date derived from the list title or its publication stamp.
    """
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", d or ""):
        return False
    return "2004-01-01" <= d <= today()


def title_date(title, fallback=""):
    """Last date in a list title: 'Field Safety Notices: 14 to 18 December 2026' -> 2026-12-18."""
    hits = re.findall(r"(?:(\d{1,2})\s+)?(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})", title or "", re.I)
    for day, month, year in reversed(hits):
        try:
            d = datetime(int(year), MONTHS[month.lower()], int(day or 1)).strftime("%Y-%m-%d")
        except ValueError:
            continue
        if plausible(d):
            return d
    return fallback


def list_dates(title, stamp, issued):
    """Return (list_date, raw_value, source_of_date) for one weekly list."""
    raw = (issued or (stamp or "")[:10] or "")
    cand = (issued or "")[:10]
    if plausible(cand) and cand <= today():
        return cand, raw, "metadata"
    derived = title_date(title, "")
    if derived:
        return derived, raw, "title"
    alt = (stamp or "")[:10]
    if plausible(alt):
        return alt, raw, "published"
    return derived or "", raw, "unknown"


def notice_date(parsed, list_date):
    """Keep a parsed notice date unless it is impossible (future, pre-2004 or decades off).

    A notice dated a few days after the weekly list it appears in is normal (the FSN
    carries the manufacturer's own date), so the list date is not an upper bound.
    """
    raw = parsed or ""
    if plausible(raw) and (not list_date or raw >= str(int(list_date[:4]) - 2) + list_date[4:]):
        return raw, ""
    return list_date, ("source date %s implausible" % raw if raw and raw != list_date else "")


def parse_list(body, list_title, list_url, list_date):
    notices = []
    parts = re.split(r"<h[23][^>]*>(.*?)</h[23]>", body, flags=re.S | re.I)
    # parts = [before, heading1, section1, heading2, section2, ...]
    for i in range(1, len(parts) - 1, 2):
        heading = text(parts[i])
        section = parts[i + 1]
        if not heading or heading.lower() in SKIP_HEADINGS or ":" not in heading:
            continue
        manufacturer, device = [x.strip() for x in heading.split(":", 1)]
        paras = re.findall(r"<p[^>]*>(.*?)</p>", section, flags=re.S | re.I)
        date, ref, ref_url, info = "", "", "", []
        for p in paras:
            pt = text(p)
            if not pt:
                continue
            if pt.lower().startswith("mhra reference"):
                a = re.search(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', p, flags=re.S | re.I)
                ref_url = html.unescape(a.group(1)) if a else ""
                ref = re.sub(r"^mhra reference:?\s*", "", pt, flags=re.I)
            elif not date and parse_date(pt) and len(pt) < 60:
                date = parse_date(pt)
                extra = re.sub(r"^.*?\d{4}\s*/?\s*", "", pt).strip()
                if extra:
                    info.append("Manufacturer ref: " + extra)
            else:
                info.append(pt)
        d, flag = notice_date(date, list_date)
        notices.append({
            "manufacturer": manufacturer,
            "device": device,
            "date": d,
            "info": " | ".join(info)[:600],
            "ref": ref[:80],
            "ref_url": ref_url,
            "list": list_title,
            "list_url": list_url,
            "list_date": list_date,
            "date_raw": date if flag else "",
            "date_flag": flag,
        })
    return notices


def main():
    old = {"lists": {}}
    if os.path.exists(OUT):
        try:
            with open(OUT, encoding="utf-8") as f:
                old = json.load(f)
        except Exception:
            old = {"lists": {}}
    old_lists = old.get("lists", {})

    params = {"filter_format": "medical_safety_alert", "filter_alert_type": "field-safety-notices",
              "count": "1000", "order": "-public_timestamp", "fields": "title,link,public_timestamp,issued_date"}
    found = get_json(SEARCH + "?" + urllib.parse.urlencode(params)).get("results", [])
    if len(found) < 100:
        sys.exit("Only %d FSN lists found on GOV.UK; not overwriting." % len(found))

    lists, fetched, repaired = {}, 0, 0
    for r in found:
        link, stamp = r.get("link", ""), r.get("public_timestamp", "")
        if not link.startswith("/"):
            continue
        prev = old_lists.get(link)
        if prev and prev.get("stamp") == stamp:
            # Re-derive implausible dates from the stored title and stamp, without a refetch.
            # The list's own date lives on its notices, not on the list entry.
            title = prev.get("title", "")
            notices = prev.get("notices", [])
            stored = prev.get("date_raw") or prev.get("list_date") or (notices[0].get("list_date") if notices else "") or ""
            ld, raw, src = list_dates(title, stamp, stored)
            changed = bool(prev.get("list_date") != ld)
            for n in notices:
                nd, flag = notice_date(n.get("date_raw") or n.get("date", ""), ld)
                if nd != n.get("date") or flag != n.get("date_flag", "") or n.get("list_date") != ld:
                    n["date"] = nd
                    n["date_flag"] = flag
                    n["list_date"] = ld
                    changed = True
            if changed:
                repaired += 1
                prev = dict(prev, list_date=ld, date_source=src, notices=notices)
            lists[link] = prev
            continue
        try:
            doc = get_json(CONTENT + link)
        except Exception as e:  # keep the older copy if one exists
            print("skip %s: %s" % (link, e))
            if prev:
                lists[link] = prev
            continue
        fetched += 1
        details = doc.get("details", {})
        title = doc.get("title", r.get("title", ""))
        issued = (details.get("metadata", {}) or {}).get("issued_date") or ""
        list_date, date_raw, date_src = list_dates(title, stamp, issued)
        url = "https://www.gov.uk" + link
        lists[link] = {"stamp": stamp, "title": title, "list_date": list_date,
                       "date_raw": date_raw if date_src != "metadata" else "", "date_source": date_src,
                       "notices": parse_list(details.get("body", ""), title, url, list_date)}
        time.sleep(0.15)  # be polite to GOV.UK

    total = sum(len(v["notices"]) for v in lists.values())
    if total < 500:
        sys.exit("Only %d notices parsed; format may have changed. Not overwriting." % total)
    if fetched == 0 and repaired == 0 and set(lists) == set(old_lists):
        print("No new or changed FSN lists (%d notices)." % total)
        return
    payload = {
        "source": "https://www.gov.uk/drug-device-alerts?alert_type%5B%5D=field-safety-notices",
        "fetched": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "count": total,
        "list_count": len(lists),
        "lists": lists,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("Wrote %d notices from %d lists (%d downloaded, %d date-repaired)." % (total, len(lists), fetched, repaired))


if __name__ == "__main__":
    main()
