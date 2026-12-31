/* PMS Global Search 2.1 — review workspace UI (part 1: helpers, library, dialogs, shell, overview, scope). */
(function(){
"use strict";
const S = window.PMSReviewStore, C = window.PMSReviewCore, X = window.PMSReviewExport;
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = n => Number(n || 0).toLocaleString("en-GB");
const today = () => new Date().toISOString().slice(0, 10);
const shiftDays = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const SRCNAME = {fda_event:"FDA MAUDE",fda_recall:"FDA recalls",fda_enf:"FDA enforcement",mhra:"MHRA alerts",mhra_fsn:"MHRA FSN notices",canada:"Health Canada",ansm:"ANSM (France)",swissmedic:"Swissmedic",eudamed:"EUDAMED",bfarm:"BfArM (Germany)"};
const STATUS_CLASS = {draft:"copy", in_progress:"c2", ready:"ok", frozen:"live"};
const TABS = [["overview","Overview"],["scope","Scope & sources"],["screening","Screen records"],["compare","Compare periods"],["report","Finish & export"]];
let cur = null, curId = "", tab = "overview", msg = "", msgErr = false, busy = false;
let scr = {status:"pending", src:"", q:"", key:null};
const bulSel = new Set();
let dlgKind = "", dlgData = null;
const root = () => document.getElementById("rv-root");
function q(id){ return document.getElementById(id); }
function msgBar(){ return `<div id="rv-msg" role="status" aria-live="polite" class="${msgErr ? "callout bad" : "callout info"}" ${msg ? "" : "hidden"} style="margin:10px 0"><span class="ic">${msgErr ? "!" : "i"}</span><p>${esc(msg)}</p></div>`; }
function setMsg(text, err){ msg = text || ""; msgErr = !!err; const el = q("rv-msg"); if (el){ el.hidden = !msg; el.className = msgErr ? "callout bad" : "callout info"; el.querySelector("p").textContent = msg; const ic = el.querySelector(".ic"); if (ic) ic.textContent = msgErr ? "!" : "i"; } }
function fail(e){ setMsg(e && e.message ? e.message : String(e), true); }

/* ---------------- dialogs ---------------- */
function ensureDialog(){
 let d = q("rv-dialog");
 if (!d){ d = document.createElement("dialog"); d.id = "rv-dialog"; document.body.appendChild(d); }
 return d;
}
function openDialog(kind, title, body, submitLabel, data, footExtra){
 dlgKind = kind; dlgData = data || null;
 const d = ensureDialog();
 d.innerHTML = `<form id="rv-dlg-form" method="dialog"><div class="dlg-head"><h2>${esc(title)}</h2><button class="icon-btn" type="button" data-act="dlg-close" aria-label="Close" style="width:32px;height:32px">✕</button></div>
  <div class="dlg-body">${body}</div><div class="dlg-foot">${footExtra || ""}<button class="btn" type="button" data-act="dlg-close">Cancel</button>${submitLabel ? `<button class="btn btn-primary" type="submit">${esc(submitLabel)}</button>` : ""}</div></form>`;
 d.showModal();
 const first = d.querySelector("input,select,textarea"); if (first) first.focus();
}
function closeDialog(){ const d = q("rv-dialog"); if (d && d.open) d.close(); dlgKind = ""; }
function fv(name, def){ const el = q("rv-dlg-form").querySelector(`[name="${name}"]`); return el ? (el.type === "checkbox" ? el.checked : el.value.trim()) : def; }

/* ---------------- routing ---------------- */
function hashParts(){
 const raw = location.hash.replace(/^#\/?/, ""), p = raw.split("/");
 if (p[0] === "reports"){ location.replace(location.pathname + location.search + "#/reviews"); return null; }
 if (p[0] !== "reviews") return null;
 return {id: p[1] || "", tab: TABS.some(t => t[0] === p[2]) ? p[2] : "overview"};
}
async function onRoute(){
 const p = hashParts(); if (!p) return;
 if (!p.id){ cur = null; curId = ""; await renderLibrary(); return; }
 if (p.id !== curId || !cur){
  const r = await C.getReview(p.id);
  if (!r){ await renderLibrary("That review no longer exists in this browser."); return; }
  cur = r; curId = r.id; scr = {status:"pending", src:"", q:"", key:null}; bulSel.clear(); msg = ""; msgErr = false;
  cur.strategies = cur.strategies || []; cur.runs = cur.runs || []; cur.records = cur.records || {}; cur.decisions = cur.decisions || {};
  cur.links = cur.links || []; cur.manual = cur.manual || []; cur.manualPlan = cur.manualPlan || C.MANUAL_PLAN.slice(); cur.actions = cur.actions || [];
  cur.assessment = cur.assessment || {conclusion:"", benefitRisk:"", noActionReason:""}; cur.baseline = cur.baseline || {reviewId:"", firstReviewReason:""};
  cur.history = cur.history || []; cur.revision = cur.revision || 1; cur.type = cur.type || "Periodic review";
  baselines = (await C.listReviews()).filter(x => x.frozenAt && x.id !== cur.id);
  baseDoc = cur.baseline.reviewId ? await C.getReview(cur.baseline.reviewId) : null;
 }
 tab = p.tab || "overview";
 renderReview();
}
function go(hash){ location.hash = hash; }
function goTab(t){ tab = t; if (cur){ cur.lastOpen = {tab:t, key:scr.key}; C.saveReview(cur).catch(() => {}); go(`#/reviews/${cur.id}/${t}`); } }
async function refresh(){ if (cur) renderReview(); else await renderLibrary(); }

/* ---------------- library ---------------- */
async function renderLibrary(err){
 const list = await C.listReviews(), profiles = await C.listProfiles();
 const legacy = window.PMSApp && window.PMSApp.legacyReport ? window.PMSApp.legacyReport() : {};
 const hasLegacy = legacy["rp-dev"] || legacy["rp-who"] || legacy["rp-concl"];
 const rows = list.map(r => {
  const pct = r.total ? Math.round(r.decided / r.total * 100) : 0;
  return `<tr>
   <td><a href="#/reviews/${r.id}/overview"><b>${esc(r.name)}</b></a><div class="tbl-sub">${esc(r.code)} · rev ${r.revision}${r.previousReviewId ? " · next period" : ""}</div></td>
   <td><span class="badge ${STATUS_CLASS[r.status] || "copy"}">${esc(C.STATUS_LABEL[r.status] || r.status)}</span></td>
   <td class="small">${esc(r.periodFrom || "?")} → ${esc(r.periodTo || "?")}</td>
   <td class="small">${esc(r.reviewer || "—")}</td>
   <td class="tnum">${r.total ? `${pct}% · ${r.decided}/${r.total}` : "—"}${r.flagged ? ` <span class="badge c2">${r.flagged} follow-up</span>` : ""}</td>
   <td class="small muted">${esc((r.updatedAt || "").replace("T", " ").slice(0, 16))}</td>
   <td class="nowrap"><button class="btn btn-sm" data-act="open-review" data-id="${r.id}">Open</button> <button class="btn btn-sm" data-act="delete-review" data-id="${r.id}" data-name="${esc(r.name)}" aria-label="Delete ${esc(r.name)}">Delete</button></td></tr>`;
 }).join("");
 const profRows = profiles.map(p => `<tr><td><b>${esc(p.name)}</b><div class="tbl-sub">${esc(p.manufacturer || "")}${p.family ? " · " + esc(p.family) : ""}</div></td>
  <td class="small">${esc([C.lines(p.brands).join(", "), p.models].filter(Boolean).join(" · ").slice(0, 120) || "—")}</td><td class="small muted">v${p.version || 1}</td>
  <td class="nowrap"><button class="btn btn-sm" data-act="new-review" data-profile="${p.id}">New review</button> <button class="btn btn-sm" data-act="edit-profile-lib" data-id="${p.id}">Edit</button> <button class="btn btn-sm" data-act="delete-profile" data-id="${p.id}" data-name="${esc(p.name)}">Delete</button></td></tr>`).join("");
 root().innerHTML = `
 <div class="page-head"><div><p class="eyebrow">Post-market surveillance</p><h1>Reviews</h1>
  <p>Save search results, screen records, then finish and export your review. Reviews are stored in this browser (${esc(S.backend())}).</p></div>
  <div class="push rowtools" style="margin:0"><button class="btn btn-primary" data-act="new-review">New review</button><button class="btn" data-act="new-profile">New profile</button><button class="btn" data-act="import-snapshot">Import snapshot…</button></div></div>
 <div class="card card-pad rv-handoff" id="rv-search-handoff"></div>
 ${msgBar()}
 ${hasLegacy ? `<div class="callout info"><span class="ic">i</span><p>Saved report details from the previous version were found in this browser. <button class="btn btn-sm" data-act="new-review" data-legacy="1">Start a review with them</button></p></div>` : ""}
 <div class="card" style="margin-bottom:14px"><div class="tablewrap" style="border:0;box-shadow:none"><table>
  <caption style="padding:12px 14px"><b style="color:var(--ink);font-size:14px">Review library</b> · ${list.length} review${list.length === 1 ? "" : "s"}</caption>
  <thead><tr><th>Review</th><th>Status</th><th>Period</th><th>Reviewer</th><th>Screening</th><th>Updated</th><th></th></tr></thead>
  <tbody>${rows || `<tr><td colspan="7"><div class="empty" style="padding:28px 10px"><h3>No reviews yet</h3><p>Use the current search above to start with records, or create a blank review from a device profile.</p><p style="margin-top:10px"><button class="btn btn-primary" data-act="new-review">New review</button></p></div></td></tr>`}</tbody></table></div></div>
 <div class="card" style="margin-bottom:14px"><div class="tablewrap" style="border:0;box-shadow:none"><table>
  <caption style="padding:12px 14px"><b style="color:var(--ink);font-size:14px">Device profiles</b> · reusable across periods</caption>
  <thead><tr><th>Profile</th><th>Brands / models</th><th>Version</th><th></th></tr></thead>
  <tbody>${profRows || `<tr><td colspan="4" class="small muted" style="padding:16px">No profiles yet. A profile records the device names, models, manufacturer and intended purpose so a new period starts from the same scope.</td></tr>`}</tbody></table></div></div>
 <p class="small muted">Storage: ${esc(S.backend())}. Reviews stay on this computer; clearing browser data erases them unless you exported a snapshot.</p>`;
 searchHandoff();
}
function profileFields(p){
 p = p || C.blankProfile();
 return `<label>Profile name<input name="pname" required value="${esc(p.name)}" placeholder="e.g. Northline M4 monitor family"></label>
  <label>Manufacturer<input name="pman" value="${esc(p.manufacturer)}" placeholder="Legal manufacturer and aliases"></label>
  <label>Device family<input name="pfamily" value="${esc(p.family)}" placeholder="e.g. haemodynamic monitoring"></label>
  <label>Risk class<select name="prisk">${["", "Class I", "Class IIa", "Class IIb", "Class III", "IVD", "Unknown"].map(x => `<option${x === (p.riskClass || "") ? " selected" : ""}>${x || "(not stated)"}</option>`).join("")}</select></label>
  <label>Basic UDI-DI<input name="pudi" value="${esc(p.basicUdi)}"></label>
  <label>FDA product code / EMDN<input name="pcode" value="${esc(p.fdaCode || p.emdn || "")}" placeholder="e.g. DQK"></label>
  <label class="wide">Intended purpose<input name="ppurpose" value="${esc(p.purpose)}" placeholder="Scope boundary: what the device is and is not for"></label>
  <label class="wide">Brand names (comma separated)<input name="pbrands" value="${esc(C.lines(p.brands).join(", "))}" placeholder="Northline M4, Northline M4 Pro"></label>
  <label class="wide">Models / references<input name="pmodels" value="${esc(p.models)}" placeholder="NL-M4-100, NL-M4-200"></label>
  <label class="wide">Accessories and related components<input name="pacc" value="${esc(p.accessories)}"></label>
  <label>Comparators<input name="pcomp" value="${esc(p.comparators)}" placeholder="Similar devices you monitor"></label>
  <label>Former names / aliases<input name="paliases" value="${esc(p.aliases)}"></label>`;
}
function readProfileFields(){
 const risk = fv("prisk");
 return {name:fv("pname"), manufacturer:fv("pman"), family:fv("pfamily"), riskClass:risk === "(not stated)" ? "" : risk, basicUdi:fv("pudi"),
  fdaCode:fv("pcode"), purpose:fv("ppurpose"), brands:C.lines(fv("pbrands")), models:fv("pmodels"), accessories:fv("pacc"), comparators:fv("pcomp"), aliases:fv("paliases")};
}

/* ---------------- review shell ---------------- */
function canEdit(){ return cur && !cur.frozen; }
function guard(){ if (!canEdit()){ setMsg(`Revision ${cur.revision} is frozen. Start a new revision to change it.`, true); return true; } return false; }
async function save(){ if (!cur) return; if (!cur.frozen) cur.status = C.deriveStatus(cur); await C.saveReview(cur); }
function statTiles(review){
 const st = C.stats(review), open = C.readiness(review).filter(c => !c.ok);
 const tile = (k, v, s, cls) => `<div class="stat${cls ? " " + cls : ""}"><div class="k">${esc(k)}</div><div class="v">${v}</div><div class="s">${esc(s || "")}</div></div>`;
 return `<div class="statgrid">${tile("Captured records", fmt(st.total), "unique source records")}${tile("Screened", `${st.decided}/${st.total}`, `${st.pending} pending`)}
  ${tile("Included", fmt(st.include), `${st.duplicate} confirmed duplicate${st.duplicate === 1 ? "" : "s"}`)}${tile("Excluded", fmt(st.exclude), "with a reason")}
  ${tile("Open follow-ups", fmt(st.flags), "safety flags", st.flags ? "alert" : "")}${tile("Readiness", open.length ? `${open.length} open` : "Ready", open.length ? open[0].label : "all checks passed")}</div>`;
}
function reviewHeader(){
 const st = C.stats(cur), pct = st.total ? Math.round(st.decided / st.total * 100) : 0, pr = cur.profile || {}, open = C.readiness(cur).filter(c => !c.ok);
 return `<div class="page-head" style="margin-bottom:10px"><div>
   <p class="eyebrow"><a href="#/reviews">Reviews</a> / ${esc(cur.code)} · ${esc(cur.type)} · revision ${cur.revision}</p>
   <h1 style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${esc(cur.name)} <span class="badge ${STATUS_CLASS[cur.status] || "copy"}">${esc(C.STATUS_LABEL[cur.status] || cur.status)}</span></h1>
   <p>${esc(pr.name || "No device profile")}${pr.manufacturer ? " · " + esc(pr.manufacturer) : ""}${pr.riskClass ? " · " + esc(pr.riskClass) : ""} · ${esc(cur.periodFrom || "?")} → ${esc(cur.periodTo || "?")} · reviewer ${esc(cur.reviewer || "—")}${cur.previousReviewId ? " · follows a previous review" : ""}</p>
  </div>
  <div class="push rowtools" style="margin:0">
   ${cur.frozen ? `<button class="btn btn-primary" data-act="revise">Start new revision</button>` : `<button class="btn btn-primary" data-act="freeze" ${open.length ? 'disabled title="Resolve readiness checks first"' : ""}>Freeze revision</button>`}
   <button class="btn" data-act="export-snapshot">Export snapshot</button>
   <button class="btn" data-act="next-period">Next period</button>
   <button class="btn" data-act="edit-review-details">Edit details</button>
  </div></div>
  <div class="card card-pad" style="padding:10px 14px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
   <span class="small muted">Screening</span><progress max="${Math.max(1, st.total)}" value="${st.decided}" style="flex:1;min-width:120px;max-width:320px;height:10px;accent-color:var(--teal)"></progress>
   <b class="tnum">${pct}%</b><span class="small muted">${st.decided} of ${st.total} records decided</span>
   ${cur.frozen ? `<span class="badge ok">Frozen ${esc(cur.frozen.at.replace("T", " ").slice(0, 16))} UTC · ${esc(cur.frozen.digest.slice(0, 12))}…</span>` : ""}
  </div>`;
}
function renderReview(){
 if (!cur) return;
 const body = tab === "overview" ? tabOverview() : tab === "scope" ? tabScope() : tab === "screening" ? tabScreening() : tab === "compare" ? tabCompare() : tabReport();
 root().innerHTML = `${reviewHeader()}${msgBar()}
  <nav class="tabs" role="tablist" aria-label="Review sections" style="margin-top:8px">${TABS.map(([k, n]) => `<button type="button" role="tab" aria-selected="${tab === k}" data-act="tab" data-tab="${k}">${esc(n)}</button>`).join("")}</nav>
  <div class="panel active" style="padding-top:14px">${body}</div>`;
 if (tab === "screening"){ paintQueue(); paintInspector(); }
}

/* ---------------- overview ---------------- */
function tabOverview(){
 const checks = C.readiness(cur), open = checks.filter(c => !c.ok), runs = cur.runs.slice(-5).reverse(), hist = cur.history.slice(-8).reverse();
 const next = open.find(c => c.id === "screening" && C.stats(cur).pending > 0) || open[0], lastRun = cur.runs[cur.runs.length - 1];
 return statTiles(cur) +
 `<div class="grid grid-2" style="margin-top:4px">
   <div class="card card-pad"><div class="card-head"><h2>What needs attention</h2>${next ? `<button class="btn btn-sm btn-primary" data-act="goto-check" data-tab="${next.tab}">${next.id === "screening" ? "Continue screening" : `Open ${esc(TABS.find(t => t[0] === next.tab)?.[1] || "review")}`} →</button>` : '<span class="badge ok">All checks passed</span>'}</div>
    ${open.length ? `<ul class="small" style="margin:0;color:var(--ink-2)">${open.map(c => `<li><b>${esc(c.label)}</b> — ${esc(c.detail || "")}</li>`).join("")}</ul>` : `<p class="small muted">Screening, coverage and conclusions are complete. Freeze the revision to lock it, then export the evidence package from Report.</p>`}
   </div>
   <div class="card card-pad"><div class="card-head"><h2>Last capture</h2>${lastRun ? `<span class="small muted">${esc(lastRun.at.replace("T", " ").slice(0, 16))} UTC</span>` : ""}</div>
    ${lastRun ? `<p class="small" style="margin:0">“${esc(lastRun.q)}” · ${fmt(lastRun.retrieved)} retrieved · <b>${fmt(lastRun.captured)} new</b> · ${fmt(lastRun.updated)} updated</p>${lastRun.limitations && lastRun.limitations.length ? `<p class="small warnc" style="margin:6px 0 0">Limits: ${esc(lastRun.limitations.slice(0, 3).join("; "))}</p>` : ""}<p class="small" style="margin:8px 0 0"><button class="btn btn-sm" data-act="tab" data-tab="scope">Review coverage</button></p>` : `<p class="small muted" style="margin:0">No search has been run for this review yet. Define a strategy under <b>Scope &amp; sources</b> and run it.</p>`}
   </div>
 </div>
 <div class="grid grid-2" style="margin-top:14px">
  <div class="card card-pad"><div class="card-head"><h2>Runs</h2><button class="btn btn-sm" data-act="tab" data-tab="scope">All runs</button></div>
   ${runs.length ? `<table class="small"><tbody>${runs.map(r => `<tr><td class="tnum nowrap">${esc(r.at.replace("T", " ").slice(5, 16))}</td><td>${esc(r.q)}</td><td class="tnum">${fmt(r.captured)} new</td><td class="tnum">${fmt(r.updated)} upd</td></tr>`).join("")}</tbody></table>` : '<p class="small muted">No runs yet.</p>'}</div>
  <div class="card card-pad"><div class="card-head"><h2>Recent activity</h2><span class="small muted">${cur.history.length} events</span></div>
   <div class="hist">${hist.length ? hist.map(h => `<div class="r"><span class="d">${esc(h.at.replace("T", " ").slice(5, 16))}</span><span>${esc(h.by || "—")} · ${esc(h.text)}</span></div>`).join("") : '<div class="muted">Nothing yet.</div>'}</div></div>
 </div>`;
}

/* ---------------- scope & sources ---------------- */
const strategyDate = (s, key, fallback) => s.exactWindow ? s[key] : s[key] || fallback;
function strategyCard(s){
 const runs = cur.runs.filter(r => r.strategyId === s.id), last = runs[runs.length - 1];
 const chips = (s.sources || []).map(src => `<span class="badge copy">${esc(SRCNAME[src] || src)}</span>`).join(" ");
 return `<div class="card card-pad" style="margin-bottom:10px">
  <div class="card-head"><div><h2 style="font-size:15px">${esc(s.label || s.terms)}</h2>${s.purpose ? `<span class="small muted">${esc(s.purpose)}</span>` : ""}</div>
   <div class="nowrap">${cur.frozen ? "" : `<button class="btn btn-sm" data-act="run-strategy" data-id="${s.id}" ${busy ? "disabled" : ""}>${busy ? "Running…" : "Run"}</button> <button class="btn btn-sm" data-act="edit-strategy" data-id="${s.id}">Edit</button> <button class="btn btn-sm" data-act="delete-strategy" data-id="${s.id}">Remove</button>`}</div></div>
  <p class="small" style="margin:4px 0">Search: <code>${esc(s.terms)}</code> · in <b>${esc(s.scope || "any")}</b> · ${esc((s.exactWindow ? s.from : s.from || cur.periodFrom) || "Any start date")} → ${esc((s.exactWindow ? s.to : s.to || cur.periodTo) || "Any end date")}</p>
  <div class="flex" style="gap:6px">${chips || '<span class="small muted">No sources selected</span>'}</div>
  ${last ? `<p class="small muted" style="margin:8px 0 0">Last run ${esc(last.at.replace("T", " ").slice(0, 16))} UTC · ${fmt(last.retrieved)} retrieved · ${fmt(last.captured)} new · ${fmt(last.updated)} updated${last.perSource.some(p => p.status !== "complete") ? ` · <span class="warnc">${esc(last.perSource.filter(p => p.status !== "complete").map(p => (SRCNAME[p.src] || p.src) + " " + p.status).join(", "))}</span>` : ""}</p>` : `<p class="small muted" style="margin:8px 0 0">Not run yet.</p>`}
 </div>`;
}
function runTable(){
 if (!cur.runs.length) return '<p class="small muted">No runs yet. Run a strategy to capture evidence.</p>';
 return `<div class="tablewrap" style="border:0;box-shadow:none"><table class="small"><thead><tr><th>Run (UTC)</th><th>Strategy</th><th>By</th><th>Retrieved</th><th>New</th><th>Updated</th><th>Sources</th></tr></thead><tbody>${cur.runs.slice().reverse().map(r => `<tr>
  <td class="nowrap">${esc(r.at.replace("T", " ").slice(0, 16))}</td><td>${esc(r.strategy && (r.strategy.label || r.strategy.terms) || r.q)}<div class="tbl-sub">${esc(r.q)} · ${esc(r.scope)} · ${esc(r.from || "…")} → ${esc(r.to || "…")}</div></td><td>${esc(r.by || "—")}</td>
  <td class="tnum n">${fmt(r.retrieved)}</td><td class="tnum n">${fmt(r.captured)}</td><td class="tnum n">${fmt(r.updated)}</td>
  <td>${(r.perSource || []).map(p => `<span class="badge ${p.status === "complete" ? "ok" : p.status === "failed" ? "c1" : "c2"}" title="${esc(p.error || "")}">${esc(SRCNAME[p.src] || p.src)}: ${esc(p.status)}${p.status === "complete" ? ` (${fmt(p.retrieved)})` : p.status === "partial" ? ` ${p.retrieved}/${p.total}` : ""}</span>`).join(" ")}</td></tr>`).join("")}</tbody></table></div>`;
}
function coverageMatrix(){
 const bySrc = {};
 cur.strategies.forEach(s => {
  const runs = cur.runs.filter(r => r.strategyId === s.id), last = runs[runs.length - 1];
  (s.sources || []).forEach(src => {
   bySrc[src] = bySrc[src] || {complete:0, partial:0, failed:0, missing:0};
   if (!last) { bySrc[src].missing++; return; }
   const ps = (last.perSource || []).find(p => p.src === src);
   if (!ps) bySrc[src].missing++;
   else if (ps.status === "complete") bySrc[src].complete++;
   else if (ps.status === "partial") bySrc[src].partial++;
   else if (ps.status === "failed") bySrc[src].failed++;
   else bySrc[src].missing++;
  });
 });
 const rows = Object.entries(bySrc).map(([s, m]) => `<tr><td>${esc(SRCNAME[s] || s)}</td><td class="tnum n">${m.complete}</td><td class="tnum n">${m.partial}</td><td class="tnum n">${m.failed}</td><td class="tnum n">${m.missing}</td>
   <td>${m.partial || m.failed || m.missing ? '<span class="badge c2">Needs attention</span>' : '<span class="badge ok">Complete</span>'}</td></tr>`).join("");
 return rows ? `<div class="tablewrap" style="border:0;box-shadow:none"><table class="small"><thead><tr><th>Authority</th><th>Complete</th><th>Partial</th><th>Failed</th><th>Not run</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
  <p class="small muted" style="margin:8px 0 0">Counts are strategies (latest run of each). “Complete” with zero matches is a result, not a missing source; a failure is never counted as zero.</p>` : '<p class="small muted">Add strategies with sources to see coverage.</p>';
}
function manualSection(){
 const plan = cur.manualPlan || [], entries = cur.manual || [];
 const rows = plan.map(src => {
  const ms = entries.filter(m => m.source === src), ok = ms.some(C.manualOutcomeOk);
  return `<tr><td><b>${esc(src)}</b></td><td>${ms.length ? ms.map(m => `<span class="badge ${C.manualOutcomeOk(m) ? "ok" : "c2"}">${esc(m.outcome === "no_findings" ? "No relevant findings" : m.outcome === "relevant" ? `Relevant (${m.relevant})` : "Not searched")}</span>`).join(" ") : '<span class="badge c2">Missing</span>'}</td>
   <td class="small muted">${ms.map(m => esc([m.searchedAt, m.terms && `“${m.terms}”`, m.reason].filter(Boolean).join(" · "))).join("<br>") || "—"}</td>
   <td class="nowrap">${cur.frozen ? "" : `<button class="btn btn-sm" data-act="add-manual" data-source="${esc(src)}">${ms.length ? "Add another" : "Add evidence"}</button>${ms.length ? ` <button class="btn btn-sm" data-act="edit-manual" data-id="${ms[0].id}">Edit</button>` : ""}`}</td></tr>`;
 }).join("");
 const extra = entries.filter(m => !plan.includes(m.source));
 return `<div class="tablewrap" style="border:0;box-shadow:none"><table class="small"><thead><tr><th>Manual source</th><th>Outcome</th><th>Search record</th><th></th></tr></thead><tbody>${rows}${extra.map(m => `<tr><td>${esc(m.source)}</td><td><span class="badge ${C.manualOutcomeOk(m) ? "ok" : "c2"}">${esc(m.outcome)}</span></td><td class="small muted">${esc(m.terms)}</td><td><button class="btn btn-sm" data-act="edit-manual" data-id="${m.id}">Edit</button></td></tr>`).join("")}</tbody></table></div>`;
}
function tabScope(){
 const p = cur.profile || {};
 return `<div class="grid grid-2">
  <div class="card card-pad"><div class="card-head"><h2>Device and scope</h2>${cur.frozen ? "" : `<button class="btn btn-sm" data-act="edit-profile">Edit profile</button>`}</div>
   <dl class="kv" style="display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 14px;font-size:13px;margin:0">
    <dt class="muted">Profile</dt><dd>${esc(p.name || "—")}${p.version ? ` <span class="muted">(v${p.version})</span>` : ""}</dd>
    <dt class="muted">Manufacturer</dt><dd>${esc(p.manufacturer || "—")}</dd><dt class="muted">Family</dt><dd>${esc(p.family || "—")}</dd>
    <dt class="muted">Risk class</dt><dd>${esc(p.riskClass || "—")}${p.basicUdi ? " · UDI-DI " + esc(p.basicUdi) : ""}</dd>
    <dt class="muted">Brands</dt><dd>${esc(C.lines(p.brands).join(", ") || "—")}</dd><dt class="muted">Models</dt><dd>${esc(p.models || "—")}</dd>
    <dt class="muted">Intended purpose</dt><dd>${esc(p.purpose || "—")}</dd><dt class="muted">Comparators</dt><dd>${esc(p.comparators || "—")}</dd>
   </dl>
   <p class="small" style="margin-top:10px"><b>Inclusion:</b> ${esc(cur.inclusion || "—")}<br><b>Exclusion:</b> ${esc(cur.exclusion || "—")}${cur.scopeNote ? `<br><b>Note:</b> ${esc(cur.scopeNote)}` : ""}</p>
   <p class="small muted" style="margin:10px 0 0">Date basis: ${esc(cur.dateBasis)} · period ${esc(cur.periodFrom)} → ${esc(cur.periodTo)}</p></div>
  <div class="card card-pad"><div class="card-head"><h2>Strategies</h2>${cur.frozen ? "" : `<button class="btn btn-sm" data-act="add-strategy">Add strategy</button>`}</div>
   ${cur.strategies.length ? cur.strategies.map(strategyCard).join("") : `<p class="small muted">No strategy yet. A strategy fixes the terms, field, date window and sources for one documented search.</p>${cur.frozen ? "" : '<p><button class="btn btn-primary" data-act="add-strategy">Add the first strategy</button></p>'}`}
  </div>
 </div>
 <div class="card card-pad" style="margin-top:14px"><div class="card-head"><h2>Coverage</h2>${cur.coverageAck && cur.coverageAck.note ? `<span class="small warnc">Partial acknowledged: ${esc(cur.coverageAck.note)}</span>` : `<span class="small muted">Latest run of each strategy</span>`}</div>${coverageMatrix()}
  ${cur.coverageAck && cur.coverageAck.note ? "" : `<p class="small" style="margin:8px 0 0"><button class="btn btn-sm" data-act="ack-coverage" ${cur.frozen ? "disabled" : ""}>Acknowledge partial coverage…</button> <span class="muted">Record why a partial result is acceptable before freezing.</span></p>`}</div>
 <div class="card card-pad" style="margin-top:14px"><div class="card-head"><h2>Run log</h2><span class="small muted">${cur.runs.length} run${cur.runs.length === 1 ? "" : "s"}</span></div>${runTable()}</div>
 <div class="card card-pad" style="margin-top:14px"><div class="card-head"><h2>Manual sources</h2><span class="small muted">Documented searches outside this tool</span></div>${manualSection()}
  <p class="small muted" style="margin:10px 0 0">A successful search with no relevant findings is evidence; “Not searched” needs a reason. Each entry needs a date, terms and an outcome.</p></div>`;
}
/* PMS Global Search 2.1 — review workspace UI (part 2: screening, compare, report, exports, dialogs). */
let baseDoc = null, baselines = [];

/* ---------------- screening ---------------- */
function baseRec(r){ return cur.records[r.key] || r; }
function queueList(){
 const ds = cur.decisions; let list = Object.values(cur.records);
 if (scr.status === "pending") list = list.filter(r => !ds[r.key] || !ds[r.key].decision);
 else if (scr.status === "flag") list = list.filter(r => ds[r.key] && ds[r.key].flag && !ds[r.key].flagDisposition);
 else if (scr.status === "reassess") list = list.filter(r => r.needsReassess);
 else if (scr.status !== "all") list = list.filter(r => ds[r.key] && ds[r.key].decision === scr.status);
 if (scr.src) list = list.filter(r => r.src === scr.src);
 if (scr.q){ const t = scr.q.toLowerCase(); list = list.filter(r => [r.title, r.firm, r.id, r.summary].join(" ").toLowerCase().includes(t)); }
 return list.sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.title.localeCompare(b.title));
}
function tabScreening(){
 const all = Object.values(cur.records), ds = cur.decisions, srcs = [...new Set(all.map(r => r.src))];
 const count = k => all.filter(r => ds[r.key] && ds[r.key].decision === k).length;
 return `<div class="rowtools">
   <div class="grow"><input id="rv-q" type="search" placeholder="Filter records" aria-label="Filter records" value="${esc(scr.q)}"></div>
   <select id="rv-status" aria-label="Decision filter">
    <option value="pending"${scr.status === "pending" ? " selected" : ""}>Pending (${all.filter(r => !ds[r.key] || !ds[r.key].decision).length})</option>
    <option value="all"${scr.status === "all" ? " selected" : ""}>All (${all.length})</option>
    <option value="include"${scr.status === "include" ? " selected" : ""}>Included (${count("include")})</option>
    <option value="exclude"${scr.status === "exclude" ? " selected" : ""}>Excluded (${count("exclude")})</option>
    <option value="duplicate"${scr.status === "duplicate" ? " selected" : ""}>Duplicates (${count("duplicate")})</option>
    <option value="flag"${scr.status === "flag" ? " selected" : ""}>Open follow-ups (${all.filter(r => ds[r.key] && ds[r.key].flag && !ds[r.key].flagDisposition).length})</option>
    <option value="reassess"${scr.status === "reassess" ? " selected" : ""}>Changed since review (${all.filter(r => r.needsReassess).length})</option>
   </select>
   <select id="rv-src" aria-label="Source filter"><option value="">All sources</option>${srcs.map(s => `<option value="${s}"${scr.src === s ? " selected" : ""}>${esc(SRCNAME[s] || s)}</option>`).join("")}</select>
   ${cur.frozen ? "" : `<button class="btn btn-sm" type="button" data-act="undo" title="Restore the previous decision for the last record">Undo last decision</button>`}
   <span class="count" id="rv-qcount"></span>
  </div>
  <div id="rv-bulkbar" class="callout info" hidden style="margin:0 0 10px"><span class="ic">i</span><p id="rv-bulktext"></p><div class="actions"><button class="btn btn-sm" data-act="bulk-include" type="button">Include selected</button><button class="btn btn-sm" data-act="bulk-exclude" type="button">Exclude selected</button><button class="btn btn-sm" data-act="bulk-clear" type="button">Clear selection</button></div></div>
  <div class="split" style="border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface)">
   <aside style="border-right:1px solid var(--line)"><div id="rv-queue" style="max-height:70vh;overflow:auto"></div></aside>
   <div class="pad" id="rv-insp" style="min-height:320px"></div>
  </div>
  <p class="small muted" style="margin:10px 0 0">Decisions are saved in this browser. “Save &amp; next” advances only after the decision is stored; “Skip” leaves the record pending. Progress counts every captured record, not just the rows shown by the current filter.</p>`;
}
function paintQueue(){
 const list = queueList(), el = q("rv-queue"); if (!el) return;
 q("rv-qcount").textContent = `${list.length} shown of ${Object.keys(cur.records).length}`;
 if (scr.key && !list.some(r => r.key === scr.key)) scr.key = null;
 if (!scr.key && list.length) scr.key = list[0].key;
 el.innerHTML = list.slice(0, 500).map(r => {
  const d = cur.decisions[r.key] || {}, sel = bulSel.has(r.key);
  const bcls = d.decision === "include" ? "ok" : d.decision === "exclude" ? "" : d.decision === "duplicate" ? "copy" : "warn";
  return `<div class="row" role="button" tabindex="0" data-act="pick" data-key="${esc(r.key)}" aria-current="${scr.key === r.key}" style="display:flex;gap:8px;align-items:flex-start;cursor:pointer">
   ${cur.frozen ? "" : `<input type="checkbox" data-act="sel" data-key="${esc(r.key)}" ${sel ? "checked" : ""} ${d.decision ? "disabled" : ""} aria-label="Select ${esc(r.title)}" style="margin-top:3px;flex:none">`}
   <div style="min-width:0;flex:1"><span class="badge ${bcls}" style="float:right">${esc(d.decision || "Pending")}</span>
    <small class="muted">${esc(r.date || "—")} · ${esc(SRCNAME[r.src] || r.src)}</small>
    <strong style="display:block;font-size:14px;margin:2px 0;font-weight:${scr.key === r.key ? 700 : 500}">${esc(r.title)}</strong>
    <small class="muted" style="display:block">${esc([r.firm, r.kind, r.severity].filter(Boolean).join(" · "))}</small>
    ${r.needsReassess ? '<span class="badge c2">Changed — reassess</span>' : ""}${d.flag && !d.flagDisposition ? ' <span class="badge c1">Follow-up</span>' : ""}${d.duplicateOf ? ` <span class="badge copy">Duplicate of ${esc(d.duplicateOf.split("|").pop())}</span>` : ""}</div></div>`;
 }).join("") + (list.length > 500 ? '<p class="small muted" style="padding:10px 14px">Showing the first 500 rows of this filter; narrow the filter to see the rest.</p>' : "") + (!list.length ? '<p class="small muted" style="padding:18px">Nothing in this filter.</p>' : "");
 if (list.length && scr.key){ const a = el.querySelector(`[data-key="${CSS.escape(scr.key)}"]`); if (a) a.setAttribute("aria-selected", "true"); }
 paintBulkBar();
}
function paintBulkBar(){
 const bar = q("rv-bulkbar"); if (!bar) return;
 bar.hidden = cur.frozen || !bulSel.size;
 q("rv-bulktext").textContent = `${bulSel.size} pending record${bulSel.size === 1 ? "" : "s"} selected for a bulk decision. Flagged, decided and linked records are never changed in bulk.`;
}
function inspectorDraft(r){
 if (scr.draft && scr.draft.key === r.key) return scr.draft;
 const d = cur.decisions[r.key] || C.blankDecision();
 return {key:r.key, decision:d.decision || "", reason:d.reason || "", reasonCode:d.reasonCode || "", relevance:d.relevance || "", riskRef:d.riskRef || "", flag:!!d.flag,
  owner:d.owner || "", due:d.due || "", flagDisposition:d.flagDisposition || "", duplicateOf:d.duplicateOf || ""};
}
function readInspector(){
 const f = q("rv-insp-form"); if (!f) return null;
 const g = n => { const el = f.querySelector(`[name="${n}"]`); return el ? (el.type === "checkbox" ? el.checked : el.value) : ""; };
 return {key:scr.key, decision:g("decision"), reason:g("reason").trim(), reasonCode:g("reasonCode"), relevance:g("relevance"), riskRef:g("riskRef").trim(),
  flag:g("flag"), owner:g("owner").trim(), due:g("due"), flagDisposition:g("flagDisposition"), duplicateOf:g("duplicateOf")};
}
function paintInspector(){
 const el = q("rv-insp"); if (!el) return;
 const r = scr.key ? cur.records[scr.key] : null;
 if (!r){ el.innerHTML = '<div class="empty"><h3>No record selected</h3><p>Pick a record from the queue, or run a strategy under Scope &amp; sources.</p></div>'; return; }
 const v = inspectorDraft(r), d = cur.decisions[r.key] || {}, ro = cur.frozen;
 const ex = Object.entries(r.extra || {}).filter(([, val]) => val);
 const inc = Object.values(cur.records).filter(x => x.key !== r.key && cur.decisions[x.key] && cur.decisions[x.key].decision === "include" && !cur.decisions[x.key].duplicateOf);
 const cands = cur.frozen ? [] : C.candidatePairs(cur).filter(c => c.a.key === r.key || c.b.key === r.key).slice(0, 5);
 const links = cur.links.filter(l => l.a === r.key || l.b === r.key);
 const dis = ro ? "disabled" : "";
 el.innerHTML = `
  <div class="small muted">${esc(SRCNAME[r.src] || r.src)} · ${esc(r.kind || "")} ${r.url ? `· <a href="${esc(r.url)}" target="_blank" rel="noopener">official record ↗</a>` : ""}</div>
  <h2 style="font-size:19px;margin:4px 0 8px">${esc(r.title)}</h2>
  <div class="small" style="color:var(--ink-2)">${esc(r.date || "no date")}${r.severity ? ` · <span class="badge ${/death/i.test(r.severity) ? "c1" : /injur/i.test(r.severity) ? "c2" : "malf"}">${esc(r.severity)}</span>` : ""}${r.code ? ` · ${esc(r.code)}` : ""}${r.id ? ` · <span class="mono">${esc(r.id)}</span>` : ""}</div>
  ${r.needsReassess ? '<div class="callout warn" style="margin:10px 0"><span class="ic">!</span><p>This record changed at the source since it was assessed (${esc((r.changedAt || "").slice(0, 10))}). Review the evidence and confirm the decision again.</p></div>' : ""}
  ${r.history && r.history.length ? `<p class="small muted">Changed at source: ${esc(r.history[r.history.length - 1].fields.join(", "))} (${esc((r.history[r.history.length - 1].at || "").slice(0, 10))})</p>` : ""}
  <div class="note" style="font-size:13.5px;background:var(--surface-3);padding:12px;border-radius:8px;margin:10px 0">${esc(r.summary || "No summary in the source record.")}</div>
  ${ex.length ? `<details class="more" open><summary>Source fields</summary><dl>${ex.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("")}</dl></details>` : ""}
  <form id="rv-insp-form" autocomplete="off" style="margin-top:12px">
   <div class="formgrid">
    <label>Decision<select name="decision" ${dis}>${[["", "Pending"], ["include", "Include"], ["exclude", "Exclude"], ["duplicate", "Confirmed duplicate"]].map(([k, n]) => `<option value="${k}"${v.decision === k ? " selected" : ""}>${n}</option>`).join("")}</select></label>
    <label>Relevance<select name="relevance" ${dis}>${[["", "(not set)"], ["own", "Own device"], ["similar", "Similar device"], ["unrelated", "Unrelated device"], ["uncertain", "Uncertain"]].map(([k, n]) => `<option value="${k}"${v.relevance === k ? " selected" : ""}>${n}</option>`).join("")}</select></label>
    <label data-when="exclude">Exclusion reason<select name="reasonCode" ${dis}><option value="">—</option>${C.EXCL_CODES.map(x => `<option${v.reasonCode === x ? " selected" : ""}>${x}</option>`).join("")}</select></label>
    <label data-when="duplicate">Duplicate of<select name="duplicateOf" ${dis}><option value="">Choose primary record</option>${inc.map(x => `<option value="${esc(x.key)}"${v.duplicateOf === x.key ? " selected" : ""}>${esc((x.date || "") + " · " + x.title.slice(0, 60))}</option>`).join("")}</select></label>
    <label>Risk management reference<input name="riskRef" value="${esc(v.riskRef)}" placeholder="e.g. RM-014" ${dis}></label>
    <label class="wide">Reason for the decision<textarea name="reason" rows="2" placeholder="Why this record is included, excluded or linked" ${dis} aria-required="true">${esc(v.reason)}</textarea></label>
   </div>
   <div class="checks" style="margin-top:8px">
    <label class="check"><input type="checkbox" name="flag" ${v.flag ? "checked" : ""} ${dis}>Flag for safety follow-up</label>
    <label data-when="flag">Follow-up owner<input name="owner" value="${esc(v.owner)}" placeholder="Name" ${dis} style="min-height:34px;height:34px;font-size:13px;width:150px"></label>
    <label data-when="flag">Due<input type="date" name="due" value="${esc(v.due)}" ${dis} style="min-height:34px;height:34px;font-size:13px;width:150px"></label>
    <label data-when="flag">Disposition<select name="flagDisposition" ${dis}><option value="">Open</option><option value="referred"${v.flagDisposition === "referred" ? " selected" : ""}>Referred to vigilance / CAPA</option><option value="closed"${v.flagDisposition === "closed" ? " selected" : ""}>Closed — no action needed</option></select></label>
   </div>
   ${ro ? '<p class="small muted" style="margin-top:8px">This revision is frozen; decisions are read-only.</p>' : `<div class="flex" style="margin-top:12px;gap:8px"><button class="btn btn-primary" type="submit" value="next">Save &amp; next</button><button class="btn" type="submit" value="save">Save</button><button class="btn" type="button" data-act="skip">Skip</button><button class="btn" type="button" data-act="prev">Previous</button></div>`}
  </form>
  ${links.length ? `<div style="margin-top:12px"><div class="small muted" style="font-weight:700;text-transform:uppercase;letter-spacing:.04em;font-size:11.5px">Links</div>${links.map(l => { const other = l.a === r.key ? l.b : l.a, o = cur.records[other]; return `<div class="flex small" style="gap:6px;margin-top:4px"><span class="badge copy">${esc(l.type)}</span><span>${esc(o ? o.title : other)}</span>${ro ? "" : `<button class="btn btn-sm" type="button" data-act="unlink" data-a="${esc(l.a)}" data-b="${esc(l.b)}">Unlink</button>`}</div>`; }).join("")}</div>` : ""}
  ${cands.length ? `<div style="margin-top:14px"><div class="small muted" style="font-weight:700;text-transform:uppercase;letter-spacing:.04em;font-size:11.5px">Possible duplicates</div>
   ${cands.map(c => { const o = c.a.key === r.key ? c.b : c.a, other = o.key; return `<div class="card card-pad" style="margin-top:6px;padding:10px 12px"><div class="small"><b>${esc(c.a.key === r.key ? o.title : c.a.title)}</b> · ${esc(SRCNAME[o.src] || o.src)} · ${esc(o.date || "")} <span class="badge copy">${Math.round(c.score * 100)}%</span></div>
    <div class="small muted">${esc(c.why.join(" · "))}</div>${ro ? "" : `<div class="flex" style="margin-top:6px;gap:6px"><button class="btn btn-sm" type="button" data-act="link-dup" data-primary="${esc(other)}" data-dup="${esc(r.key)}">This is a duplicate of that record</button><button class="btn btn-sm" type="button" data-act="link-related" data-a="${esc(r.key)}" data-b="${esc(other)}">Related action</button><button class="btn btn-sm" type="button" data-act="link-separate" data-a="${esc(r.key)}" data-b="${esc(other)}">Keep separate</button></div>`}</div>`; }).join("")}</div>` : ""}
  ${d.history && d.history.length > 1 ? `<details class="more" style="margin-top:12px"><summary>Decision history (${d.history.length})</summary><dl>${d.history.slice().reverse().map(h => `<dt>${esc((h.at || "").replace("T", " ").slice(0, 16))}</dt><dd>${esc(h.by || "—")}: ${esc(h.from || "pending")} → ${esc(h.to || "cleared")}${h.reason ? " · " + esc(h.reason) : ""}</dd>`).join("")}</dl></details>` : ""}`;
 toggleWhen();
}
function toggleWhen(){
 const f = q("rv-insp-form"); if (!f) return;
 const dec = f.querySelector('[name="decision"]').value, fl = f.querySelector('[name="flag"]').checked;
 f.querySelectorAll("[data-when]").forEach(el => { const w = el.dataset.when; el.hidden = !((w === dec) || (w === "flag" && fl)); });
}
function nextPendingAfter(key){
 const all = Object.values(cur.records).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
 const pend = all.filter(r => !cur.decisions[r.key] || !cur.decisions[r.key].decision);
 if (!pend.length) return null;
 const i = all.findIndex(r => r.key === key);
 return (pend.find(r => all.indexOf(r) > i) || pend[0]).key;
}
function stepQueue(dir){
 const list = queueList(); if (!list.length) return;
 const i = list.findIndex(r => r.key === scr.key), n = list[Math.min(list.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir))];
 if (n) { scr.key = n.key; scr.draft = null; paintQueue(); paintInspector(); }
}
function editDecision(patch, by){ C.setDecision(cur, scr.key, Object.assign({}, cur.decisions[scr.key] || {}, patch), by || cur.reviewer); }

async function submitDecision(advance){
 if (!canEdit()) return fail(new Error("This revision is frozen."));
 const v = readInspector(); if (!v) return;
 try {
  if (v.decision){ if (!v.reason) throw new Error("Record the reason for this decision."); if (v.decision === "duplicate" && !v.duplicateOf) throw new Error("Choose the primary record this duplicates."); if (v.decision === "duplicate" && v.duplicateOf === v.key) throw new Error("A record cannot duplicate itself."); if (v.decision === "exclude" && !v.reasonCode) throw new Error("Choose an exclusion reason."); }
  if (v.flag && !v.flagDisposition && !v.owner) throw new Error("Give the follow-up an owner.");
  const next = nextPendingAfter(v.key);
  if (v.decision) C.setDecision(cur, v.key, v, cur.reviewer); else delete cur.decisions[v.key];
  if (v.decision === "duplicate" && v.duplicateOf) C.link(cur, v.duplicateOf, v.key, "duplicate", cur.reviewer, v.reason);
  await save();
  scr.draft = null; msg = ""; msgErr = false;
  if (advance){ scr.key = next && next !== v.key ? next : nextPendingAfter(v.key); if (!scr.key){ scr.status = "pending"; setMsg("All records screened. Open Finish & export to see what is left before export."); } }
  renderReview();
 } catch(e){ fail(e); }
}

/* ---------------- compare ---------------- */
function tabCompare(){
 const b = cur.baseline || {};
 const opts = baselines.map(x => `<option value="${x.id}"${b.reviewId === x.id ? " selected" : ""}>${esc(x.name)} · ${esc(x.code)} · rev ${x.revision} (${esc(x.periodFrom)} → ${esc(x.periodTo)})</option>`).join("");
 let body = "";
 if (!b.reviewId && !b.firstReviewReason){
  body = `<div class="callout info"><span class="ic">i</span><p>Choose a frozen review from the same device family as the baseline, or record why this is a first review. Counts are per authority and event type, included records only.</p></div>
   <div class="grid grid-2"><div class="card card-pad"><div class="card-head"><h2>Baseline</h2></div>
    ${opts ? `<label class="field"><span class="lbl">Frozen review</span><select id="rv-base-sel">${opts}</select></label><p style="margin-top:10px"><button class="btn btn-primary" data-act="set-baseline" ${cur.frozen ? "disabled" : ""}>Use as baseline</button></p>` : '<p class="small muted">No frozen reviews exist yet. Use “first review” and freeze this one, so the next period can compare against it.</p>'}</div>
    <div class="card card-pad"><div class="card-head"><h2>Or: first review</h2></div><label class="field"><span class="lbl">Why is there no baseline?</span><textarea id="rv-first-reason" placeholder="e.g. First periodic review after MDR certification">${esc(b.firstReviewReason || "")}</textarea></label><p style="margin-top:10px"><button class="btn" data-act="set-first-review" ${cur.frozen ? "disabled" : ""}>Record first review</button></p></div></div>`;
 } else if (b.firstReviewReason && !b.reviewId){
  body = `<div class="callout info"><span class="ic">i</span><p><b>First review recorded:</b> ${esc(b.firstReviewReason)} Freeze this revision so the next period can compare against it.</p></div><p><button class="btn btn-sm" data-act="clear-baseline">Change</button></p>` + readinessCompare(false);
 } else {
  const cmp = baseDoc ? C.compare(baseDoc, cur) : null;
  if (!cmp) body = `<div class="callout warn"><span class="ic">!</span><p>The baseline review is no longer available in this browser.</p></div><p><button class="btn btn-sm" data-act="clear-baseline">Choose another baseline</button></p>`;
  else {
   const sevB = C.severities(C.includedRecords(baseDoc)), sevC = C.severities(C.includedRecords(cur));
   const dlt = n => n > 0 ? `+${n}` : String(n);
   body = `<div class="callout ${cmp.aligned ? "info" : "warn"}"><span class="ic">${cmp.aligned ? "i" : "!"}</span><p>${cmp.aligned
     ? `<b>Baseline:</b> ${esc(cmp.base.name)} rev ${cmp.base.revision} (${esc(cmp.base.periodFrom)} → ${esc(cmp.base.periodTo)}), ${cmp.base.included} included records. Periods and methods align.`
     : `<b>Not directly comparable.</b> ${esc(cmp.mismatch)} Differences are hidden.`}</p></div>
    <div class="statgrid">${[["Included, previous", cmp.base.included], ["Included, current", cmp.curIncluded], ["Added", cmp.added.length], ["Recurring", cmp.recurring.length], ["Amended at source", cmp.amended.length]].map(([k, v]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v">${fmt(v)}</div><div class="s">${k === "Added" || k === "Recurring" || k === "Amended at source" ? (cmp.aligned || k === "Added" ? "vs baseline" : "") : ""}</div></div>`).join("")}</div>
    ${cmp.aligned ? `<div class="grid grid-2" style="margin-top:6px">
     <div class="card card-pad"><div class="card-head"><h2>By authority and event type</h2><span class="small muted">Included records</span></div>
      <div class="tablewrap" style="border:0;box-shadow:none"><table class="small"><thead><tr><th>Authority</th><th>Event type</th><th class="n">Previous</th><th class="n">Current</th><th class="n">Change</th></tr></thead><tbody>${cmp.rows.length ? cmp.rows.map(r => { const [src, kind] = r.key.split("|"); return `<tr><td>${esc(SRCNAME[src] || src)}</td><td>${esc(kind)}</td><td class="tnum n">${fmt(r.prev)}</td><td class="tnum n">${fmt(r.cur)}</td><td class="tnum n"><b>${dlt(r.cur - r.prev)}</b></td></tr>`; }).join("") : '<tr><td colspan="5" class="small muted">No included records in either period.</td></tr>'}</tbody></table></div></div>
     <div class="card card-pad"><div class="card-head"><h2>Severity mix</h2><span class="small muted">Included records</span></div>
      <table class="small"><thead><tr><th>Event severity</th><th class="n">Previous</th><th class="n">Current</th></tr></thead><tbody>${["death", "injury", "malfunction", "other"].map(k => `<tr><td>${k[0].toUpperCase() + k.slice(1)}</td><td class="tnum n">${fmt(sevB[k])}</td><td class="tnum n">${fmt(sevC[k])}</td></tr>`).join("")}</tbody></table>
      <p class="small muted" style="margin:10px 0 0">Public report counts, not incidence. A change in reports can reflect reporting behaviour, media attention or duplicates — not necessarily risk. Record any interpretation in Report.</p></div>
    </div>
    <div class="grid grid-2" style="margin-top:14px">
     <div class="card card-pad"><div class="card-head"><h2>Added this period</h2><span class="small muted">${cmp.added.length}</span></div>${cmp.added.length ? `<table class="small"><tbody>${cmp.added.slice(0, 15).map(x => `<tr><td class="nowrap muted">${esc(x.date || "")}</td><td>${esc(x.title.slice(0, 80))}</td><td class="small muted">${esc(SRCNAME[x.src] || x.src)}</td></tr>`).join("")}</tbody></table>${cmp.added.length > 15 ? `<p class="small muted">… and ${cmp.added.length - 15} more in the workbook.</p>` : ""}` : '<p class="small muted">Nothing included in the current period that was not in the baseline.</p>'}</div>
     <div class="card card-pad"><div class="card-head"><h2>Amended at source since baseline</h2><span class="small muted">${cmp.amended.length}</span></div>${cmp.amended.length ? `<table class="small"><tbody>${cmp.amended.slice(0, 15).map(x => `<tr><td class="nowrap muted">${esc(x.rec.date || "")}</td><td>${esc(x.rec.title.slice(0, 70))}<div class="tbl-sub">changed: ${esc(x.changed.join(", "))}</div></td></tr>`).join("")}</tbody></table>` : '<p class="small muted">No included record changed at the source compared with the baseline snapshot.</p>'}</div>
    </div>` : ""}
    <p style="margin-top:12px"><button class="btn btn-sm" data-act="clear-baseline" ${cur.frozen ? "disabled" : ""}>Change baseline</button></p>`;
  }
 }
 return body;
}
function readinessCompare(on){
 const c = C.readiness(cur).find(x => x.id === "compare");
 return c && c.ok ? "" : "";
}

/* ---------------- report ---------------- */
function tabReport(){
 const a = cur.assessment || {}, checks = C.readiness(cur), open = checks.filter(c => !c.ok);
 return `<div class="grid grid-2">
  <div class="card card-pad"><div class="card-head"><h2>Assessment</h2><span class="small muted">Required before freezing</span></div>
   <form id="rv-assess-form" ${cur.frozen ? "inert" : ""}>
    <label class="field"><span class="lbl">Conclusion</span><textarea name="conclusion" rows="4" placeholder="What the evidence shows for this device over the period, and its impact on the benefit–risk determination">${esc(a.conclusion || "")}</textarea></label>
    <label class="field" style="margin-top:10px"><span class="lbl">Benefit–risk impact</span><textarea name="benefitRisk" rows="2" placeholder="Unchanged, or what changed and why">${esc(a.benefitRisk || "")}</textarea></label>
    <label class="field" style="margin-top:10px"><span class="lbl">Justification if no action is required</span><textarea name="noActionReason" rows="2" placeholder="Required when no action is recorded">${esc(a.noActionReason || "")}</textarea></label>
    ${cur.frozen ? "" : '<p style="margin-top:10px"><button class="btn btn-primary" type="submit">Save assessment</button></p>'}
   </form>
   <div style="margin-top:10px"><div class="card-head" style="margin-bottom:4px"><h2 style="font-size:14px">Actions</h2>${cur.frozen ? "" : '<button class="btn btn-sm" data-act="add-action">Add action</button>'}</div>
    ${cur.actions.length ? `<table class="small"><tbody>${cur.actions.map(x => `<tr><td>${esc(x.text)}<div class="tbl-sub">${esc([x.owner, x.due && "due " + x.due, x.type].filter(Boolean).join(" · "))}</div></td><td class="nowrap">${cur.frozen ? "" : `<button class="btn btn-sm" data-act="edit-action" data-id="${x.id}">Edit</button> <button class="btn btn-sm" data-act="delete-action" data-id="${x.id}">Remove</button>`}</td></tr>`).join("")}</tbody></table>` : '<p class="small muted">No actions recorded. Add actions or give a justification above.</p>'}</div>
  </div>
  <div class="card card-pad"><div class="card-head"><h2>Readiness</h2>${open.length ? `<span class="badge c2">${open.length} open</span>` : '<span class="badge ok">Ready for QA</span>'}</div>
   <ul class="splist" style="gap:6px;list-style:none;padding:0;margin:0">${checks.map(c => `<li style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;margin:0;display:flex;gap:8px;align-items:flex-start"><span style="font-weight:800;color:${c.ok ? "var(--ok)" : "var(--warn)"}">${c.ok ? "✓" : "✗"}</span><div style="min-width:0"><b>${esc(c.label)}</b>${c.detail ? `<div class="small muted">${esc(c.detail)}</div>` : ""}</div><button class="btn btn-sm" style="margin-left:auto" data-act="goto-check" data-tab="${c.tab}">Open</button></li>`).join("")}</ul>
   <p class="small muted" style="margin:10px 0 0">“Ready for QA” means the checklist passed in this browser; it is not an approval, a signature or a declaration of compliance.</p>
   <div class="flex" style="margin-top:12px;gap:8px">${cur.frozen ? `<button class="btn btn-primary" data-act="revise">Start new revision</button><span class="small muted">Frozen ${esc(cur.frozen.at.replace("T", " ").slice(0, 16))} UTC · SHA-256 ${esc(cur.frozen.digest.slice(0, 16))}…</span>` : `<button class="btn btn-primary" data-act="freeze" ${open.length ? "disabled" : ""}>Freeze revision</button>`}</div>
  </div>
 </div>
 <div class="card card-pad" style="margin-top:14px"><div class="card-head"><h2>Exports</h2><span class="small muted">One revision, consistent outputs</span></div>
  <div class="rowtools" style="margin:0">
   <button class="btn btn-primary" data-act="export-word">Word document</button>
   <button class="btn" data-act="export-excel">Excel workbook</button>
   <button class="btn" data-act="export-print">Print / PDF</button>
   <button class="btn" data-act="export-snapshot">Snapshot (JSON)</button>
   <button class="btn" data-act="export-package">Evidence package (ZIP)</button>
  </div>
  <p class="small muted" style="margin:8px 0 0">Exports cover the whole review (not the screening filter): status, revision, scope, strategy, coverage, every decision, manual evidence, comparison, actions and conclusions.${cur.frozen ? "" : " Draft exports are marked DRAFT."}</p>
 </div>
 <div class="card card-pad" style="margin-top:14px"><div class="card-head"><h2>Preview</h2><span class="small muted">${cur.frozen ? "Frozen revision" : "Draft — not for release"}</span></div>
  <div class="report-preview" id="rv-preview" style="box-shadow:none;border:0;padding:0">${reportHtml(cur)}</div>
 </div>`;
}
function reportData(review){
 const st = C.stats(review), checks = C.readiness(review), p = review.profile || {}, inc = C.includedRecords(review);
 const recs = Object.values(review.records || {}), ds = review.decisions || {};
 const cmp = review.baseline && review.baseline.reviewId && baseDoc && baseDoc.id === review.baseline.reviewId && cur === review ? C.compare(baseDoc, review) : null;
 return {st, checks, p, inc, recs, ds, cmp};
}
function reportHtml(review){
 const {st, checks, p, inc, ds} = reportData(review), runs = review.runs || [], man = review.manual || [], a = review.assessment || {};
 const sev = C.severities(inc), E = esc;
 const recs = Object.values(review.records || {});
 const excluded = recs.filter(x => ds[x.key] && ds[x.key].decision === "exclude");
 const dups = Object.keys(ds).filter(k => ds[k].decision === "duplicate");
 const kv = (k, v) => `<tr><td class="muted">${E(k)}</td><td>${v}</td></tr>`;
 const na = v => v ? E(v) : "—";
 const parts = [];
 parts.push(`<div class="small muted" style="margin-bottom:6px">${review.frozen ? `FROZEN revision ${review.revision} · ${E(review.frozen.at.replace("T", " ").slice(0, 16))} UTC · SHA-256 ${E(review.frozen.digest.slice(0, 16))}…` : `DRAFT revision ${review.revision} · not for release`}</div>`);
 parts.push(`<h3>PMS review — ${na(review.name)}</h3><p class="small muted">${E(review.code)} · ${E(review.type)} · ${E(review.periodFrom)} → ${E(review.periodTo)} · reviewer ${na(review.reviewer)}</p>`);
 parts.push(`<h4>Document control</h4><table class="kv"><tbody>${kv("Status", E(C.STATUS_LABEL[review.status] || review.status))}${kv("Revision", review.revision)}${kv("Reviewer", na(review.reviewer))}${kv("Created", E((review.createdAt || "").slice(0, 10)))}${kv("Generated", E(new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC"))}</tbody></table>`);
 parts.push(`<h4>1. Device and scope</h4><table class="kv"><tbody>${kv("Device / profile", na(p.name))}${kv("Manufacturer", na(p.manufacturer))}${kv("Family", na(p.family))}${kv("Risk class", na(p.riskClass))}${kv("Basic UDI-DI", na(p.basicUdi))}${kv("Intended purpose", na(p.purpose))}${kv("Brands", na(C.lines(p.brands).join(", ")))}${kv("Models", na(p.models))}${kv("Comparators", na(p.comparators))}${kv("Period", E(review.periodFrom) + " → " + E(review.periodTo))}${kv("Date basis", E(review.dateBasis))}${kv("Inclusion", na(review.inclusion))}${kv("Exclusion", na(review.exclusion))}</tbody></table>`);

 let strat = "<p>No strategy recorded.</p>";
 if ((review.strategies || []).length){
  const rows = review.strategies.map(s => `<tr><td>${E(s.label || "")}</td><td>${E(s.purpose || "")}</td><td><code>${E(s.terms)}</code></td><td>${E(s.scope || "any")}</td><td>${E(strategyDate(s,"from",review.periodFrom))} → ${E(strategyDate(s,"to",review.periodTo))}</td><td>${E((s.sources || []).map(x => SRCNAME[x] || x).join(", "))}</td></tr>`).join("");
  strat = `<table><thead><tr><th>Strategy</th><th>Purpose</th><th>Terms</th><th>Field</th><th>Window</th><th>Sources</th></tr></thead><tbody>${rows}</tbody></table>`;
 }
 parts.push("<h4>2. Search strategy and methods</h4>" + strat);

 let cov = "";
 if (runs.length){
  const rows = runs.map(r => {
   const stt = (r.perSource || []).map(x => {
    if (x.status === "partial") return `${SRCNAME[x.src] || x.src}: partial ${x.retrieved}/${x.total}`;
    if (x.status === "complete") return `${SRCNAME[x.src] || x.src}: complete (${x.retrieved})`;
    return `${SRCNAME[x.src] || x.src}: ${x.status}`;
   }).join("; ");
   return `<tr><td>${E((r.at || "").replace("T", " ").slice(0, 16))}</td><td>${E(r.q)}</td><td>${E(r.by || "—")}</td><td>${r.retrieved}</td><td>${r.captured}</td><td>${r.updated}</td><td>${E(stt)}</td></tr>`;
  }).join("");
  cov = `<table><thead><tr><th>Run (UTC)</th><th>Query</th><th>By</th><th>Retrieved</th><th>New</th><th>Updated</th><th>Source status</th></tr></thead><tbody>${rows}</tbody></table>`;
  const lims = runs.flatMap(r => r.limitations || []);
  if (lims.length) cov += `<p><b>Limitations:</b> ${E(lims.join("; "))}</p>`;
 }
 parts.push("<h4>3. Retrieval coverage</h4>" + cov);

 parts.push(`<h4>4. Screening summary</h4><table><thead><tr><th>Captured</th><th>Included</th><th>Excluded</th><th>Confirmed duplicates</th><th>Pending</th></tr></thead><tbody><tr><td>${st.total}</td><td>${st.include}</td><td>${st.exclude}</td><td>${st.duplicate}</td><td>${st.pending}</td></tr></tbody></table>
  <p>Included by severity: ${sev.death} death, ${sev.injury} injury, ${sev.malfunction} malfunction, ${sev.other} other. Public report counts only — not incidence rates, and reported events do not establish causation.</p>`);

 let incl = "<p>No records included.</p>";
 if (inc.length){
  const rows = inc.map(x => { const d = ds[x.key] || {}; return `<tr><td>${E(x.date)}</td><td>${E(SRCNAME[x.src] || x.src)}</td><td>${E([x.kind, x.severity].filter(Boolean).join(" · "))}</td><td>${E(x.title)}${x.firm ? " — " + E(x.firm) : ""}</td><td>${E(x.id)}</td><td>${E(d.reason || "")}</td></tr>`; }).join("");
  incl = `<table><thead><tr><th>Date</th><th>Authority</th><th>Event</th><th>Device / notice</th><th>Reference</th><th>Rationale</th></tr></thead><tbody>${rows}</tbody></table>`;
 }
 parts.push("<h4>5. Included findings</h4>" + incl);

 let excl = "<p>No records excluded.</p>";
 if (excluded.length){
  const rows = excluded.map(x => { const d = ds[x.key] || {}; return `<tr><td>${E(x.date)}</td><td>${E(SRCNAME[x.src] || x.src)}</td><td>${E(x.title)}</td><td>${E([d.reasonCode, d.reason].filter(Boolean).join(" — "))}</td></tr>`; }).join("");
  excl = `<table><thead><tr><th>Date</th><th>Authority</th><th>Device / notice</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table>`;
 }
 parts.push("<h4>6. Excluded records</h4>" + excl);

 if (dups.length){
  const rows = dups.map(k => { const x = review.records[k] || {title:k}, p2 = review.records[ds[k].duplicateOf] || {title:ds[k].duplicateOf}; return `<tr><td>${E(SRCNAME[x.src] || "")} ${E(x.title)}</td><td>${E(SRCNAME[p2.src] || "")} ${E(p2.title)}</td><td>${E(ds[k].reason || "")}</td></tr>`; }).join("");
  parts.push(`<h4>7. Confirmed duplicates</h4><table><thead><tr><th>Duplicate</th><th>Primary</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table>`);
 }

 let cmpP = "<p>No baseline recorded.</p>";
 const bl = review.baseline || {};
 if (bl.reviewId && baseDoc && baseDoc.id === bl.reviewId){
  const c = C.compare(baseDoc, review);
  const t = c.aligned ? `Included now: ${c.curIncluded}. Added: ${c.added.length}. Amended at source: ${c.amended.length}. Recurring: ${c.recurring.length}.` : `Not directly comparable: ${c.mismatch}`;
  cmpP = `<p>Baseline: ${E(baseDoc.name)} rev ${baseDoc.revision} (${E(baseDoc.periodFrom)} → ${E(baseDoc.periodTo)}), ${c.base.included} included records. ${E(t)}</p>`;
 } else if (bl.firstReviewReason) cmpP = `<p>First review — no baseline. ${E(bl.firstReviewReason)}</p>`;
 parts.push("<h4>8. Comparison with previous review</h4>" + cmpP);

 let manH = "<p>No manual source evidence recorded.</p>";
 if (man.length){
  const rows = man.map(m => {
   const out = m.outcome === "no_findings" ? "No relevant findings" : m.outcome === "relevant" ? `Relevant (${m.relevant})` : `Not searched: ${m.reason || ""}`;
   return `<tr><td>${E(m.source)}</td><td>${E(m.searchedAt)}</td><td>${E(m.terms)}</td><td>${E(out)}</td><td>${E(m.note || "")}</td></tr>`;
  }).join("");
  manH = `<table><thead><tr><th>Source</th><th>Date</th><th>Terms</th><th>Outcome</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>`;
 }
 parts.push("<h4>9. Manual sources</h4>" + manH);

 let actH = "<p>No actions recorded." + (a.noActionReason ? " Justification: " + E(a.noActionReason) : "") + "</p>";
 if ((review.actions || []).length){
  const rows = review.actions.map(x => `<tr><td>${E(x.text)}</td><td>${E(x.owner || "")}</td><td>${E(x.due || "")}</td><td>${E(x.type || "")}</td></tr>`).join("");
  actH = `<table><thead><tr><th>Action</th><th>Owner</th><th>Due</th><th>Type</th></tr></thead><tbody>${rows}</tbody></table>`;
 }
 parts.push("<h4>10. Actions</h4>" + actH);
 parts.push(`<h4>11. Conclusions</h4><p>${na(a.conclusion)}</p><p><b>Benefit–risk impact:</b> ${na(a.benefitRisk)}</p>`);
 const chkRows = checks.map(c => `<tr><td>${E(c.label)}</td><td>${c.ok ? "Pass" : "Open"}</td><td>${E(c.detail || "")}</td></tr>`).join("");
 parts.push(`<h4>12. Readiness at export</h4><table><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody>${chkRows}</tbody></table>`);
 parts.push(`<p class="small muted">Scope: this report documents the review of public vigilance data and other publicly available information as an input to post-market surveillance (EU MDR Article 86 / Annex III 5.1); it is not itself a PSUR. Reports are unverified and do not establish causation; confirm each record on its source page. Not affiliated with any regulator.</p>`);
 return parts.join("");
}
function reportBlocks(review){
 const {st, checks, p, inc, ds} = reportData(review), a = review.assessment || {}, runs = review.runs || [];
 const b = [];
 b.push({type:"h1", text:`PMS review — ${review.name}`});
 b.push({type:"small", text:`${review.frozen ? "FROZEN revision " + review.revision + " · " + review.frozen.at : "DRAFT revision " + review.revision + " · not for release"} · ${review.code} · generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`});
 b.push({type:"table", rows:[["Field", "Value"], ["Status", C.STATUS_LABEL[review.status] || review.status], ["Reviewer", review.reviewer || "—"], ["Period", `${review.periodFrom} → ${review.periodTo}`], ["Type", review.type], ["Revision", String(review.revision)]]});
 b.push({type:"h2", text:"1. Device and scope"});
 b.push({type:"table", rows:[["Field", "Value"], ["Profile", p.name || "—"], ["Manufacturer", p.manufacturer || "—"], ["Family", p.family || "—"], ["Risk class", p.riskClass || "—"], ["Basic UDI-DI", p.basicUdi || "—"], ["Intended purpose", p.purpose || "—"], ["Brands", C.lines(p.brands).join(", ") || "—"], ["Models", p.models || "—"], ["Comparators", p.comparators || "—"], ["Inclusion", review.inclusion || "—"], ["Exclusion", review.exclusion || "—"], ["Date basis", review.dateBasis]]});
 b.push({type:"h2", text:"2. Search strategy"});
 if ((review.strategies || []).length) b.push({type:"table", rows:[["Strategy", "Terms", "Field", "Window", "Sources"]].concat(review.strategies.map(s => [s.label || "", s.terms, s.scope || "any", `${strategyDate(s,"from",review.periodFrom)} → ${strategyDate(s,"to",review.periodTo)}`, (s.sources || []).map(x => SRCNAME[x] || x).join(", ")]))});
 else b.push({type:"p", text:"No strategy recorded."});
 b.push({type:"h2", text:"3. Retrieval coverage"});
 if (runs.length) b.push({type:"table", rows:[["Run (UTC)", "Query", "Retrieved", "New", "Updated", "Source status"]].concat(runs.map(r => [(r.at || "").replace("T", " ").slice(0, 16), r.q, String(r.retrieved), String(r.captured), String(r.updated), (r.perSource || []).map(x => `${SRCNAME[x.src] || x.src}: ${x.status}${x.status === "partial" ? ` ${x.retrieved}/${x.total}` : ""}`).join("; ")]))});
 const lims = runs.flatMap(r => r.limitations || []); if (lims.length) b.push({type:"p", text:"Limitations: " + lims.join("; ")});
 b.push({type:"h2", text:"4. Screening"});
 b.push({type:"p", text:`Captured ${st.total}; included ${st.include}; excluded ${st.exclude}; confirmed duplicates ${st.duplicate}; pending ${st.pending}.`});
 const sev = C.severities(inc);
 b.push({type:"p", text:`Included by severity: ${sev.death} death, ${sev.injury} injury, ${sev.malfunction} malfunction, ${sev.other} other. Public report counts only — not incidence rates, and reported events do not establish causation.`});
 b.push({type:"h2", text:"5. Included findings"});
 if (inc.length) b.push({type:"table", rows:[["Date", "Authority", "Event", "Device / notice", "Reference", "Rationale"]].concat(inc.map(x => [x.date, SRCNAME[x.src] || x.src, [x.kind, x.severity].filter(Boolean).join(" · "), x.title, x.id, (ds[x.key] || {}).reason || ""]))});
 else b.push({type:"p", text:"No records included."});
 b.push({type:"h2", text:"6. Comparison"});
 b.push({type:"p", text: review.baseline && review.baseline.reviewId && baseDoc ? (() => { const c = C.compare(baseDoc, review); return `Baseline: ${baseDoc.name} rev ${baseDoc.revision} (${baseDoc.periodFrom} → ${baseDoc.periodTo}), ${c.base.included} included; now ${c.curIncluded}. ${c.aligned ? `Added ${c.added.length}, amended at source ${c.amended.length}, recurring ${c.recurring.length}.` : "Not directly comparable: " + c.mismatch}`; })() : review.baseline && review.baseline.firstReviewReason ? `First review — ${review.baseline.firstReviewReason}` : "No baseline recorded." });
 b.push({type:"h2", text:"7. Manual sources"});
 if ((review.manual || []).length) b.push({type:"table", rows:[["Source", "Date", "Terms", "Outcome", "Note"]].concat(review.manual.map(m => [m.source, m.searchedAt, m.terms, m.outcome === "no_findings" ? "No relevant findings" : m.outcome === "relevant" ? `Relevant (${m.relevant})` : "Not searched: " + (m.reason || ""), m.note || ""]))});
 else b.push({type:"p", text:"No manual source evidence recorded."});
 b.push({type:"h2", text:"8. Actions and conclusions"});
 if ((review.actions || []).length) b.push({type:"table", rows:[["Action", "Owner", "Due", "Type"]].concat(review.actions.map(x => [x.text, x.owner || "", x.due || "", x.type || ""]))});
 else b.push({type:"p", text:"No actions recorded." + (a.noActionReason ? " Justification: " + a.noActionReason : "")});
 b.push({type:"p", text:"Conclusion: " + (a.conclusion || "—")});
 b.push({type:"p", text:"Benefit–risk impact: " + (a.benefitRisk || "—")});
 b.push({type:"h2", text:"9. Readiness at export"});
 b.push({type:"table", rows:[["Check", "Result", "Detail"]].concat(checks.map(c => [c.label, c.ok ? "Pass" : "Open", c.detail || ""]))});
 b.push({type:"small", text:"This report documents the review of public vigilance data as an input to post-market surveillance (EU MDR Article 86 / Annex III 5.1); it is not itself a PSUR. Reports are unverified and do not establish causation. Not affiliated with any regulator."});
 return b;
}
function reportSheets(review){
 const {st, p, inc, ds} = reportData(review), recs = Object.values(review.records || {});
 const recRows = [["Key", "Source", "Date", "Kind", "Severity", "Title", "Firm", "Product", "Code", "Reference", "URL", "Decision", "Relevance", "Reason code", "Reason", "Follow-up", "Owner", "Due", "Follow-up disposition", "Duplicate of", "Risk reference", "Decided by", "Decided at", "Changed since assessment"]];
 recs.forEach(x => { const d = ds[x.key] || {}; recRows.push([x.key, SRCNAME[x.src] || x.src, x.date, x.kind, x.severity, x.title, x.firm, x.product, x.code, x.id, x.url, d.decision || "pending", d.relevance || "", d.reasonCode || "", d.reason || "", d.flag ? "yes" : "", d.owner || "", d.due || "", d.flagDisposition || "", d.duplicateOf || "", d.riskRef || "", d.by || "", d.at || "", x.needsReassess ? "yes" : ""]); });
 const runRows = [["Run (UTC)", "Strategy", "Query", "Field", "From", "To", "By", "Retrieved", "New", "Updated", "Source status", "Limitations"]];
 (review.runs || []).forEach(r => runRows.push([r.at, (r.strategy && r.strategy.label) || "", r.q, r.scope, r.from, r.to, r.by, r.retrieved, r.captured, r.updated, (r.perSource || []).map(x => `${SRCNAME[x.src] || x.src}: ${x.status}${x.status !== "complete" ? ` ${x.retrieved}/${x.total}` : ""}`).join("; "), (r.limitations || []).join("; ")]));
 const stratRows = [["Strategy", "Purpose", "Terms", "Field", "From", "To", "Sources", "Active"]].concat((review.strategies || []).map(s => [s.label || "", s.purpose || "", s.terms, s.scope || "any", strategyDate(s,"from",review.periodFrom), strategyDate(s,"to",review.periodTo), (s.sources || []).join(", "), s.active === false ? "no" : "yes"]));
 const manRows = [["Source", "Searched on", "By", "Terms", "Period from", "Period to", "URL", "Hits", "Relevant", "Outcome", "Reason", "Note", "Attachment"]].concat((review.manual || []).map(m => [m.source, m.searchedAt, m.by || "", m.terms, m.from || "", m.to || "", m.url || "", m.hits || "", m.relevant || "", m.outcome, m.reason || "", m.note || "", m.file ? m.file.name : ""]));
 let cmpRows = [["Authority", "Event type", "Previous", "Current", "Change"]];
 if (review.baseline && review.baseline.reviewId && baseDoc){ const c = C.compare(baseDoc, review); if (c.aligned) c.rows.forEach(r => { const [src, kind] = r.key.split("|"); cmpRows.push([SRCNAME[src] || src, kind, r.prev, r.cur, r.cur - r.prev]); }); else cmpRows.push(["Not comparable", c.mismatch, "", "", ""]); }
 const histRows = [["At (UTC)", "By", "Type", "Detail"]].concat((review.history || []).map(h => [h.at, h.by || "", h.type, h.text]));
 const sumRows = [["Field", "Value"], ["Review", review.name], ["Code", review.code], ["Status", C.STATUS_LABEL[review.status] || review.status], ["Revision", review.revision], ["Frozen at", review.frozen ? review.frozen.at : ""], ["SHA-256", review.frozen ? review.frozen.digest : ""], ["Reviewer", review.reviewer], ["Period from", review.periodFrom], ["Period to", review.periodTo], ["Type", review.type], ["Device profile", p.name || ""], ["Manufacturer", p.manufacturer || ""], ["Risk class", p.riskClass || ""], ["Basic UDI-DI", p.basicUdi || ""], ["Intended purpose", p.purpose || ""], ["Captured", st.total], ["Included", st.include], ["Excluded", st.exclude], ["Duplicate", st.duplicate], ["Pending", st.pending], ["Baseline", review.baseline && review.baseline.reviewId ? review.baseline.reviewId : (review.baseline && review.baseline.firstReviewReason ? "First review: " + review.baseline.firstReviewReason : "")], ["Conclusion", (review.assessment || {}).conclusion || ""], ["Benefit–risk impact", (review.assessment || {}).benefitRisk || ""], ["Justification if no action", (review.assessment || {}).noActionReason || ""], ["Generated", new Date().toISOString()]];
 const actRows = [["Action", "Owner", "Due", "Type", "Status"]].concat((review.actions || []).map(x => [x.text, x.owner || "", x.due || "", x.type || "", x.status || ""]));
 return [{name:"Summary", rows:sumRows}, {name:"Strategy", rows:stratRows}, {name:"Runs", rows:runRows}, {name:"Records", rows:recRows}, {name:"Manual evidence", rows:manRows}, {name:"Compare", rows:cmpRows}, {name:"Actions", rows:actRows}, {name:"History", rows:histRows}];
}
function exportName(ext){ return `PMS_${cur.code}_${cur.name.replace(/[^\w-]+/g, "_").slice(0, 40)}_rev${cur.revision}.${ext}`; }
function snapshotJson(review){ const o = C.exportSnapshot(review); delete o.review.frozenJson; return JSON.stringify(o, null, 1); }
async function exportPackage(){
 const files = [{name:"README.txt", data:"PMS Global Search 2.1 evidence package\nReview: " + cur.name + " (" + cur.code + "), revision " + cur.revision + ", status " + cur.status + "\nGenerated " + new Date().toISOString() + "\n"}];
 files.push({name:"01_Review_Report.docx", data:X.docx(reportBlocks(cur))});
 files.push({name:"02_Evidence_Workbook.xlsx", data:X.xlsx(reportSheets(cur))});
 files.push({name:"03_Review_Snapshot.json", data:snapshotJson(cur)});
 files.push({name:"04_Review_Report.html", data:`<!doctype html><meta charset=utf-8><title>${esc(cur.name)}</title><style>body{font:12px/1.45 Arial;margin:24px}table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}h3,h4{margin:14px 0 4px}code{font-size:11px}</style>` + reportHtml(cur)});
 let n = 0;
 for (const m of cur.manual || []) if (m.file && m.file.id){ try { const f = await C.getManualFile(m.file.id); if (f){ files.push({name:"attachments/" + f.name.replace(/[^\w.\-]+/g, "_"), data:new Uint8Array(f.data)}); n++; } } catch(e){} }
 S.download(exportName("zip"), new Blob([S.makeZip(files)], {type:"application/zip"}));
 setMsg(`Evidence package exported with ${n} attachment${n === 1 ? "" : "s"}.`);
}

/* ---------------- dialogs: open ---------------- */
async function openNewReview(profileId, legacy){
 const profiles = await C.listProfiles(), lg = window.PMSApp && window.PMSApp.legacyReport ? window.PMSApp.legacyReport() : {};
 const from = lg["rp-"] || lg["rp-who"] || lg["rp-dev"] ? lg : {};
 const p = profileId ? profiles.find(x => x.id === profileId) : null;
 const prev = (await C.listReviews()).filter(r => r.id !== (cur && cur.id));
 openDialog("new-review", "New review", `
  <label class="field"><span class="lbl">Device profile</span><select name="profile" id="rv-dlg-profile"><option value="">— New device profile —</option>${profiles.map(x => `<option value="${x.id}"${p && p.id === x.id ? " selected" : ""}>${esc(x.name)}${x.manufacturer ? " · " + esc(x.manufacturer) : ""}</option>`).join("")}</select></label>
  <div id="rv-dlg-profile-fields" style="display:${p ? "none" : "block"}"><div class="formgrid" style="margin-top:10px">${profileFields(p || C.blankProfile())}</div></div>
  <div class="formgrid" style="margin-top:12px">
   <label>Review name<input name="name" required value="${esc(p ? p.name : (from["rp-dev"] || ""))}" placeholder="e.g. Northline M4 — annual review 2026"></label>
   <label>Review type<select name="type">${["Periodic review", "Quarterly", "Annual", "PSUR input", "Event-driven"].map(x => `<option${x === (from["rp-type"] || "Periodic review") ? " selected" : ""}>${x}</option>`).join("")}</select></label>
   <label>Reviewer<input name="reviewer" required value="${esc(from["rp-who"] || "")}" placeholder="Name, role"></label>
   <label>Period from<input type="date" name="from" required value="${shiftDays(365)}"></label>
   <label>Period to<input type="date" name="to" required value="${today()}"></label>
   <label>Date basis<select name="basis"><option value="event">Event / publication date (source)</option><option value="update">Last updated date</option></select></label>
   <label class="wide">Inclusion criteria<input name="inclusion" value="${esc(from["rp-dev"] ? "Records naming " + from["rp-dev"] : "")}" placeholder="What counts as in scope"></label>
   <label class="wide">Exclusion criteria<input name="exclusion" placeholder="e.g. accessories not supplied with the device"></label>
   <label class="wide">Previous review (optional)<select name="prev"><option value="">— none —</option>${prev.filter(x => x.status === "frozen").map(x => `<option value="${x.id}">${esc(x.name)} · ${esc(x.periodFrom)} → ${esc(x.periodTo)}</option>`).join("")}</select></label>
  </div>
  <p class="small muted" style="margin:6px 0 0">${from["rp-concl"] ? "The previous version's conclusion and actions will be carried into this review's assessment." : "The profile is copied into the review, so later profile edits do not change a frozen review."}</p>`,
  "Create review", {legacy: from}, "");
 dlgData = {legacy: from};
 q("rv-dlg-profile").addEventListener("change", e => { q("rv-dlg-profile-fields").style.display = e.target.value ? "none" : "block"; });
}
async function openProfile(profileOrReview){
 const isReview = !!profileOrReview.profile;
 const p = isReview ? profileOrReview.profile : (profileOrReview.id ? profileOrReview : C.blankProfile());
 openDialog(isReview ? "edit-review-profile" : (profileOrReview.id ? "edit-profile" : "new-profile"), isReview ? "Edit device details in this review" : (profileOrReview.id ? "Edit device profile" : "New device profile"),
  `<div class="formgrid">${profileFields(p)}</div><p class="small muted">${isReview ? "Changing these fields affects this review only; the review keeps its own copy." : "Saving creates a new profile version. Reviews keep the version they started with."}</p>`, "Save", isReview ? null : (profileOrReview.id || null));
}
function openStrategy(s){
 const isNew = !s; s = s || {id:C.uid("st"), label:"", purpose:"", terms:"", scope:"any", from:cur.periodFrom, to:cur.periodTo, sources:["fda_event","fda_recall","mhra","mhra_fsn","canada","ansm","swissmedic"], active:true};
 const all = (window.PMSApp && window.PMSApp.sources ? window.PMSApp.sources() : Object.keys(SRCNAME)).filter(k => SRCNAME[k]);
 openDialog("strategy", isNew ? "Add search strategy" : "Edit strategy", `
  <div class="formgrid">
   <label>Label<input name="label" value="${esc(s.label)}" placeholder="e.g. Brand names"></label>
   <label>Purpose<input name="purpose" value="${esc(s.purpose)}" placeholder="Why this search exists"></label>
   <label class="wide">Search terms<input name="terms" required value="${esc(s.terms)}" placeholder='e.g. HemoSphere OR "ClearSight" -dialysis'></label>
   <label>Search in<select name="scope">${[["any", "Device & company"], ["text", "Full text + narratives"], ["device", "Device / product"], ["manufacturer", "Manufacturer / firm"], ["code", "FDA product code"]].map(([k, n]) => `<option value="${k}"${(s.scope || "any") === k ? " selected" : ""}>${n}</option>`).join("")}</select></label>
   <label>From<input type="date" name="from" value="${esc(s.from || cur.periodFrom)}"></label>
   <label>To<input type="date" name="to" value="${esc(s.to || cur.periodTo)}"></label>
  </div>
  <p class="small muted" style="margin:10px 0 4px">Sources</p>
  <div class="checks">${all.map(k => `<label class="check"><input type="checkbox" name="src" value="${k}" ${(s.sources || []).includes(k) ? "checked" : ""}>${esc(SRCNAME[k])}</label>`).join("")}</div>
  <p class="small muted" style="margin:8px 0 0">The search runs live for FDA/MHRA and against the daily copies for the other authorities. A source that fails is recorded as failed, never as zero results.</p>`, "Save strategy", {id:s.id});
}
function openManual(src, existing){
 const m = existing || {id:C.uid("man"), source:src || C.MANUAL_PLAN[0], searchedAt:today(), by:cur.reviewer || "", url:"", terms:"", from:cur.periodFrom, to:cur.periodTo, hits:"", relevant:"", outcome:"", reason:"", note:"", file:null, createdAt:""};
 const editable = !existing;
 openDialog("manual", existing ? "Manual source evidence" : "Add manual source evidence", `
  <div class="formgrid">
   <label>Source<select name="source">${C.MANUAL_PLAN.concat(["Other"]).map(x => `<option${m.source === x ? " selected" : ""}>${esc(x)}</option>`).join("")}</select></label>
   <label>Search date<input type="date" name="searchedAt" required value="${esc(m.searchedAt)}"></label>
   <label>Performed by<input name="by" value="${esc(m.by)}"></label>
   <label>Outcome<select name="outcome" required>${[["", "Choose outcome"], ["no_findings", "No relevant findings"], ["relevant", "Relevant findings"], ["not_searched", "Not searched (give reason)"]].map(([k, n]) => `<option value="${k}"${m.outcome === k ? " selected" : ""}>${n}</option>`).join("")}</select></label>
   <label class="wide">Search terms<input name="terms" required value="${esc(m.terms)}" placeholder="What you searched for"></label>
   <label class="wide">Search URL<input name="url" type="url" value="${esc(m.url)}" placeholder="https://…"></label>
   <label>Hits<input name="hits" type="number" min="0" value="${esc(m.hits)}"></label>
   <label>Relevant<input name="relevant" type="number" min="0" value="${esc(m.relevant)}"></label>
   <label>Period from<input type="date" name="from" value="${esc(m.from)}"></label>
   <label>Period to<input type="date" name="to" value="${esc(m.to)}"></label>
   <label class="wide">Reason (required if not searched)<input name="reason" value="${esc(m.reason)}"></label>
   <label class="wide">Note<input name="note" value="${esc(m.note)}" placeholder="What was found and how it was handled"></label>
   <label class="wide">Attachment (PDF, screenshot, export — max 8 MB)<input type="file" name="file"></label>
  </div>${m.file ? `<p class="small muted">Current attachment: ${esc(m.file.name)}</p>` : ""}<p class="small muted">A documented “No relevant findings” is evidence; “Not searched” needs a reason.</p>`, "Save evidence", {existing: existing || null});
}
function openAction(existing){
 const x = existing || {id:C.uid("act"), text:"", owner:"", due:"", type:"CAPA", status:"open"};
 openDialog("action", existing ? "Edit action" : "Add action", `<div class="formgrid">
   <label class="wide">Action<input name="text" required value="${esc(x.text)}" placeholder="What will be done"></label>
   <label>Owner<input name="owner" value="${esc(x.owner)}"></label>
   <label>Due<input type="date" name="due" value="${esc(x.due)}"></label>
   <label>Type<select name="type">${["CAPA", "Risk management update", "IFU / labelling", "Clinical evaluation update", "Monitoring", "Other"].map(t => `<option${x.type === t ? " selected" : ""}>${t}</option>`).join("")}</select></label>
  </div>`, "Save action", {existing: existing || null});
}
function openNextPeriod(){
 openDialog("next-period", "Start the next period from this review", `
  <p class="small muted">Copies the device profile and strategies into a new draft. Decisions, records and conclusions are never copied.</p>
  <div class="formgrid"><label>Period from<input type="date" name="from" required value="${today()}"></label><label>Period to<input type="date" name="to" required value="${new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10)}"></label></div>
  <p class="small muted">The new review keeps a link to this one so it can be selected as the comparison baseline once this review is frozen.</p>`, "Create next review");
}
function openImport(){
 openDialog("import", "Import a review snapshot", `<p class="small muted">Choose a <code>.json</code> snapshot exported from this tool. It is validated before anything is written; an existing review with the same ID is never overwritten — the import becomes a copy.</p>
  <label class="field"><span class="lbl">Snapshot file</span><input type="file" name="file" accept=".json,application/json" required></label>`, "Import");
}
function openBulk(decision){
 const keys = [...bulSel].filter(k => !C.protectBulk(cur, k));
 if (!keys.length) return fail(new Error("Nothing selectable."));
 openDialog("bulk", decision === "include" ? "Bulk include" : "Bulk exclude", `
  <p class="small">This will mark <b>${keys.length}</b> pending record${keys.length === 1 ? "" : "s"} as <b>${decision}</b> with one shared reason.</p>
  <details class="more" open><summary>Records affected (${keys.length})</summary><div class="small" style="max-height:160px;overflow:auto;margin-top:6px">${keys.map(k => `<div>${esc((cur.records[k] || {}).title || k)} <span class="muted">· ${esc(SRCNAME[(cur.records[k] || {}).src] || "")}</span></div>`).join("")}</div></details>
  <label class="field" style="margin-top:10px"><span class="lbl">Shared reason</span><textarea name="reason" required placeholder="e.g. M3 accessories are outside the M4 scope"></textarea></label>
  <p class="small muted">Flagged, already decided, confirmed duplicate and primary records are not touched. Each record keeps its own history entry.</p>`, decision === "include" ? "Include selected" : "Exclude selected", {decision, keys});
}
function openLink(primary, dup){ dlgData = {primary, dup}; }

/* ---------------- event handlers ---------------- */
document.addEventListener("click", async e => {
 const el = e.target.closest("[data-act]"); if (!el) return;
 const act = el.dataset.act;
 if (act === "dlg-close"){ closeDialog(); return; }
 if (act === "sel") return; // checkbox handled on change
 try {
  switch(act){
   case "capture-search": await addCurrentSearch(); break;
   case "tab": goTab(el.dataset.tab); break;
   case "open-review": go(`#/reviews/${el.dataset.id}/overview`); break;
   case "delete-review": if (confirm(`Delete "${el.dataset.name}" from this browser? Frozen snapshots and attachments of this review are removed. Export a snapshot first if you need it.`)){ await C.deleteReview(el.dataset.id); await renderLibrary("Review deleted."); } break;
   case "new-review": await openNewReview(el.dataset.profile || "", el.dataset.legacy === "1"); break;
   case "new-profile": await openProfile(C.blankProfile()); break;
   case "edit-profile": await openProfile(cur); break;
   case "edit-profile-lib": { const pf = (await C.listProfiles()).find(x => x.id === el.dataset.id); if (pf) await openProfile(pf); break; }
   case "delete-profile": if (confirm(`Delete profile "${el.dataset.name}"? Existing reviews keep their own copy.`)){ await C.deleteProfile(el.dataset.id); await renderLibrary("Profile deleted."); } break;
   case "import-snapshot": openImport(); break;
   case "export-snapshot": S.download(exportName("json"), new Blob([snapshotJson(cur)], {type:"application/json"})); setMsg("Snapshot exported."); break;
   case "next-period": openNextPeriod(); break;
   case "edit-review-details": openEditDetails(); break;
   case "revise": if (confirm("Start a new revision? The frozen revision " + cur.revision + " stays stored as its own snapshot; this review reopens for editing.")){ await C.revise(cur, cur.reviewer); await save(); renderReview(); setMsg("New revision started."); } break;
   case "freeze": await doFreeze(); break;
   case "add-strategy": openStrategy(null); break;
   case "ack-coverage": if (guard()) break; openDialog("coverage-ack", "Acknowledge partial coverage", `<p class="small muted">A partial retrieval is recorded as a limitation of the review, not a failure. Say what is missing and why the review can proceed.</p><label class="field"><span class="lbl">Limitation and justification</span><textarea name="note" required placeholder="e.g. 100 of 623 MAUDE reports retrieved; the remaining reports are older than the review period or are duplicates already assessed via recalls">${esc((cur.coverageAck && cur.coverageAck.note) || "")}</textarea></label>`, "Record acknowledgement"); break;
   case "edit-strategy": openStrategy(cur.strategies.find(s => s.id === el.dataset.id)); break;
   case "delete-strategy": if (!guard() && confirm("Remove this strategy? Captured records and the run log stay.")){ cur.strategies = cur.strategies.filter(s => s.id !== el.dataset.id); await save(); renderReview(); } break;
   case "run-strategy": await doRun(el.dataset.id); break;
   case "add-manual": openManual(el.dataset.source, null); break;
   case "edit-manual": openManual(null, cur.manual.find(m => m.id === el.dataset.id)); break;
   case "pick": if (e.target.closest("input")) break; scr.key = el.dataset.key; scr.draft = null; paintQueue(); paintInspector(); break;
   case "skip": stepQueue(1); break;
   case "prev": stepQueue(-1); break;
   case "undo": if (guard()) break; try { C.undoLast(cur, cur.reviewer); await save(); renderReview(); setMsg("Last decision restored."); } catch(err){ fail(err); } break;
   case "bulk-clear": bulSel.clear(); paintQueue(); break;
   case "bulk-include": openBulk("include"); break;
   case "bulk-exclude": openBulk("exclude"); break;
   case "link-dup": if (guard()) break; C.link(cur, el.dataset.primary, el.dataset.dup, "duplicate", cur.reviewer, "Confirmed duplicate"); await save(); renderReview(); break;
   case "link-related": if (guard()) break; C.link(cur, el.dataset.a, el.dataset.b, "related", cur.reviewer, "Related action"); await save(); renderReview(); break;
   case "link-separate": if (guard()) break; C.link(cur, el.dataset.a, el.dataset.b, "separate", cur.reviewer, "Separate records"); await save(); renderReview(); break;
   case "unlink": if (guard()) break; C.unlink(cur, el.dataset.a, el.dataset.b, cur.reviewer); await save(); renderReview(); break;
   case "goto-check": goTab(el.dataset.tab); break;
   case "set-baseline": if (guard()) break; cur.baseline = {reviewId:q("rv-base-sel").value, firstReviewReason:""}; baseDoc = await C.getReview(cur.baseline.reviewId); await save(); renderReview(); break;
   case "set-first-review": if (guard()) break; { const r = q("rv-first-reason").value.trim(); if (!r) throw new Error("Say why there is no baseline."); cur.baseline = {reviewId:"", firstReviewReason:r}; baseDoc = null; await save(); renderReview(); } break;
   case "clear-baseline": if (guard()) break; cur.baseline = {reviewId:"", firstReviewReason:""}; baseDoc = null; await save(); renderReview(); break;
   case "add-action": openAction(null); break;
   case "edit-action": openAction(cur.actions.find(a => a.id === el.dataset.id)); break;
   case "delete-action": if (!guard() && confirm("Remove this action?")){ cur.actions = cur.actions.filter(a => a.id !== el.dataset.id); await save(); renderReview(); } break;
   case "export-word": S.download(exportName("docx"), X.docxBlob(reportBlocks(cur))); setMsg("Word document exported."); break;
   case "export-excel": S.download(exportName("xlsx"), X.xlsxBlob(reportSheets(cur))); setMsg("Excel workbook exported."); break;
   case "export-print": { q("printhdr").textContent = `PMS Global Search · review ${cur.code} ${cur.name} · revision ${cur.revision} · ${cur.frozen ? "frozen" : "draft"} · ${today()}`; q("printreport").innerHTML = reportHtml(cur); window.print(); } break;
   case "export-package": await exportPackage(); break;
  }
 } catch(err){ fail(err); }
});
document.addEventListener("change", async e => {
 const t = e.target;
 if (t.dataset.act === "sel"){ const k = t.dataset.key; t.checked ? bulSel.add(k) : bulSel.delete(k); paintBulkBar(); return; }
 if (t.id === "rv-dlg-profile"){ q("rv-dlg-profile-fields").style.display = t.value ? "none" : "block"; return; }
 if (t.closest && t.closest("#rv-insp-form")){
  const d = readInspector(); if (d) scr.draft = d;
  if (t.name === "decision" || t.name === "flag") paintInspector();
  return;
 }
 if (t.id === "rv-status"){ scr.status = t.value; paintQueue(); paintInspector(); return; }
 if (t.id === "rv-src"){ scr.src = t.value; paintQueue(); paintInspector(); return; }
});
document.addEventListener("input", e => {
 const t = e.target;
 if (t.id === "rv-q"){ scr.q = t.value; paintQueue(); return; }
 if (t.closest && t.closest("#rv-insp-form")){ const d = readInspector(); if (d) scr.draft = d; }
});
document.addEventListener("keydown", e => {
 if (e.key === "Enter" && e.target.classList && e.target.classList.contains("row") && e.target.dataset.act === "pick"){ e.preventDefault(); e.target.click(); }
 if ((e.key === "j" || e.key === "k") && e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) === false && cur && tab === "screening"){ e.preventDefault(); stepQueue(e.key === "j" ? 1 : -1); }
});
document.addEventListener("submit", async e => {
 const f = e.target;
 if (f.id === "rv-insp-form"){
  e.preventDefault(); await submitDecision((e.submitter && e.submitter.value) === "next"); return;
 }
 if (f.id === "rv-assess-form"){
  e.preventDefault(); if (guard()) return;
  const g = n => { const el = f.querySelector(`[name="${n}"]`); return el ? el.value.trim() : ""; };
  cur.assessment = {conclusion:g("conclusion"), benefitRisk:g("benefitRisk"), noActionReason:g("noActionReason")};
  await save(); renderReview(); setMsg("Assessment saved."); return;
 }
 if (f.id !== "rv-dlg-form") return;
 e.preventDefault();
 try {
  switch(dlgKind){
   case "new-profile": { const p = await C.saveProfile(readProfileFields()); closeDialog(); await renderLibrary("Profile saved."); break; }
   case "edit-profile": { const p = Object.assign({}, await C.listProfiles().then(l => l.find(x => x.id === dlgData)), readProfileFields()); await C.saveProfile(p); closeDialog(); cur.profile = C.clone(p); cur.profileId = p.id; cur.profileVersion = p.version; await save(); renderReview(); setMsg("Profile saved (new version)."); break; }
   case "edit-review-profile": if (guard()){ closeDialog(); break; } cur.profile = Object.assign({}, cur.profile, readProfileFields()); await save(); closeDialog(); renderReview(); setMsg("Device details updated for this review."); break;
   case "new-review": {
    const sel = fv("profile"); let profile = sel ? await C.listProfiles().then(l => l.find(x => x.id === sel)) : null;
    if (!profile){ const pf = readProfileFields(); if (!pf.name) throw new Error("Give the profile a name."); profile = await C.saveProfile(Object.assign({}, C.blankProfile(), pf)); }
    const lg = dlgData && dlgData.legacy || {};
    const r = await C.createReview({name:fv("name"), type:fv("type"), reviewer:fv("reviewer"), periodFrom:fv("from"), periodTo:fv("to"), dateBasis:fv("basis"),
     inclusion:fv("inclusion"), exclusion:fv("exclusion"), previousReviewId:fv("prev")}, profile);
    if (lg["rp-concl"]) r.assessment.conclusion = lg["rp-concl"];
    if (lg["rp-actions"]) r.actions.push({id:C.uid("act"), text:lg["rp-actions"], owner:"", due:"", type:"Other", status:"open"});
    r.manualPlan.forEach(src => { if ((lg.markers || []).includes(src)) r.manual.push({id:C.uid("man"), source:src, searchedAt:today(), by:fv("reviewer"), terms:"(imported from previous version)", outcome:"relevant", relevant:1, note:"Migrated from the earlier report form; complete the details."}); });
    if (fv("prev")) r.baseline = {reviewId:fv("prev"), firstReviewReason:""};
    await C.saveReview(r); closeDialog(); go(`#/reviews/${r.id}/scope`); setMsg("Review created. Add or run a strategy to capture evidence."); break;
   }
   case "edit-review": if (guard()){ closeDialog(); break; } Object.assign(cur, {name:fv("name"), type:fv("type"), reviewer:fv("reviewer"), periodFrom:fv("from"), periodTo:fv("to"), inclusion:fv("inclusion"), exclusion:fv("exclusion"), scopeNote:fv("scopeNote")}); await save(); closeDialog(); renderReview(); setMsg("Details saved."); break;
   case "strategy": {
    if (guard()){ closeDialog(); break; }
    const id = dlgData && dlgData.id || C.uid("st");
    const srcs = [...f.querySelectorAll('input[name="src"]:checked')].map(i => i.value);
    if (!srcs.length) throw new Error("Choose at least one source.");
    if (!fv("terms")) throw new Error("Enter the search terms.");
    const s = {id, exactWindow:true, label:fv("label") || fv("terms"), purpose:fv("purpose"), terms:fv("terms"), scope:fv("scope"), from:fv("from"), to:fv("to"), sources:srcs, active:true};
    const i = cur.strategies.findIndex(x => x.id === id); if (i >= 0) cur.strategies[i] = s; else cur.strategies.push(s);
    await save(); closeDialog(); renderReview(); setMsg("Strategy saved. Run it to capture evidence."); break;
   }
   case "manual": {
    if (guard()){ closeDialog(); break; }
    const ex = dlgData && dlgData.existing;
    const m = ex ? cur.manual.find(x => x.id === ex.id) : {id:C.uid("man"), createdAt:C.now()};
    Object.assign(m, {source:fv("source"), searchedAt:fv("searchedAt"), by:fv("by"), outcome:fv("outcome"), terms:fv("terms"), url:fv("url"), hits:Number(fv("hits")) || 0, relevant:Number(fv("relevant")) || 0,
     from:fv("from"), to:fv("to"), reason:fv("reason"), note:fv("note")});
    if (!C.manualOutcomeOk(m)) throw new Error("Complete the search date, terms and outcome; “Relevant” needs a count and “Not searched” needs a reason.");
    const fileEl = f.querySelector('input[type="file"]');
    if (fileEl && fileEl.files && fileEl.files[0]) m.file = await C.addManualFile(cur, m.id, fileEl.files[0]);
    if (!ex) cur.manual.push(m);
    await save(); closeDialog(); renderReview(); setMsg("Manual evidence saved."); break;
   }
   case "bulk": {
    if (guard()){ closeDialog(); break; }
    const r = C.bulkDecide(cur, dlgData.keys, dlgData.decision, fv("reason"), cur.reviewer);
    bulSel.clear(); await save(); closeDialog(); renderReview(); setMsg(`${r.applied.length} record(s) updated${r.blocked.length ? `, ${r.blocked.length} skipped` : ""}.`); break;
   }
   case "coverage-ack": if (guard()){ closeDialog(); break; } { const note = fv("note"); if (!note) throw new Error("Describe the limitation."); cur.coverageAck = {note, at:C.now(), by:cur.reviewer || ""}; await save(); closeDialog(); renderReview(); setMsg("Partial coverage acknowledged; the limitation appears in the report."); } break;
   case "action": {
    if (guard()){ closeDialog(); break; }
    const ex = dlgData && dlgData.existing, a = ex || {id:C.uid("act"), status:"open"};
    Object.assign(a, {text:fv("text"), owner:fv("owner"), due:fv("due"), type:fv("type")});
    if (!ex) cur.actions.push(a);
    await save(); closeDialog(); renderReview(); setMsg("Action saved."); break;
   }
   case "next-period": { const r = await C.createNextReview(cur.id, {from:fv("from"), to:fv("to")}); closeDialog(); go(`#/reviews/${r.id}/scope`); setMsg("Next-period draft created. Decisions and records are not copied."); break; }
   case "import": {
    const fileEl = f.querySelector('input[type="file"]'); const file = fileEl && fileEl.files[0]; if (!file) throw new Error("Choose a snapshot file.");
    if (file.size > 30 * 1024 * 1024) throw new Error("Snapshot is larger than 30 MB.");
    let obj; try { obj = JSON.parse(await file.text()); } catch(err){ throw new Error("The file is not valid JSON."); }
    const issues = C.validateSnapshot(obj); if (issues.length) throw new Error("Snapshot failed validation: " + issues.slice(0, 3).join("; "));
    const r = await C.importSnapshot(obj, true); closeDialog(); go(`#/reviews/${r.id}/overview`); setMsg("Snapshot imported as a copy."); break;
   }
  }
 } catch(err){ fail(err); closeDialog(); }
});
function openEditDetails(){
 openDialog("edit-review", "Edit review details", `<div class="formgrid">
   <label>Review name<input name="name" required value="${esc(cur.name)}"></label>
   <label>Review type<select name="type">${["Periodic review", "Quarterly", "Annual", "PSUR input", "Event-driven"].map(x => `<option${x === cur.type ? " selected" : ""}>${x}</option>`).join("")}</select></label>
   <label>Reviewer<input name="reviewer" required value="${esc(cur.reviewer)}"></label>
   <label>Period from<input type="date" name="from" value="${esc(cur.periodFrom)}"></label>
   <label>Period to<input type="date" name="to" value="${esc(cur.periodTo)}"></label>
   <label class="wide">Inclusion criteria<input name="inclusion" value="${esc(cur.inclusion || "")}"></label>
   <label class="wide">Exclusion criteria<input name="exclusion" value="${esc(cur.exclusion || "")}"></label>
   <label class="wide">Scope note<input name="scopeNote" value="${esc(cur.scopeNote || "")}"></label>
  </div>`, "Save details");
}
async function doRun(strategyId){
 if (guard()) return;
 const s = cur.strategies.find(x => x.id === strategyId); if (!s) return;
 if (busy) return; busy = true; renderReview();
 try {
  const run = await C.runStrategy(cur, s, cur.reviewer);
  await save(); busy = false; renderReview();
  setMsg(`Run complete: ${fmt(run.retrieved)} retrieved, ${fmt(run.captured)} new, ${fmt(run.updated)} updated${run.limitations.length ? ` · limits: ${run.limitations.slice(0, 2).join("; ")}` : ""}`, run.limitations.length > 0 && run.perSource.some(p => p.status === "failed"));
 } catch(e){ busy = false; renderReview(); fail(e); }
}
async function doFreeze(){
 if (!cur.reviewer || !cur.reviewer.trim()) return fail(new Error("Add a reviewer before freezing."));
 try { await C.freeze(cur, cur.reviewer); await save(); scr.key = null; renderReview(); setMsg("Revision frozen. Start a new revision to make changes; export the evidence package from Report."); } catch(e){ fail(e); }
}
/* ---------------- save current search ---------------- */
function searchHandoff(){
 const ctx = window.PMSApp?.searchSummary();
 const el = q("rv-search-handoff"); if (!el) return;
 el.innerHTML = ctx?.available
  ? `<div><h2>Current search: ${esc(ctx.q)}</h2><p>${fmt(ctx.count)} loaded · ${ctx.busy ? "Still searching" : "Save these results to start or continue a review"}</p></div><button class="btn btn-primary" data-act="capture-search" ${ctx.busy ? "disabled" : ""}>Use this search</button>`
  : `<div><h2>Start with a search</h2><p>Find safety records, then save the results to a review.</p></div><a class="btn btn-primary" href="#/search">Go to Search</a>`;
}
async function addCurrentSearch(){
 const ctx = window.PMSApp?.current();
 if (!ctx?.searched || !ctx.q || !Object.keys(ctx.src).length) throw new Error("Run a search first.");
 if (Object.values(ctx.src).some(s => s.loading || s.loadingAll)) throw new Error("Wait until retrieval finishes.");
 const list = (await C.listReviews()).filter(r => r.status !== "frozen");
 const label = `${ctx.from || "Any start date"} → ${ctx.to || "Any end date"}`;
 const partial = Object.values(ctx.src).some(s => s.error || s.got < s.total);
 openDialog("add-search", "Save search to a review", `
  <p><b>${esc(ctx.q)}</b> · ${fmt(ctx.items.length)} loaded records · ${esc(label)}</p>
  <p class="small muted">Saves all loaded records, regardless of display filters. It does not run the search again.${partial ? " Incomplete source coverage is recorded with the search." : ""}</p>
  ${list.length ? `<label class="field"><span class="lbl">Save to</span><select name="target" id="rv-add-target"><option value="">New review</option>${list.map(r => `<option value="${esc(r.id)}">${esc(r.name)} · ${esc(r.code)}</option>`).join("")}</select></label>` : ""}
  <div class="formgrid" id="rv-new-search-fields">
   <label>Review name<input name="name" required value="${esc(ctx.q)}"></label>
   <label>Reviewer<input name="reviewer" required placeholder="Name or role"></label>
  </div>
  <p class="small muted">Set or adjust the reporting period under Scope &amp; sources. The saved search keeps its original date filters.</p>
  <p class="small bad" id="rv-capture-error" role="alert" hidden></p>`, "Save & start screening", {ctx});
 const target = q("rv-add-target");
 if (target) target.onchange = () => {
  const fields = q("rv-new-search-fields"); fields.hidden = !!target.value;
  fields.querySelectorAll("input").forEach(i => i.disabled = !!target.value);
 };
}
async function submitAddSearch(){
 const {ctx} = dlgData;
 const target = dlgData.created || fv("target", ""), name = fv("name"), reviewer = fv("reviewer");
 let r;
 if (target){ r = await C.getReview(target); if (!r) throw new Error("Review not found."); }
 else {
  if (!name || !reviewer) throw new Error("Enter a review name and reviewer.");
  r = await C.createReview({name,reviewer,periodFrom:ctx.from,periodTo:ctx.to,dateBasis:"Source date"}, {...C.blankProfile(),name});
  // If saving the capture fails, let the reviewer retry into the draft just created.
  dlgData.created = r.id;
 }
 const run = await C.captureSearch(r,ctx);
 closeDialog();
 go(`#/reviews/${r.id}/screening`);
 await onRoute();
 setMsg(run.alreadySaved ? "This search is already saved in the review." : `${fmt(run.captured)} new records saved to this review.${run.limitations.length ? " Check Scope & sources for coverage limits." : ""}`);
}
function init(){
 q("addreview")?.addEventListener("click", () => addCurrentSearch().catch(e => alert(e.message)));
 document.addEventListener("pms:search-progress", searchHandoff);
 document.addEventListener("submit", async e => {
  if (e.target.id !== "rv-dlg-form" || dlgKind !== "add-search") return;
  e.stopImmediatePropagation(); e.preventDefault();
  const submit = e.target.querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  try { await submitAddSearch(); }
  catch(err){ const note = q("rv-capture-error"); if (note){ note.hidden = false; note.textContent = err.message; } }
  finally { submit.disabled = false; }
 },true);
 if (location.hash.startsWith("#/reviews")) onRoute();
}
window.PMSReview = {onRoute};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
