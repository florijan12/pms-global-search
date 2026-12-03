# PMS Global Search

One search box for medical device post-market surveillance (PMS) data from several regulators.

**Live site:** https://florijan12.github.io/pms-global-search/

## What it searches

| Authority | Data | How |
|---|---|---|
| FDA (US) | MAUDE adverse event reports | Live: openFDA `device/event`, called from your browser |
| FDA (US) | Medical device recalls (RES) | Live: openFDA `device/recall` |
| FDA (US) | Enforcement reports (recall Class I/II/III) | Live: openFDA `device/enforcement` |
| MHRA (UK) | Drug & device alerts: Field Safety Notice lists, Device Safety Information | Live: GOV.UK search API (medicines-only alerts are hidden) |
| Health Canada | Recalls & safety alerts for medical devices | Copy of the open data feed in `data/canada_devices.json`, refreshed daily by GitHub Actions |
| EUDAMED (EU) | Link to the device search | The public vigilance data isn't released yet, and the Commission says it won't be mandatory before 2028 |
| ANVISA (BR) | Link to the tecnovigilância alert search, prefilled | No open API; the site needs a security check |
| BfArM DiGA directory (DE) | Link to diga.bfarm.de | The DiGA-API (FHIR) is open only to applicants approved under § 21(2)/(3) DiGAV, using a personal token |
| BfArM, ANSM, JAZMP, HPRA, Swissmedic, TGA | Site-search links | No open APIs |

### Search syntax

| You type | Meaning |
|---|---|
| `pump catheter` | Both words must match |
| `"battery depletion"` | Exact phrase |
| `pump OR catheter` | Either word |
| `-insulin` | Exclude results that contain the word |
| `batter*` | Word starts with `batter` (battery, batteries…) |

"Search in" options: **Device and company names**, **Full text incl. narratives** (also searches MAUDE event and manufacturer narratives, FDA recall reasons and root causes, and enforcement-report code/lot/UDI information), **Manufacturer / firm**, or **FDA product code**. Matches are highlighted in the results. Exclusions are applied to the loaded results, so a source's total count still includes excluded reports. MHRA (GOV.UK) ranks by relevance, so OR and wildcards are only approximate there.

You can search by device/brand, by manufacturer or by FDA product code, and narrow by date range. The results come back in one list, newest first, and you can filter them by text or severity and export them to CSV. A chart shows MAUDE reports per year with the event types counted for the whole match set.

## How it works

- `index.html` is a single static page. FDA and MHRA requests go straight from the visitor's browser to openFDA and GOV.UK, so nothing passes through a server of ours.
- `.github/workflows/pages.yml` runs on every push and daily at 04:23 UTC. It runs `scripts/update_canada.py` (Python standard library only), commits the feed if it changed, and deploys the site to GitHub Pages.
- openFDA allows roughly 1,000 requests a day per network address without a key. Users can paste a free key from [open.fda.gov](https://open.fda.gov/apis/authentication/) under "openFDA API key"; it's stored only in their browser.

## Limits

- openFDA can page through only the first 25,000 matches. Narrow the dates to reach older reports.
- MHRA publishes FSNs as weekly lists, so a match means the term appears somewhere in that week's list.
- Health Canada notices name products but not always manufacturers.
- Reports are unverified and don't establish causation. Always confirm on the linked source page.

Not affiliated with any regulator.
