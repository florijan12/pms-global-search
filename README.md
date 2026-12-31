# PMS Global Search

One search box for medical device post-market surveillance (PMS) data from several regulators.

**Live site:** https://florijan12.github.io/pms-global-search/

## What it searches

| Authority | Data | How |
|---|---|---|
| FDA (US) | MAUDE adverse event reports | Live: openFDA `device/event`, called from your browser |
| FDA (US) | Medical device recalls (RES) | Live: openFDA `device/recall` |
| FDA (US) | Enforcement reports (recall Class I/II/III) | Live: openFDA `device/enforcement` |
| MHRA (UK) | Device Safety Information and other device alerts | Live: GOV.UK search API (medicines-only alerts are hidden) |
| MHRA (UK) | Field Safety Notices, one row per notice (manufacturer, device, MHRA reference, link), since 2012 | `data/mhra_fsn.json`, split out of the weekly GOV.UK FSN lists daily by `scripts/update_mhra_fsn.py` |
| Health Canada | Recalls & safety alerts for medical devices | Copy of the open data feed in `data/canada_devices.json`, refreshed daily by GitHub Actions. The fetch appends a cache-busting parameter: Health Canada's CDN otherwise serves a day-old copy of the file |
| BfArM (Germany) | Field safety notices since December 2004 (about 17,000) | Live search in the PC version; on the website, a link that runs the search on BfArM. BfArM answers HTTP 403 to cloud servers, so no daily copy is kept |
| ANSM (France) | Informations de sécurité for medical devices and IVDs: device, manufacturer, type, ANSM reference (R…), link | `data/ansm.json`, daily, `scripts/update_eu.py` |
| Swissmedic | FSCAs and recalls (about 11,000): every device with model, lot, serial, software version; updates with reason; link to the FSN | `data/swissmedic.json`, daily, `scripts/update_eu.py` |
| EUDAMED (EU) | Live device search in the PC version; link on the website | The public vigilance data isn't released yet, and the Commission says it won't be mandatory before 2028 |
| ANVISA (BR) | Link to the tecnovigilância alert search, prefilled | No open API; the site needs a security check |
| BfArM DiGA directory (DE) | Link to diga.bfarm.de | The DiGA-API (FHIR) is open only to applicants approved under § 21(2)/(3) DiGAV, using a personal token |
| Italy (Ministero della Salute), AEMPS (Spain), JAZMP, HPRA, TGA | Links | Italy's notice pages refuse automated visits (HTTP 403); the others have no structured list yet |

### Search syntax

| You type | Meaning |
|---|---|
| `pump catheter` | Both words must match |
| `"battery depletion"` | Exact phrase |
| `pump OR catheter` | Either word |
| `-insulin` | Exclude results that contain the word |
| `batter*` | Word starts with `batter` (battery, batteries…) |

"Search in" options: **Device and company names**, **Full text incl. narratives** (also searches MAUDE event and manufacturer narratives, FDA recall reasons and root causes, and enforcement-report code/lot/UDI information), **Manufacturer / firm**, or **FDA product code**. Matches are highlighted in the results. Exclusions are applied to the loaded results, so a source's total count still includes excluded reports. MHRA (GOV.UK) ranks by relevance, so OR and wildcards are only approximate there.

You can search by device/brand, by manufacturer or by FDA product code, and narrow by date range. The results come back in one list, newest first, and you can filter them by text or severity and export them to CSV.

## The page

The page is split into five views, one per task:

| View | What it is for |
|---|---|
| **Search** | The search bar, then tabs for **Results**, **Trends** and **Source notes**. Results come first; totals and charts sit on the Trends tab. **Save to review…** captures a search into a review; on the Reviews tab the current search is offered with a one-click **Use this search**, without rerunning it. |
| **Reviews** | The review workspace (v2.1): device profiles, the review library, and a review split into Overview, Scope & sources, Screening, Compare and Report. Reviews live in this browser (IndexedDB). |
| **Watchlists** | The RSS feeds, watchlist feeds and the email digest, with copy-address buttons. |
| **Data sources** | What is searched, how each authority is reached (live API, daily copy, manual link) and how fresh the copy is. |
| **Validation** | The daily reconciliation, sampled record checks and the manual spot check. |

### Reviews (v2.1)

A review records a device scope, a period, the search strategies that were run, every captured record with its decision and reason, manual-source evidence, a comparison with a frozen baseline and the conclusions. Status runs Draft → In progress → Ready for QA → Frozen revision; freezing stores a numbered snapshot with a SHA-256 digest, and later changes start a new revision.

- **Storage:** `review-store.js` (IndexedDB `pms_reviews`, localStorage fallback). One document per review plus an index; snapshots are kept per frozen revision.
- **Rules:** `review-core.js` — capture and change detection, screening decisions, duplicate links, readiness checks, comparison, freeze/revise, snapshot import/export.
- **Documents:** `review-export.js` builds a Word `.docx`, an Excel `.xlsx` and the evidence ZIP with no external libraries.
- **UI:** `review-ui.js`. The public search page is unchanged (`app.js` exposes `window.PMSApp` for running a strategy and reading the current results).

Records are never deduplicated across authorities automatically: a confirmed duplicate keeps its own row and is linked to a primary record, and publication counts and action counts stay separate. Public report counts are shown as counts; the tool does not compute incidence rates from visible rows and units sold. Partial retrievals (for example 100 of 623 MAUDE reports) are recorded as limitations and must be acknowledged before freezing.

Two counts that look alike are kept apart on purpose. **All matching reports** are the totals the authority reports for the query. **Loaded for review** is only what the page has fetched: openFDA pages 100 records at a time, so a search can legitimately show 100 of 623 MAUDE reports. The coverage bar says so, and **Load all** fetches the rest before any death, injury or Class I conclusion is drawn.

The page is plain `index.html` + `styles.css` + `app.js` (no build step, no framework, no external fonts).

## Sharing and records

- **Shareable links:** every search updates the page address (`?q=…&scope=…&from=…&to=…&src=…`). Use **Copy link to this search** to send it; opening the link runs the same search.
- **Search record:** **Export CSV** starts with the search terms, field, date range, time of the search (UTC), the link, the filters applied, and each source's total, loaded and excluded counts with its query, followed by the results.

## PC version (adds live EUDAMED and BfArM searches)

Download this repo (Code → Download ZIP), unzip it, and double-click `run_pms_local.bat` (Windows) or run `python local/pms_local.py`. It needs Python 3.8+ and no extra packages. It opens the same page at http://127.0.0.1:8765, relays EUDAMED device searches (EUDAMED blocks calls from websites) and BfArM field safety notice searches (BfArM refuses cloud servers), and refreshes the data copies in `data/` when they are more than a day old.

## RSS feeds and watchlists

`scripts/build_feeds.py` runs every morning after the data refresh and publishes RSS 2.0 feeds in `feeds/`:

- `feeds/all.xml`: new notices from every source in the last 30 days (FDA recalls and enforcement reports, MHRA alerts and FSNs, Health Canada, ANSM, Swissmedic).
- One feed per source, each with its newest 100 notices, for example `feeds/swissmedic.xml`.
- One feed per entry in [`watchlist.json`](watchlist.json), named `feeds/watch-<name>.xml`. A feed holds notices from the last 365 days that match the entry's search (the page's syntax), plus FDA MAUDE reports of deaths and injuries. Edit `watchlist.json` on GitHub to add or change a watchlist; saving it rebuilds the feeds.

The page lists every feed with a Copy address button. BfArM, EUDAMED and ANVISA have no daily copy, so they aren't in the feeds.

## Data validation

The page's **Data validation** section (link at the top) shows how to confirm the tool shows the same data as the sources:

1. **Automatic daily reconciliation** (`scripts/reconcile.py`, run after every data refresh). For each daily copy it checks, against the live source: *completeness* (record count equals the source's count), *currency* (every record on the source's newest page is in the copy with the same fields), *accuracy* (every Health Canada record compared field by field; a random sample of records re-checked at the source for MHRA, ANSM and Swissmedic) and *date plausibility* (no record dated in the future or before the source existed — GOV.UK metadata occasionally carries a typo date, and the MHRA loader now derives the list date from the list title when the metadata is impossible). Results with every compared value are published in `data/validation.json`, with a history in `data/validation_history.json`. A failed reconciliation makes the daily health check open a GitHub issue.
2. **Manual spot check.** Draw random records from a copy or from your current search, open each at the source, mark Match / Mismatch / Can't verify with a note, and export a dated validation record (CSV) naming the reviewer, the build, the data copy dates and the latest reconciliation.
3. **Version stamp.** Each deployment writes `version.json` (commit, build time, workflow run), shown at the top of the page and in every validation record.

FDA and MHRA alerts are searched live: each source note links to the exact query sent, and each result links to its record.

## Relay server (optional, puts EUDAMED and BfArM on the website)

`relay/worker.js` is a small Cloudflare Worker that lets the public website search EUDAMED devices and BfArM field safety notices, which a web page can't call directly. It answers only those two searches, only for this site's addresses, only GET requests, and caches answers for an hour. It is not an open proxy. BfArM may refuse Cloudflare as it refuses GitHub; the page then shows BfArM's refusal and keeps the BfArM link.

One-time setup (free Cloudflare plan):

1. Create a Cloudflare account at cloudflare.com and open **Workers & Pages** once, so it assigns your `workers.dev` subdomain.
2. Create an API token: **My Profile → API Tokens → Create Token**, use the **Edit Cloudflare Workers** template, limit it to your account, and copy the token.
3. Copy your **Account ID** from the Cloudflare dashboard (shown in the Workers & Pages overview).
4. In this GitHub repo: **Settings → Secrets and variables → Actions → New repository secret**. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
5. **Actions → Deploy relay server (Cloudflare Worker) → Run workflow.** It deploys the worker, records its address in `relay.json`, and rebuilds the site. EUDAMED and BfArM then appear as sources on the website.

The daily health check tests the relay once `relay.json` exists.

## Monitoring

`.github/workflows/health.yml` runs `scripts/health_check.py` daily at 05:47 UTC. It runs a known search against every source and opens a GitHub issue labelled `source-health` when one fails, adding a comment each day it still fails and closing the issue once all checks pass.

## How it works

- `index.html` is a single static page. FDA and MHRA requests go straight from the visitor's browser to openFDA and GOV.UK, so nothing passes through a server of ours.
- `.github/workflows/pages.yml` runs on every push and daily at 04:23 UTC. It runs `scripts/update_canada.py` (Python standard library only), commits the feed if it changed, and deploys the site to GitHub Pages.
- openFDA allows roughly 1,000 requests a day per network address without a key. Users can paste a free key from [open.fda.gov](https://open.fda.gov/apis/authentication/) under "openFDA API key"; it's stored only in their browser.

## European sources: what is stored

Only each notice's title, device, manufacturer, date, reference, product group and link are copied, as a search index would; the notices themselves stay on the authority's site. BfArM marks its RSS feed "Copyright by BfArM. Alle Rechte vorbehalten"; check each authority's terms before reusing the data commercially. Daily runs read only new pages; on Sundays the full lists are read again to pick up updated notices.

## Limits

- openFDA can page through only the first 25,000 matches. Narrow the dates to reach older reports.
- MHRA publishes FSNs as weekly lists, so a match means the term appears somewhere in that week's list.
- Health Canada notices name products but not always manufacturers.
- Reports are unverified and don't establish causation. Always confirm on the linked source page.

Not affiliated with any regulator.
