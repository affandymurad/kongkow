import * as E from "./engine.js";
import { makeT, moodText, LANGS } from "./i18n.js";
import { reverseGeocode, searchPlaces, describeError } from "./nominatim.js";
import { renderShareCard, shareText, shareFileName, shareUrl } from "./share.js";

/* Parameter URL untuk uji:
 *   ?demo=1            data contoh (bukan data nyata) — dipakai saat server peta publik sedang penuh
 *   ?sim429=N&ra=3     N permintaan pertama dijawab 429 (Retry-After = ra detik) untuk melihat penanganannya
 */
const params = new URLSearchParams(location.search);
const DEMO = params.get("demo") === "1";
const SIM = parseInt(params.get("sim429") || "0", 10);
const SIM_RA = parseInt(params.get("ra") || "3", 10);
let fetchImpl;
if (DEMO) fetchImpl = E.makeDemoFetch();
if (SIM > 0) fetchImpl = E.makeFlakyFetch(SIM, SIM_RA, fetchImpl || ((...a) => fetch(...a)));

// Mode demo: jawaban Nominatim palsu agar pencarian dan reverse geocode bisa dicoba offline.
const demoNominatim = async (url) => {
  const u = new URL(url);
  if (u.pathname === "/search") {
    const q = u.searchParams.get("q");
    return new Response(JSON.stringify([{ display_name: `${q} (contoh), Bandung, Jawa Barat, Indonesia`, name: q, lat: "-6.9218", lon: "107.6071", address: { country_code: "id" } }]), { status: 200 });
  }
  return new Response(JSON.stringify({ display_name: "Jl. Contoh, Bandung", address: { road: "Jl. Contoh", suburb: "Kelurahan Contoh", city: "Bandung", state: "Jawa Barat", postcode: "40111", country: "Indonesia", country_code: "id" } }), { status: 200 });
};
const nomOpts = () => (DEMO ? { fetchImpl: demoNominatim } : {});

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const randSeed = () => 1000 + Math.floor(Math.random() * 9000);
const MAX_MOODS = 3;

/* ───────────── bahasa ───────────── */
let lang = (() => {
  const q = params.get("lang"); if (LANGS.includes(q)) return q;
  try { const v = localStorage.getItem("kk:lang"); if (LANGS.includes(v)) return v; } catch { /* abaikan */ }
  return String(navigator.language || "id").toLowerCase().startsWith("id") ? "id" : "en";
})();
let t = makeT(lang);
const langName = (code) => { try { return new Intl.DisplayNames([lang], { type: "language" }).of(code) || code; } catch { return code; } };

function applyStatic() {
  document.documentElement.lang = lang;
  document.title = t("doc.title");
  document.querySelectorAll("[data-i18n]").forEach((n) => { n.textContent = t(n.dataset.i18n); });
  document.querySelectorAll("[data-i18n-html]").forEach((n) => { n.innerHTML = t(n.dataset.i18nHtml); });
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
}

/* Hitung ulang skor dan undian dari data yang sudah dimuat (tanpa jaringan). Seed dan kunci 📌 dipertahankan. */
function reapply() {
  if (!state.places.length || !state.loc) return;
  state.scored = E.rank(state.places, ctxFor());
  const keep = state.scored.filter((p) => state.pinned.has(p.id));
  state.picked = E.pick(state.scored, { seed: state.seed, pinned: keep });
}

/* Hasil milik lokasi dan suasana tertentu. Saat lokasi berganti, buang semuanya supaya tidak ada sisa lokasi lama. */
function resetResults() {
  if (state.share) closeShare();
  abortCtl?.abort();
  Object.assign(state, { places: [], scored: [], picked: [], meta: null, error: null, log: [], limits: {} });
  state.pinned = new Set();
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  setPhase("build");
}

function setLang(l) {
  if (l === lang || !LANGS.includes(l)) return;
  lang = l; t = makeT(l);
  try { localStorage.setItem("kk:lang", l); } catch { /* abaikan */ }
  applyStatic();
  reapply(); // alasan skor ikut berganti bahasa; seed dan kunci tetap
  render();
  if (state.share) openShare(); // kartu gambar dibuat ulang dalam bahasa baru
}

const state = {
  phase: "build",           // build | loading | results | error
  loc: null,                // { lat, lon, name, detail? }
  gps: "idle",              // idle | loading | error
  geoResults: [], geoBusy: false, geoMsg: "", revMsg: "",
  moods: [], prefs: [], budget: "standar", radiusId: "near", openNow: false,
  places: [], scored: [], picked: [], pinned: new Set(), seed: 0, meta: null,
  log: [], limits: {}, error: null, share: null,
};
let abortCtl = null;

/* ───────────── utilitas UI ───────────── */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

function setPhase(p) {
  state.phase = p;
  document.body.dataset.phase = p;
}

function confetti(emojis) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const list = emojis.length ? emojis : ["🎉"];
  for (let i = 0; i < 22; i++) {
    const el = document.createElement("i");
    el.className = "confetti";
    el.textContent = list[i % list.length];
    el.style.left = `${Math.random() * 100}vw`;
    el.style.setProperty("--x", `${(Math.random() - .5) * 160}px`);
    el.style.setProperty("--r", `${(Math.random() - .5) * 900}deg`);
    el.style.setProperty("--d", `${1.4 + Math.random() * 1.2}s`);
    el.style.animationDelay = `${Math.random() * .35}s`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }
}

/* ───────────── panel pembangun ───────────── */

function ready() {
  if (!state.loc) return { ok: false, why: t("cta.needLoc") };
  if (!state.moods.length) return { ok: false, why: t("cta.needMood") };
  return { ok: true };
}

function renderBuilder() {
  const { loc } = state;
  const gpsLabel = state.gps === "loading" ? t("loc.gps.busy") : t("loc.gps");
  const r = ready();
  const cool = Math.min(...E.sourceHosts(state.loc?.cc || "").map((h) => E.coolRemaining(h)));

  $("#builder").innerHTML = `
    <div class="hero">
      <h1>${t("hero.h1")}</h1>
      <p>${esc(t("hero.p"))}</p>
    </div>

    <section class="panel" aria-labelledby="h-loc">
      <h2 class="panel-h" id="h-loc"><span class="step">1</span> ${esc(t("loc.h"))}</h2>
      <div class="loc-now ${loc ? "" : "empty"}">
        <span class="loc-ico">📍</span>
        <span style="min-width:0">${loc
          ? `<b>${esc(loc.name)}</b>${loc.detail ? `<small class="addr">${esc(loc.detail)}</small>` : ""}<small>${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}</small>`
          : `<b>${esc(t("loc.none"))}</b><small>${esc(t("loc.none.sub"))}</small>`}</span>
      </div>
      ${state.revMsg ? `<p class="hint" role="status">ℹ️ ${esc(state.revMsg)}</p>` : ""}
      <div class="row">
        <button class="btn dark" type="button" data-act="gps" ${state.gps === "loading" ? "disabled" : ""}>${gpsLabel}</button>
      </div>
      ${state.gps === "error" ? `<p class="hint" role="alert">⚠️ ${esc(t("loc.gps.err", { why: state.gpsMsg || t("loc.gps.fail") }))}</p>` : ""}
      <form class="search" data-form="geo" role="search">
        <label class="sr-only" for="q">${esc(t("loc.search.label"))}</label>
        <input id="q" name="q" type="search" placeholder="${esc(t("loc.search.ph"))}" autocomplete="off" enterkeyhint="search" />
        <button class="btn" type="submit" ${state.geoBusy ? "disabled" : ""}>${state.geoBusy ? "…" : esc(t("loc.search.btn"))}</button>
      </form>
      ${state.geoMsg ? `<p class="hint" role="status">${esc(state.geoMsg)}</p>` : ""}
      ${state.geoResults.length ? `<ul class="geo-list">${state.geoResults.map((g, i) =>
        `<li><button type="button" data-geo="${i}"><b>${esc(g.name)}</b><small>${esc(g.label)}</small></button></li>`).join("")}</ul>` : ""}
      <div class="presets" aria-label="${esc(t("loc.presets"))}">${E.PRESET_CITIES.map((c, i) =>
        `<button class="chip sm" type="button" data-city="${i}">${esc(c.name)}</button>`).join("")}</div>
    </section>

    <section class="panel" aria-labelledby="h-mood">
      <h2 class="panel-h" id="h-mood"><span class="step">2</span> ${esc(t("mood.h"))}</h2>
      <div class="mood-hint ${state.moods.length >= MAX_MOODS ? "full" : ""}" aria-live="polite">
        <span class="count">${esc(t("mood.count", { n: state.moods.length, max: MAX_MOODS }))}</span>
        <span class="txt">${esc(t("mood.hint", { max: MAX_MOODS }))}</span>
        <button class="reset" type="button" data-act="reset-moods" ${state.moods.length ? "" : "disabled"}>↺ ${esc(t("mood.reset"))}</button>
      </div>
      <div class="moods">${E.MOODS.map((m) => { const mt = moodText(m, lang); return `
        <button class="mood" type="button" data-mood="${m.id}" aria-pressed="${state.moods.includes(m.id)}">
          <span class="e" aria-hidden="true">${m.emoji}</span><b>${esc(mt.label)}</b><small>${esc(mt.desc)}</small>
        </button>`; }).join("")}</div>
    </section>

    <div class="cta-bar">
      <button class="cta" type="button" data-act="go" ${r.ok ? "" : "disabled"}>
        <span class="dice" aria-hidden="true">🎲</span> ${r.ok ? esc(state.picked.length ? t("cta.again") : t("cta.go")) : esc(r.why)}
      </button>
      ${cool > 0 ? `<p class="cta-hint">${esc(t("cta.cool", { s: Math.ceil(cool / 1000) }))}</p>` : ""}
      ${DEMO ? `<p class="cta-hint">${esc(t("cta.demo"))}</p>` : ""}
    </div>`;
}

/* ───────────── panel hasil ───────────── */

function renderEmpty() {
  return `
    <div class="empty-state">
      <h2>${esc(t("empty.h"))}</h2>
      <p>${esc(t("empty.p"))}</p>
      <div class="ghosts" aria-hidden="true">${["🍜", "🌳", "📸", "🎳", "☕", "🌙"].map((e) => `<div class="ghost">${e}</div>`).join("")}</div>
    </div>`;
}

function statusLine(e) {
  const h = esc(e.host || "");
  switch (e.type) {
    case "try": return { t: t("st.try", { h, a: e.attempt, m: e.max }), c: "" };
    case "rate-limit": return { t: t("st.rate", { h }), c: "warn" };
    case "retry-error": return { t: t("st.retry", { h, code: e.status ? ` (${e.status})` : "" }), c: "warn" };
    case "cooldown": return null; // ditampilkan sebagai kotak hitung mundur
    case "expand": return { t: t("st.expand"), c: "" };
    case "ok": return { t: t("st.ok", { h }), c: "ok" };
    default: return null;
  }
}

function renderLoading() {
  const lim = Object.values(state.limits).sort((a, b) => b.remainingMs - a.remainingMs)[0] || null;
  const secs = lim ? Math.ceil(lim.remainingMs / 1000) : 0;
  const pct = lim ? Math.round((1 - lim.remainingMs / lim.waitMs) * 100) : 0;
  return `
    <div class="state" role="status">
      <span class="dice-big" aria-hidden="true">🎲</span>
      <h2>${esc(t("load.h"))}</h2>
      <p>${esc(lim ? t("load.limit.p") : t("load.p"))}</p>
      ${lim ? `<div class="limit">
        <div class="ring" style="--p:${pct}"><span>${secs}</span></div>
        <b>${esc(t("load.limit.b", { s: secs }))}</b>
        <small>${esc(t("load.limit.s", { h: lim.host, a: lim.attempt, m: lim.max, c: lim.status }))}</small>
      </div>` : ""}
      ${state.log.length ? `<ul class="log" aria-label="${esc(t("load.log"))}">${state.log.slice(-5).map((l) => `<li class="${l.c}">${l.t}</li>`).join("")}</ul>` : ""}
      <div class="row"><button class="btn" type="button" data-act="cancel">${esc(t("load.cancel"))}</button></div>
    </div>`;
}

function renderError() {
  const e = state.error;
  const rate = e?.kind === "rate-limit";
  return `
    <div class="state" role="alert">
      <span style="font-size:3rem" aria-hidden="true">${rate ? "🚦" : "🛰️"}</span>
      <h2>${esc(rate ? t("err.rate.h") : t("err.down.h"))}</h2>
      <p>${esc(rate ? t("err.rate.p") : t("err.down.p"))}</p>
      <div class="row">
        <button class="btn accent" type="button" data-act="go">${esc(t("err.retry"))}</button>
        <button class="btn" type="button" data-act="edit">${esc(t("err.edit"))}</button>
      </div>
    </div>`;
}

function mapsLinks(p) {
  return {
    dir: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`,
    gmaps: `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`,
    src: p.src,
  };
}

function renderCard(p, i) {
  const { dir, gmaps, src } = mapsLinks(p);
  const tr = E.travelEstimate(p.dist);
  const tg = p.tags;
  const pay = E.paymentInfo(tg);
  const addr = E.addressLine(tg);
  const web = tg.website || tg["contact:website"];
  const tel = tg.phone || tg["contact:phone"];
  const free = p.typeKey && ["leisure=park", "leisure=garden", "natural=beach", "natural=peak", "tourism=viewpoint", "tourism=artwork"].includes(p.typeKey);
  const os = p.os;
  const openChip = os.open === true ? `<li class="fact open">${esc(os.closes ? t("card.open", { t: os.closes }) : t("card.open24"))}</li>`
    : os.open === false ? `<li class="fact shut">${esc(t("card.closed"))}</li>` : "";
  const chance = p.pinned ? t("card.pinned") : t("card.chance", { p: Math.max(1, Math.round(p.chance * 100)) });
  return `
    <li class="card tone-${p.type.group} ${p.pinned || state.pinned.has(p.id) ? "pinned" : ""}" data-card="${esc(p.id)}" style="--i:${i}">
      <div class="card-top">
        <span class="num" aria-label="${esc(t("card.no", { n: i + 1 }))}">${i + 1}</span>
        <span class="emo" aria-hidden="true">${p.type.emoji}</span>
        <button class="pin" type="button" data-pin="${esc(p.id)}" aria-pressed="${state.pinned.has(p.id)}" aria-label="${esc(t("card.pin.aria", { name: p.name }))}" title="${esc(t("card.pin.title"))}">📌</button>
      </div>
      ${tg.image ? `<img class="thumb" src="${esc(tg.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}
      <h3>${esc(p.name)}</h3>
      <p class="sub">${esc(p.type.label)}${tg.cuisine ? ` · ${esc(tg.cuisine.split(";")[0].replace(/_/g, " "))}` : ""}${addr ? ` · ${esc(addr)}` : ""}</p>
      <ul class="facts">
        <li class="fact">${p.approx ? "📌 ±" : "📍 "}${E.formatDistance(p.dist)}</li>
        <li class="fact">${tr.emoji} ±${tr.minutes} ${esc(t("card.min"))}</li>
        ${openChip}
        ${free ? `<li class="fact free">${esc(t("card.free"))}</li>` : ""}
      </ul>
      ${(p.matched || []).length ? `<ul class="moodtags">${p.matched.map((id) => { const m = E.MOODS.find((x) => x.id === id); return m ? `<li>${m.emoji} ${esc(moodText(m, lang).label)}</li>` : ""; }).join("")}</ul>` : ""}
      ${tg.description ? `<p class="desc">${esc(tg.description)}</p>` : ""}
      <div class="match" aria-label="${esc(t("card.match.aria", { m: p.match }))}">
        <div class="bar"><i style="--w:${p.match}%"></i></div>
        <span>${esc(t("card.match", { m: p.match, c: chance }))}</span>
      </div>
      <p class="kv">
        ${pay.length ? `<span><b>${esc(t("card.pay"))}:</b> ${esc(pay.join(" · "))}</span>` : ""}
        ${tg.price ? `<span><b>${esc(t("card.price"))}:</b> ${esc(tg.price)}</span>` : ""}
        ${tg.opening_hours && os.open === null ? `<span><b>${esc(t("card.hours"))}:</b> ${esc(tg.opening_hours)}</span>` : ""}
      </p>
      <div class="why">
        <p class="why-h">${esc(t("card.why"))}</p>
        <ul>${p.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      </div>
      <div class="actions">
        <a class="btn dark small" href="${esc(dir)}" target="_blank" rel="noreferrer">${esc(t("card.route"))}</a>
        <a class="btn small" href="${esc(gmaps)}" target="_blank" rel="noreferrer">${esc(t("card.gmaps"))}</a>
        ${src?.url ? `<a class="btn small" href="${esc(src.url)}" target="_blank" rel="noreferrer">${src.label === "Wikidata" ? "🧩" : "📖"} ${esc(src.label)}</a>` : ""}
        ${web ? `<a class="btn small" href="${esc(web)}" target="_blank" rel="noreferrer noopener">${esc(t("card.site"))}</a>` : ""}
        ${tel ? `<a class="btn small" href="tel:${esc(tel.replace(/[^+\d]/g, ""))}">📞</a>` : ""}
      </div>
    </li>`;
}

const TONE_FILL = { food: "#ffc3a6", cafe: "#ffe08a", sweet: "#f9c6da", night: "#dccbf7", play: "#b8dcf6", culture: "#f2d9a6", calm: "#bfe6cc", nature: "#c9e9a8", view: "#a9e0e0", shop: "#f7bfe9" };

function renderRadar() {
  const R = state.meta.radius;
  const C = 110, rad = 92;
  const rings = [1 / 3, 2 / 3, 1].map((f) => `<circle class="ring" cx="${C}" cy="${C}" r="${rad * f}"/>`).join("");
  const labels = [1 / 3, 2 / 3, 1].map((f) => `<text x="${C + 3}" y="${C - rad * f + 9}">${E.formatDistance(R * f)}</text>`).join("");
  const dots = state.picked.map((p, i) => {
    const r = Math.min(p.dist / R, 1) * rad;
    const th = (p.bearing * Math.PI) / 180;
    const x = C + r * Math.sin(th), y = C - r * Math.cos(th);
    return `<g class="dot" data-dot="${esc(p.id)}" tabindex="0" role="link" aria-label="${i + 1}. ${esc(p.name)}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${TONE_FILL[p.type.group] || "#ffe08a"}"/><text x="${x.toFixed(1)}" y="${y.toFixed(1)}">${i + 1}</text></g>`;
  }).join("");
  return `
    <div class="radar">
      <svg viewBox="0 0 220 220" role="img" aria-label="${esc(t("radar.aria"))}">
        ${rings}<line class="axis" x1="${C}" y1="${C - rad}" x2="${C}" y2="${C + rad}"/><line class="axis" x1="${C - rad}" y1="${C}" x2="${C + rad}" y2="${C}"/>
        <text x="${C}" y="9" text-anchor="middle">${esc(t("radar.n"))}</text>${labels}${dots}
        <text class="me" x="${C}" y="${C}">🧍</text>
      </svg>
      <p class="cap">${esc(t("radar.cap"))}</p>
    </div>`;
}

function renderResults() {
  const { meta, picked, scored } = state;
  const src = meta.source === "network" ? `<li class="meta ok">${esc(t("meta.fresh"))}</li>`
    : meta.source === "cache" ? `<li class="meta ok">${esc(t("meta.cache", { m: Math.max(1, Math.round(meta.ageMs / 60000)) }))}</li>`
    : `<li class="meta warn">${esc(t("meta.stale", { h: Math.max(1, Math.round(meta.ageMs / 3600000)) }))}</li>`;
  const metas = [
    DEMO ? `<li class="meta warn">${esc(t("meta.demo"))}</li>` : src,
    `<li class="meta">${esc(t("meta.scanned", { n: state.places.length, c: scored.length }))}</li>`,
    `<li class="meta">${esc(t("meta.roll", { s: state.seed }))}</li>`,
    meta.hosts ? `<li class="meta">${esc(t("meta.edition", { l: meta.hosts.map((h) => langName(h.split(".")[0])).join(" + ") }))}</li>` : "",
    meta.counts?.wikivoyage != null ? `<li class="meta">${esc(t("meta.counts", { w: meta.counts.wikivoyage, d: meta.counts.wikidata }))}</li>` : "",
    ...(meta.warnings || []).map((w) => `<li class="meta warn">${esc(t("meta.warn", { s: w.source }))}</li>`),
    meta.expanded ? `<li class="meta warn">${esc(t("meta.expanded", { r: E.formatDistance(meta.radius) }))}</li>` : "",
  ].join("");

  if (!picked.length) {
    return `<div class="state"><span style="font-size:3rem" aria-hidden="true">🫥</span><h2>${esc(t("none.h"))}</h2>
      <p>${esc(t("none.p", { n: state.places.length }))}</p>
      <div class="row"><button class="btn accent" type="button" data-act="edit">${esc(t("err.edit"))}</button></div></div>`;
  }
  const short = picked.length < 6 ? `<div class="note">${t("short", { n: picked.length })}</div>` : "";
  const moodNames = E.MOODS.filter((m) => state.moods.includes(m.id)).map((m) => `${m.emoji} ${moodText(m, lang).label}`).join(" + ");

  return `
    <div class="res-head">
      <div>
        <h2>${esc(t("res.h", { n: picked.length }))}</h2>
        <p>${esc(state.loc.name)} · ${esc(moodNames)}</p>
      </div>
      <div class="res-actions">
        <button class="btn accent" type="button" data-act="reroll">${esc(t("res.reroll"))}</button>
        <button class="btn" type="button" data-act="share">${esc(t("share.btn"))}</button>
      </div>
    </div>
    <ul class="metas">${metas}</ul>
    <div class="top-row">
      <div class="note">${t("res.how")}</div>
      ${renderRadar()}
    </div>
    ${short}
    <ol class="cards">${picked.map(renderCard).join("")}</ol>`;
}

function renderResultsPane() {
  const el = $("#results");
  if (state.phase === "loading") el.innerHTML = renderLoading();
  else if (state.phase === "error") el.innerHTML = renderError();
  else if (state.phase === "results") el.innerHTML = renderResults();
  else el.innerHTML = state.picked.length ? renderResults() : renderEmpty();
}

function render() {
  renderBuilder();
  renderResultsPane();
}

/* ───────────── aksi ───────────── */

function ctxFor() {
  const r = E.RADII.find((x) => x.id === state.radiusId);
  return { lat: state.loc.lat, lon: state.loc.lon, lang, radius: state.meta?.radius ?? r.m, moods: state.moods, prefs: state.prefs, budget: state.budget, openNow: state.openNow };
}

function updateHash() {
  const s = { ...state.loc, name: state.loc.name, moods: state.moods, prefs: state.prefs, budget: state.budget, radiusId: state.radiusId, openNow: state.openNow, seed: state.seed };
  history.replaceState(null, "", `${location.pathname}${location.search}#${E.encodeState(s)}`);
}

function repick({ newSeed }) {
  if (newSeed) state.seed = randSeed();
  const keep = state.picked.filter((p) => state.pinned.has(p.id));
  state.picked = E.pick(state.scored, { seed: state.seed, pinned: keep });
}

function onStatus(e) {
  if (e.type === "cooldown") {
    if (e.remainingMs > 0) state.limits[e.host] = e; else delete state.limits[e.host];
  } else if (e.type === "try" || e.type === "ok") {
    delete state.limits[e.host];
  }
  const line = statusLine(e);
  if (line && state.log.at(-1)?.t !== line.t) state.log.push(line);
  if (state.phase === "loading") $("#results").innerHTML = renderLoading();
}

async function search(seed) {
  if (!ready().ok) return;
  abortCtl?.abort();
  abortCtl = new AbortController();
  state.log = []; state.limits = {}; state.error = null; state.pinned = new Set();
  const r = E.RADII.find((x) => x.id === state.radiusId);
  state.meta = null;
  setPhase("loading");
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
  try {
    const res = await E.fetchPlaces({
      lat: state.loc.lat, lon: state.loc.lon, cc: state.loc.cc, radius: r.m, moods: state.moods,
      onStatus, signal: abortCtl.signal, fetchImpl, useCache: !DEMO, demo: DEMO,
    });
    state.places = res.places;
    state.meta = res.meta;
    state.scored = E.rank(res.places, ctxFor());
    state.seed = seed || randSeed();
    state.picked = E.pick(state.scored, { seed: state.seed });
    setPhase("results");
    updateHash();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
    confetti(state.picked.map((p) => p.type.emoji));
  } catch (e) {
    if (e.kind === "aborted") { setPhase("build"); render(); return; }
    console.error("[kongkow]", e);
    state.error = e;
    setPhase("error");
    render();
  }
}

function setLoc(loc) {
  resetResults();
  state.loc = loc;
  state.geoResults = []; state.geoMsg = ""; state.revMsg = "";
  render();
  toast(`📍 ${loc.name}`);
}

/* GPS bertahap: cepat dulu (jaringan/Wi-Fi, boleh cache 10 menit), baru akurasi tinggi bila gagal. Ditolak = berhenti. */
const getPos = (opts) => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, opts));
async function locate(stillWanted) {
  try {
    return await getPos({ enableHighAccuracy: false, timeout: 8000, maximumAge: 10 * 60 * 1000 });
  } catch (e) {
    if (e.code === 1 || !stillWanted()) throw e; // ditolak, atau pengguna sudah memilih lokasi lain
    return await getPos({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }
}

let revCtl = null, geoCtl = null, gpsSeq = 0;

/* Pengguna memilih lokasi lain (kota cepat / hasil pencarian) selagi GPS masih mencari:
 * hentikan progress "Pakai lokasiku" dan abaikan hasil GPS yang datang belakangan. */
function cancelGps() {
  gpsSeq++;
  revCtl?.abort();
  state.gps = "idle";
  state.gpsMsg = "";
}

async function useGps() {
  if (!navigator.geolocation) { state.gps = "error"; state.gpsMsg = t("loc.gps.unsupported"); render(); return; }
  const seq = ++gpsSeq;
  const current = () => seq === gpsSeq;
  state.gps = "loading"; render();
  let pos;
  try {
    pos = await locate(current);
  } catch (err) {
    if (!current()) return; // dibatalkan: jangan timpa tampilan lokasi yang sudah dipilih
    state.gps = "error";
    state.gpsMsg = err.code === 1 ? t("loc.gps.denied") : err.code === 3 ? t("loc.gps.timeout") : t("loc.gps.fail");
    render();
    return;
  }
  if (!current()) return;
  const { latitude: lat, longitude: lon } = pos.coords;
  state.gps = "idle";
  setLoc({ lat, lon, name: t("loc.me") });

  // Koordinat → alamat. Gagal bukan akhir dunia: koordinat sudah cukup untuk mencari, hanya labelnya yang generik.
  revCtl?.abort();
  revCtl = new AbortController();
  try {
    const rg = await reverseGeocode(lat, lon, lang, { ...nomOpts(), signal: revCtl.signal });
    if (current() && state.loc && state.loc.lat === lat) {
      state.loc = { ...state.loc, name: rg.name || t("loc.me"), detail: rg.detail, cc: rg.cc };
      renderBuilder();
    }
  } catch (e) {
    const kind = describeError(e);
    if (kind === "aborted" || !current()) return;
    state.revMsg = t(kind === "rate-limit" ? "loc.rev.rate" : kind === "network" ? "loc.rev.network" : kind === "not-found" ? "loc.rev.notfound" : "loc.rev.fail");
    renderBuilder();
  }
}

async function geoSearch(q) {
  geoCtl?.abort(); // permintaan pencarian lama dibatalkan
  geoCtl = new AbortController();
  const ctl = geoCtl;
  state.geoBusy = true; state.geoMsg = t("loc.search.busy"); state.geoResults = [];
  renderBuilder();
  const input = $("#q"); if (input) input.value = q;
  try {
    const res = await searchPlaces(q, lang, {
      ...nomOpts(), signal: ctl.signal,
      onStatus: (e) => {
        if (e.type === "cooldown") { state.geoMsg = t("loc.search.wait", { s: Math.ceil(e.remainingMs / 1000) }); const h = $(".search + .hint"); if (h) h.textContent = state.geoMsg; }
      },
    });
    state.geoResults = res;
    state.geoMsg = res.length ? "" : t("loc.search.none");
  } catch (e) {
    const kind = describeError(e);
    if (kind === "aborted") return; // digantikan pencarian yang lebih baru
    state.geoMsg = t(kind === "rate-limit" ? "loc.search.rate" : kind === "network" ? "loc.search.network" : "loc.search.fail");
  }
  if (ctl !== geoCtl) return;
  state.geoBusy = false;
  renderBuilder();
  const i2 = $("#q"); if (i2) i2.value = q;
}

/* ───────────── kartu bagikan (gambar) ───────────── */

let shareSeq = 0, shareOpener = null;

async function openShare() {
  if (!state.picked.length || !state.loc) return;
  const seq = ++shareSeq;
  shareOpener = shareOpener || document.activeElement;
  state.share = { status: "busy" };
  renderModal();
  try {
    const url = shareUrl(location.hash); // alamat situs asli + hash (lokasi, suasana, seed)
    const moods = E.MOODS.filter((m) => state.moods.includes(m.id)).map((m) => ({ emoji: m.emoji, label: moodText(m, lang).label }));
    const { blob, hasQr } = await renderShareCard({ picked: state.picked, locName: state.loc.name, moods, t, seed: state.seed, url });
    if (seq !== shareSeq) return; // ditutup atau diganti selagi menggambar
    const name = shareFileName(state.loc.name, state.seed);
    const file = new File([blob], name, { type: "image/png" });
    if (state.share?.objectUrl) URL.revokeObjectURL(state.share.objectUrl);
    state.share = {
      status: "ready", blob, file, name, hasQr, url, objectUrl: URL.createObjectURL(blob),
      canNative: !!(navigator.canShare && navigator.canShare({ files: [file] })),
      text: shareText({ t, locName: state.loc.name, picked: state.picked, url }),
    };
  } catch (e) {
    console.error("[kongkow] share", e);
    if (seq !== shareSeq) return;
    state.share = { status: "error" };
  }
  renderModal();
}

function closeShare() {
  shareSeq++;
  if (state.share?.objectUrl) URL.revokeObjectURL(state.share.objectUrl);
  state.share = null;
  renderModal();
  try { shareOpener?.focus?.(); } catch { /* abaikan */ }
  shareOpener = null;
}

function renderModal() {
  const root = $("#modal");
  const sh = state.share;
  document.body.classList.toggle("modal-open", !!sh);
  if (!sh) { root.innerHTML = ""; return; }
  const ready = sh.status === "ready";
  const preview = sh.status === "busy"
    ? `<div class="preview busy" role="status"><span class="dice-big" aria-hidden="true">🎲</span><p>${esc(t("share.busy"))}</p></div>`
    : sh.status === "error"
      ? `<div class="preview busy" role="alert"><span style="font-size:3rem" aria-hidden="true">🫠</span><p>${esc(t("share.fail"))}</p><button class="btn small" type="button" data-act="share-retry">${esc(t("err.retry"))}</button></div>`
      : `<div class="preview"><img src="${esc(sh.objectUrl)}" alt="${esc(t("share.alt"))}" /></div>`;
  const wa = ready && !sh.canNative ? `<a class="btn" href="https://wa.me/?text=${encodeURIComponent(sh.text)}" target="_blank" rel="noreferrer">${esc(t("share.wa"))}</a>` : "";
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="m-h">
        <div class="modal-head">
          <h2 id="m-h">${esc(t("share.title"))}</h2>
          <button class="x" type="button" data-act="share-close" aria-label="${esc(t("share.close"))}">✕</button>
        </div>
        <div class="modal-body">
          ${preview}
          <div class="modal-side">
            <div class="modal-actions">
              <button class="btn dark" type="button" data-act="share-save" ${ready ? "" : "disabled"}>${esc(t("share.save"))}</button>
              <button class="btn" type="button" data-act="share-copy" ${ready ? "" : "disabled"}>${esc(t("share.copy"))}</button>
              ${ready && sh.canNative ? `<button class="btn accent" type="button" data-act="share-native">${esc(t("share.native"))}</button>` : ""}
              ${wa}
              <button class="btn" type="button" data-act="share-link" ${ready ? "" : "disabled"}>${esc(t("share.link"))}</button>
            </div>
            <p class="hint">${esc(ready && !sh.hasQr ? t("share.noqr") : t("share.hint"))}</p>
            ${ready ? `<p class="qr-url"><b>${esc(t("share.url"))}</b><a href="${esc(sh.url)}" target="_blank" rel="noopener">${esc(sh.url)}</a></p>` : ""}
          </div>
        </div>
      </div>
    </div>`;
  root.querySelector(".x")?.focus();
}

async function shareAction(act) {
  const sh = state.share;
  if (act === "share-close") return closeShare();
  if (act === "share-retry") return openShare();
  if (!sh || sh.status !== "ready") return;
  if (act === "share-save") {
    const a = document.createElement("a");
    a.href = sh.objectUrl; a.download = sh.name;
    document.body.appendChild(a); a.click(); a.remove();
    toast(t("toast.saved"));
  } else if (act === "share-copy") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": sh.blob })]);
      toast(t("toast.imgcopied"));
    } catch { toast(t("toast.imgfail")); }
  } else if (act === "share-native") {
    try { await navigator.share({ files: [sh.file], title: t("doc.title"), text: sh.text, url: sh.url }); }
    catch (e) { if (e?.name !== "AbortError") toast(t("toast.imgfail")); }
  } else if (act === "share-link") {
    navigator.clipboard?.writeText(sh.url).then(() => toast(t("toast.copied")), () => toast(t("toast.copyfail")));
  }
}

function toggleMood(id) {
  const has = state.moods.includes(id);
  if (has) state.moods = state.moods.filter((m) => m !== id);
  else if (id === "acak") state.moods = ["acak"];
  else {
    state.moods = state.moods.filter((m) => m !== "acak");
    if (state.moods.length >= MAX_MOODS) { toast(t("mood.max", { max: MAX_MOODS })); return; }
    state.moods.push(id);
  }
  if (state.picked.length || state.places.length) {
    if (!state.moods.length) resetResults();
    else { reapply(); if (state.phase === "results") updateHash(); }
    render();
    return;
  }
  renderBuilder();
}

document.addEventListener("click", (ev) => {
  if (ev.target.classList?.contains("modal-backdrop")) return closeShare();
  const btn = ev.target.closest("button, [data-dot]");
  if (!btn) return;
  const d = btn.dataset;
  if (d.act?.startsWith("share-")) return shareAction(d.act);
  if (d.lang) return setLang(d.lang);
  if (d.mood) return toggleMood(d.mood);
  if (d.radius) { state.radiusId = d.radius; return renderBuilder(); }
  if (d.budget) { state.budget = d.budget; return renderBuilder(); }
  if (d.pref) { state.prefs = state.prefs.includes(d.pref) ? state.prefs.filter((p) => p !== d.pref) : [...state.prefs, d.pref]; return renderBuilder(); }
  if (d.city !== undefined) { cancelGps(); return setLoc({ ...E.PRESET_CITIES[+d.city] }); }
  if (d.geo !== undefined) { const g = state.geoResults[+d.geo]; cancelGps(); return setLoc({ lat: g.lat, lon: g.lon, name: g.name, cc: g.cc, detail: g.label }); }
  if (d.pin) {
    state.pinned.has(d.pin) ? state.pinned.delete(d.pin) : state.pinned.add(d.pin);
    const card = btn.closest(".card");
    btn.setAttribute("aria-pressed", String(state.pinned.has(d.pin)));
    card?.classList.toggle("pinned", state.pinned.has(d.pin));
    toast(state.pinned.has(d.pin) ? t("toast.pin") : t("toast.unpin"));
    return;
  }
  if (d.dot) {
    const card = document.querySelector(`[data-card="${CSS.escape(d.dot)}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  switch (d.act) {
    case "reset-moods":
      state.moods = [];
      if (state.picked.length || state.places.length) resetResults();
      render();
      return;
    case "gps": return useGps();
    case "open": state.openNow = !state.openNow; return renderBuilder();
    case "go": return search();
    case "cancel": abortCtl?.abort(); return;
    case "edit": setPhase("build"); render(); window.scrollTo({ top: 0 }); return;
    case "reroll": {
      repick({ newSeed: true });
      updateHash();
      $("#results").innerHTML = renderResults();
      confetti(state.picked.map((p) => p.type.emoji).slice(0, 3));
      return;
    }
    case "share": return openShare();
  }
});

document.addEventListener("submit", (ev) => {
  const f = ev.target.closest("[data-form='geo']");
  if (!f) return;
  ev.preventDefault();
  const q = new FormData(f).get("q")?.toString().trim();
  if (q) geoSearch(q);
});

document.addEventListener("keydown", (ev) => {
  if (state.share) {
    if (ev.key === "Escape") { ev.preventDefault(); return closeShare(); }
    if (ev.key === "Tab") {
      const f = [...document.querySelectorAll("#modal button:not([disabled]), #modal a[href]")];
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  }
  if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches?.("[data-dot]")) {
    ev.preventDefault();
    ev.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});

document.addEventListener("mouseover", (ev) => {
  const dot = ev.target.closest?.("[data-dot]"), card = ev.target.closest?.("[data-card]");
  document.querySelectorAll(".hl").forEach((n) => n.classList.remove("hl"));
  const id = dot?.dataset.dot || card?.dataset.card;
  if (!id) return;
  document.querySelector(`[data-dot="${CSS.escape(id)}"]`)?.classList.add("hl");
  document.querySelector(`[data-card="${CSS.escape(id)}"]`)?.classList.add("hl");
});

$("#edit-btn").addEventListener("click", () => { setPhase("build"); render(); window.scrollTo({ top: 0 }); });

/* ───────────── mulai: pulihkan dari tautan bila ada ───────────── */

applyStatic();
const shared = E.decodeState(location.hash);
if (shared) {
  state.loc = { lat: shared.lat, lon: shared.lon, name: shared.name };
  Object.assign(state, { moods: shared.moods, prefs: shared.prefs, budget: shared.budget, radiusId: shared.radiusId, openNow: shared.openNow });
  render();
  search(shared.seed);
} else {
  render();
}
