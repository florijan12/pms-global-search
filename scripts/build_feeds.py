#!/usr/bin/env python3
"""Build RSS 2.0 feeds from the daily data copies and live openFDA / GOV.UK queries.

Writes to feeds/:
  all.xml              new notices from every source, last 30 days
  <source>.xml         one feed per source (newest 100)
  watch-<slug>.xml     one feed per entry in watchlist.json, matching notices from the last 365 days
  index.json           list of the feeds for the page

Watchlist queries use the same syntax as the page: words must all match, "exact phrase",
a OR b, -exclude, word* for word starts. Standard library only.
"""
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "feeds")
SITE = os.environ.get("PMS_SITE", "https://florijan12.github.io/pms-global-search/")
UA = "pms-global-search-feeds/1.0 (+github.com/florijan12/pms-global-search)"
NOW = datetime.now(timezone.utc)
TODAY = NOW.strftime("%Y-%m-%d")

SHORT = {"fda-recalls": "FDA", "fda-serious-events": "FDA MAUDE", "mhra-alerts": "MHRA", "mhra-fsn": "MHRA FSN",
         "health-canada": "Health Canada", "ansm": "ANSM", "swissmedic": "Swissmedic"}
SOURCES = {
    "fda-recalls": "FDA recalls and enforcement reports",
    "fda-serious-events": "FDA MAUDE reports of deaths and injuries (watchlists only)",
    "mhra-alerts": "MHRA device alerts",
    "mhra-fsn": "MHRA field safety notices",
    "health-canada": "Health Canada device recalls and alerts",
    "ansm": "ANSM (France) device safety information",
    "swissmedic": "Swissmedic field safety corrective actions",
}


# ------------------------------------------------------------------ query syntax (mirrors the page)
def clean_term(t):
    t = re.sub(r'["\\\[\]{}()^~*?:/<>&+!|=]', " ", t or "")
    return re.sub(r"\s+", " ", t).strip()


def parse_query(q):
    groups, neg, join_next = [], [], False
    for m in re.finditer(r'(-?)"([^"]*)"?|(\S+)', q or ""):
        is_neg, phrase = bool(m.group(1)), m.group(2) is not None
        raw = m.group(2) if phrase else m.group(3)
        if not phrase:
            if raw in ("OR", "|"):
                join_next = bool(groups)
                continue
            if raw in ("AND", "&&"):
                continue
            if len(raw) > 1 and raw[0] == "-":
                is_neg, raw = True, raw[1:]
        prefix = not phrase and raw.endswith("*")
        text = clean_term(raw).lower()
        if not text:
            continue
        phrase = phrase or bool(re.search(r"[\s\-]", text))
        if phrase or len(text) < 3:
            prefix = False
        t = {"text": text, "phrase": phrase, "prefix": prefix}
        if is_neg:
            neg.append(t)
            join_next = False
            continue
        if join_next and groups:
            groups[-1].append(t)
        else:
            groups.append([t])
        join_next = False
    return {"groups": groups, "neg": neg}


def term_rx(t):
    body = r"[\s\-]+".join(re.escape(w) for w in t["text"].split(" "))
    return re.compile(r"(?<![^\W_])" + body + (r"[\w\-]*" if t["prefix"] else r"(?![^\W_])"), re.I)


def matches(text, pq):
    return all(any(term_rx(t).search(text) for t in g) for g in pq["groups"]) and not any(term_rx(t).search(text) for t in pq["neg"])


# ------------------------------------------------------------------ helpers
def get_json(url, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read().decode("utf-8-sig"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return {}
            if i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(5 * (i + 1))


def _blank_nulls(x):
    if isinstance(x, dict):
        return {k: _blank_nulls(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_blank_nulls(v) for v in x]
    return "" if x is None else x


def load(name):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return _blank_nulls(json.load(f))
    except FileNotFoundError:
        return None


def ymd(s):
    m = re.match(r"^(\d{4})-?(\d{2})-?(\d{2})", str(s or ""))
    return "%s-%s-%s" % m.groups() if m else ""


def clip(s, n):
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def item(source, date, device, maker, ref, url, summary, kind, hay):
    return {"source": source, "date": date, "device": device or "(device not named)", "maker": maker or "",
            "ref": ref or "", "url": url or SITE, "summary": summary or "", "kind": kind or "", "hay": hay}


# ------------------------------------------------------------------ collect from the daily copies
def from_copies():
    items = []
    d = load("mhra_fsn.json")
    for lst in (d or {}).get("lists", {}).values():
        for n in lst["notices"]:
            items.append(item("mhra-fsn", n["list_date"], n["device"], n["manufacturer"], n["ref"], n["ref_url"] or n["list_url"],
                              n["info"], "Field Safety Notice", {"any": "%s %s %s" % (n["manufacturer"], n["device"], n["ref"]),
                                                                 "text": "%s %s %s %s" % (n["manufacturer"], n["device"], n["info"], n["ref"]),
                                                                 "device": "%s %s" % (n["device"], n["info"]), "manufacturer": n["manufacturer"]}))
    d = load("canada_devices.json")
    for r in (d or {}).get("rows", []):
        text = " ".join([r["title"], r["product"], r["issue"], r["category"], r.get("todo", "")])
        items.append(item("health-canada", r["date"], r["title"], "", "NID " + r["nid"], r["url"],
                          " ".join(x for x in (r["issue"], r.get("todo", "")) if x), "Recall / safety alert " + (r.get("cls") or ""),
                          {"any": text, "text": text, "device": text, "manufacturer": r["title"]}))
    for src, name in (("ansm", "ansm.json"), ("swissmedic", "swissmedic.json")):
        d = load(name)
        for r in (d or {}).get("rows", []):
            items.append(item(src, r["date"], r["device"] or r["title"], r["manufacturer"], r["ref"], r["url"], r["info"], r["type"],
                              {"any": " ".join([r["title"], r["device"], r["manufacturer"], r["group"], r["info"], r["ref"]]),
                               "text": " ".join([r["title"], r["device"], r["manufacturer"], r["group"], r["info"], r["ref"]]),
                               "device": " ".join([r["device"], r["title"], r["group"], r["info"]]), "manufacturer": r["manufacturer"] or r["title"]}))
    return items


# ------------------------------------------------------------------ live: openFDA and GOV.UK
FDA_FIELDS = {
    "event": {"any": ["device.brand_name", "device.generic_name", "device.manufacturer_d_name"],
              "text": ["device.brand_name", "device.generic_name", "device.manufacturer_d_name", "mdr_text.text"],
              "device": ["device.brand_name", "device.generic_name"], "manufacturer": ["device.manufacturer_d_name"], "date": ("date_received", True)},
    "recall": {"any": ["product_description", "recalling_firm", "openfda.device_name"],
               "text": ["product_description", "recalling_firm", "openfda.device_name", "reason_for_recall", "root_cause_description"],
               "device": ["product_description", "openfda.device_name"], "manufacturer": ["recalling_firm"], "date": ("event_date_initiated", False)},
    "enforcement": {"any": ["product_description", "recalling_firm"], "text": ["product_description", "recalling_firm", "reason_for_recall", "code_info"],
                    "device": ["product_description"], "manufacturer": ["recalling_firm"], "date": ("report_date", True)},
}


def fda_expr(kind, pq, scope, since):
    cfg = FDA_FIELDS[kind]
    fields = cfg.get(scope) or cfg["any"]
    one = lambda f, t: '%s:"%s"' % (f, t["text"]) if t["phrase"] else "%s:%s%s" % (f, t["text"], "*" if t["prefix"] else "")
    expr = " AND ".join("(" + " ".join(one(f, t) for t in g for f in fields) + ")" for g in pq["groups"])
    field, compact = cfg["date"]
    a, b = since, TODAY
    if compact:
        a, b = a.replace("-", ""), b.replace("-", "")
    rng = "%s:[%s TO %s]" % (field, a, b)
    return (expr + " AND " + rng) if expr else rng


def fda(kind, search, sort, limit=100):
    q = urllib.parse.urlencode({"search": search, "limit": limit, "sort": sort})
    return get_json("https://api.fda.gov/device/%s.json?%s" % (kind, q)).get("results", [])


def fda_items(pq=None, scope="any", since=None, serious_events=False):
    out = []
    for r in fda("recall", fda_expr("recall", pq or {"groups": []}, scope, since), "event_date_initiated:desc"):
        out.append(item("fda-recalls", ymd(r.get("event_date_initiated") or r.get("event_date_posted")), clip(r.get("product_description"), 160),
                        r.get("recalling_firm"), r.get("product_res_number"),
                        "https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfRES/res.cfm?id=%s" % r.get("cfres_id", ""),
                        r.get("reason_for_recall"), "Recall (RES) " + (r.get("recall_status") or ""), None))
    for r in fda("enforcement", fda_expr("enforcement", pq or {"groups": []}, scope, since), "report_date:desc"):
        out.append(item("fda-recalls", ymd(r.get("report_date")), clip(r.get("product_description"), 160), r.get("recalling_firm"),
                        r.get("recall_number"), "https://www.accessdata.fda.gov/scripts/ires/index.cfm", r.get("reason_for_recall"),
                        "Enforcement report " + (r.get("classification") or ""), None))
    if serious_events and pq:
        expr = fda_expr("event", pq, scope, since) + ' AND (event_type:"Death" event_type:"Injury")'
        for r in fda("event", expr, "date_received:desc", 50):
            d = (r.get("device") or [{}])[0] or {}
            texts = r.get("mdr_text") or []
            desc = next((t.get("text", "") for t in texts if "event" in (t.get("text_type_code") or "").lower()), "")
            key, pc = r.get("mdr_report_key", ""), d.get("device_report_product_code", "")
            out.append(item("fda-serious-events", ymd(r.get("date_received")), d.get("brand_name") or d.get("generic_name"),
                            d.get("manufacturer_d_name"), r.get("report_number"),
                            "https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfmaude/detail.cfm?mdrfoi__id=%s&pc=%s" % (key, pc),
                            desc, "MAUDE report: " + (r.get("event_type") or ""), None))
    return out


MED = {"medicines-recall-notification", "company-led-drugs", "drug-alert", "medicines-defect-information", "medicines-notification"}


def mhra_alerts(pq=None, since=None):
    params = {"filter_format": "medical_safety_alert", "count": 100, "order": "-public_timestamp",
              "fields": "title,description,link,public_timestamp,alert_type,issued_date"}
    if pq:
        params["q"] = " ".join('"%s"' % t["text"] if t["phrase"] else t["text"] for g in pq["groups"] for t in g)
    out = []
    for r in get_json("https://www.gov.uk/api/search.json?" + urllib.parse.urlencode(params)).get("results", []):
        types = r.get("alert_type") or []
        types = [types] if isinstance(types, str) else types
        if (types and all(t in MED for t in types)) or "field-safety-notices" in types:
            continue
        date = ymd(r.get("issued_date") or r.get("public_timestamp"))
        if since and date < since:
            continue
        out.append(item("mhra-alerts", date, r.get("title"), "", (r.get("link") or "").rsplit("/", 1)[-1],
                        "https://www.gov.uk" + r.get("link", ""), r.get("description"), ", ".join(t.replace("-", " ") for t in types), None))
    return out


# ------------------------------------------------------------------ RSS writing
def rss(slug, title, description, items, link):
    # A record cannot be published in the future: drop implausible dates rather than
    # letting a source typo become the feed's "newest" date.
    items = sorted([it for it in items if it.get("date") and it["date"] <= TODAY],
                   key=lambda x: (x["date"], x["ref"]), reverse=True)
    seen, rows = set(), []
    for it in items:
        guid = "%s:%s:%s" % (it["source"], it["ref"] or it["url"], it["date"])
        if guid in seen:
            continue
        seen.add(guid)
        try:
            pub = format_datetime(datetime.strptime(it["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc))
        except ValueError:
            pub = format_datetime(NOW)
        head = "[%s] %s%s" % (SHORT.get(it["source"], it["source"]), clip(it["device"], 140), (" — " + it["maker"]) if it["maker"] else "")
        desc = "%s. %s%s" % (it["kind"].strip() or "Notice", ("Reference " + it["ref"] + ". ") if it["ref"] else "", clip(it["summary"], 600))
        rows.append("<item><title>%s</title><link>%s</link><guid isPermaLink=\"false\">%s</guid><pubDate>%s</pubDate><description>%s</description><category>%s</category></item>"
                    % (escape(head), escape(it["url"]), escape(guid), pub, escape(desc), escape(SOURCES.get(it["source"], it["source"]))))
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>'
           "<title>%s</title><link>%s</link><description>%s</description><language>en</language><lastBuildDate>%s</lastBuildDate>"
           '<atom:link href="%sfeeds/%s.xml" rel="self" type="application/rss+xml"/><ttl>720</ttl>%s</channel></rss>\n'
           % (escape(title), escape(link), escape(description), format_datetime(NOW), SITE, slug, "".join(rows)))
    with open(os.path.join(OUT, slug + ".xml"), "w", encoding="utf-8") as f:
        f.write(xml)
    newest = rows and items[0]["date"] or ""
    return {"slug": slug, "title": title, "url": "%sfeeds/%s.xml" % (SITE, slug), "items": len(rows), "newest": newest}


def slugify(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:50] or "watch"


def main():
    os.makedirs(OUT, exist_ok=True)
    copies = from_copies()
    since30 = (NOW - timedelta(days=30)).strftime("%Y-%m-%d")
    since365 = (NOW - timedelta(days=365)).strftime("%Y-%m-%d")
    errors = []
    try:
        fda_recent = fda_items(since=since30)
    except Exception as e:
        fda_recent, _ = [], errors.append("FDA: %s" % e)
    try:
        mhra_recent = mhra_alerts(since=since30)
    except Exception as e:
        mhra_recent, _ = [], errors.append("MHRA alerts: %s" % e)

    index = []
    recent = [i for i in copies if since30 <= i["date"] <= TODAY] + fda_recent + mhra_recent
    index.append(rss("all", "PMS Global Search: all new safety notices (30 days)",
                     "New field safety notices, recalls and alerts from FDA, MHRA, Health Canada, ANSM and Swissmedic, last 30 days.", recent, SITE))
    for slug, title in SOURCES.items():
        if slug == "fda-serious-events":
            continue
        pool = fda_recent if slug == "fda-recalls" else mhra_recent if slug == "mhra-alerts" else [i for i in copies if i["source"] == slug]
        pool = sorted(pool, key=lambda x: x["date"], reverse=True)[:100]
        index.append(rss(slug, "PMS Global Search: " + title, "Newest notices from " + title + ".", pool, SITE))

    with open(os.path.join(ROOT, "watchlist.json"), encoding="utf-8") as f:
        watch = json.load(f).get("watchlists", [])
    used = set()
    for w in watch:
        pq = parse_query(w.get("query", ""))
        if not pq["groups"]:
            continue
        scope = w.get("scope", "any") if w.get("scope") in ("any", "text", "device", "manufacturer") else "any"
        slug = "watch-" + slugify(w.get("name") or w["query"])
        while slug in used:
            slug += "-2"
        used.add(slug)
        found = [i for i in copies if since365 <= i["date"] <= TODAY and matches(i["hay"][scope], pq)]
        try:
            found += fda_items(pq, scope, since365, serious_events=True)
        except Exception as e:
            errors.append("FDA for %s: %s" % (w.get("name"), e))
        try:
            found += [i for i in mhra_alerts(pq, since365) if matches(" ".join([i["device"], i["summary"]]), {"groups": pq["groups"], "neg": pq["neg"]})]
        except Exception as e:
            errors.append("MHRA for %s: %s" % (w.get("name"), e))
        # apply exclusions to FDA results too
        found = [i for i in found if not any(term_rx(t).search(" ".join([i["device"], i["maker"], i["summary"]])) for t in pq["neg"])]
        link = SITE + "?" + urllib.parse.urlencode({"q": w["query"], **({"scope": scope} if scope != "any" else {})})
        entry = rss(slug, "PMS watchlist: " + (w.get("name") or w["query"]),
                    "Notices from the last 365 days matching %s (%s). Sources: FDA recalls, enforcement and MAUDE deaths/injuries, MHRA, Health Canada, ANSM, Swissmedic."
                    % (w["query"], scope), found, link)
        entry.update(watch=True, query=w["query"], scope=scope)
        index.append(entry)

    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"built": NOW.strftime("%Y-%m-%d %H:%M UTC"), "errors": errors, "feeds": index}, f, ensure_ascii=False, indent=1)
    for e in index:
        print("%-32s %4d items, newest %s" % (e["slug"], e["items"], e["newest"]))
    if errors:
        print("Errors: " + "; ".join(errors))
        sys.exit(1)


if __name__ == "__main__":
    main()
