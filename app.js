/* PMS Global Search — application
   Live queries: openFDA (FDA MAUDE, recalls, enforcement) and GOV.UK search (MHRA).
   Daily copies: Health Canada, MHRA field safety notices, ANSM, Swissmedic.
   Optional relay (PC app / Cloudflare Worker): EUDAMED, BfArM. */
(() => {
"use strict";

const SRC = {
 fda_event:{n:"FDA MAUDE events",c:"var(--src-fda)",r:"US"},
 fda_recall:{n:"FDA recalls (RES)",c:"var(--src-fda2)",r:"US"},
 fda_enf:{n:"FDA enforcement",c:"var(--src-fda3)",r:"US"},
 mhra:{n:"MHRA alerts",c:"var(--src-mhra)",r:"UK"},
 mhra_fsn:{n:"MHRA FSN notices",c:"var(--src-fsn)",r:"UK"},
 canada:{n:"Health Canada",c:"var(--src-ca)",r:"CA"},
 ansm:{n:"ANSM (France)",c:"var(--src-fr)",r:"FR"},
 swissmedic:{n:"Swissmedic",c:"var(--src-ch)",r:"CH"}
};
const SRC_INFO = {
 fda_event:{data:"MAUDE adverse event reports",access:"Live API",kind:"live"},
 fda_recall:{data:"Medical device recalls (RES)",access:"Live API",kind:"live"},
 fda_enf:{data:"Enforcement reports, Class I–III",access:"Live API",kind:"live"},
 mhra:{data:"Device Safety Information and device alerts",access:"Live API",kind:"live"},
 mhra_fsn:{data:"Field safety notices, one row per notice",access:"Daily copy",kind:"copy",file:"mhra_fsn.json"},
 eudamed:{data:"Device registrations (vigilance not public yet)",access:"Relay / PC app",kind:"live"},
 bfarm:{data:"Field safety notices since 2004",access:"Relay / PC app",kind:"live"},
 canada:{data:"Recalls and safety alerts",access:"Daily copy",kind:"copy",file:"canada_devices.json"},
 ansm:{data:"Informations de sécurité (FR)",access:"Daily copy",kind:"copy",file:"ansm.json"},
 swissmedic:{data:"FSCAs and recalls (CH)",access:"Daily copy",kind:"copy",file:"swissmedic.json"}
};

const LOCAL = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
const RELAY_CFG = (typeof window.PMS_RELAY === "string") ? window.PMS_RELAY : "";
const RELAY = /^https:\/\//.test(RELAY_CFG) ? RELAY_CFG.replace(/\/+$/, "") : "";
const HAS_RELAY = LOCAL || !!RELAY;
const API = LOCAL ? "" : RELAY;
if (HAS_RELAY){ SRC.eudamed = {n:"EUDAMED devices",c:"var(--src-eu)",r:"EU"}; SRC.bfarm = {n:"BfArM (Germany)",c:"var(--src-de)",r:"DE"}; }

const PAGE = 100;
const esc = s => String(s==null?"":s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const $ = id => document.getElementById(id);
const clip = (s,n) => { s = String(s||"").replace(/\s+/g," ").trim(); return s.length <= n ? s : s.slice(0,n-1).trimEnd() + "…"; };
const ymd = s => { const m = String(s||"").match(/^(\d{4})-?(\d{2})-?(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
const today = () => new Date().toISOString().slice(0,10);
const plausible = d => !d || (d >= "2000-01-01" && d <= today());
const fmt = n => Number(n||0).toLocaleString("en-GB");
const cleanTerm = t => String(t||"").replace(/["\\\[\]{}()^~*?:/<>&+!|=]/g," ").replace(/\s+/g," ").trim();

/* ---------------- query syntax ---------------- */
function parseQuery(input){
 const groups = [], neg = []; let joinNext = false, m;
 const re = /(-?)"([^"]*)"?|(\S+)/g;
 while ((m = re.exec(String(input||"")))){
  let isNeg = !!m[1], phrase = m[2] !== undefined, raw = phrase ? m[2] : m[3];
  if (!phrase){
   if (raw === "OR" || raw === "|"){ joinNext = groups.length > 0; continue; }
   if (raw === "AND" || raw === "&&") continue;
   if (raw.length > 1 && raw[0] === "-"){ isNeg = true; raw = raw.slice(1); }
  }
  let prefix = !phrase && /\*$/.test(raw);
  const text = cleanTerm(raw).toLowerCase(); if (!text) continue;
  phrase = phrase || /[\s\-]/.test(text);
  if (phrase || text.length < 3) prefix = false;
  const t = {text, phrase, prefix};
  if (isNeg){ neg.push(t); joinNext = false; continue; }
  if (joinNext && groups.length) groups[groups.length-1].push(t); else groups.push([t]);
  joinNext = false;
 }
 return {groups, neg};
}
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const termSrc = t => "(?<![\\p{L}\\p{N}])" + t.text.split(" ").map(reEsc).join("[\\s\\-]+") + (t.prefix ? "[\\p{L}\\p{N}\\-]*" : "(?![\\p{L}\\p{N}])");
const termRx = t => t.rx || (t.rx = new RegExp(termSrc(t), "iu"));
const matchQuery = (text, q) => q.groups.every(g => g.some(t => termRx(t).test(text))) && !q.neg.some(t => termRx(t).test(text));
const pq0 = () => { const p = parseQuery(state.q); return p.groups.map(g => g[0].phrase ? `"${g[0].text}"` : g[0].text).join(" "); };

let HL = null;
function hl(s){
 s = String(s==null?"":s); if (!HL || !s) return esc(s);
 return s.split(HL).map((part,i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join("");
}
function snip(text, n){
 text = String(text||""); if (!HL) return clip(text, n);
 const m = new RegExp(HL.source, "iu").exec(text);
 if (!m || m.index < n - 200) return clip(text, n);
 return "…" + clip(text.slice(Math.max(0, m.index - 250)), n - 1);
}
const inRange = (d,a,b) => !d ? !(a||b) : !((a && d < a) || (b && d > b));
const store = { get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } }, set(k,v){ try { localStorage.setItem(k,v); } catch(e){} } };

class SrcErr extends Error {}

async function getJSON(url){
 const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 45000);
 try {
  const r = await fetch(url, {signal:ctl.signal});
  if (r.status === 404) return {__404:true};
  if (r.status === 429) throw new SrcErr("Rate limit reached. Wait a minute, or add a free openFDA API key in Settings.");
  if (!r.ok){ let msg = ""; try { msg = (await r.json()).error || ""; } catch(e) {} throw new SrcErr(msg || `HTTP ${r.status} from source`); }
  return await r.json();
 } catch(e) {
  if (e instanceof SrcErr) throw e;
  throw new SrcErr(e.name === "AbortError" ? "The source took too long to answer." : "Could not reach the source (network or browser blocked it).");
 } finally { clearTimeout(t); }
}

/* ---------------- openFDA ---------------- */
const FDA = {
 event:{text:["device.brand_name","device.generic_name","device.manufacturer_d_name","mdr_text.text"],any:["device.brand_name","device.generic_name","device.manufacturer_d_name"],device:["device.brand_name","device.generic_name"],manufacturer:["device.manufacturer_d_name"],code:["device.device_report_product_code"],date:"date_received",compact:true,sort:"date_received:desc"},
 recall:{text:["product_description","recalling_firm","openfda.device_name","reason_for_recall","root_cause_description"],any:["product_description","recalling_firm","openfda.device_name"],device:["product_description","openfda.device_name"],manufacturer:["recalling_firm"],code:["product_code"],date:"event_date_initiated",compact:false,sort:"event_date_initiated:desc"},
 enforcement:{text:["product_description","recalling_firm","reason_for_recall","code_info"],any:["product_description","recalling_firm"],device:["product_description"],manufacturer:["recalling_firm"],code:[],date:"report_date",compact:true,sort:"report_date:desc"}
};
function fdaExpr(kind, term, scope, from, to){
 const cfg = FDA[kind]; const fields = cfg[scope] || cfg.any;
 if (!fields.length) throw new SrcErr("Product-code search is not available for FDA enforcement reports.");
 const q = parseQuery(term); if (!q.groups.length) throw new SrcErr("Add at least one search term.");
 const one = (f, t) => scope === "code" ? `${f}:${t.text.replace(/\s+/g,"").toUpperCase()}` : t.phrase ? `${f}:"${t.text}"` : `${f}:${t.text}${t.prefix ? "*" : ""}`;
 let e = q.groups.map(g => "(" + g.flatMap(t => fields.map(f => one(f, t))).join(" ") + ")").join(" AND ");
 if (from || to){
  let a = from || "1990-01-01", b = to || today();
  if (cfg.compact){ a = a.replace(/-/g,""); b = b.replace(/-/g,""); }
  e += ` AND ${cfg.date}:[${a} TO ${b}]`;
 }
 return e;
}
function fdaUrl(kind, search, o){
 const p = new URLSearchParams({search});
 if (o.count) p.set("count", o.count); else { p.set("limit", PAGE); p.set("skip", o.skip||0); p.set("sort", FDA[kind].sort); }
 const key = store.get("pms_fda_key"); if (key) p.set("api_key", key);
 return `https://api.fda.gov/device/${kind}.json?` + p.toString();
}
const publicUrl = u => u.replace(/([?&]api_key=)[^&]*/, "$1***");
async function fdaFetch(kind, q, scope, from, to, page){
 const url = fdaUrl(kind, fdaExpr(kind, q, scope, from, to), {skip: page*PAGE});
 const d = await getJSON(url);
 if (d.__404) return {total:0, items:[], query_url:publicUrl(url)};
 const total = d.meta?.results?.total || 0, upd = d.meta?.last_updated || "";
 const map = {event:mapEvent, recall:mapRecall, enforcement:mapEnf}[kind];
 let note = upd ? `openFDA data last updated ${upd}.` : "";
 if (total > 25000) note += " openFDA pages through the first 25,000 matches only; narrow the dates for older reports.";
 return {total, items:(d.results||[]).map(map), query_url:publicUrl(url), note};
}
function mapEvent(r){
 const d = (r.device||[{}])[0] || {}, texts = r.mdr_text || [];
 const pick = re => (texts.find(t => re.test(t.text_type_code||"")) || {}).text || "";
 const desc = pick(/event/i) || (texts[0]||{}).text || "", mfr = pick(/manufacturer/i);
 const inDesc = !HL || new RegExp(HL.source, "iu").test(desc), inMfr = HL && mfr && new RegExp(HL.source, "iu").test(mfr);
 const pat = [...new Set((r.patient||[]).flatMap(p => p.patient_problems||[]))].sort();
 const key = r.mdr_report_key||"", pc = d.device_report_product_code||"";
 return {src:"fda_event", date:ymd(r.date_received), kind:"Adverse event (MDR)", severity:r.event_type||"",
  title:d.brand_name||d.generic_name||"(no brand name)", product:d.generic_name||"", firm:d.manufacturer_d_name||"", code:pc,
  id:r.report_number||"", summary: !inDesc && inMfr ? "Manufacturer narrative: " + snip(mfr,900) : snip(desc,900),
  fulltext: texts.map(t => t.text||"").join(" "),
  extra:{"Event date":ymd(r.date_of_event),"Device problems":(r.product_problems||[]).join("; "),"Patient problems":pat.join("; "),
   "Model":d.model_number||"","Lot":d.lot_number||"","Reporter country":r.reporter_country_code||"","510(k)/PMA":r.pma_pmn_number||"",
   "Manufacturer narrative":snip(mfr,900)},
  url: key ? `https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfmaude/detail.cfm?mdrfoi__id=${encodeURIComponent(key)}&pc=${encodeURIComponent(pc)}` : ""};
}
const arr = v => Array.isArray(v) ? v : (v ? [v] : []);
function mapRecall(r){
 const of = r.openfda || {};
 return {src:"fda_recall", date:ymd(r.event_date_initiated||r.event_date_posted), kind:"Recall (RES)", severity:r.recall_status||"",
  title:clip(r.product_description,180), product:arr(of.device_name).join(", "), firm:r.recalling_firm||"", code:r.product_code||"",
  id:r.product_res_number||"", summary:snip(r.reason_for_recall,900), fulltext:[r.product_description,r.reason_for_recall,r.root_cause_description,r.action].join(" "),
  extra:{"Root cause":r.root_cause_description||"","Action":clip(r.action,600),"Quantity":r.product_quantity||"",
   "Distribution":clip(r.distribution_pattern,300),"Device class":arr(of.device_class).join(", "),"Date terminated":ymd(r.event_date_terminated),
   "Full description":clip(r.product_description,1200)},
  url: r.cfres_id ? `https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfRES/res.cfm?id=${encodeURIComponent(r.cfres_id)}` : ""};
}
function mapEnf(r){
 return {src:"fda_enf", date:ymd(r.report_date||r.recall_initiation_date), kind:"Enforcement report", severity:r.classification||"",
  title:clip(r.product_description,180), product:"", firm:r.recalling_firm||"", code:"", id:r.recall_number||"", summary:snip(r.reason_for_recall,900), fulltext:[r.product_description,r.reason_for_recall,r.code_info].join(" "),
  extra:{"Status":r.status||"","Recall initiated":ymd(r.recall_initiation_date),"Voluntary / mandated":r.voluntary_mandated||"",
   "Quantity":r.product_quantity||"","Distribution":clip(r.distribution_pattern,300),"Codes / lots":clip(r.code_info,400),"Firm country":r.country||""},
  url:"https://www.accessdata.fda.gov/scripts/ires/index.cfm"};
}
async function fdaStats(q, scope, from, to){
 const s = fdaExpr("event", q, scope, from, to), out = {years:{}, types:{}};
 const [y, t] = await Promise.all([getJSON(fdaUrl("event", s, {count:"date_received"})), getJSON(fdaUrl("event", s, {count:"event_type.exact"}))]);
 (y.results||[]).forEach(r => { const k = String(r.time||"").slice(0,4); if (/^\d{4}$/.test(k)) out.years[k] = (out.years[k]||0) + (r.count||0); });
 (t.results||[]).forEach(r => out.types[r.term||"Not specified"] = r.count||0);
 return out;
}

/* ---------------- MHRA (GOV.UK search API) ---------------- */
const MHRA_MED = new Set(["medicines-recall-notification","company-led-drugs","drug-alert","medicines-defect-information","medicines-notification"]);
const MHRA_LBL = {"field-safety-notices":"Field Safety Notice list","device-safety-information":"Device Safety Information","medical-device-alert":"Medical Device Alert","national-patient-safety-alert":"National Patient Safety Alert","mhra-safety-round-up":"MHRA safety roundup"};
async function mhraFetch(q, scope, from, to, page){
 const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
 const t = pq.groups.flat().map(x => x.phrase ? `"${x.text}"` : x.text).join(" ");
 const p = new URLSearchParams({q:t, filter_format:"medical_safety_alert", count:PAGE, start:page*PAGE, order:"-public_timestamp",
  fields:"title,description,link,public_timestamp,alert_type,issued_date,medical_specialism"});
 const url = "https://www.gov.uk/api/search.json?" + p.toString();
 const d = await getJSON(url); let skipped = 0, lists = 0; const items = [];
 const perNotice = sel.has("mhra_fsn");
 for (const r of d.results||[]){
  const types = arr(r.alert_type);
  if (types.length && types.every(x => MHRA_MED.has(x))) { skipped++; continue; }
  if (perNotice && types.includes("field-safety-notices")) { lists++; continue; }
  const date = ymd(r.issued_date || r.public_timestamp);
  if (!inRange(date, from, to)) continue;
  const link = r.link || "";
  items.push({src:"mhra", date, kind: types.map(x => MHRA_LBL[x] || x.replace(/-/g," ")).join(", ") || "Alert", severity:"",
   title:r.title||"", product:"", firm:"", code:"", id:link.split("/").pop(), summary:clip(r.description,600),
   extra:{"Specialisms":arr(r.medical_specialism).join(", ").slice(0,300)}, url: link.startsWith("/") ? "https://www.gov.uk" + link : link});
 }
 let note = "GOV.UK ranks MHRA alerts by relevance, so OR and wildcards are approximate here.";
 if (lists) note += ` ${lists} weekly FSN list(s) hidden because "MHRA FSN notices" shows those notices one by one.`;
 else note += " MHRA publishes FSNs as weekly lists, so a list hit means the term appears somewhere in that week's list.";
 if (skipped) note += ` ${skipped} medicines-only alert(s) hidden.`;
 return {total:d.total||items.length, items, query_url:url, note, hasMore:(d.results||[]).length >= PAGE};
}

/* ---------------- daily copies ---------------- */
let canadaP = null;
const loadCanada = () => canadaP || (canadaP = fetch("data/canada_devices.json", {cache:"no-cache"}).then(r => { if (!r.ok) throw new SrcErr("Health Canada snapshot not published yet; the daily update has not run."); return r.json(); }).catch(e => { canadaP = null; throw e instanceof SrcErr ? e : new SrcErr("Could not load the Health Canada snapshot."); }));
async function canadaFetch(q, scope, from, to, page){
 const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
 const data = await loadCanada(), rows = data.rows || [];
 let hits = scope === "code" ? [] : rows.filter(r => inRange(r.date, from, to) && matchQuery([r.title,r.product,r.issue,r.category,r.todo].join(" "), pq));
 hits.sort((a,b) => (b.date||"").localeCompare(a.date||""));
 const items = hits.slice(page*PAGE, (page+1)*PAGE).map(r => ({src:"canada", date:r.date, kind:"Recall / safety alert", severity:r.cls||"",
  title:r.title||"", product:r.product||"", firm:"", code:"", id:"NID " + r.nid, summary:snip([r.issue, r.todo].filter(Boolean).join(" "), 900),
  extra:{"Category":r.category||"","Archived":r.archived ? "yes" : "no"}, url:r.url||""}));
 let note = `Searched ${fmt(rows.length)} Health Canada medical-device notices (open data copy, last changed ${data.fetched||"?"}; checked daily). Notices name products, not always manufacturers. Date = last updated.`;
 if (scope === "code") note = "Health Canada notices carry no FDA product codes. " + note;
 return {total:hits.length, items, query_url:data.source||"", note};
}

let fsnP = null;
const loadFsn = () => fsnP || (fsnP = fetch("data/mhra_fsn.json", {cache:"no-cache"}).then(r => { if (!r.ok) throw new SrcErr("MHRA notice snapshot not published yet; the daily update has not run."); return r.json(); }).then(d => { d.rows = Object.values(d.lists||{}).flatMap(l => l.notices||[]); return d; }).catch(e => { fsnP = null; throw e instanceof SrcErr ? e : new SrcErr("Could not load the MHRA notice snapshot."); }));
async function mhraFsnFetch(q, scope, from, to, page){
 const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
 const data = await loadFsn(), rows = data.rows;
 const hay = n => scope === "manufacturer" ? n.manufacturer : scope === "device" ? [n.device, n.info].join(" ") : [n.manufacturer, n.device, n.info, n.ref].join(" ");
 let hits = scope === "code" ? [] : rows.filter(n => inRange(n.list_date, from, to) && matchQuery(hay(n), pq));
 hits.sort((a,b) => (b.list_date||"").localeCompare(a.list_date||""));
 const items = hits.slice(page*PAGE, (page+1)*PAGE).map(n => ({src:"mhra_fsn", date:n.list_date, kind:"Field Safety Notice", severity:"",
  title:n.device||"(device not named)", product:"", firm:n.manufacturer||"", code:"", id:(n.ref||"").split(" ")[0] || "FSN list",
  summary:snip(n.info, 600), extra:{"FSN dated":n.date||"","MHRA reference":n.ref||"","Published in":n.list||""},
  url:n.ref_url || n.list_url || ""}));
 let note = `Searched ${fmt(rows.length)} notices split out of ${fmt(data.list_count||0)} weekly MHRA FSN lists since 2012 (copy last changed ${data.fetched||"?"}; checked daily). Date = when MHRA published the list; the link opens the notice.`;
 if (scope === "code") note = "MHRA notices carry no FDA product codes. " + note;
 return {total:hits.length, items, query_url:data.source||"", note};
}

/* ---------------- EUDAMED (relay only) ---------------- */
const euLabel = c => { c = String(c||"").split(".").pop().replace("class-","Class ").replace(/-/g," "); return c.replace(/\b(iia|iib|iii|ii|i)\b/g, m => m === "iia" ? "IIa" : m === "iib" ? "IIb" : m.toUpperCase()); };
async function eudamedFetch(q, scope, from, to, page){
 const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
 if (scope === "manufacturer" || scope === "code") return {total:0, items:[], note:"EUDAMED's public device search works on trade name only; choose 'Device and company names' or 'Device / product name'."};
 const alts = pq.groups[0].slice(0, 5).map(t => t.text), first = alts.join(" / ");
 const got = await Promise.all(alts.map(a => getJSON(API + "/api/eudamed?" + new URLSearchParams({tradeName:a, page, pageSize:PAGE}).toString())));
 const bad = got.find(x => x.__404 || x.error); if (bad) throw new SrcErr(bad.error || "The EUDAMED relay did not answer.");
 const seen = new Set(), d = {totalElements: got.reduce((n, x) => n + (x.totalElements||0), 0), content: got.flatMap(x => x.content||[]).filter(r => { const k = r.uuid || r.primaryDi; if (seen.has(k)) return false; seen.add(k); return true; })};
 const rest = {groups: pq.groups.slice(1), neg: []};
 const items = (d.content||[]).filter(r => matchQuery([r.tradeName, r.manufacturerName, r.reference].join(" "), rest)).map(r => ({src:"eudamed", date:"", kind:"Device registration (UDI-DI)",
  severity:euLabel(r.riskClass && r.riskClass.code), title:r.tradeName||"(no trade name)", product:r.reference||"", firm:r.manufacturerName||"", code:"",
  id:r.primaryDi||r.basicUdi||"", summary:`Status: ${euLabel(r.deviceStatusType && r.deviceStatusType.code)||"n/a"}. Basic UDI-DI ${r.basicUdi||"n/a"}. Manufacturer SRN ${r.manufacturerSrn||"n/a"}.`,
  extra:{}, url: r.uuid ? `https://ec.europa.eu/tools/eudamed/#/screen/search-device/${encodeURIComponent(r.uuid)}` : ""}));
 let note = `EUDAMED searched on the trade name ${first}; other words filter those results. Registration data only: EUDAMED vigilance data is not public before 2028.`;
 return {total:d.totalElements||items.length, items, query_url:"", note};
}

/* ---------------- EU national copies ---------------- */
const snapP = {};
const loadSnap = f => snapP[f] || (snapP[f] = fetch("data/" + f, {cache:"no-cache"}).then(r => { if (!r.ok) throw new SrcErr("This source's copy is not published yet; the daily update has not run."); return r.json(); }).catch(e => { delete snapP[f]; throw e instanceof SrcErr ? e : new SrcErr("Could not load this source's copy."); }));
const EU_TIP = {
 bfarm: "Titles are BfArM's English versions (\"Urgent Field Safety Notice for <device> by <manufacturer>\") since December 2004.",
 ansm: "Titles are in French (device – manufacturer): brand and company names match as typed; for generic terms search in French, e.g. stimulateur, pompe, cathéter.",
 swissmedic: "Each notice lists every affected device with model, lot, serial and software version; updated notices show the reason."
};
function euFetch(src, file){
 return async (q, scope, from, to, page) => {
  const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
  const data = await loadSnap(file), rows = data.rows || [];
  const hay = r => scope === "manufacturer" ? (r.manufacturer || r.title) : scope === "device" ? [r.device, r.title, r.group, r.info].join(" ") : [r.title, r.device, r.manufacturer, r.group, r.info, r.ref].join(" ");
  const hits = scope === "code" ? [] : rows.filter(r => inRange(r.date, from, to) && matchQuery(hay(r), pq));
  const items = hits.slice(page*PAGE, (page+1)*PAGE).map(r => ({src, date:r.date, kind:r.type || "Field safety notice", severity:"",
   title:r.device || r.title || "(device not named)", product:r.group || "", firm:r.manufacturer || "", code:"", id:r.ref || "",
   summary:snip(r.info || (r.title !== r.device ? r.title : ""), 700), extra:{"Full title":r.title !== r.device ? r.title : ""}, url:r.url || ""}));
  let note = `Searched ${fmt(rows.length)} notices (copy last changed ${data.fetched||"?"}; checked daily). ${EU_TIP[src]||""}`;
  if (scope === "code") note = "This source carries no FDA product codes. " + note;
  return {total:hits.length, items, query_url:data.source||"", note};
 };
}
const bfarmUrl = q => "https://www.bfarm.de/SiteGlobals/Forms/Suche/EN/Expertensuche_Formular.html?cl2Categories_Format=kundeninfo&resultsPerPage=100&sortOrder=dateOfIssue_dt+desc&templateQueryString=" + encodeURIComponent(q);
async function bfarmFetch(q, scope, from, to, page){
 const pq = parseQuery(q); if (!pq.groups.length) throw new SrcErr("Add at least one search term.");
 if (scope === "code") return {total:0, items:[], note:"BfArM notices carry no FDA product codes."};
 const words = pq.groups.map(g => g[0].phrase ? `"${g[0].text}"` : g[0].text).join(" ");
 const d = await getJSON(API + "/api/bfarm?" + new URLSearchParams({q:words, page}).toString());
 if (d.__404 || d.error) throw new SrcErr(d.error || "The BfArM relay did not answer.");
 const hay = r => scope === "manufacturer" ? (r.manufacturer || r.title) : scope === "device" ? [r.device, r.title, r.group].join(" ") : [r.title, r.device, r.manufacturer, r.group, r.ref].join(" ");
 const items = (d.rows||[]).filter(r => inRange(r.date, from, to) && matchQuery(hay(r), pq)).map(r => ({src:"bfarm", date:r.date, kind:r.type || "Customer information", severity:"",
  title:r.device || r.title, product:r.group || "", firm:r.manufacturer || "", code:"", id:r.ref || "", summary:r.title !== r.device ? r.title : "", extra:{}, url:r.url || ""}));
 return {total:d.total||0, items, query_url:bfarmUrl(words), note:`Live search of BfArM's list of field safety notices since 2004 for: ${words}. BfArM matches whole words; OR alternatives after the first and wildcards filter BfArM's results.`};
}
const FETCH = {
 fda_event:(...a) => fdaFetch("event", ...a), fda_recall:(...a) => fdaFetch("recall", ...a), fda_enf:(...a) => fdaFetch("enforcement", ...a),
 mhra:mhraFetch, mhra_fsn:mhraFsnFetch, canada:canadaFetch, eudamed:eudamedFetch,
 bfarm:bfarmFetch, ansm:euFetch("ansm", "ansm.json"), swissmedic:euFetch("swissmedic", "swissmedic.json")
};

/* ---------------- state ---------------- */
const state = {q:"",scope:"any",from:"",to:"",items:[],src:{},sort:{k:"date",d:-1},hide:new Set(),run:0,pq:null,all:null,tab:"results",searched:false};
const sel = new Set(Object.keys(SRC).filter(k => !["eudamed","bfarm"].includes(k)));
try { const s = JSON.parse(store.get("pms_sel")||"null"); if (Array.isArray(s) && s.length) { sel.clear(); s.forEach(x => SRC[x] && sel.add(x)); } } catch(e) {}

/* ---------------- helpers ---------------- */
const sevClass = s => { s = (s||"").toLowerCase(); if (s === "death") return "death"; if (s === "injury") return "inj"; if (/(class|type) i$/.test(s)) return "c1"; if (/(class|type) ii$/.test(s)) return "c2"; if (s.includes("malfunction")) return "malf"; return ""; };
function firmName(x){
 let f = String(x.firm||"").replace(/\s+/g," ").trim();
 if (!f){
  const ex = x.extra || {};
  for (const [k,v] of Object.entries(ex)){
    if (/^(manufacturer|company|firm|recalling firm|manufacturer name|maker)$/i.test(k) && v) { f = String(v).replace(/\s+/g," ").trim(); break; }
  }
 }
 if (!f) return "";
 if (f.length > 80) return "";
 if (/[.;:]\s|\n|\b(the product|complaint|device was|investigation|notified)\b/i.test(f)) return "";
 if (/^(united states|china|germany|france|japan|unknown|n\/a|none)$/i.test(f)) return "";
 return f;
}
const FIRM_SUFFIX = /\b(INC|LLC|LTD|LIMITED|GMBH|AG|SA|SAS|SRL|BV|NV|PLC|CORP|CORPORATION|COMPANY|CO|KG|AB|AS|OY|SPA|PTY)\b/g;
const firmKey = f => f.toUpperCase().replace(/[.,]/g, " ").replace(FIRM_SUFFIX, " ").replace(/\s+/g, " ").trim();
function rankFirms(list){
 const m = new Map();
 list.forEach(x => {
  const f = firmName(x); if (!f) return;
  const k = firmKey(f); if (!k) return;
  const cur = m.get(k) || {key: k, n: 0, labels: new Map()};
  cur.n++;
  cur.labels.set(f, (cur.labels.get(f) || 0) + 1);
  m.set(k, cur);
 });
 return [...m.values()].map(r => ({key: [...r.labels.entries()].sort((a,b) => b[1]-a[1])[0][0], n: r.n}))
   .sort((a,b) => b.n - a.n);
}
function countBy(list, fn){
 const m = new Map();
 list.forEach(x => { const k = fn(x); if (!k) return; const key = k.trim(); if (!key) return; const cur = m.get(key) || {key, n:0}; cur.n++; m.set(key, cur); });
 return [...m.values()].sort((a,b) => b.n - a.n);
}
function barList(rows, max, mono){
 if (!rows.length) return '<p class="small muted">Nothing to rank yet.</p>';
 const top = rows.slice(0, max), mx = Math.max(1, ...top.map(r => r.n));
 return top.map(r => `<div class="rankrow"><div><div class="nm" title="${esc(r.key)}">${mono ? esc(r.key) : hl(r.key)}</div><div class="bar"><i style="width:${(r.n/mx*100).toFixed(1)}%"></i></div></div><div class="c">${fmt(r.n)}</div></div>`).join("");
}

/* ---------------- chrome: nav, tabs, settings ---------------- */
const ROUTES = new Set(["search","watchlists","reports","sources","validation"]);
function currentRoute(){ const h = location.hash.replace(/^#\/?/, "").trim(); return ROUTES.has(h) ? h : "search"; }
function applyRoute(){
 const r = currentRoute();
 document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + r));
 document.querySelectorAll("#nav a").forEach(a => a.setAttribute("aria-current", a.dataset.route === r ? "page" : "false"));
 $("nav").classList.remove("open"); $("navToggle").setAttribute("aria-expanded","false");
 if (r === "reports") renderReport();
 if (r === "sources") renderSourceTable();
 window.scrollTo({top:0, behavior:"auto"});
}
$("navToggle").addEventListener("click", () => { const open = $("nav").classList.toggle("open"); $("navToggle").setAttribute("aria-expanded", open ? "true" : "false"); });
addEventListener("hashchange", applyRoute);

function setTab(t){
 state.tab = t;
 document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === t ? "true" : "false"));
 document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === "panel-" + t));
}
$("tabs").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) setTab(b.dataset.tab); });

$("settingsBtn").addEventListener("click", () => { $("key").value = store.get("pms_fda_key") || ""; $("keymsg").textContent = ""; $("settings").showModal(); });
$("savekey").addEventListener("click", () => { store.set("pms_fda_key", $("key").value.trim()); $("keymsg").textContent = $("key").value.trim() ? "Key saved in this browser." : "Key removed."; });

/* ---------------- search form ---------------- */
$("srcs").innerHTML = Object.entries(SRC).map(([k,v]) =>
 `<label class="srcchip"><input type="checkbox" data-s="${k}" ${sel.has(k)?"checked":""}><span class="dot" style="background:${v.c}"></span>${esc(v.n)}</label>`).join("") +
 (HAS_RELAY ? "" : `<span class="srcchip" title="Live EUDAMED search needs the relay server or the PC app; a device-search link is shown"><span class="dot" style="background:var(--src-eu)"></span>EUDAMED (link)</span>`) +
 `<span class="srcchip" title="ANVISA has no open search API; a prefilled link is shown"><span class="dot" style="background:#16a34a"></span>ANVISA (link)</span>`;
$("srcs").addEventListener("change", e => {
 const s = e.target.dataset.s; if (!s) return;
 e.target.checked ? sel.add(s) : sel.delete(s);
 e.target.closest(".srcchip")?.classList.toggle("off", !e.target.checked);
 store.set("pms_sel", JSON.stringify([...sel])); updateSrcCount();
});
function updateSrcCount(){ $("srccount").textContent = String(sel.size); $("srccount").title = sel.size + " sources selected"; }
updateSrcCount();
$("srcToggle").addEventListener("click", () => {
 const open = $("srcs").hidden; $("srcs").hidden = !open; $("srcToggle").setAttribute("aria-expanded", open ? "true" : "false");
 $("srcToggle").innerHTML = `Sources <span class="count-badge" id="srccount">${sel.size}</span> ${open ? "▴" : "▾"}`;
});
$("viewsToggle").addEventListener("click", () => { const open = $("viewsrow").hidden; $("viewsrow").hidden = !open; $("viewsToggle").setAttribute("aria-expanded", open ? "true" : "false"); });

$("f").addEventListener("submit", e => { e.preventDefault(); search(); });
$("quick").addEventListener("click", e => {
 const b = e.target.closest("button[data-d]"); if (!b) return;
 if (Number(b.dataset.d)) { $("from").value = new Date(Date.now() - Number(b.dataset.d)*864e5).toISOString().slice(0,10); $("to").value = ""; }
 else { $("from").value = ""; $("to").value = ""; }
 syncQuick(b); if ($("q").value.trim()) search();
});
document.addEventListener("click", e => {
 const b = e.target.closest("#examples button[data-q], #emptywatch button[data-q], #recent button[data-q]"); if (!b) return;
 e.preventDefault();
 $("q").value = b.dataset.q; if (b.dataset.scope) $("scope").value = b.dataset.scope;
 search();
});
function syncQuick(active){ document.querySelectorAll("#quick button[data-d]").forEach(b => b.setAttribute("aria-pressed", b === active ? "true" : "false")); }
const RECENTS = () => { try { return JSON.parse(store.get("pms_recent") || "[]"); } catch(e){ return []; } };
function addRecent(q){ const r = RECENTS().filter(x => x !== q); r.unshift(q); store.set("pms_recent", JSON.stringify(r.slice(0, 8))); renderRecent(); }
function renderRecent(){
 const el = $("recent"), r = RECENTS(); $("recentwrap").hidden = !r.length;
 el.innerHTML = "";
 r.forEach(q => { const b = document.createElement("button"); b.type = "button"; b.className = "chipbtn"; b.dataset.q = q; b.textContent = q; el.append(b, " "); });
 if (r.length){ const x = document.createElement("button"); x.type = "button"; x.className = "chipbtn"; x.title = "Clear recent searches"; x.textContent = "×"; x.addEventListener("click", () => { store.set("pms_recent", "[]"); renderRecent(); }); el.appendChild(x); }
}
renderRecent();
["rp-who","rp-dev","rp-class","rp-udi","rp-type","rp-sales","rp-concl","rp-actions"].forEach(id => {
 const el = $(id); if (!el) return;
 el.value = store.get("pms_rp_" + id) || "";
 el.addEventListener("input", () => { store.set("pms_rp_" + id, el.value); renderReport(); });
});
document.querySelectorAll("#repform input[data-m]").forEach(c => {
 c.checked = store.get("pms_rp_m_" + c.dataset.m) === "1";
 c.addEventListener("change", () => { store.set("pms_rp_m_" + c.dataset.m, c.checked ? "1" : "0"); renderReport(); });
});
addEventListener("keydown", e => {
 if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); $("q").focus(); }
});

const seenKey = () => "pms_seen_" + [state.q, state.scope, state.from, state.to, [...sel].join(",")].join("|");
function seenFor(){ try { const v = JSON.parse(store.get(seenKey()) || "null"); return v ? new Set(v) : null; } catch(e){ return null; } }

/* ---------------- search run ---------------- */
async function search(){
 state.q = $("q").value.trim(); if (!state.q) return;
 state.scope = $("scope").value; state.from = $("from").value; state.to = $("to").value;
 const qd = state.from && !state.to ? Math.round((Date.now() - new Date(state.from + "T00:00:00Z").getTime())/864e5) : (state.from || state.to) ? -1 : 0;
 syncQuick(qd === 0 ? document.querySelector('#quick button[data-d="0"]') : [30,90,365].includes(qd) ? document.querySelector(`#quick button[data-d="${qd}"]`) : null);
 state.pq = parseQuery(state.q);
 if (!state.pq.groups.length){ $("resnotice").innerHTML = '<div class="callout warn"><span class="ic">!</span><p>Add at least one word or phrase — exclusions (-word) only narrow a search.</p></div>'; return; }
 const terms = state.pq.groups.flat();
 HL = state.scope === "code" ? null : new RegExp("(" + terms.map(termSrc).join("|") + ")", "giu");
 state.prevSeen = seenFor();
 state.items = []; state.src = {}; state.hide = new Set(); state.searched = true; state.all = null;
 const gob = document.querySelector(".go"); gob.disabled = true; gob.textContent = "Searching…";
 const run = ++state.run;
 $("hero").classList.add("is-compact");
 $("empty").hidden = true; $("tbl").hidden = false; $("tools").hidden = false; $("tabs").hidden = false; $("coverage").hidden = false;
 setTab(state.tab || "results");
 [...sel].forEach(s => state.src[s] = {loading:true, page:0, got:0});
 renderCoverage(); renderResults(); renderTrends(); renderNotes(); renderReport();
 store.set("pms_last", JSON.stringify({q:state.q,scope:state.scope,from:state.from,to:state.to}));
 addRecent(state.q);
 history.replaceState(null, "", location.pathname + "?" + searchParams().toString() + location.hash);
 if (sel.has("fda_event")) stats(run); else { state.all = null; renderTrends(); }
 await Promise.all([...sel].map(s => load(s, 0, run)));
 gob.disabled = false; gob.textContent = "Search";
 try { store.set(seenKey(), JSON.stringify(state.items.map(x => String(x.id || "")).slice(0, 2000))); } catch(e) {}
}

async function load(s, page, run, quiet){
 state.src[s] = Object.assign(state.src[s]||{}, {loading:true});
 if (!quiet){ renderCoverage(); renderMore(); }
 let res;
 try { res = await FETCH[s](state.q, state.scope, state.from, state.to, page); }
 catch(e){ res = {error: e instanceof SrcErr ? e.message : "Unexpected error: " + e.message, items:[], total:0}; }
 if (run !== state.run) return;
 const st = state.src[s];
 if (state.pq.neg.length && res.items && res.items.length){
  const before = res.items.length;
  res.items = res.items.filter(x => !state.pq.neg.some(t => termRx(t).test([x.title,x.product,x.firm,x.summary,x.fulltext,...Object.values(x.extra||{})].join(" "))));
  st.excluded = (st.excluded||0) + before - res.items.length;
 }
 res.items.forEach(x => { x.dateFlag = !!x.date && !plausible(x.date); });
 st.loading = false; st.error = res.error || ""; st.note = res.note || ""; st.url = res.query_url || "";
 st.page = page; st.got = (st.got||0) + (res.items||[]).length;
 // Sources that filter or rank server-side (GOV.UK relevance search) cannot report a true
 // post-filter total: only keep their total when another page is known to exist.
 st.total = res.hasMore === false ? st.got : Math.max(res.total || 0, st.got);
 state.items.push(...(res.items||[]));
 if (!quiet){ renderCoverage(); renderResults(); renderMore(); renderNotes(); renderTrends(); }
 if (currentRoute() === "reports") renderReport();
}

async function loadAll(s){
 const st = state.src[s]; if (!st || st.loading || st.loadingAll || !st.total) return;
 st.loadingAll = true; renderCoverage();
 const cap = s.startsWith("fda") ? 25000 : 5000;
 try {
  while ((st.got||0) < (st.total||0) && (st.got||0) < cap){
   const before = st.got||0;
   await load(s, (st.page||0) + 1, state.run, true);
   if (st.error || (st.got||0) === before) break;
  }
 } finally {
  st.loadingAll = false;
  renderCoverage(); renderResults(); renderMore(); renderNotes(); renderTrends();
  if (currentRoute() === "reports") renderReport();
 }
}

async function stats(run){
 let d; try { d = await fdaStats(state.q, state.scope, state.from, state.to); } catch(e){ d = {error: e.message || "unavailable"}; }
 if (run !== state.run) return;
 state.all = d.error ? {error:d.error} : d;
 renderTrends();
}

/* ---------------- coverage ---------------- */
function loadedSources(){ return Object.keys(state.src); }
function renderCoverage(){
 const el = $("coverage");
 if (!state.searched){ el.hidden = true; return; }
 el.hidden = false;
 const srcs = Object.keys(state.src);
 const ok = srcs.filter(s => !state.src[s].error).length;
 const err = srcs.filter(s => state.src[s].error).length;
 const totalMatches = srcs.reduce((n,s) => n + (state.src[s].total||0), 0);
 const got = state.items.length;
 const partial = srcs.filter(s => state.src[s].total > (state.src[s].got||0) && !state.src[s].error);
 const loading = srcs.some(s => state.src[s].loading);
 const unloaded = Math.max(0, totalMatches - got);
 el.innerHTML = `<div class="coverage">
  <div class="left">
   <span><b>${fmt(got)}</b> loaded${totalMatches ? ` of <b>${fmt(totalMatches)}</b> matches` : ""}</span>
   <span class="part"><span>${ok} source${ok===1?"":"s"} answered${err ? ` · <b class="bad">${err} error</b>` : ""}</span>${loading ? '<span><span class="spin"></span> searching…</span>' : ""}</span>
  </div>
  <div class="part">
   ${unloaded ? `<span class="small muted">${fmt(unloaded)} more not loaded</span>` : ""}
   <a class="small" href="#/sources">Coverage &amp; limits</a>
  </div>
 </div>` + (partial.length ? `<div class="callout warn"><span class="ic">!</span><div>
   <p><b>Partial data.</b> ${partial.map(s => `${esc(SRC[s].n)}: ${fmt(state.src[s].got||0)} of ${fmt(state.src[s].total||0)} loaded`).join(" · ")}. "All matching reports" uses the authority's own totals; "Loaded for review" and the result rows cover only what is loaded.</p>
   <p class="small">Load everything before drawing conclusions about deaths, injuries or class I recalls.</p>
  </div><div class="actions">${partial.map(s => `<button class="btn btn-sm" type="button" data-loadall="${s}" ${state.src[s].loadingAll?"disabled":""}>${state.src[s].loadingAll?'Loading…':`Load all ${esc(SRC[s].n)}`}</button>`).join("")}</div></div>` : "") +
  (err ? `<div class="callout bad"><span class="ic">!</span><div><p>${srcs.filter(s => state.src[s].error).map(s => `${esc(SRC[s].n)}: ${esc(state.src[s].error)}`).join("<br>")}</p></div><div class="actions">${srcs.filter(s => state.src[s].error).map(s => `<button class="btn btn-sm" type="button" data-retry="${s}">Retry</button>`).join("")}</div></div>` : "");
 $("tabn").textContent = String(visible().length);
}
$("coverage").addEventListener("click", e => {
 const a = e.target.closest("[data-loadall]"); if (a) return loadAll(a.dataset.loadall);
 const r = e.target.closest("[data-retry]"); if (r){ const s = r.dataset.retry; state.src[s].error = ""; load(s, 0, state.run); }
});

/* ---------------- results ---------------- */
function visible(){
 const f = $("flt").value.trim().toLowerCase(), sv = $("sev").value;
 let it = state.items.filter(x => !state.hide.has(x.src));
 if (sv === "death") it = it.filter(x => (x.severity||"").toLowerCase() === "death");
 else if (sv === "injury") it = it.filter(x => (x.severity||"").toLowerCase() === "injury");
 else if (sv === "class i") it = it.filter(x => /(class|type) i$/i.test(x.severity||""));
 if (f) it = it.filter(x => [x.title,x.product,x.firm,x.summary,x.id,x.kind,x.severity,x.code].join(" ").toLowerCase().includes(f));
 const {k,d} = state.sort;
 return it.sort((a,b) => { const A = a[k]||"", B = b[k]||""; return A < B ? -d : A > B ? d : 0; });
}
function renderResults(){
 const it = visible();
 $("count").textContent = `${fmt(it.length)} shown of ${fmt(state.items.length)} loaded`;
 $("tabn").textContent = String(it.length);
 $("printhdr").textContent = `PMS Global Search · search: ${state.q} · ${$("scope").selectedOptions[0].textContent} · ${state.from || state.to ? (state.from || "start") + " to " + (state.to || "today") : "all dates"} · printed ${today()} · ${it.length} results`;
 if (!state.searched) return;
 if (!it.length){
  if (Object.values(state.src).some(s => s.loading)){
   $("rows").innerHTML = Array.from({length:3}, () => '<tr class="skel" aria-hidden="true"><td class="d">2026-01-01</td><td>████ ████</td><td>████</td><td><div>████████ ███████</div><div class="tbl-sub">██████ ████ ███ ████████</div></td><td>█████</td></tr>').join("");
   $("resnotice").innerHTML = "";
   return;
  }
  $("rows").innerHTML = '<tr><td colspan="5" class="empty">No records match this search and these filters.</td></tr>';
  renderResNotice(it);
  return;
 }
 $("resnotice").innerHTML = "";
 $("rows").innerHTML = it.slice(0, 1500).map(x => {
  const v = SRC[x.src] || {n:x.src,c:"var(--mute)",r:""}, ex = Object.entries(x.extra||{}).filter(([,val]) => val);
  const srcName = v.n + (v.n.includes("(") ? "" : ` (${v.r})`);
  const isNew = state.prevSeen && !state.prevSeen.has(x.id);
  return `<tr>
   <td class="d">${esc(x.date||"—")}${x.dateFlag ? ' <span class="badge check" title="The source gives a date in the future; check it at the source">check date</span>' : ""}${isNew ? ' <span class="badge new" title="New since your last review of this search">new</span>' : ""}</td>
   <td><span class="src"><span class="dot" style="background:${v.c}"></span>${esc(srcName)}</span><div class="tbl-sub">${esc(x.kind||"")}</div></td>
   <td>${x.severity ? `<span class="badge ${sevClass(x.severity)}">${esc(x.severity)}</span>` : '<span class="muted small">—</span>'}</td>
   <td><div class="tbl-title">${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${hl(x.title)}</a>` : hl(x.title)}</div>
    ${x.firm||x.product||x.code ? `<div class="tbl-sub">${hl([firmName(x),x.product,x.code?("Product code "+x.code):""].filter(Boolean).join(" · "))}</div>` : ""}
    ${x.summary ? `<div class="tbl-sum">${hl(x.summary)}</div>` : ""}
    ${ex.length ? `<details class="more"><summary>Details</summary><dl>${ex.map(([a,b]) => `<dt>${esc(a)}</dt><dd>${hl(b)}</dd>`).join("")}</dl></details>` : ""}</td>
   <td>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.id||"Open")}</a>` : esc(x.id)}</td></tr>`;
 }).join("") + (it.length > 1500 ? '<tr><td colspan="5" class="small muted">Showing the first 1,500 rows; use the filter or Export CSV for all.</td></tr>' : "");
 renderMore();
}

function renderResNotice(it){
 const sv = $("sev").value;
 if (sv !== "death") { $("resnotice").innerHTML = ""; return; }
 const all = state.all && state.all.types ? state.all.types : {};
 const deathsAll = all["Death"] ?? all["death"] ?? 0;
 const st = state.src.fda_event || {};
 const loadedDeaths = state.items.filter(x => (x.severity||"").toLowerCase() === "death").length;
 if (deathsAll && !loadedDeaths && st.total > (st.got||0)) {
  $("resnotice").innerHTML = `<div class="callout warn"><span class="ic">!</span><div>
   <p><b>No death reports among the ${fmt(st.got||0)} loaded MAUDE reports — but ${fmt(deathsAll)} of the ${fmt(st.total||0)} matching MAUDE reports are deaths.</b></p>
   <p class="small">The page loads 100 reports at a time. Load the rest before concluding that there are no deaths for this device.</p>
  </div><div class="actions"><button class="btn btn-sm" type="button" data-loadall="fda_event">Load all ${fmt(st.total||0)} MAUDE reports</button></div></div>`;
  return;
 }
 if (!it.length) { $("resnotice").innerHTML = ""; return; }
}

$("resnotice").addEventListener("click", e => { const b = e.target.closest("[data-loadall]"); if (b) loadAll(b.dataset.loadall); });

let fltT;
$("flt").addEventListener("input", () => { clearTimeout(fltT); fltT = setTimeout(() => { renderResults(); renderTrends(); }, 160); });
$("sev").addEventListener("change", () => { renderResults(); });

function setSortUI(){
 document.querySelectorAll("#tbl th[data-k]").forEach(h => {
  const on = h.dataset.k === state.sort.k;
  h.setAttribute("aria-sort", on ? (state.sort.d < 0 ? "descending" : "ascending") : "none");
  const a = h.querySelector(".arrow"); if (a) a.textContent = on ? (state.sort.d < 0 ? "↓" : "↑") : "";
 });
 renderResults();
}
function sortFrom(th){ const k = th.dataset.k; state.sort = {k, d: state.sort.k === k ? -state.sort.d : (k === "date" ? -1 : 1)}; setSortUI(); }
document.querySelector("#tbl thead").addEventListener("click", e => { const th = e.target.closest("th[data-k]"); if (th) sortFrom(th); });
document.querySelector("#tbl thead").addEventListener("keydown", e => {
 if (e.key !== "Enter" && e.key !== " ") return;
 const th = e.target.closest("th[data-k]"); if (!th) return; e.preventDefault(); sortFrom(th);
});

function renderMore(){
 $("more").innerHTML = Object.keys(state.src).map(s => {
  const st = state.src[s];
  if (st.error || !st.total || (st.got||0) >= st.total) return "";
  if (s.startsWith("fda") && (st.got||0) >= 25000) return "";
  return `<button class="btn btn-sm" type="button" data-s="${s}" ${st.loading||st.loadingAll?"disabled":""}>Load more ${esc(SRC[s].n)} (${fmt(st.got||0)} of ${fmt(st.total)})</button>`;
 }).join("");
}
$("more").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; load(b.dataset.s, (state.src[b.dataset.s].page||0) + 1, state.run); });

/* ---------------- trends ---------------- */
function renderTrends(){
 if (!state.searched){ $("statgrid").innerHTML = ""; return; }
 const items = state.items;
 const all = state.all && state.all.types ? state.all.types : {};
 const deathAll = all["Death"] ?? all["death"] ?? 0;
 const injAll = all["Injury"] ?? all["injury"] ?? 0;
 const malfAll = all["Malfunction"] ?? all["malfunction"] ?? 0;
 const loadedDeath = items.filter(x => (x.severity||"").toLowerCase() === "death").length;
 const c1 = items.filter(x => /(class|type) i$/i.test(x.severity||"")).length;
 const total = Object.values(state.src).reduce((n,st) => n + (st.total||0), 0);
 const ok = Object.values(state.src).filter(st => !st.error).length;
 const nSrc = Object.keys(state.src).length;
 const tile = ([k,v,s,alert]) => `<div class="stat${alert?" alert":""}"><div class="k">${esc(k)}</div><div class="v">${v}</div><div class="s">${esc(s)}</div></div>`;
 $("statgrid").innerHTML =
  `<div class="statgroup"><div class="statgroup-head"><h3>All matching reports</h3><span class="small muted">Totals reported by each authority for this query</span></div>
    <div class="statgrid">${[
      ["MAUDE matches", fmt(state.src.fda_event?.total || 0), "reports match this search"],
      ["Deaths reported", fmt(deathAll), "event type Death", deathAll > 0],
      ["Injuries reported", fmt(injAll), "event type Injury"],
      ["Malfunctions", fmt(malfAll), "event type Malfunction"]
    ].map(tile).join("")}</div></div>
   <div class="statgroup"><div class="statgroup-head"><h3>Loaded for review</h3><span class="small muted">Rows loaded here${total ? ` · ${fmt(items.length)} of ${fmt(total)} matches` : ""}</span></div>
    <div class="statgrid">${[
      ["Records loaded", fmt(items.length), total ? `of ${fmt(total)} matches` : "across authorities"],
      ["Deaths loaded", fmt(loadedDeath), `of ${fmt(deathAll)} reported`],
      ["Class I / Type I", fmt(c1), "recall rows loaded"],
      ["Sources", `${ok}/${nSrc}`, ok === nSrc ? "all answered" : "some failed"]
    ].map(tile).join("")}</div></div>`;

 const raw = (state.all && state.all.years) ? state.all.years : {};
 const keys = Object.keys(raw).sort();
 let years = [];
 if (keys.length){
  const last = Number(keys[keys.length-1]), first = Math.max(Number(keys[0]), last - 11);
  for (let y = first; y <= last; y++) years.push([String(y), raw[String(y)] || 0]);
 }
 const mx = Math.max(1, ...years.map(y => y[1]));
 $("years").innerHTML = years.length ? years.map(([y,n]) => `<div class="barrow"><span class="y">${esc(y)}</span><div class="track"><div class="fill" style="width:${(n/mx*100).toFixed(1)}%"></div></div><span class="v">${fmt(n)}</span></div>`).join("") : '<p class="small muted">No MAUDE reports match, or MAUDE was not selected.</p>';

 const typeOrder = ["Death","Injury","Malfunction","Other","Not specified"];
 const types = Object.entries(all).sort((a,b) => (typeOrder.indexOf(a[0])+1 || 9) - (typeOrder.indexOf(b[0])+1 || 9));
 $("types").innerHTML = types.map(([t,n]) => `<span class="pill"><span class="dot" style="background:${/death/i.test(t)?"var(--danger)":/injur/i.test(t)?"var(--warn)":"var(--mute-2)"}"></span>${esc(t)} <b>${fmt(n)}</b></span>`).join("");

 const bysrc = Object.entries(state.src).map(([s,st]) => ({key:SRC[s].n, n:state.items.filter(x => x.src === s).length}))
  .filter(r => r.n > 0).sort((a,b) => b.n - a.n);
 $("bysrc").innerHTML = barList(bysrc, 10);

 const dev = countBy(items, x => { const t = String(x.title||"").trim(); return (t.length > 70 ? t.slice(0,69) + "…" : t) || ""; }).filter(r => r.n > 1);
 $("topdev").innerHTML = barList(dev, 8, false);

 const mfr = rankFirms(items).filter(r => r.n > 1);
 $("topmfr").innerHTML = mfr.length ? barList(mfr, 8, false) : '<p class="small muted">The loaded records do not name a firm often enough to rank.</p>';
}

/* ---------------- source notes ---------------- */
function renderNotes(){
 if (!state.searched) return;
 const notes = Object.keys(state.src).map(s => state.src[s].note ? `<li><b>${esc(SRC[s].n)}:</b> ${esc(state.src[s].note)}${state.src[s].url ? ` <a href="${esc(state.src[s].url)}" target="_blank" rel="noopener">exact query ↗</a>` : ""}</li>` : "").join("");
 $("notes").innerHTML = notes || '<li class="muted">Run a search to see how each source was queried.</li>';
 $("strip").innerHTML = Object.keys(SRC).filter(s => state.src[s]).map(s => {
  const st = state.src[s], v = SRC[s];
  const n = st.loading && !st.got ? '<span class="spin"></span>' : (st.error ? "!" : fmt(st.total||0));
  const sub = st.error ? esc(st.error) : st.loading ? "searching…" : `${fmt(st.got||0)} loaded${st.excluded ? ` · ${st.excluded} excluded` : ""} · ${v.r}`;
  return `<button type="button" class="card card-pad" data-s="${s}" style="text-align:left;cursor:pointer" title="Click to show or hide this source">
   <div class="small muted" style="display:flex;align-items:center;gap:6px"><span class="dot" style="background:${v.c}"></span>${esc(v.n)}</div>
   <div style="font-size:22px;font-weight:650;font-variant-numeric:tabular-nums">${n}</div>
   <div class="small ${st.error?"bad":"muted"}">${sub}</div>
   ${st.error ? `<span class="btn btn-sm" style="margin-top:6px">Retry</span>` : ""}
  </button>`;
 }).join("");
 renderLinks();
}
$("strip").addEventListener("click", e => {
 const b = e.target.closest(".card"); if (!b) return;
 const s = b.dataset.s;
 if (!state.src[s]) return;
 if (state.src[s].error){ state.src[s].error = ""; load(s, 0, state.run); return; }
 state.hide.has(s) ? state.hide.delete(s) : state.hide.add(s);
 renderNotes(); renderResults(); renderTrends();
});
function renderLinks(){
 const q = encodeURIComponent(state.q || "");
 const dd = site => `https://duckduckgo.com/?q=${encodeURIComponent("site:" + site + " " + (state.q||""))}`;
 const L = [
  ["EUDAMED device search (EU)", "https://ec.europa.eu/tools/eudamed/#/screen/search-device"],
  ["BfArM DiGA directory (DE)", "https://diga.bfarm.de/de/verzeichnis"],
  ["ANVISA tecnovigilância alerts (BR)", `https://consultas.anvisa.gov.br/#/alertas-sanitarios/?nomeProduto=${q}`],
  ["ANVISA alerts by technical name", `https://consultas.anvisa.gov.br/#/alertas-sanitarios/?nomeTecnico=${q}`],
  ["BfArM field safety notices (DE)", bfarmUrl(pq0())],
  ["Italy: Ministero della Salute notices", "https://www.salute.gov.it/new/it/avvisi-di-sicurezza/"],
  ["AEMPS (ES) device safety notes", "https://www.aemps.gob.es/comunicacion/notas-de-seguridad/notas-informativas-de-seguridad-de-productos-sanitarios/"],
  ["JAZMP (SI)", dd("jazmp.si")], ["HPRA (IE)", dd("hpra.ie")], ["TGA recalls / DAEN (AU)", dd("tga.gov.au")],
  ["FDA MAUDE web search", "https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfmaude/search.cfm"]
 ];
 const html = L.map(([n,u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)} ↗</a>`).join("");
 $("links").innerHTML = html; if ($("links2")) $("links2").innerHTML = html;
 const lim = [
  "EUDAMED vigilance data (incidents, FSCAs, FSNs) is not public yet; the Commission says the module will not be mandatory before 2028. The device search confirms registration, risk class and manufacturer.",
  "BfArM's ~17,000 notices since 2004 can't be copied by the website because BfArM refuses cloud servers; the link runs this search on bfarm.de.",
  "ANVISA has no open API; the prefilled form needs a security check.",
  "Reports are unverified, do not establish causation and are not incidence rates: there is no exposure denominator unless you enter one."
 ];
 const li = lim.map(x => `<li>${esc(x)}</li>`).join("");
 $("limits").innerHTML = li; if ($("limits2")) $("limits2").innerHTML = li;
}

/* ---------------- sharing, CSV, print ---------------- */
function searchParams(){
 const p = new URLSearchParams({q:state.q});
 if (state.scope !== "any") p.set("scope", state.scope);
 if (state.from) p.set("from", state.from);
 if (state.to) p.set("to", state.to);
 if ($("sev").value) p.set("sev", $("sev").value);
 if (sel.size !== Object.keys(SRC).length) p.set("src", [...sel].join(","));
 return p;
}
async function copyLink(btn){
 try { await navigator.clipboard.writeText(location.href); const t = btn.textContent; btn.textContent = "Copied"; setTimeout(() => btn.textContent = t, 2000); }
 catch(e) { btn.textContent = "Copy the address bar"; }
}
$("copylink").addEventListener("click", () => copyLink($("copylink")));
$("copylink2").addEventListener("click", () => copyLink($("copylink2")));
$("printbtn").addEventListener("click", () => window.print());
$("reportprint").addEventListener("click", () => window.print());
$("csv").addEventListener("click", exportCSV);
$("reportcsv").addEventListener("click", exportCSV);

function exportCSV(){
 const it = visible(), cols = ["date","src","kind","severity","title","product","firm","code","id","summary","url"];
 const cell = v => { v = String(v==null?"":v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g,'""') + '"'; };
 const row = (...v) => v.map(cell).join(",");
 const scopeLbl = $("scope").selectedOptions[0] ? $("scope").selectedOptions[0].textContent : state.scope;
 const filters = [$("flt").value.trim() ? `text "${$("flt").value.trim()}"` : "", $("sev").value ? `severity ${$("sev").selectedOptions[0].textContent}` : "", state.hide.size ? `hidden: ${[...state.hide].map(s => SRC[s].n).join(", ")}` : ""].filter(Boolean).join("; ");
 const record = [row("PMS Global Search: search record"), row("Search terms", state.q), row("Search in", scopeLbl),
  row("Date range", state.from || state.to ? `${state.from || "start"} to ${state.to || "today"}` : "all dates"),
  row("Searched at (UTC)", new Date().toISOString().replace("T"," ").slice(0,16)), row("Link to this search", location.href),
  row("Filters on this export", filters || "none"), row("Rows exported", it.length), "",
  row("Source", "Total matches", "Loaded", "Excluded by -terms", "Error", "Query / data source"),
  ...Object.keys(state.src).map(s => { const st = state.src[s]; return row(SRC[s].n, st.total||0, st.got||0, st.excluded||0, st.error||"", st.url||""); }),
  row("Partial load", Object.keys(state.src).filter(s => (state.src[s].got||0) < (state.src[s].total||0)).map(s => `${SRC[s].n}: ${state.src[s].got||0}/${state.src[s].total}`).join("; ") || "none"),
  row("Reports are unverified and do not establish causation; confirm each record on its source page."), ""];
 const lines = record.concat([cols.concat(["details"]).join(",")]).concat(it.map(x => cols.map(c => cell(c === "src" ? SRC[x.src].n : x[c])).concat([cell(Object.entries(x.extra||{}).filter(e => e[1]).map(e => e[0] + ": " + e[1]).join(" | "))]).join(",")));
 const blob = new Blob(["\ufeff" + lines.join("\r\n")], {type:"text/csv;charset=utf-8"});
 const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
 a.download = `pms_${state.q.replace(/[^\w-]+/g,"_").slice(0,40)}_${today()}.csv`;
 document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/* ---------------- report ---------------- */
function printReportHTML(){
 const rows = Object.keys(state.src).map(s => { const st = state.src[s] || {};
  const name = SRC[s].n + (SRC[s].n.includes("(") ? "" : ` (${SRC[s].r})`);
  const state_ = st.error ? '<span class="badge c1">source error</span>' : (st.got||0) < (st.total||0) ? '<span class="badge c2">partial</span>' : '<span class="badge">complete</span>';
  return `<tr><td>${esc(name)}</td><td class="n">${fmt(st.total||0)}</td><td class="n">${fmt(st.got||0)}</td><td class="n">${st.excluded||0}</td><td>${state_}</td></tr>`; }).join("");
 const filters = [$("flt").value.trim() ? `text "${$("flt").value.trim()}"` : "", $("sev").value ? `severity ${$("sev").selectedOptions[0].textContent}` : "", state.hide.size ? `hidden: ${[...state.hide].map(s => SRC[s].n).join(", ")}` : ""].filter(Boolean).join("; ");
 const val = VAL ? `<p>Daily data reconciliation: run ${esc(VAL.run_at)}${VAL.commit ? `, build ${esc(VAL.commit)}` : ""} — <b>${VAL.checks.filter(c => c.status === "pass").length} of ${VAL.checks.length} checks passed</b>, ${VAL.samples.filter(x => x.status === "pass").length} of ${VAL.samples.length} sampled records matched the source.</p>` : "<p>Daily data reconciliation: not available.</p>";
 const vis = visible();
 const salesN = Number(($("rp-sales").value||"").replace(/[^0-9.]/g, "")) || 0;
 const salesLine = salesN > 0 ? ` Reports per million units/population: ${(vis.length/salesN*1e6).toFixed(1)} (${vis.length} of ${fmt(salesN)}).` : "";
 const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
 const nDeath = vis.filter(x => (x.severity||"").toLowerCase() === "death").length;
 const nInj = vis.filter(x => (x.severity||"").toLowerCase() === "injury").length;
 const nC1 = vis.filter(x => /(class|type) i$/i.test(x.severity||"")).length;
 const sev = `Severity summary: ${plural(nDeath,"death","deaths")}, ${plural(nInj,"injury","injuries")} and ${plural(nC1,"Class I / Type I recall","Class I / Type I recalls")} among ${plural(vis.length,"row","rows")} shown.${salesLine}`;
 const det = [["Reviewer", $("rp-who").value], ["Device / model", $("rp-dev").value], ["Risk class", $("rp-class").value], ["Basic UDI-DI", $("rp-udi").value], ["Review type", $("rp-type").value], ["Units sold / population", $("rp-sales").value], ["Conclusions", $("rp-concl").value], ["Actions", $("rp-actions").value]].filter(p => String(p[1]||"").trim());
 const manual = [...document.querySelectorAll("#repform input[data-m]:checked")].map(c => c.dataset.m);
 const partial = Object.keys(state.src).filter(s => (state.src[s].got||0) < (state.src[s].total||0));
 return (det.length ? `<h4>Review report details</h4><table><tr><th>Field</th><th>Value</th></tr>${det.map(([a,b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>` : "") +
  (rows ? `<h4>Source coverage</h4><table><tr><th>Source</th><th>Total matches</th><th>Loaded</th><th>Excluded by -terms</th><th>Status</th></tr>${rows}</table>` : "") +
  `<p>${esc(sev)}</p>` +
  (partial.length ? `<p><b>Partial data:</b> ${esc(partial.map(s => `${SRC[s].n} ${state.src[s].got||0}/${state.src[s].total}`).join("; "))}. Conclusions cover the loaded rows only.</p>` : "") +
  `<p>Filters: ${esc(filters || "none")}. Link to this search: ${esc(location.origin + location.pathname + "?" + searchParams().toString())}</p>` +
  (manual.length ? `<p>Other public sources checked manually: ${esc(manual.join(", "))}.</p>` : "") +
  `<p>Data retrieved ${new Date().toISOString().replace("T"," ").slice(0,16)} UTC. FDA MAUDE, FDA recalls and MHRA alerts are queried live at the time of search; Health Canada, ANSM, Swissmedic and MHRA field safety notices are searched in daily data copies${VAL && VAL.run_at ? ` (last daily refresh ${esc(VAL.run_at)})` : ""}.</p>` + val +
  "<p>Scope: this report documents the review of public vigilance data (regulator databases and registers, and publicly available information on similar devices) as an input to the manufacturer's post-market surveillance process (EU MDR Article 86 / Annex III 5.1); it is not itself a PSUR.</p>" +
  "<p>Reports are unverified and do not establish causation; confirm each record on its source page. Not affiliated with any regulator.</p>";
}
function renderReport(){
 const has = state.searched && state.q;
 const it = has ? visible() : [];
 const partial = has ? Object.keys(state.src).filter(s => (state.src[s].got||0) < (state.src[s].total||0)) : [];
 $("reportcontext").innerHTML = has
  ? `<span class="ic">i</span><div><p><b>${esc(state.q)}</b> · ${$("scope").selectedOptions[0].textContent} · ${state.from || state.to ? `${esc(state.from || "start")} → ${esc(state.to || "today")}` : "all dates"} · ${fmt(state.items.length)} records loaded · ${fmt(it.length)} shown in the report.</p>${partial.length ? `<p class="small">Partial load: ${esc(partial.map(s => `${SRC[s].n} ${state.src[s].got||0}/${state.src[s].total}`).join(", "))}. The report states this.</p>` : ""}</div>`
  : '<span class="ic">i</span><p>No search yet. <a href="#/search">Run a search</a> first — the report prints the coverage and results of that search.</p>';
 const stamp = new Date().toLocaleDateString("en-GB", {day:"numeric", month:"long", year:"numeric"});
 const out = `<h3>PMS Global Search — review report</h3><p class="small muted">${esc(state.q || "")} · ${stamp}</p>` + printReportHTML();
 $("reportpreview").innerHTML = out;
 $("printreport").innerHTML = out;
}

/* ---------------- feeds ---------------- */
let FEEDS = null;
fetch("feeds/index.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : null).catch(() => null).then(ix => {
 FEEDS = ix;
 if (!ix){ $("feedsum").textContent = "The feeds haven't been built yet; they are built after each daily data refresh."; $("watchlistbody").innerHTML = '<p class="small muted">Not available.</p>'; $("feedlist").innerHTML = ""; return; }
 $("feedsum").innerHTML = `Built ${esc(ix.built)}` + (ix.errors && ix.errors.length ? ` · <span class="bad">${esc(ix.errors.join("; "))}</span>` : "");
 const fdate = d => !d ? "—" : esc(d) + (!plausible(d) ? ' <span class="badge check" title="Date in the future — the source metadata is being checked">check</span>' : "");
 const row = (f, title, sub) => `<div class="feedrow"><div><div class="t">${title}</div><div class="s">${sub} · Newest ${fdate(f.newest)}</div></div>
  <div class="a"><span class="small muted">${fmt(f.items)} notices</span><a class="btn btn-sm" href="${esc(f.url)}" target="_blank" rel="noopener">Open feed</a><button class="btn btn-sm copyfeed" type="button" data-u="${esc(f.url)}">Copy URL</button></div></div>`;
 $("watchlistbody").innerHTML = ix.feeds.filter(f => f.watch).map(f => {
   const name = f.title.replace("PMS watchlist: ","");
   const q = `<a href="?${new URLSearchParams(Object.assign({q:f.query}, f.scope !== "any" ? {scope:f.scope} : {})).toString()}">${esc(f.query)}</a>${f.scope !== "any" ? ` <span class="muted">in ${esc(f.scope)} names</span>` : ""}`;
   const sub = (f.query === name ? "" : "Query: " + q + " · ") + "Last 365 days";
   return row(f, esc(name), sub);
  }).join("") || '<p class="small muted">No watchlists yet.</p>';
 const wl = ix.feeds.filter(f => f.watch);
 document.querySelectorAll("#emptywatch button[data-q]").forEach(b => {
   const f = wl.find(w => w.query === b.dataset.q);
   const n = b.querySelector(".muted"); if (f && n) n.textContent = "· " + f.items;
 });
 $("feedlist").innerHTML = ix.feeds.filter(f => !f.watch).map(f => row(f,
   esc((t => t.charAt(0).toUpperCase() + t.slice(1))(f.title.replace("PMS Global Search: ",""))),
   f.slug === "all" ? "Every source · last 30 days" : "Newest 100 notices")).join("");
 if (currentRoute() === "watchlists") {/* already rendered */}
});
document.addEventListener("click", async e => {
 const b = e.target.closest(".copyfeed"); if (!b) return;
 try { await navigator.clipboard.writeText(b.dataset.u); b.textContent = "Copied"; } catch(err) { b.textContent = "Copy failed"; }
 setTimeout(() => b.textContent = "Copy address", 2000);
});
fetch("data/digest_state.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : null).catch(() => null).then(d => {
 if (!d) return;
 $("digestlast").textContent = d.sent_at ? `Last sent ${d.sent_at}. ` : "";
 const a = $("digestarch"); if (a) a.hidden = false;
});

/* ---------------- sources table ---------------- */
const MANUAL = [
 ["EUDAMED device search (EU)", "Vigilance data not public before 2028", "https://ec.europa.eu/tools/eudamed/#/screen/search-device"],
 ["BfArM field safety notices (DE)", "~17,000 notices since 2004", "https://www.bfarm.de/DE/Medizinprodukte/risikoerfassung-und-ueberwachung/kundeninformationen/_node.html"],
 ["ANVISA tecnovigilância (BR)", "Device alerts, security check required", "https://consultas.anvisa.gov.br/#/alertas-sanitarios/"],
 ["BfArM DiGA (DE)", "Digital health app directory", "https://diga.bfarm.de/de/verzeichnis"],
 ["Italy (IT)", "Ministero della Salute safety notices", "https://www.salute.gov.it/new/it/avvisi-di-sicurezza/"],
 ["AEMPS (ES)", "Device safety notes", "https://www.aemps.gob.es/comunicacion/notas-de-seguridad/notas-informativas-de-seguridad-de-productos-sanitarios/"],
 ["JAZMP (SI)", "Slovenian agency notices", "https://www.jazmp.si/"],
 ["HPRA (IE)", "Irish device notices", "https://www.hpra.ie/"],
 ["TGA (AU)", "Recalls and DAEN", "https://www.tga.gov.au/"]
];
function renderSourceTable(){
 const tbody = $("srctable").querySelector("tbody"); if (!tbody) return;
 const vers = (VAL && VAL.data_versions) || {};
 const rows = Object.entries(SRC).map(([s,v]) => {
  const info = SRC_INFO[s] || {data:"—",access:"Live relay",kind:"live"};
  const st = state.src[s] || {};
  const fresh = info.kind === "live" ? "At search time" : (info.file && vers[info.file]) ? esc(vers[info.file]) : "Daily copy";
  const recs = st.total != null ? fmt(st.total) : "—";
  const status = st.error ? '<span class="bad">Error</span>' : st.total != null ? '<span class="ok">Answered</span>' : '<span class="muted">Not queried</span>';
  return `<tr><td><span class="src"><span class="dot" style="background:${v.c}"></span>${esc(v.n)}</span></td><td class="small">${esc(info.data)}</td>
   <td><span class="badge ${info.kind === "live" ? "live" : "copy"}">${esc(info.access)}</span></td><td class="small muted">${fresh}</td><td class="tnum n">${recs}</td><td>${status}</td></tr>`;
 }).join("") + MANUAL.map(([n,d,u]) => `<tr><td><a href="${esc(u)}" target="_blank" rel="noopener"><b>${esc(n)}</b></a></td><td class="small">${esc(d)}</td><td><span class="badge manual">Manual check</span></td><td class="small muted">—</td><td class="tnum n">—</td><td><span class="small muted">Opens the authority</span></td></tr>`).join("");
 tbody.innerHTML = rows;
}

/* ---------------- validation ---------------- */
let BUILD = null, VAL = null;
fetch("version.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : null).catch(() => null).then(v => {
 BUILD = v;
 const t = v ? `build ${v.commit} (${v.built_at})` : (LOCAL ? "PC version" : "build information unavailable");
 $("buildinfo").textContent = t; $("buildinfo2").textContent = t;
});
const stat = s => s === "pass" ? '<span class="ok">Pass</span>' : '<span class="bad">Fail</span>';
function setStatusChip(){
 const chip = $("statuschip"), txt = $("statustext");
 if (!VAL){ chip.hidden = true; return; }
 const fail = VAL.checks.filter(c => c.status !== "pass").length + VAL.samples.filter(c => c.status !== "pass").length;
 chip.hidden = false;
 chip.className = "status-chip" + (fail ? " warn" : "");
 const d = new Date(String(VAL.run_at||"").replace(" UTC","Z"));
 const when = isNaN(d) ? "" : d.toLocaleDateString(undefined,{day:"numeric",month:"short"});
 txt.textContent = fail ? `${fail} validation issue${fail===1?"":"s"}` : `Data reconciled${when ? " · " + when : ""}`;
 chip.title = fail ? "Some reconciliation checks failed — open Validation" : "The daily data copies match their sources. This does not mean every result for a search is loaded.";
}
fetch("data/validation.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : null).catch(() => null).then(v => {
 VAL = v;
 if (!v){
  $("valsum").textContent = "No reconciliation has been published yet; it runs after each daily data refresh.";
  $("valchecks").querySelector("tbody").innerHTML = ""; $("valstats").innerHTML = "";
  setStatusChip(); return;
 }
 const nS = v.samples.length, fS = v.samples.filter(x => x.status !== "pass").length, fC = v.checks.filter(x => x.status !== "pass").length;
 $("valsum").innerHTML = `Last run ${esc(v.run_at)}${v.commit ? ` · build ${esc(v.commit)}` : ""} · ` + (v.failed ? '<span class="bad">Differences found</span>' : '<span class="ok">No differences found</span>');
 $("valstats").innerHTML = [
  ["Checks passed", `${v.checks.length - fC}/${v.checks.length}`, "daily reconciliation", fC > 0],
  ["Records matched", `${nS - fS}/${nS}`, "sampled at the source", fS > 0],
  ["Last run", esc(String(v.run_at||"").slice(0,10)), esc(String(v.run_at||"").slice(11)), false],
  ["Daily copies", Object.keys(v.data_versions||{}).length || "0", "refreshed each morning", false]
 ].map(([k,val,s,alert]) => `<div class="stat${alert?" alert":""}"><div class="k">${esc(k)}</div><div class="v">${val}</div><div class="s">${s}</div></div>`).join("");
 $("valchecks").querySelector("tbody").innerHTML = v.checks.map(c => `<tr><td data-l="Source"><b>${esc(c.source)}</b></td><td data-l="Check">${esc(c.check)}</td><td data-l="Source says" class="tnum">${esc(c.expected)}</td><td data-l="Copy has" class="tnum">${esc(c.actual)}</td><td data-l="Result">${stat(c.status)}</td><td data-l="Compared" class="small muted">${esc(c.detail)}</td></tr>`).join("");
 $("valsampsum").textContent = `Records re-checked at the source (${nS}, drawn at random each day)`;
 $("valsamples").querySelector("tbody").innerHTML = v.samples.map(x => `<tr><td data-l="Source">${esc(x.source)}</td><td data-l="Reference">${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.ref || "Open")}</a>` : esc(x.ref)}</td><td data-l="Copy shows" class="small">${Object.entries(x.copy||{}).map(([k,val]) => `<b>${esc(k)}:</b> ${esc(val)}`).join("<br>")}</td><td data-l="Result">${stat(x.status)}</td><td data-l="Detail" class="small muted">${esc(x.detail)}</td></tr>`).join("");
 fetch("data/validation_history.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : []).catch(() => []).then(h => {
  $("valhist").innerHTML = h.slice().reverse().slice(0, 60).map(x => `<div class="r"><span class="d">${esc(x.run_at)}</span><span>${x.failed ? `<span class="bad">${x.failed} failed</span> (${esc((x.failures||[]).join("; "))})` : '<span class="ok">all passed</span>'}</span><span class="muted">${x.checks} checks · ${x.samples} records</span></div>`).join("") || '<div class="muted">No history yet.</div>';
 });
 setStatusChip(); renderSourceTable(); renderReport();
});

/* ---------------- spot check ---------------- */
let SPOT = [];
const pickN = (arr, n) => { const a = arr.slice(), out = []; const r = new Uint32Array(1); while (a.length && out.length < n){ crypto.getRandomValues(r); out.push(a.splice(r[0] % a.length, 1)[0]); } return out; };
async function spotRows(src){
 if (src === "results") return visible().map(x => ({source:SRC[x.src].n, ref:x.id, url:x.url, fields:{"Date":x.date, "Title":x.title, "Company":x.firm, "Type":[x.kind, x.severity].filter(Boolean).join(" · ")}}));
 if (src === "canada") return (await loadCanada()).rows.map(r => ({source:"Health Canada", ref:"NID " + r.nid, url:r.url, fields:{"Title":r.title, "Recall class":r.cls, "Last updated":r.date}}));
 if (src === "mhra_fsn") return (await loadFsn()).rows.map(n => ({source:"MHRA FSN notices", ref:n.ref || n.list, url:n.ref_url || n.list_url, fields:{"Manufacturer":n.manufacturer, "Device":n.device, "MHRA reference":n.ref, "Published in":n.list}}));
 const file = {ansm:"ansm.json", swissmedic:"swissmedic.json"}[src];
 return (await loadSnap(file)).rows.map(r => ({source:src === "ansm" ? "ANSM (France)" : "Swissmedic", ref:r.ref, url:r.url, fields:{"Title":r.title, "Manufacturer":r.manufacturer, "Date":r.date, "Reference":r.ref}}));
}
function renderSpot(){
 const done = SPOT.filter(x => x.verdict).length;
 $("spcount").textContent = SPOT.length ? `${done} of ${SPOT.length} checked · ${SPOT.filter(x => x.verdict === "Match").length} match, ${SPOT.filter(x => x.verdict === "Mismatch").length} mismatch` : "";
 $("spexport").disabled = !done;
 $("splist").innerHTML = SPOT.map((x, i) => `<li><b>${esc(x.source)}</b> · ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">open ${esc(x.ref || "record")} at the source ↗</a>` : esc(x.ref)}
  <dl>${Object.entries(x.fields).filter(([,v]) => v).map(([k,v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
  <div class="verdict" data-i="${i}">${["Match","Mismatch","Can't verify"].map(v => `<button class="btn btn-sm" type="button" data-v="${v}" aria-pressed="${x.verdict === v}">${v}</button>`).join("")}<input data-note placeholder="Note (what differs)" value="${esc(x.note||"")}" aria-label="Note"></div></li>`).join("");
 try { store.set("pms_spot", JSON.stringify({src:$("spsrc").value, who:$("spwho").value, items:SPOT})); } catch(e) {}
}
$("spdraw").addEventListener("click", async () => {
 const b = $("spdraw"); b.disabled = true; b.textContent = "Drawing…";
 try { const rows = await spotRows($("spsrc").value); SPOT = pickN(rows, Number($("spn").value)).map(r => Object.assign(r, {verdict:"", note:"", drawn_at:new Date().toISOString()})); if (!SPOT.length) $("spcount").textContent = $("spsrc").value === "results" ? "Run a search first, then draw from its results." : "No records available."; }
 catch(e) { $("spcount").textContent = e.message || "Could not load the records."; }
 b.disabled = false; b.textContent = "Draw sample"; renderSpot();
});
$("splist").addEventListener("click", e => { const btn = e.target.closest("button[data-v]"); if (!btn) return; const i = Number(btn.parentElement.dataset.i); SPOT[i].verdict = SPOT[i].verdict === btn.dataset.v ? "" : btn.dataset.v; SPOT[i].checked_at = new Date().toISOString(); renderSpot(); });
$("splist").addEventListener("change", e => { if (!e.target.matches("input[data-note]")) return; SPOT[Number(e.target.parentElement.dataset.i)].note = e.target.value; renderSpot(); });
$("spwho").addEventListener("change", renderSpot);
$("spexport").addEventListener("click", () => {
 const cell = v => { v = String(v==null?"":v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g,'""') + '"'; }, row = (...v) => v.map(cell).join(",");
 const src = $("spsrc").selectedOptions[0].textContent, done = SPOT.filter(x => x.verdict);
 const lines = [row("PMS Global Search: data validation record"), row("Reviewer", $("spwho").value || "(not given)"), row("Exported at (UTC)", new Date().toISOString().replace("T"," ").slice(0,16)),
  row("Tool address", location.origin + location.pathname), row("Build", BUILD ? `${BUILD.commit} (built ${BUILD.built_at})` : (LOCAL ? "PC version" : "unknown")),
  row("Records checked from", src + ($("spsrc").value === "results" && state.q ? ` (search: ${state.q})` : "")),
  row("Result", `${done.filter(x => x.verdict === "Match").length} match, ${done.filter(x => x.verdict === "Mismatch").length} mismatch, ${done.filter(x => x.verdict === "Can't verify").length} can't verify, ${SPOT.length - done.length} not checked`),
  row("Latest automatic reconciliation", VAL ? `${VAL.run_at}: ${VAL.checks.filter(c => c.status === "pass").length}/${VAL.checks.length} checks and ${VAL.samples.filter(c => c.status === "pass").length}/${VAL.samples.length} records passed` : "not available"),
  ...(VAL && VAL.data_versions ? Object.entries(VAL.data_versions).map(([f, t]) => row("Data copy " + f, t || "")) : []), "",
  row("#", "Source", "Reference", "Link", "Fields shown by the tool", "Verdict", "Note", "Checked at (UTC)")]
  .concat(SPOT.map((x, i) => row(i + 1, x.source, x.ref, x.url, Object.entries(x.fields).filter(([,v]) => v).map(([k,v]) => k + ": " + v).join(" | "), x.verdict || "not checked", x.note, (x.checked_at||"").replace("T"," ").slice(0,16))));
 const blob = new Blob(["\ufeff" + lines.join("\r\n")], {type:"text/csv;charset=utf-8"});
 const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `pms_validation_${today()}.csv`;
 document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
});
try { const sp = JSON.parse(store.get("pms_spot")||"null"); if (sp && sp.items && sp.items.length){ SPOT = sp.items; $("spsrc").value = sp.src || "results"; $("spwho").value = sp.who || ""; renderSpot(); } } catch(e) {}

/* ---------------- saved searches ---------------- */
function viewsGet(){ try { return JSON.parse(store.get("pms_views") || "[]"); } catch(e){ return []; } }
function renderViews(){
 const vs = viewsGet(); const s = $("viewsel"); const cur = s.value;
 s.innerHTML = '<option value="">(choose a saved search)</option>' + vs.map((v,i) => `<option value="${i}">${esc(v.name)}</option>`).join("");
 if (cur && vs[Number(cur)]) s.value = cur;
 $("viewdel").hidden = !s.value;
}
$("viewsel").addEventListener("change", () => {
 const v = viewsGet()[Number($("viewsel").value)];
 if (!v){ $("viewdel").hidden = true; return; }
 const p = new URLSearchParams(v.params);
 $("q").value = p.get("q") || ""; $("scope").value = p.get("scope") || "any";
 $("from").value = p.get("from") || ""; $("to").value = p.get("to") || ""; $("sev").value = p.get("sev") || "";
 if (p.get("src")){ const want = p.get("src").split(",").filter(x => SRC[x]); if (want.length){ sel.clear(); want.forEach(x => sel.add(x)); document.querySelectorAll("#srcs input[data-s]").forEach(i => i.checked = sel.has(i.dataset.s)); updateSrcCount(); } }
 $("viewdel").hidden = false; setTab("results"); search();
});
$("viewsave").addEventListener("click", () => {
 const name = prompt("Name this search (terms, period, sources and severity are saved):"); if (!name || !name.trim()) return;
 const vs = viewsGet(); vs.push({name: name.trim().slice(0, 60), params: searchParams().toString()});
 const keep = vs.slice(-20); store.set("pms_views", JSON.stringify(keep)); renderViews();
 $("viewsel").value = String(keep.length - 1); $("viewdel").hidden = false;
});
$("viewdel").addEventListener("click", () => {
 const vs = viewsGet(); const i = Number($("viewsel").value); if (!vs[i]) return;
 vs.splice(i, 1); store.set("pms_views", JSON.stringify(vs)); renderViews();
});
renderViews();

/* ---------------- boot ---------------- */
const UP = new URLSearchParams(location.search);
if (UP.get("q")){
 $("q").value = UP.get("q"); $("scope").value = UP.get("scope") || "any";
 $("from").value = UP.get("from") || ""; $("to").value = UP.get("to") || "";
 if (!$("scope").value) $("scope").value = "any";
 if (UP.get("src")){ const want = UP.get("src").split(",").filter(x => SRC[x]); if (want.length){ sel.clear(); want.forEach(x => sel.add(x)); document.querySelectorAll("#srcs input[data-s]").forEach(i => i.checked = sel.has(i.dataset.s)); updateSrcCount(); } }
 if (UP.get("sev")) $("sev").value = UP.get("sev");
 search();
} else {
 try { const l = JSON.parse(store.get("pms_last")||"null"); if (l){ $("q").value = l.q||""; $("scope").value = l.scope||"any"; $("from").value = l.from||""; $("to").value = l.to||""; } } catch(e) {}
 const qd0 = $("from").value && !$("to").value ? Math.round((Date.now() - new Date($("from").value + "T00:00:00Z").getTime())/864e5) : ($("from").value || $("to").value) ? -1 : 0;
 syncQuick(qd0 === 0 ? document.querySelector('#quick button[data-d="0"]') : [30,90,365].includes(qd0) ? document.querySelector(`#quick button[data-d="${qd0}"]`) : null);
 $("q").focus();
}
if (currentRoute() !== "search") applyRoute(); else applyRoute();
renderSourceTable();
})();
