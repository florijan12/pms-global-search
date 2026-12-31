/* PMS Global Search 2.1 — review storage.
   IndexedDB key/value store with a localStorage fallback, plus a store-only ZIP writer. */
(function(){
"use strict";
const DB = "pms_reviews", VER = 1, PREFIX = "pmsr1:";
let dbp = null, useIdb = typeof indexedDB !== "undefined";

function open(){
 if (!dbp) dbp = new Promise((res, rej) => {
  let rq;
  try { rq = indexedDB.open(DB, VER); } catch(e){ rej(e); return; }
  rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv"); };
  rq.onsuccess = () => res(rq.result);
  rq.onerror = () => rej(rq.error || new Error("Could not open review storage"));
  rq.onblocked = () => rej(new Error("Review storage is blocked by another tab. Close other tabs and reload."));
 });
 return dbp;
}
function tx(mode, fn){
 return open().then(db => new Promise((res, rej) => {
  let t;
  try { t = db.transaction("kv", mode); } catch(e){ rej(e); return; }
  const rq = fn(t.objectStore("kv"));
  t.oncomplete = () => res(rq ? rq.result : undefined);
  t.onerror = () => rej(t.error || new Error("Storage error"));
  t.onabort = () => rej(t.error || new Error("Storage is full or was interrupted — export a backup and free space."));
 })).catch(e => { if (!useIdb) throw e; throw new Error(e && e.name === "QuotaExceededError" ? "Browser storage is full. Export a snapshot and remove old reviews." : (e.message || "Storage error")); });
}
const ls = {
 get(k){ const v = localStorage.getItem(PREFIX + k); return v == null ? undefined : JSON.parse(v); },
 set(k, v){ try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); } catch(e){ throw new Error("Browser storage is full (localStorage fallback). Export a snapshot and remove old reviews."); } },
 del(k){ localStorage.removeItem(PREFIX + k); },
 keys(){ const out = []; for (let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length)); } return out; }
};
async function idbGet(k){ return tx("readonly", s => s.get(k)).then(v => v === undefined ? undefined : v); }
const api = {
 async get(k, def){ try { const v = useIdb ? await idbGet(k) : ls.get(k); return v === undefined ? def : v; } catch(e){ return def; } },
 async set(k, v){
  if (useIdb){
   try { return await tx("readwrite", s => s.put(v, k)); }
   catch(e){ if (e && /blocked|not supported|InvalidState/i.test(e.message || "")) useIdb = false; else throw e; }
  }
  ls.set(k, v);
 },
 async del(k){
  if (useIdb){ try { await tx("readwrite", s => s.delete(k)); return; } catch(e){ /* fall through */ } }
  ls.del(k);
 },
 async keys(prefix){
  let ks;
  if (useIdb){ try { ks = await tx("readonly", s => s.getAllKeys()); } catch(e){ ks = ls.keys(); } } else ks = ls.keys();
  return (ks || []).map(String).filter(k => !prefix || k.startsWith(prefix)).sort();
 },
 async list(prefix){ const out = []; for (const k of await api.keys(prefix)){ const v = await api.get(k); if (v !== undefined) out.push(v); } return out; },
 backend(){ return useIdb ? "IndexedDB" : "localStorage (limited space)"; }
};

/* ---------- store-only ZIP writer (UTF-8 names) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8){ let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
const enc = new TextEncoder();
function makeZip(files){
 const parts = [], central = []; let offset = 0;
 const now = new Date(), dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF, dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
 for (const f of files){
  const name = enc.encode(f.name), data = typeof f.data === "string" ? enc.encode(f.data) : f.data, crc = crc32(data);
  const lh = new DataView(new ArrayBuffer(30));
  lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
  lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
  lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
  parts.push(new Uint8Array(lh.buffer), name, data);
  const ch = new DataView(new ArrayBuffer(46));
  ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
  ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
  ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
  central.push(new Uint8Array(ch.buffer), name);
  offset += 30 + name.length + data.length;
 }
 let cdSize = 0; central.forEach(c => cdSize += c.length);
 const eocd = new DataView(new ArrayBuffer(22));
 eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, files.length, true); eocd.setUint16(10, files.length, true); eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true);
 const out = new Uint8Array(offset + cdSize + 22); let p = 0;
 for (const part of parts.concat(central, [new Uint8Array(eocd.buffer)])){ out.set(part, p); p += part.length; }
 return out;
}
function download(name, blob){
 const a = document.createElement("a"), url = URL.createObjectURL(blob);
 a.href = url; a.download = name; document.body.appendChild(a); a.click();
 setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 800);
}
window.PMSReviewStore = Object.assign(api, { makeZip, download, crc32 });
})();
