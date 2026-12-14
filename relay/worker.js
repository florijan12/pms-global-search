// PMS Global Search relay (Cloudflare Worker).
//
// Lets the public website search two sources that a web page can't call directly:
//   GET /api/eudamed?tradeName=<text>&page=<n>&pageSize=<n>  -> EUDAMED public device search
//   GET /api/bfarm?q=<words>&page=<n>                          -> BfArM field safety notice search
//   GET /api/health                                            -> {"ok":true}
// The answers have the same shape as the PC version's relay (local/pms_local.py), so the
// page uses either one the same way.
//
// It is NOT an open proxy: only these two upstream addresses are ever fetched, only GET is
// accepted, query values are length-limited, only the site's own origins get CORS access,
// and answers are cached for an hour to keep load on EUDAMED and BfArM low.

const ALLOWED_ORIGINS = [
  "https://florijan12.github.io",
  "http://127.0.0.1:8765",
  "http://localhost:8765",
];
const UA = "PMS-Global-Search-relay/1.0 (+https://github.com/florijan12/pms-global-search)";
const EUDAMED = "https://ec.europa.eu/tools/eudamed/api/devices/udiDiData";
const BFARM = "https://www.bfarm.de/SiteGlobals/Forms/Suche/EN/Expertensuche_Formular.html" +
  "?cl2Categories_Format=kundeninfo&resultsPerPage=100&sortOrder=dateOfIssue_dt+desc";
const CACHE_SECONDS = 3600;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december"];

function cors(origin) {
  const h = { "Vary": "Origin" };
  if (ALLOWED_ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8",
               "Cache-Control": status === 200 ? `public, max-age=${CACHE_SECONDS}` : "no-store",
               ...cors(origin) },
  });
}

const clampInt = (v, lo, hi, dflt) => {
  const n = parseInt(v ?? "", 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

const decode = s => String(s || "")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#39;|&#039;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
  .replace(/\s+/g, " ").trim();

const grp = (re, text) => { const m = re.exec(text); return m ? m[1] : ""; };

export function parseBfarm(html) {
  const totalM = /([\d,.]+)\s+results?/.exec(html);
  const total = totalM ? parseInt(totalM[1].replace(/[,.]/g, ""), 10) : 0;
  const rows = [];
  for (const block of html.split('<div class="c-icon-teaser">').slice(1)) {
    const a = /<a href="([^"]+)"[^>]*>\s*<span class="c-icon-teaser__headline">([\s\S]*?)<\/span>/.exec(block);
    if (!a) continue;
    let link = decode(a[1]);
    const title = decode(a[2]);
    const dm = /Date:\s*(\d{1,2})\.\s*([A-Za-z]+)\s+(\d{4})/.exec(decode(block));
    const mi = dm ? MONTHS.indexOf(dm[2].toLowerCase()) : -1;
    const date = mi >= 0 ? `${dm[3]}-${String(mi + 1).padStart(2, "0")}-${String(dm[1]).padStart(2, "0")}` : "";
    const group = decode(grp(/Product group<span class="c-icon-teaser__number">([\s\S]*?)<\/span>/, block));
    const ref = decode(grp(/Reference<span class="c-icon-teaser__number">([\s\S]*?)<\/span>/, block));
    const m = /^(?:Urgent )?(?:Field Safety Notice|Field Safety Corrective Action|Information)\s+(?:for|on)\s+(.*)\s+(?:by|from)\s+(.*)$/i.exec(title);
    if (/publicationFile$/.test(link) && link.includes("_kundeninfo_")) link = link.replace(/\.pdf\?__blob=publicationFile$/, ".html");
    rows.push({ date, title, device: m ? m[1].trim() : title, manufacturer: m ? m[2].trim() : "",
                ref: ref || link, type: "Customer information", group, info: "", url: link });
  }
  return { total, rows };
}

async function upstream(url, ctx) {
  const cache = caches.default;
  const key = new Request(url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept": "application/json, text/html" },
                                 cf: { cacheTtl: CACHE_SECONDS } });
  if (res.ok) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("Cache-Control", `public, max-age=${CACHE_SECONDS}`);
    ctx.waitUntil(cache.put(key, copy));
  }
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== "GET") return json({ error: "Only GET is supported" }, 405, origin);
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "Origin not allowed" }, 403, origin);

    try {
      if (url.pathname === "/api/health") return json({ ok: true }, 200, origin);

      if (url.pathname === "/api/eudamed") {
        const name = (url.searchParams.get("tradeName") || "").trim().slice(0, 200);
        if (!name) return json({ error: "Missing trade name" }, 400, origin);
        const q = new URLSearchParams({
          page: String(clampInt(url.searchParams.get("page"), 0, 200, 0)),
          pageSize: String(clampInt(url.searchParams.get("pageSize"), 1, 100, 100)),
          tradeName: name, iso2Code: "en", languageIso2Code: "en" });
        const res = await upstream(`${EUDAMED}?${q}`, ctx);
        if (!res.ok) return json({ error: `EUDAMED answered HTTP ${res.status}` }, 502, origin);
        const d = await res.json();
        return json({ totalElements: d.totalElements || 0, content: d.content || [] }, 200, origin);
      }

      if (url.pathname === "/api/bfarm") {
        const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
        if (!q) return json({ error: "Missing search terms" }, 400, origin);
        const page = clampInt(url.searchParams.get("page"), 0, 200, 0);
        const target = `${BFARM}&templateQueryString=${encodeURIComponent(q).replace(/%20/g, "+")}` +
          (page ? `&gtp=469344_list%253D${page + 1}` : "");
        const res = await upstream(target, ctx);
        if (!res.ok) return json({ error: `BfArM answered HTTP ${res.status}; use the BfArM link instead` }, 502, origin);
        return json(parseBfarm(await res.text()), 200, origin);
      }

      return json({ error: "Not found" }, 404, origin);
    } catch (e) {
      return json({ error: `Relay error: ${e && e.name || "Error"}` }, 502, origin);
    }
  },
};
