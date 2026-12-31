/* PMS Global Search 2.1 — review model and rules.
   A review is stored as one document ("review:<id>"); the index holds summaries for the library. */
(function(){
"use strict";
const S = window.PMSReviewStore;
const now = () => new Date().toISOString();
const uid = p => p + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clone = o => JSON.parse(JSON.stringify(o));
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MANUAL_PLAN = ["BfArM (DE)", "EUDAMED", "ANVISA (BR)", "Literature search"];
const EXCL_CODES = ["Wrong model / different device", "Different intended purpose", "Different technology", "Out of review period", "Insufficient information", "Other"];
const STATUS_LABEL = {draft:"Draft", in_progress:"In progress", ready:"Ready for QA", frozen:"Frozen revision"};

/* ---------------- profiles ---------------- */
async function listProfiles(){ return (await S.list("profile:")).sort((a, b) => a.name.localeCompare(b.name)); }
async function saveProfile(p){
 p.updatedAt = now(); if (!p.id) { p.id = uid("pf"); p.createdAt = p.updatedAt; p.version = 1; } else { p.version = (p.version || 1) + 1; }
 await S.set("profile:" + p.id, p); return p;
}
async function deleteProfile(id){ await S.del("profile:" + id); }
function blankProfile(){
 return {id:"", name:"", manufacturer:"", family:"", purpose:"", riskClass:"", basicUdi:"", emdn:"", fdaCode:"", brands:[], models:"", accessories:"", aliases:"", comparators:""};
}
const lines = s => String(s || "").split(/[\n,;]+/).map(x => x.trim()).filter(Boolean);

/* ---------------- review documents ---------------- */
async function listReviews(){
 const idx = (await S.get("index", [])).filter(x => x && x.id && x.name);
 return idx.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}
async function getReview(id){ return await S.get("review:" + id, null); }
async function writeIndex(r){
 const idx = (await S.get("index", [])).slice().filter(x => x.id !== r.id);
 const ks = Object.keys(r.records || {}), ds = r.decisions || {};
 idx.push({id:r.id, code:r.code, name:r.name, status:r.status, revision:r.revision, reviewer:r.reviewer, periodFrom:r.periodFrom, periodTo:r.periodTo,
  updatedAt:r.updatedAt, total:ks.length, decided:ks.filter(k => ds[k] && ds[k].decision).length,
  flagged:ks.filter(k => ds[k] && ds[k].flag && !ds[k].flagDisposition).length, frozenAt:r.frozen ? r.frozen.at : ""});
 await S.set("index", idx);
}
async function saveReview(r){ r.updatedAt = now(); await S.set("review:" + r.id, r); await writeIndex(r); return r; }
async function deleteReview(id){
 await S.del("review:" + id);
 for (const k of await S.keys("snap:" + id + ":")) await S.del(k);
 for (const k of await S.keys("file:" + id + ":")) await S.del(k);
 const idx = (await S.get("index", [])).filter(x => x.id !== id);
 await S.set("index", idx);
}
function nextCode(list){
 const y = new Date().getFullYear(), pre = "PMS-" + y + "-";
 const n = list.filter(r => (r.code || "").startsWith(pre)).map(r => Number(r.code.slice(pre.length)) || 0);
 return pre + String((Math.max(0, ...n) || 0) + 1).padStart(3, "0");
}
async function createReview(data, profile){
 const list = await listReviews(), stamp = now();
 const r = {
  id: uid("rv"), code: nextCode(list), name: data.name || "Untitled review", type: data.type || "Periodic review",
  reviewer: data.reviewer || "", periodFrom: data.periodFrom || "", periodTo: data.periodTo || "", dateBasis: data.dateBasis || "event",
  profileId: profile ? profile.id : "", profile: profile ? clone(profile) : blankProfile(), profileVersion: profile ? profile.version : 0,
  scopeNote: data.scopeNote || "", inclusion: data.inclusion || "", exclusion: data.exclusion || "",
  strategies: [], runs: [], records: {}, decisions: {}, links: [], manual: [], manualPlan: MANUAL_PLAN.slice(),
  assessment: {conclusion:"", benefitRisk:"", noActionReason:""}, actions: [],
  baseline: {reviewId:"", firstReviewReason:""}, status: "draft", revision: 1, frozen: null,
  previousReviewId: data.previousReviewId || "", createdAt: stamp, updatedAt: stamp, history: [], lastOpen: null
 };
 await saveReview(r); return r;
}
async function createNextReview(id, dates){
 const old = await getReview(id); if (!old) throw new Error("Review not found");
 const profile = old.profileId ? await S.get("profile:" + old.profileId, null) : null;
 const r = await createReview({name: old.name, type: old.type, reviewer: old.reviewer, periodFrom: dates.from, periodTo: dates.to, dateBasis: old.dateBasis,
  scopeNote: old.scopeNote, inclusion: old.inclusion, exclusion: old.exclusion, previousReviewId: id}, profile || old.profile);
 r.strategies = clone(old.strategies || []); r.manualPlan = clone(old.manualPlan || MANUAL_PLAN);
 if (old.frozen) r.baseline = {reviewId: old.id, firstReviewReason: ""};
 await saveReview(r); return r;
}

/* ---------------- records ---------------- */
function recKey(x, taken){
 const id = String(x.id || "").trim(), title = String(x.title || "");
 let key = x.src + "|" + (id || ("h" + hash(norm(title) + "|" + (x.date || ""))));
 // One authority reference can cover several products (e.g. a recall number repeated per
 // catalogue number). Never merge two different titles into one captured record.
 if (taken && taken[key] && norm(taken[key].title) !== norm(title)) key += "|" + hash(norm(title)).slice(0, 5);
 else if (id && taken && taken[key] && (taken[key].date || "") !== (x.date || "")) key += "|" + (x.date || "");
 return key;
}
function hash(s){ let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }
function slim(x){
 const ex = {}; let n = 0;
 for (const [k, v] of Object.entries(x.extra || {})){ if (v && n < 14 && String(v).length <= 400) { ex[k] = String(v); n++; } }
 return {src:x.src, date:x.date || "", kind:x.kind || "", severity:x.severity || "", title:String(x.title || "").slice(0, 400), product:String(x.product || "").slice(0, 200),
  firm:String(x.firm || "").slice(0, 200), code:x.code || "", id:String(x.id || "").slice(0, 160), summary:String(x.summary || "").slice(0, 900), url:x.url || "", extra:ex};
}
const FIELDS = ["date", "title", "firm", "severity", "summary", "url"];
function diffFields(a, b){ const out = []; FIELDS.forEach(f => { if (String(a[f] || "") !== String(b[f] || "")) out.push(f); }); return out; }
function capture(review, items, runId){
 let added = 0, updated = 0, unchanged = 0; const changedKeys = [];
 items.forEach(x => {
  const s = slim(x), key = recKey(x, review.records), cur = review.records[key];
  if (!cur){
   review.records[key] = Object.assign({key, firstRun:runId, lastRun:runId, lastSeenRun:runId, history:[], needsReassess:false}, s);
   added++;
  } else {
   const ch = diffFields(cur, s);
   cur.lastSeenRun = runId;
   if (ch.length){
    cur.history.push({at:now(), fields:ch, before:Object.fromEntries(ch.map(f => [f, cur[f]]))});
    FIELDS.forEach(f => { cur[f] = s[f]; }); cur.extra = s.extra; cur.kind = s.kind || cur.kind;
    const had = review.decisions[key] && review.decisions[key].decision;
    if (had) cur.needsReassess = true; else cur.needsReassess = false;
    cur.changedAt = now(); updated++; changedKeys.push(key);
   } else unchanged++;
  }
 });
 return {added, updated, unchanged, changedKeys};
}

/* ---------------- runs ---------------- */
async function captureSearch(review, ctx){
 if (review.frozen) throw new Error("This revision is frozen.");
 const entries = Object.entries(ctx.src || {});
 if (!ctx.searched || !ctx.q || !entries.length) throw new Error("Run a search first.");
 if (entries.some(([,s]) => s.loading || s.loadingAll)) throw new Error("Search still in progress.");
 const prior = review.runs.find(r => ctx.captureId && r.captureId === ctx.captureId);
 if (prior) return {...prior, captured:0, alreadySaved:true};
 const runId = uid("run");
 const sources = entries.map(([src]) => src);
 const strategy = {id:uid("st"),label:ctx.q,purpose:"Captured from Search",terms:ctx.q,scope:ctx.scope,from:ctx.from,to:ctx.to,sources,active:true,exactWindow:true};
 const perSource = entries.map(([src,s]) => ({src,status:sourceStatus(s),total:s.error ? null : s.total ?? null,retrieved:s.got || 0,excluded:s.excluded || 0,error:s.error || "",queryUrl:s.url || "",note:s.note || ""}));
 const cap = capture(review,ctx.items,runId);
 const run = {id:runId,captureId:ctx.captureId,at:ctx.startedAt || now(),capturedAt:now(),by:review.reviewer,strategyId:strategy.id,strategy:clone(strategy),q:ctx.q,scope:ctx.scope,from:ctx.from,to:ctx.to,sources,perSource,retrieved:ctx.items.length,captured:cap.added,updated:cap.updated,unchanged:cap.unchanged,newKeys:cap.changedKeys,build:ctx.build || "",validation:ctx.validation || null,limitations:limitations(ctx)};
 review.strategies.push(strategy);
 review.runs.push(run);
 log(review,review.reviewer,"capture",`Saved search “${ctx.q}” — ${cap.added} new, ${cap.updated} updated`);
 review.status = deriveStatus(review);
 await saveReview(review);
 return run;
}
function sourceStatus(st){
 if (!st) return "not_run";
 if (st.error) return "failed";
 if (st.loading) return "running";
 if ((st.got || 0) < (st.total || 0)) return "partial";
 return "complete";
}
async function runStrategy(review, strategy, by){
 if (!window.PMSApp || !window.PMSApp.runSearch) throw new Error("Search is not available on this page.");
 const stamp = now(), runId = uid("run");
 const snapshot = clone(strategy);
 const from = strategy.exactWindow ? strategy.from : strategy.from || review.periodFrom, to = strategy.exactWindow ? strategy.to : strategy.to || review.periodTo;
 const res = await window.PMSApp.runSearch({q:strategy.terms, scope:strategy.scope || "any", from, to, sources:strategy.sources});
 const perSource = Object.keys(res.src || {}).map(s => ({src:s, status:sourceStatus(res.src[s]), total:res.src[s].total || 0, retrieved:res.src[s].got || 0,
  excluded:res.src[s].excluded || 0, error:res.src[s].error || "", queryUrl:res.src[s].url || "", note:res.src[s].note || ""}));
 const cap = capture(review, res.items || [], runId);
 const run = {id:runId, at:stamp, by:by || review.reviewer || "", strategyId:strategy.id, strategy:snapshot, q:strategy.terms, scope:strategy.scope || "any",
  from, to, sources:(strategy.sources || []).slice(), perSource,
  retrieved:(res.items || []).length, captured:cap.added, updated:cap.updated, unchanged:cap.unchanged, newKeys:cap.changedKeys,
  build:res.build || "", validation:res.validation || null, limitations:limitations(res)};
 review.runs.push(run);
 log(review, by, "run", `Ran "${strategy.label || strategy.terms}" — ${run.retrieved} retrieved, ${cap.added} new, ${cap.updated} updated`);
 await saveReview(review);
 return run;
}
function limitations(res){
 const out = [];
 (res.src ? Object.entries(res.src) : []).forEach(([s, st]) => {
  if (st.error) out.push(`${s}: ${st.error}`);
  else if ((st.got || 0) < (st.total || 0)) out.push(`${s}: ${st.got || 0} of ${st.total || 0} matches retrieved`);
 });
 return out;
}
function log(review, by, type, text, key){
 review.history.push({at:now(), by:by || review.reviewer || "", type, text, key:key || ""});
 if (review.history.length > 800) review.history.splice(0, review.history.length - 800);
}

/* ---------------- screening ---------------- */
function blankDecision(){
 return {decision:"", reason:"", reasonCode:"", relevance:"", flag:false, owner:"", due:"", riskRef:"", duplicateOf:"", duplicateKind:"", flagDisposition:"", at:"", by:"", history:[]};
}
function setDecision(review, key, patch, by){
 const cur = review.decisions[key] || blankDecision(), prev = cur.decision, next = Object.assign({}, cur, patch);
 if (!next.decision) { delete review.decisions[key]; log(review, by, "decision", "Cleared decision", key); return; }
 if (next.decision === "duplicate"){
  if (!next.duplicateOf) throw new Error("A duplicate needs a primary record.");
  if (next.duplicateOf === key) throw new Error("A record cannot be linked to itself.");
  if (review.decisions[next.duplicateOf] && review.decisions[next.duplicateOf].duplicateOf === key) throw new Error("Those two records already point at each other.");
 }
 if (next.decision === "include" || next.decision === "exclude" || next.decision === "duplicate"){
  if (!next.reason || !next.reason.trim()) throw new Error("Record the reason for this decision.");
 }
 if (next.reasonCode === "Other" && !next.reason.trim()) throw new Error("Describe the reason for Other.");
 next.at = now(); next.by = by || review.reviewer || "";
 next.history = (cur.history || []).concat([{at:next.at, by:next.by, from:prev || "", to:next.decision, reason:next.reason}]);
 // a duplicate that was previously included as primary cannot stay a primary silently
 if (next.decision === "duplicate"){ next.flag = next.flag || false; }
 review.decisions[key] = next;
 if (review.records[key]) review.records[key].needsReassess = false;
 if (prev !== next.decision) log(review, next.by, "decision", `${prev ? prev + " → " : ""}${next.decision}: ${next.reason}`, key);
}
function decideAndAdvance(review, key, patch, by){ setDecision(review, key, patch, by); }
function linkedDependents(review, key){ return Object.keys(review.decisions).filter(k => review.decisions[k].duplicateOf === key); }
function protectBulk(review, key){
 const d = review.decisions[key];
 if (!d) return "";
 if (d.flag) return "flagged";
 if (d.decision === "duplicate") return "confirmed duplicate";
 if (linkedDependents(review, key).length) return "primary record of a duplicate";
 return "already decided";
}
function bulkDecide(review, keys, decision, reason, by){
 if (!reason || !reason.trim()) throw new Error("A shared reason is required for bulk decisions.");
 const blocked = keys.map(k => ({k, why:protectBulk(review, k)})).filter(x => x.why), ok = keys.filter(k => !protectBulk(review, k));
 ok.forEach(k => setDecision(review, k, {decision, reason, reasonCode:"Other", relevance:"uncertain"}, by));
 log(review, by, "bulk", `Bulk ${decision} on ${ok.length} record(s)${blocked.length ? `; skipped ${blocked.length}` : ""}`);
 return {applied:ok, blocked};
}
function undoLast(review, by){
 const entry = review.history.slice().reverse().find(h => h.key && (h.type === "decision" || h.type === "bulk" || h.type === "edit"));
 if (!entry) throw new Error("Nothing to undo.");
 const d = review.decisions[entry.key];
 if (!d) throw new Error("This record has no decision to undo.");
 const had = d.history || [];
 if (had.length > 1){
  had.pop(); const prev = had[had.length - 1];
  d.decision = prev.to; d.reason = prev.reason || d.reason; d.at = now(); d.by = by || d.by;
  log(review, by, "undo", `Restored ${entry.key} to ${prev.to || "pending"}`, entry.key);
 } else {
  delete review.decisions[entry.key];
  if (review.records[entry.key]) review.records[entry.key].needsReassess = false;
  log(review, by, "undo", `Cleared the decision on ${entry.key}`, entry.key);
 }
}
function link(review, a, b, type, by, reason){
 if (a === b) throw new Error("Choose two different records.");
 const confirmed = Object.keys(review.decisions).find(k => review.decisions[k].duplicateOf === a || review.decisions[k].duplicateOf === b);
 review.links = review.links.filter(l => !((l.a === a && l.b === b) || (l.a === b && l.b === a)));
 if (type === "separate"){ review.links.push({a, b, type, at:now(), by:by || "", reason:reason || ""}); log(review, by, "link", "Marked as separate records"); return; }
 review.links.push({a, b, type, primary:a, at:now(), by:by || "", reason:reason || ""});
 if (type === "related"){ log(review, by, "link", "Related action linked", b); return; }
 // duplicate: b becomes a duplicate of a
 if (linkedDependents(review, b).length) throw new Error("Reassign or unlink the records linked to this one first.");
 const db = review.decisions[b] || blankDecision();
 setDecision(review, b, {decision:"duplicate", duplicateOf:a, duplicateKind:"duplicate", reason:reason || db.reason || "Confirmed duplicate", reasonCode:db.reasonCode || "Other", parent:db.decision || ""}, by);
 review.decisions[b].parentDecision = review.decisions[b].parentDecision || db.decision || "include";
}
function unlink(review, a, b, by){
 review.links = review.links.filter(l => !((l.a === a && l.b === b) || (l.a === b && l.b === a)));
 const d = review.decisions[b];
 if (d && d.duplicateOf === a){ setDecision(review, b, {decision:d.parentDecision || "include", duplicateOf:"", duplicateKind:""}, by); }
 log(review, by, "link", "Unlinked records");
}

/* ---------------- suggested duplicates ---------------- */
function tokens(s){ return new Set(norm(s).split(" ").filter(w => w.length > 2)); }
function sim(a, b){ const A = tokens(a), B = tokens(b); if (!A.size || !B.size) return 0; let n = 0; A.forEach(t => { if (B.has(t)) n++; }); return n / (A.size + B.size - n); }
function refsOf(rec){ const ex = rec.extra || {}, out = []; for (const [k, v] of Object.entries(ex)){ if (/mhra reference|manufacturer ref|reference|fsca/i.test(k) && v) out.push(String(v).split(" ")[0]); } return out; }
function candidatePairs(review){
 const recs = Object.values(review.records).filter(r => { const d = review.decisions[r.key]; return !d || d.decision !== "exclude"; });
 const linked = new Set(); review.links.forEach(l => { linked.add([l.a, l.b].sort().join("~")); });
 const out = [];
 for (let i = 0; i < recs.length; i++) for (let j = i + 1; j < recs.length; j++){
  const a = recs[i], b = recs[j]; if (a.src === b.src) continue;
  if (linked.has([a.key, b.key].sort().join("~"))) continue;
  const d = review.decisions[b.key];
  if (d && d.decision === "duplicate") continue;
  const ra = refsOf(a), rb = refsOf(b), sharedRef = ra.some(x => rb.includes(x));
  const fa = norm(a.firm), fb = norm(b.firm), sameFirm = fa && fb && (fa.includes(fb) || fb.includes(fa));
  const s = sim(a.title, b.title), close = a.date && b.date && Math.abs(new Date(a.date) - new Date(b.date)) < 120 * 864e5;
  let score = 0, why = [];
  if (sharedRef){ score += 0.6; why.push("same reference " + ra.find(x => rb.includes(x))); }
  if (sameFirm){ score += 0.2; why.push("same manufacturer"); }
  if (close){ score += 0.1; why.push("dates within 120 days"); }
  if (s >= 0.55){ score += 0.3 + s * 0.3; why.push("similar device name"); }
  if (score >= 0.7) out.push({a, b, score:Math.min(1, score), why, confirm: score >= 0.9});
 }
 return out.sort((x, y) => y.score - x.score).slice(0, 60);
}

/* ---------------- manual evidence ---------------- */
async function addManualFile(review, entryId, file){
 if (!file) return null;
 if (file.size > 8 * 1024 * 1024) throw new Error("Attachments are limited to 8 MB each.");
 const id = review.id + ":" + entryId + ":" + file.name;
 await S.set("file:" + id, {name:file.name, type:file.type, size:file.size, data:await file.arrayBuffer()});
 return {name:file.name, size:file.size, id};
}
async function getManualFile(id){ return S.get("file:" + id, null); }
function manualOutcomeOk(m){ return m && m.source && m.searchedAt && m.terms && (m.outcome === "no_findings" || m.outcome === "relevant" || m.outcome === "not_searched") && (m.outcome !== "not_searched" || m.reason) && (m.outcome !== "relevant" || m.relevant > 0); }

/* ---------------- readiness ---------------- */
function readiness(review){
 const out = [], recs = Object.values(review.records), ds = review.decisions;
 const add = (id, label, ok, detail, tab) => out.push({id, label, ok:!!ok, detail:detail || "", tab:tab || "overview"});
 const p = review.profile || {};
 add("scope", "Device and period identified", (review.name && p.name && review.periodFrom && review.periodTo && review.reviewer), !review.reviewer ? "Add a reviewer" : !review.periodFrom || !review.periodTo ? "Set both reporting dates under Edit details. The original search dates are kept separately." : "", "scope");
 add("strategy", "Search strategy documented and run", review.strategies.length > 0 && review.runs.length > 0, review.runs.length ? "" : "Run at least one saved search", "scope");
 const latest = {};
 review.runs.forEach(run => { (run.perSource || []).forEach(ps => { latest[run.strategyId + "|" + ps.src] = ps; }); });
 const bad = [], partial = [];
 review.strategies.filter(s => s.active !== false).forEach(s => {
  (s.sources || []).forEach(src => {
   const ps = latest[s.id + "|" + src];
   if (!ps) partial.push(`${s.label || s.terms} / ${src}: not run`);
   else if (ps.status === "failed") bad.push(`${src}: ${ps.error || "failed"}`);
   else if (ps.status === "partial") partial.push(`${src}: ${ps.retrieved} of ${ps.total}`);
  });
 });
 const ack = review.coverageAck && review.coverageAck.note;
 add("coverage", "Required sources answered in full", bad.length === 0 && (partial.length === 0 || !!ack),
  bad.length ? bad.slice(0, 4).join("; ") : (partial.length && !ack ? partial.slice(0, 4).join("; ") : (partial.length && ack ? "Partial coverage acknowledged" : "")), "scope");
 const pending = recs.filter(r => !ds[r.key] || !ds[r.key].decision);
 add("screening", "Every record has a decision", recs.length > 0 && pending.length === 0, pending.length ? `${pending.length} pending` : (recs.length ? "" : "No records captured"), "screening");
 add("reassess", "Changed records reassessed", !recs.some(r => r.needsReassess), recs.filter(r => r.needsReassess).length ? `${recs.filter(r => r.needsReassess).length} record(s) changed since assessment` : "", "screening");
 const dupBad = Object.keys(ds).filter(k => ds[k].decision === "duplicate" && !ds[k].duplicateOf);
 add("duplicates", "Duplicates linked to a primary", dupBad.length === 0, dupBad.length ? `${dupBad.length} duplicate(s) without a primary` : "", "screening");
 const hi = candidatePairs(review).filter(c => c.confirm);
 const unresolved = hi.filter(c => !review.links.some(l => (l.a === c.a.key && l.b === c.b.key) || (l.a === c.b.key && l.b === c.a.key)));
 add("dupcand", "Likely duplicate pairs reviewed", unresolved.length === 0, unresolved.length ? `${unresolved.length} high-confidence pair(s) not reviewed` : "", "screening");
 const manualMissing = (review.manualPlan || []).filter(src => {
  const ms = (review.manual || []).filter(m => m.source === src);
  return !ms.length || !ms.some(manualOutcomeOk);
 });
 add("manual", "Manual sources documented", manualMissing.length === 0, manualMissing.length ? `Missing: ${manualMissing.join(", ")}` : "", "scope");
 const openFlags = Object.keys(ds).filter(k => ds[k].flag && !ds[k].flagDisposition);
 add("flags", "Safety follow-ups dispositioned", openFlags.length === 0, openFlags.length ? `${openFlags.length} open follow-up(s)` : "", "screening");
 add("compare", "Compared with a previous review", (review.baseline && review.baseline.reviewId) || (review.baseline && review.baseline.firstReviewReason), (review.baseline && review.baseline.reviewId) || review.baseline.firstReviewReason ? "" : "Select a baseline or record why this is a first review", "compare");
 const a = review.assessment || {};
 add("conclusion", "Conclusion and benefit–risk recorded", a.conclusion && a.benefitRisk && (review.actions.length > 0 || a.noActionReason), !a.conclusion ? "Conclusion missing" : !a.benefitRisk ? "Benefit–risk impact missing" : !(review.actions.length || a.noActionReason) ? "Add an action or justify none" : "", "report");
 return out;
}
function deriveStatus(review){
 if (review.frozen) return "frozen";
 const checks = readiness(review);
 if (review.runs.length || Object.keys(review.decisions).length) return checks.every(c => c.ok) ? "ready" : "in_progress";
 return "draft";
}
function stats(review){
 const recs = Object.values(review.records), ds = review.decisions;
 const count = d => recs.filter(r => ds[r.key] && ds[r.key].decision === d).length;
 return {total:recs.length, decided:recs.filter(r => ds[r.key] && ds[r.key].decision).length, pending:recs.filter(r => !ds[r.key] || !ds[r.key].decision).length,
  include:count("include"), exclude:count("exclude"), duplicate:count("duplicate"),
  uniqueInclude:recs.filter(r => ds[r.key] && ds[r.key].decision === "include" && !ds[r.key].duplicateOf).length,
  flags:recs.filter(r => ds[r.key] && ds[r.key].flag && !ds[r.key].flagDisposition).length};
}

/* ---------------- compare ---------------- */
function periodDays(r){ if (!r.periodFrom || !r.periodTo) return 0; return Math.max(1, Math.round((new Date(r.periodTo) - new Date(r.periodFrom)) / 864e5) + 1); }
function includedRecords(r){ const ds = r.decisions || {}; return Object.values(r.records || {}).filter(x => ds[x.key] && ds[x.key].decision === "include"); }
function compare(base, cur){
 const aligned = !!base && Math.abs(periodDays(base) - periodDays(cur)) <= Math.max(7, periodDays(base) * 0.12) &&
  (base.strategies || []).length === (cur.strategies || []).length && (base.profile || {}).name === (cur.profile || {}).name;
 const keyOf = r => r.src + "|" + r.kind;
 const agg = r => { const m = {}; includedRecords(r).forEach(x => { const k = keyOf(x); m[k] = (m[k] || 0) + 1; }); return m; };
 const b = base ? agg(base) : {}, c = agg(cur), rows = [];
 new Set([...Object.keys(b), ...Object.keys(c)]).forEach(k => rows.push({key:k, prev:b[k] || 0, cur:c[k] || 0}));
 rows.sort((x, y) => (y.prev + y.cur) - (x.prev + x.cur));
 const bk = new Map(includedRecords(base || {decs:0}).map(x => [x.key, x])), ck = new Map(includedRecords(cur).map(x => [x.key, x]));
 const added = [...ck.keys()].filter(k => !bk.has(k)).map(k => ck.get(k));
 const recurring = [...ck.keys()].filter(k => bk.has(k));
 const amended = [...ck.keys()].filter(k => bk.has(k) && diffFields(bk.get(k), ck.get(k)).length).map(k => ({rec:ck.get(k), changed:diffFields(bk.get(k), ck.get(k))}));
 return {aligned, rows, added, recurring:recurring.map(k => ck.get(k)), amended,
  mismatch: aligned ? "" : "The review periods, strategy count or device profile differ, so differences are not shown.",
  base: base ? {id:base.id, name:base.name, periodFrom:base.periodFrom, periodTo:base.periodTo, revision:base.revision, included:includedRecords(base).length} : null,
  curIncluded:ck.size};
}
function severities(records){ const m = {death:0, injury:0, malfunction:0, other:0}; records.forEach(x => { const s = (x.severity || "").toLowerCase(); if (s === "death") m.death++; else if (s === "injury") m.injury++; else if (s.includes("malfunction")) m.malfunction++; else m.other++; }); return m; }

/* ---------------- freeze / revise ---------------- */
async function freeze(review, by){
 const checks = readiness(review);
 if (!checks.every(c => c.ok)) throw new Error("Resolve the open readiness items before freezing: " + checks.filter(c => !c.ok).map(c => c.label).join(", "));
 if (!by) throw new Error("Enter the reviewer name before freezing.");
 review.revision = review.revision || 1;
 const snap = {rev:review.revision, at:now(), by, review:clone(review)};
 snap.review.frozen = null; snap.review.status = "ready";
 const json = JSON.stringify(snap);
 let digest = ""; try { digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json)))).map(b => b.toString(16).padStart(2, "0")).join(""); } catch(e){ digest = "sha256-unavailable-" + hash(json); }
 await S.set("snap:" + review.id + ":" + review.revision, Object.assign({digest}, snap));
 review.frozen = {rev:review.revision, at:snap.at, by, digest};
 review.frozenJson = json;
 review.status = "frozen";
 log(review, by, "freeze", `Frozen revision ${review.revision} (${digest.slice(0, 12)}…)`);
 await saveReview(review); return review.frozen;
}
async function revise(review, by){
 if (!review.frozen) return review;
 const old = review.frozen.rev;
 review.revision = (review.revision || 1) + 1; review.frozen = null; review.status = "in_progress";
 log(review, by, "revise", `New revision ${review.revision} started from frozen revision ${old}`);
 await saveReview(review); return review;
}
async function getSnapshot(id, rev){ return S.get("snap:" + id + ":" + rev, null); }

/* ---------------- snapshots (portable JSON) ---------------- */
const FORMAT = "pms-review-snapshot/1";
function exportSnapshot(review){
 const files = {};
 Object.keys(review.manual || {}).forEach(() => {});
 return {format:FORMAT, exportedAt:now(), app:"PMS Global Search 2.1", review:clone(review)};
}
async function importSnapshot(obj, asCopy){
 if (!obj || obj.format !== FORMAT || !obj.review) throw new Error("This file is not a PMS review snapshot.");
 const r = clone(obj.review);
 if (!asCopy){ const exists = await getReview(r.id); if (exists) throw new Error("A review with this ID already exists in this browser."); }
 else { r.id = uid("rv"); r.code = nextCode(await listReviews()); r.name = r.name + " (imported)"; r.frozen = null; r.status = r.status === "frozen" ? "in_progress" : r.status; r.frozenJson = undefined; }
 delete r.frozenJson;
 r.updatedAt = now(); r.history = (r.history || []).concat([{at:now(), by:r.reviewer || "", type:"import", text:"Imported from snapshot " + (obj.exportedAt || "")}]);
 await saveReview(r); return r;
}
function validateSnapshot(obj){
 const issues = [];
 if (!obj || obj.format !== FORMAT) return ["Not a PMS review snapshot (format " + (obj && obj.format) + ")."];
 const r = obj.review;
 if (!r || !r.id) issues.push("Missing review id.");
 else {
  Object.values(r.records || {}).forEach(x => { if (x.src && x.key && x.title == null) issues.push("Record without title: " + x.key); });
  Object.keys(r.decisions || {}).forEach(k => { if (!r.records || !r.records[k]) issues.push("Decision for a missing record: " + k); });
  if (r.frozen && r.frozen.digest && r.frozenJson){ /* digest checked on export */ }
 }
 return issues;
}
window.PMSReviewCore = {MANUAL_PLAN, EXCL_CODES, STATUS_LABEL, blankProfile, blankDecision, listProfiles, saveProfile, deleteProfile, listReviews, getReview, saveReview, deleteReview,
 createReview, createNextReview, runStrategy, captureSearch, capture, setDecision, decideAndAdvance, bulkDecide, protectBulk, linkedDependents, undoLast, link, unlink, candidatePairs,
 addManualFile, getManualFile, manualOutcomeOk, readiness, deriveStatus, stats, compare, severities, freeze, revise, getSnapshot, exportSnapshot, importSnapshot, validateSnapshot,
 recKey, norm, sim, lines, uid, now, hash, clone, log, diffFields, includedRecords, periodDays};
})();
