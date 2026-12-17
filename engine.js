/* Kongkow — mesin tanpa AI.
 * Sumber data: Wikivoyage + Wikidata (API Wikimedia, cara kerja megacity); Nominatim hanya untuk mencari nama lokasi.
 * Pemilihan tempat: skor deterministik + pengambilan sampel berbobot (seed), bukan LLM.
 * Modul ini tidak menyentuh DOM, jadi bisa diuji di Node (lihat test.mjs).
 */

import { REASONS, typeLabel, moodText } from "./i18n.js";
import { store, NODE_INIT, resilientFetch, UpstreamError, coolRemaining } from "./net.js";
import { detectCountry } from "./nominatim.js";

// Lapisan jaringan (fetch tahan 429, cooldown) dan Nominatim dipisah; diekspor ulang agar API engine tetap sama.
export * from "./net.js";
export { detectCountry, reverseGeocode, searchPlaces, describeError, makeThrottle, clearNominatimCache, config as nominatimConfig, buildLocationParts, areaName, detailLine, AddressNotFoundError } from "./nominatim.js";

/* ───────────────────────── Jenis tempat & suasana ───────────────────────── */

export const TYPES = {
  "amenity=place_of_worship":  { label: "Tempat ibadah",   emoji: "🕌", group: "culture" },
  "amenity=restaurant":        { label: "Restoran",        emoji: "🍽️", group: "food" },
  "amenity=cafe":              { label: "Kafe",            emoji: "☕",  group: "cafe" },
  "amenity=fast_food":         { label: "Makanan cepat",   emoji: "🍟", group: "food" },
  "amenity=food_court":        { label: "Food court",      emoji: "🍱", group: "food" },
  "amenity=ice_cream":         { label: "Es krim",         emoji: "🍦", group: "sweet" },
  "shop=bakery":               { label: "Toko roti",       emoji: "🥐", group: "sweet" },
  "amenity=bar":               { label: "Bar",             emoji: "🍸", group: "night" },
  "amenity=pub":               { label: "Pub",             emoji: "🍺", group: "night" },
  "amenity=nightclub":         { label: "Klub malam",      emoji: "🪩", group: "night" },
  "amenity=cinema":            { label: "Bioskop",         emoji: "🎬", group: "play" },
  "amenity=karaoke_box":       { label: "Karaoke",         emoji: "🎤", group: "play" },
  "amenity=theatre":           { label: "Teater",          emoji: "🎭", group: "culture" },
  "amenity=arts_centre":       { label: "Pusat seni",      emoji: "🎨", group: "culture" },
  "amenity=library":           { label: "Perpustakaan",    emoji: "📖", group: "calm" },
  "amenity=coworking_space":   { label: "Coworking",       emoji: "💻", group: "calm" },
  "office=coworking":          { label: "Coworking",       emoji: "💻", group: "calm" },
  "amenity=marketplace":       { label: "Pasar",           emoji: "🧺", group: "shop" },
  "amenity=spa":               { label: "Spa",             emoji: "💆", group: "calm" },
  "shop=massage":              { label: "Pijat",           emoji: "💆", group: "calm" },
  "leisure=park":              { label: "Taman",           emoji: "🌳", group: "nature" },
  "leisure=garden":            { label: "Taman",           emoji: "🌷", group: "nature" },
  "leisure=nature_reserve":    { label: "Cagar alam",      emoji: "🌿", group: "nature" },
  "leisure=playground":        { label: "Taman bermain",   emoji: "🛝", group: "play" },
  "leisure=bowling_alley":     { label: "Bowling",         emoji: "🎳", group: "play" },
  "leisure=escape_game":       { label: "Escape room",     emoji: "🗝️", group: "play" },
  "leisure=amusement_arcade":  { label: "Arcade",          emoji: "🕹️", group: "play" },
  "leisure=sports_centre":     { label: "Pusat olahraga",  emoji: "🏸", group: "play" },
  "leisure=water_park":        { label: "Waterpark",       emoji: "🌊", group: "play" },
  "natural=beach":             { label: "Pantai",          emoji: "🏖️", group: "nature" },
  "natural=peak":              { label: "Puncak",          emoji: "⛰️", group: "nature" },
  "tourism=viewpoint":         { label: "Titik pandang",   emoji: "🌄", group: "view" },
  "tourism=attraction":        { label: "Atraksi",         emoji: "🎡", group: "view" },
  "tourism=museum":            { label: "Museum",          emoji: "🏛️", group: "culture" },
  "tourism=gallery":           { label: "Galeri",          emoji: "🖼️", group: "culture" },
  "tourism=artwork":           { label: "Karya seni",      emoji: "🎨", group: "view" },
  "tourism=zoo":               { label: "Kebun binatang",  emoji: "🦒", group: "play" },
  "tourism=aquarium":          { label: "Akuarium",        emoji: "🐠", group: "play" },
  "tourism=theme_park":        { label: "Taman hiburan",   emoji: "🎢", group: "play" },
  "historic=monument":         { label: "Monumen",         emoji: "🗿", group: "culture" },
  "historic=castle":           { label: "Situs sejarah",   emoji: "🏯", group: "culture" },
  "historic=fort":             { label: "Benteng",         emoji: "🏰", group: "culture" },
  "historic=archaeological_site": { label: "Situs arkeologi", emoji: "🏺", group: "culture" },
  "historic=ruins":            { label: "Reruntuhan",      emoji: "🧱", group: "culture" },
  "shop=mall":                 { label: "Mal",             emoji: "🏬", group: "shop" },
  "shop=department_store":     { label: "Toserba",         emoji: "🛍️", group: "shop" },
  "shop=books":                { label: "Toko buku",       emoji: "📚", group: "shop" },
  "shop=second_hand":          { label: "Thrift",          emoji: "♻️", group: "shop" },
  "shop=gift":                 { label: "Oleh-oleh",       emoji: "🎁", group: "shop" },
  "shop=florist":              { label: "Toko bunga",      emoji: "💐", group: "shop" },
  "shop=garden_centre":        { label: "Toko tanaman",    emoji: "🪴", group: "shop" },
};

const FREE_TYPES = new Set([
  "leisure=park", "leisure=garden", "leisure=playground", "natural=beach", "natural=peak",
  "tourism=viewpoint", "tourism=artwork", "historic=monument",
]);
const CHEAP_TYPES = new Set([
  "amenity=fast_food", "amenity=food_court", "amenity=marketplace", "amenity=ice_cream",
  "shop=bakery", "shop=second_hand", ...FREE_TYPES,
]);
const FANCY_TYPES = new Set(["amenity=bar", "amenity=spa", "amenity=nightclub", "amenity=theatre", "tourism=theme_park"]);

const W = (o) => o; // hanya untuk keterbacaan
export const MOODS = [
  { id: "lapar",   emoji: "🍜", label: "Lapar berat",     desc: "Makan beneran",
    types: W({ "amenity=restaurant": 1, "amenity=food_court": .9, "amenity=fast_food": .65, "amenity=cafe": .4, "shop=bakery": .3 }) },
  { id: "ngopi",   emoji: "☕", label: "Ngopi santai",    desc: "Kafe & camilan",
    types: W({ "amenity=cafe": 1, "shop=bakery": .55, "amenity=ice_cream": .45, "amenity=library": .25 }) },
  { id: "kerja",   emoji: "💻", label: "Kerja / belajar", desc: "Duduk lama, fokus",
    types: W({ "amenity=cafe": .9, "amenity=coworking_space": 1.2, "office=coworking": 1.2, "amenity=library": 1 }) },
  { id: "alam",    emoji: "🌳", label: "Udara segar",     desc: "Taman, pantai, bukit",
    types: W({ "leisure=park": 1, "leisure=garden": .9, "leisure=nature_reserve": 1, "natural=beach": 1.1, "natural=peak": .9, "tourism=viewpoint": .7 }) },
  { id: "foto",    emoji: "📸", label: "Spot foto",       desc: "Konten & kenangan",
    types: W({ "tourism=viewpoint": 1, "tourism=artwork": 1, "tourism=attraction": .7, "tourism=gallery": .7, "tourism=museum": .5, "leisure=garden": .6, "amenity=place_of_worship": .35, "amenity=cafe": .3 }) },
  { id: "budaya",  emoji: "🏛️", label: "Budaya & sejarah", desc: "Museum, situs, seni",
    types: W({ "tourism=museum": 1, "tourism=gallery": .9, "historic=monument": .8, "historic=castle": 1, "historic=fort": 1, "historic=archaeological_site": 1, "historic=ruins": .8, "amenity=theatre": .8, "amenity=arts_centre": .85, "amenity=place_of_worship": .6, "amenity=marketplace": .45 }) },
  { id: "belanja", emoji: "🛍️", label: "Belanja & jajan", desc: "Mal, pasar, thrift",
    types: W({ "shop=mall": 1, "shop=department_store": .8, "amenity=marketplace": .95, "shop=books": .7, "shop=second_hand": .85, "shop=gift": .8, "shop=garden_centre": .5, "shop=florist": .45 }) },
  { id: "main",    emoji: "🎳", label: "Main & seru",     desc: "Bowling, arcade, escape",
    types: W({ "leisure=bowling_alley": 1, "leisure=escape_game": 1, "leisure=amusement_arcade": 1, "amenity=karaoke_box": 1, "leisure=sports_centre": .6, "amenity=cinema": .8, "tourism=theme_park": 1, "leisure=water_park": 1 }) },
  { id: "keluarga",emoji: "👨‍👩‍👧", label: "Bawa keluarga", desc: "Ramah anak",
    types: W({ "tourism=zoo": 1, "tourism=aquarium": 1, "tourism=theme_park": 1, "leisure=playground": .9, "leisure=park": .7, "tourism=museum": .6, "amenity=restaurant": .4, "amenity=ice_cream": .4 }) },
  { id: "malam",   emoji: "🌙", label: "Malam hari",      desc: "Setelah matahari turun",
    types: W({ "amenity=bar": 1, "amenity=pub": .9, "amenity=nightclub": .9, "amenity=cinema": .7, "tourism=viewpoint": .6, "amenity=cafe": .4, "amenity=restaurant": .3 }) },
  { id: "kencan",  emoji: "💕", label: "Kencan",          desc: "Berdua, bukan basa-basi",
    types: W({ "tourism=viewpoint": 1, "amenity=restaurant": .8, "amenity=cafe": .8, "amenity=bar": .5, "amenity=cinema": .7, "leisure=garden": .7, "tourism=gallery": .6 }) },
  { id: "healing", emoji: "🧘", label: "Healing",         desc: "Menepi sebentar",
    types: W({ "amenity=spa": 1, "shop=massage": .85, "leisure=park": .8, "leisure=garden": .8, "natural=beach": .8, "tourism=viewpoint": .6, "amenity=cafe": .5, "amenity=library": .5 }) },
  { id: "acak",    emoji: "🎲", label: "Terserah, kocok", desc: "Serahkan ke dadu",
    types: Object.fromEntries(Object.keys(TYPES).map((k) => [k, .55])) },
];

/* Vibe yang bisa diperiksa dari tag OSM. true/false = ada datanya, null = tidak diketahui. */
export const PREFS = [
  { id: "wifi",    emoji: "📶", label: "Ada WiFi",
    test: (t) => (/^(wlan|wifi|yes)$/.test(t.internet_access || "") ? true : t.internet_access === "no" ? false : null) },
  { id: "outdoor", emoji: "🌤️", label: "Outdoor",
    test: (t, key) => (t.outdoor_seating === "yes" ? true : t.outdoor_seating === "no" ? false : FREE_TYPES.has(key) ? true : null) },
  { id: "ac",      emoji: "❄️", label: "Ber-AC",
    test: (t) => (t.air_conditioning === "yes" ? true : t.air_conditioning === "no" ? false : null) },
  { id: "halal",   emoji: "🕌", label: "Halal",
    test: (t) => (t["diet:halal"] === "yes" ? true : t["diet:halal"] === "no" ? false : null) },
  { id: "akses",   emoji: "♿", label: "Ramah kursi roda",
    test: (t) => (t.wheelchair === "yes" ? true : t.wheelchair === "no" ? false : null) },
];

export const BUDGETS = [
  { id: "hemat",   emoji: "🪙", label: "Hemat" },
  { id: "standar", emoji: "😎", label: "Standar" },
  { id: "premium", emoji: "💎", label: "Premium" },
];

export const RADII = [
  { id: "walk", emoji: "🚶", label: "Jalan kaki", m: 1000,  hint: "≤ 15 mnt jalan" },
  { id: "near", emoji: "🛵", label: "Dekat",      m: 3000,  hint: "±5–15 mnt" },
  { id: "mid",  emoji: "🚗", label: "Sedang",     m: 6000,  hint: "±15–30 mnt" },
  { id: "far",  emoji: "🚀", label: "Bebas",      m: 12000, hint: "asal menarik" },
];

/* cc = kode negara ISO; menentukan edisi Wikivoyage yang dibaca lebih dulu. */
export const PRESET_CITIES = [
  { name: "Jakarta Pusat", lat: -6.1754, lon: 106.8272, cc: "id" },
  { name: "Bandung",       lat: -6.9218, lon: 107.6071, cc: "id" },
  { name: "Yogyakarta",    lat: -7.7929, lon: 110.3659, cc: "id" },
  { name: "Surabaya",      lat: -7.2610, lon: 112.7378, cc: "id" },
  { name: "Semarang",      lat: -6.9904, lon: 110.4229, cc: "id" },
  { name: "Malang",        lat: -7.9797, lon: 112.6304, cc: "id" },
  { name: "Ubud",          lat: -8.5069, lon: 115.2625, cc: "id" },
  { name: "Medan",         lat:  3.5897, lon:  98.6735, cc: "id" },
  { name: "Makassar",      lat: -5.1436, lon: 119.4064, cc: "id" },
  { name: "Tokyo",         lat: 35.6812, lon: 139.7671, cc: "jp" },
  { name: "Kyoto",         lat: 35.0116, lon: 135.7681, cc: "jp" },
  { name: "Singapore",     lat:  1.2903, lon: 103.8520, cc: "sg" },
];

/* ───────────────────────── Util geografi ───────────────────────── */

const toRad = (d) => (d * Math.PI) / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Arah dari titik 1 ke titik 2 dalam derajat (0 = utara, searah jarum jam). */
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function formatDistance(m) {
  return m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

/** Perkiraan kasar: jalan kaki 5 km/jam; selebihnya motor/mobil di kota ±18 km/jam + 2 menit parkir. */
export function travelEstimate(m) {
  if (m <= 1500) return { mode: "walk", emoji: "🚶", minutes: Math.max(1, Math.round(m / 83)) };
  return { mode: "ride", emoji: "🛵", minutes: Math.max(3, Math.round(m / 300 + 2)) };
}

/* ───────────────────────── Jam buka (subset opening_hours OSM) ───────────────────────── */

const DAY_IDX = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const fmtMin = (n) => `${String(Math.floor(n / 60) % 24).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;

function daysOf(spec) {
  if (!spec) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const out = new Set();
  for (const tok of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = tok.match(/^([A-Z][a-z])(?:\s*-\s*([A-Z][a-z]))?$/);
    if (!m || !(m[1] in DAY_IDX)) return null;
    const a = DAY_IDX[m[1]];
    const b = m[2] === undefined ? a : DAY_IDX[m[2]];
    if (b === undefined) return null;
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === b) break; }
  }
  return out;
}

function parseRule(rule) {
  const m = rule.match(/^(?:([A-Za-z][A-Za-z,\s-]*?)\s+)?((?:\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}(?:\s*,\s*)?)+|off|closed)$/i);
  if (!m) return null;
  const days = daysOf(m[1]);
  if (days === null) return null;
  const t = m[2].toLowerCase();
  if (t === "off" || t === "closed") return { days, ranges: [] };
  const ranges = [...t.matchAll(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g)].map((x) => [toMin(x[1]), toMin(x[2])]);
  return { days, ranges };
}

/** Mengembalikan { open: true|false|null, closes: "22:00"|null, late: boolean }. null = tidak bisa dibaca. */
export function openState(oh, now = new Date()) {
  const unknown = { open: null, closes: null, late: false };
  if (!oh) return unknown;
  const s = String(oh).trim();
  if (s === "24/7") return { open: true, closes: null, late: true };
  try {
    const rules = [];
    for (const r of s.split(";").map((x) => x.trim()).filter(Boolean)) {
      const p = parseRule(r);
      if (!p) { if (/\bPH\b/.test(r)) continue; return unknown; }
      rules.push(p);
    }
    if (!rules.length) return unknown;
    const rangesFor = (d) => { let rs = null; for (const r of rules) if (r.days.has(d)) rs = r.ranges; return rs || []; };
    const today = now.getDay(), yest = (today + 6) % 7;
    const mins = now.getHours() * 60 + now.getMinutes();
    const tr = rangesFor(today), yr = rangesFor(yest);
    let open = false, closes = null;
    for (const [a, b] of tr) {
      if (b > a) { if (mins >= a && mins < b) { open = true; closes = b; } }
      else if (mins >= a) { open = true; closes = b; }
    }
    for (const [a, b] of yr) if (b <= a && mins < b) { open = true; closes = b; }
    const late = tr.some(([a, b]) => b <= a || b >= 22 * 60);
    return { open, closes: closes == null ? null : fmtMin(closes % 1440), late };
  } catch {
    return unknown;
  }
}

/* ───────────────────────── Info tempat ───────────────────────── */

export function paymentInfo(tags) {
  const yes = (k) => tags[k] === "yes";
  const items = [];
  if (yes("payment:qris")) items.push("QRIS");
  if (yes("payment:cash")) items.push("Tunai");
  if (yes("payment:cards") || yes("payment:credit_cards") || yes("payment:debit_cards") || yes("payment:visa") || yes("payment:mastercard")) items.push("Kartu");
  for (const [k, label] of [["gopay", "GoPay"], ["ovo", "OVO"], ["dana", "DANA"], ["shopeepay", "ShopeePay"], ["linkaja", "LinkAja"]]) {
    if (yes(`payment:${k}`)) items.push(label);
  }
  return items;
}

export function addressLine(tags) {
  const street = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
  const area = tags["addr:suburb"] || tags["addr:village"] || tags["addr:city"] || "";
  return [street, area].filter(Boolean).join(", ");
}

function completeness(t) {
  let s = 0;
  if (t.opening_hours) s += .2;
  if (t.website || t["contact:website"]) s += .15;
  if (t.phone || t["contact:phone"]) s += .1;
  if (t["addr:street"]) s += .1;
  if (t.cuisine) s += .1;
  if (t.wikidata || t.wikipedia) s += .15;
  if (t.brand) s += .05;
  if (t.image) s += .05;
  if (t.description) s += .05;
  if (t.internet_access || t.wheelchair || t.outdoor_seating) s += .05;
  return Math.min(1, s);
}

/* ───────────────────────── Skor & pemilihan ───────────────────────── */

/**
 * ctx = { lat, lon, radius, moods:[id], prefs:[id], budget, openNow, now }
 * Mengembalikan semua kandidat berskor (> 0), terurut menurun.
 */
export function rank(places, ctx) {
  const moods = MOODS.filter((m) => ctx.moods.includes(m.id));
  const prefs = PREFS.filter((p) => ctx.prefs.includes(p.id));
  const now = ctx.now || new Date();
  const lang = ctx.lang || "id";
  const L = REASONS[lang] || REASONS.id;
  const scored = [];

  for (const p of places) {
    const type = { ...TYPES[p.typeKey], label: typeLabel(p.typeKey, lang, TYPES[p.typeKey].label) };
    const hits = moods.map((m) => ({ m, w: m.types[p.typeKey] || 0 })).filter((x) => x.w > 0).sort((a, b) => b.w - a.w);
    if (!hits.length) continue;

    const reasons = [];
    const best = hits[0];
    const typeScore = best.w * (1 + .12 * (hits.length - 1));
    reasons.push(L.type(type.emoji, type.label, moodText(best.m, lang).label, hits.length - 1));

    const dist = haversine(ctx.lat, ctx.lon, p.lat, p.lon);
    const distScore = Math.exp(-dist / (0.55 * ctx.radius));
    reasons.push(L.dist(formatDistance(dist)));

    const comp = completeness(p.tags);
    const links = parseInt(p.tags.sitelinks, 10) || 0;
    const curated = p.src?.label === "Wikivoyage";
    const known = curated || links >= 3;
    let quality = .55 + .45 * comp + (known ? .15 : 0);
    if (links >= 3) reasons.push(L.links(links));
    else if (curated) reasons.push(L.curated);
    if (p.approx) { quality *= .6; reasons.push(L.approx); }

    let prefFactor = 1;
    for (const pr of prefs) {
      const r = pr.test(p.tags, p.typeKey);
      if (r === true) { prefFactor *= 1.3; reasons.push(L.pref(pr.emoji, pr.label)); }
      else if (r === false) prefFactor *= .3;
    }

    let budgetFactor = 1;
    const stars = parseInt(p.tags.stars, 10);
    const pricey = FANCY_TYPES.has(p.typeKey) || stars >= 4 || p.tags.reservation === "required";
    if (ctx.budget === "hemat") {
      if (CHEAP_TYPES.has(p.typeKey)) { budgetFactor = 1.25; reasons.push(L.cheap); }
      else if (pricey) budgetFactor = .5;
    } else if (ctx.budget === "premium") {
      if (pricey) { budgetFactor = 1.3; reasons.push(L.fancy); }
      else if (CHEAP_TYPES.has(p.typeKey)) budgetFactor = .8;
    }

    const os = openState(p.tags.opening_hours, now);
    let openFactor = 1;
    if (ctx.openNow) {
      if (os.open === true) { openFactor = 1.25; reasons.push(L.openNow(os.closes)); }
      else if (os.open === false) openFactor = .1;
      else if (FREE_TYPES.has(p.typeKey)) openFactor = .9;
      else openFactor = .6;
    } else if (os.open === true) {
      reasons.push(L.open(os.closes));
    }
    let nightFactor = 1;
    if (moods.some((m) => m.id === "malam") && os.late) { nightFactor = 1.25; reasons.push(L.late); }

    const score = typeScore * distScore * quality * prefFactor * budgetFactor * openFactor * nightFactor;
    if (score <= 0) continue;
    scored.push({ ...p, type, matched: hits.map((h) => h.m.id), dist, bearing: bearing(ctx.lat, ctx.lon, p.lat, p.lon), score, os, reasons, comp });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0]?.score || 1;
  scored.forEach((s) => { s.match = Math.round((s.score / top) * 100); });
  return scored;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Ambil `n` tempat dengan sampel berbobot tanpa pengembalian (Efraimidis–Spirakis).
 * Bobot = skor², dikurangi bila jenis/grup sudah terpilih supaya hasil bervariasi.
 * `pinned` = tempat yang dikunci (tetap dipertahankan saat kocok ulang).
 */
export function pick(scored, { seed, n = 6, pinned = [], poolSize = 40 }) {
  const rnd = mulberry32(seed);
  const chosen = pinned.map((p) => ({ ...p, chance: p.chance ?? 1, pinned: true }));
  const ids = new Set(chosen.map((c) => c.id));
  const pool = scored.filter((s) => !ids.has(s.id)).slice(0, poolSize);

  while (chosen.length < n && pool.length) {
    const adj = pool.map((c) => {
      const sameType = chosen.filter((x) => x.typeKey === c.typeKey).length;
      const sameGroup = chosen.filter((x) => x.type.group === c.type.group).length;
      const sameBrand = c.tags.brand ? chosen.filter((x) => x.tags.brand === c.tags.brand).length : 0;
      return Math.max(1e-9, c.score ** 2 * .5 ** sameType * .8 ** sameGroup * .25 ** sameBrand);
    });
    const total = adj.reduce((a, b) => a + b, 0);
    let bestI = 0, bestKey = -1;
    adj.forEach((w, i) => {
      const key = Math.pow(rnd() || 1e-12, 1 / w);
      if (key > bestKey) { bestKey = key; bestI = i; }
    });
    const [item] = pool.splice(bestI, 1);
    chosen.push({ ...item, chance: adj[bestI] / total, pinned: false });
  }
  return chosen.sort((a, b) => a.dist - b.dist);
}

/* ───────────────────────── Cache hasil sumber data ───────────────────────── */

const CACHE_IDX = "kk:c3:idx";
const CACHE_MAX = 8;
export const CACHE_FRESH_MS = 6 * 3600 * 1000;

export function cacheKey({ lat, lon, edition = "en" }) {
  return `kk:c3:${lat.toFixed(2)},${lon.toFixed(2)}:${edition}`;
}
export function cacheGet(key) {
  try { return JSON.parse(store.get(key) || "null"); } catch { return null; }
}
export function cachePut(key, places, extra = {}) {
  let idx = [];
  try { idx = JSON.parse(store.get(CACHE_IDX) || "[]"); } catch { /* abaikan */ }
  idx = idx.filter((k) => k !== key);
  idx.push(key);
  const payload = JSON.stringify({ t: Date.now(), places, ...extra });
  while (idx.length > CACHE_MAX) store.del(idx.shift());
  if (!store.set(key, payload)) {
    // kuota penuh: buang entri tertua lalu coba sekali lagi
    const old = idx.shift();
    if (old && old !== key) store.del(old);
    store.set(key, payload);
  }
  store.set(CACHE_IDX, JSON.stringify(idx));
}

/* ───────────────────────── Sumber data: Wikivoyage + Wikidata (cara megacity) ─────────────────────────
 * 1. MediaWiki geosearch → artikel Wikivoyage terdekat (en + id), lalu wikitext 12 artikel terdekat.
 * 2. Template {{see}} {{do}} {{eat}} {{drink}} {{buy}} diurai jadi tempat (nama, koordinat, jam, situs, deskripsi).
 * 3. Wikidata SPARQL (wikibase:around) → objek wisata terdekat beserta foto Commons.
 * Semuanya API Wikimedia yang mengizinkan CORS (origin=*), tanpa kunci API.
 */

/** WDQS v2 (QLever) lebih dulu; v1 (Blazegraph) cadangan, dijadwalkan degradasi Feb 2027 dan berhenti Jun 2027. */
export const WDQS_V2 = "https://query-next.wikidata.org/sparql";
export const WDQS_V1 = "https://query.wikidata.org/sparql";
export const WDQS_ENDPOINTS = [WDQS_V2, WDQS_V1];
export const WDQS_ENDPOINT = WDQS_V1;

/* Negara (kode ISO) → edisi Wikivoyage, disalin dari megacity. Negara yang tidak terdaftar memakai edisi Inggris. */
export const COUNTRY_EDITION = (() => {
  const m = {};
  const add = (ed, codes) => codes.split(" ").forEach((c) => { m[c] = ed; });
  add("id", "id"); add("de", "de at li ch"); add("fr", "fr lu mc ht sn ci ml bf ne td cd cg ga cm mg bi dj km cf tg bj gn");
  add("it", "it sm va"); add("nl", "nl sr be aw cw sx"); add("pt", "pt br ao mz cv gw st tl");
  add("es", "es mx ar co cl pe ve ec bo py uy cr pa gt hn ni do cu gq sv pr"); add("ru", "ru by kz kg"); add("zh", "cn tw hk mo");
  add("ja", "jp"); add("sv", "se"); add("he", "il"); add("bn", "bd"); add("el", "gr cy"); add("fa", "ir"); add("fi", "fi");
  add("hi", "in"); add("pl", "pl"); add("ps", "af"); add("ro", "ro md"); add("tr", "tr"); add("uk", "ua"); add("vi", "vn");
  return m;
})();
export const editionFor = (cc) => COUNTRY_EDITION[String(cc || "").toLowerCase()] || "en";
/** Edisi lokal dibaca lebih dulu; edisi Inggris melengkapi yang belum ada. */
export const hostsFor = (cc) => { const ed = editionFor(cc); return ed === "en" ? ["en.wikivoyage.org"] : [`${ed}.wikivoyage.org`, "en.wikivoyage.org"]; };
export const sourceHosts = (cc) => [...hostsFor(cc), ...WDQS_ENDPOINTS];

export const MAX_API_RADIUS_M = 10000;
const MAX_ARTICLES = 12;
const WD_MAX_ITEMS = 300;

/* ── Pengurai wikitext (disalin dan dipadatkan dari megacity) ── */

// Nama template edisi lain → kategori Inggris (en/id/it/ru/zh/nl memakai nama Inggris; vcard = de, ja)
const TEMPLATE_ALIASES = {
  see: "see", do: "do", buy: "buy", eat: "eat", drink: "drink", sleep: "sleep", go: "go", listing: "listing", vcard: "listing",
  voir: "see", faire: "do", acheter: "buy", manger: "eat", sortir: "drink", "se loger": "sleep", aller: "go", circuler: "go",
  ver: "see", hacer: "do", comprar: "buy", comer: "eat", beber: "drink", dormir: "sleep", listado: "listing",
  veja: "see", "faça": "do", compre: "buy", coma: "eat", beba: "drink", durma: "sleep", outroitem: "listing",
};
const TEMPLATE_NAMES = Object.keys(TEMPLATE_ALIASES)
  .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ _]"))
  .join("|");
const LISTING_START = new RegExp("\\{\\{\\s*(" + TEMPLATE_NAMES + ")\\s*\\|", "gi");
const PARAM_ALIASES = {
  name: ["nom", "nome", "nombre"], address: ["adresse", "dirección", "indirizzo", "endereço"],
  content: ["description", "descripción", "descrizione", "descrição", "sobre"], phone: ["téléphone", "tel", "telefon"],
  hours: ["horaire", "horario", "orari", "funcionamento"], url: ["sito", "site"], lat: ["latitude", "latitud"],
  long: ["longitude", "longitud", "lon", "lng"], type: ["tipo", "typ"],
};

export function cleanWikiText(s) {
  if (!s) return "";
  let prev;
  s = String(s).replace(/<ref[^>]*\/>/gi, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  do { prev = s; s = s.replace(/\{\{[^{}]*\}\}/g, ""); } while (s !== prev);
  return s
    .replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, "")
    .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
    .replace(/\[(https?:\/\/[^\s\]]+)\s+([^\]]+)\]/g, "$2")
    .replace(/\[https?:\/\/[^\s\]]+\]/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/'{2,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pisahkan pada "|" tingkat atas (abaikan yang ada di dalam {{ }} atau [[ ]]). */
export function splitTopLevelPipes(body) {
  const parts = [];
  let cur = "", curly = 0, square = 0;
  for (let i = 0; i < body.length; i++) {
    const two = body.substr(i, 2);
    if (two === "{{") { curly++; cur += two; i++; continue; }
    if (two === "}}") { curly = Math.max(0, curly - 1); cur += two; i++; continue; }
    if (two === "[[") { square++; cur += two; i++; continue; }
    if (two === "]]") { square = Math.max(0, square - 1); cur += two; i++; continue; }
    const ch = body.charAt(i);
    if (ch === "|" && curly === 0 && square === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** Cari template listing dengan penyeimbangan kurung (template bersarang seperti {{phone}} aman). */
export function findListingTemplates(wikitext) {
  const found = [];
  const re = new RegExp(LISTING_START.source, "gi");
  let m;
  while ((m = re.exec(wikitext)) !== null) {
    const bodyStart = m.index + m[0].length;
    let depth = 1, j = bodyStart;
    while (j < wikitext.length && depth > 0) {
      const two = wikitext.substr(j, 2);
      if (two === "{{") { depth++; j += 2; } else if (two === "}}") { depth--; j += 2; } else j++;
    }
    if (depth !== 0) break;
    found.push({ type: TEMPLATE_ALIASES[m[1].toLowerCase().replace(/_/g, " ")] || m[1].toLowerCase(), index: m.index, body: wikitext.slice(bodyStart, j - 2) });
    re.lastIndex = j;
  }
  return found;
}

function headingsOf(wikitext) {
  const out = [];
  const re = /^(={2,5})\s*(.+?)\s*\1\s*$/gm;
  let m;
  while ((m = re.exec(wikitext)) !== null) out.push({ index: m.index, title: cleanWikiText(m[2]) });
  return out;
}
const headingAt = (hs, pos) => { let cur = ""; for (const h of hs) { if (h.index <= pos) cur = h.title; else break; } return cur; };
const parseCoord = (v) => (v == null || String(v).trim() === "" ? NaN : parseFloat(String(v).replace(",", ".")));

/** type= pada {{listing}} → kategori. */
function categoryFromType(t) {
  t = String(t || "").toLowerCase().trim();
  if (/^(eat|restaurant|cafe|café|bakery|food|fastfood|food court)$/.test(t)) return "eat";
  if (/^(drink|bar|pub|club|nightclub|coffeeshop|teahouse)$/.test(t)) return "drink";
  if (/^(buy|shop|mall|market|supermarket|store|souvenir)$/.test(t)) return "buy";
  if (/^(do|cinema|theater|theatre|stadium|festival|music|entertainment|sport|spa|zoo|amusement park|fitness|golf)$/.test(t)) return "do";
  if (/^(see|museum|monument|park|viewpoint|square|castle|temple|palace|garden|beach|tower|memorial|gallery|attraction|mosque|ruins?)$/.test(t)) return "see";
  return "";
}

const INFO_RE = /tourism information|tourist information|tourist office|visitor cent|informasi wisata|pusat informasi/i;

/**
 * Menebak jenis tempat (kunci TYPES) dari kategori Wikivoyage + kata pada nama/jenis/bagian.
 * Kategori sleep/go/info tidak dipakai di Kongkow → null.
 */
export function inferTypeKey(cat, text) {
  const t = String(text || "").toLowerCase();
  const has = (re) => re.test(t);
  switch (cat) {
    case "see":
      if (has(/museum|mus[ée]e|museo|museu|博物館|資料館/)) return "tourism=museum";
      if (has(/galer|gallery|art space|美術館|ギャラリー/)) return "tourism=gallery";
      if (has(/aquarium|akuarium|sea world|水族館/)) return "tourism=aquarium";
      if (has(/\bzoo\b|safari|kebun binatang|動物園/)) return "tourism=zoo";
      if (has(/amusement|theme park|taman hiburan|water ?park|waterboom|遊園地|テーマパーク/)) return "tourism=theme_park";
      if (has(/beach|pantai|ビーチ|海岸/)) return "natural=beach";
      if (has(/peak|gunung|mount |volcano|vulkan|bukit|hill|山\b|岳/)) return "natural=peak";
      if (has(/viewpoint|lookout|observation|sunset|skybridge|puncak|展望|タワー/)) return "tourism=viewpoint";
      if (has(/fort\b|benteng|砦/)) return "historic=fort";
      if (has(/castle|palace|istana|keraton|kraton|puri\b|城|宮殿/)) return "historic=castle";
      if (has(/mosque|masjid|church|gereja|cathedral|katedral|basilika|vihara|klenteng|kelenteng|synagogue|pura\b|temple|shrine|神社|寺|教会/)) return "amenity=place_of_worship";
      if (has(/candi|ruins?|archaeolog|situs|遺跡/)) return "historic=archaeological_site";
      if (has(/monument|tugu|memorial|statue|patung|alun-alun|square|lapangan/)) return "historic=monument";
      if (has(/mural|street art|artwork/)) return "tourism=artwork";
      if (has(/botanical|botani|kebun raya|garden|庭園|植物園/)) return "leisure=garden";
      if (has(/park\b|taman|kebun|forest|hutan|lake|danau|waterfall|air terjun|nature|cagar|公園|湖|滝/)) return "leisure=park";
      return "tourism=attraction";
    case "do":
      if (has(/cinema|bioskop|\bxxi\b|\bcgv\b|映画館/)) return "amenity=cinema";
      if (has(/karaoke/)) return "amenity=karaoke_box";
      if (has(/bowling/)) return "leisure=bowling_alley";
      if (has(/escape/)) return "leisure=escape_game";
      if (has(/arcade|game cent|timezone/)) return "leisure=amusement_arcade";
      if (has(/\bspa\b|massage|pijat|reflexology|refleksi|温泉|マッサージ|スパ/)) return "amenity=spa";
      if (has(/theat|teater|wayang|performance|pertunjukan/)) return "amenity=theatre";
      if (has(/water ?park|waterboom/)) return "leisure=water_park";
      if (has(/amusement|theme park|taman hiburan/)) return "tourism=theme_park";
      if (has(/\bzoo\b|kebun binatang/)) return "tourism=zoo";
      if (has(/stadium|gym|fitness|sport|golf|climb|cycl|bike|yoga|badminton|futsal|swimming|renang/)) return "leisure=sports_centre";
      return "tourism=attraction";
    case "eat":
      if (has(/bakery|toko roti|patisserie|pastry|\broti\b/)) return "shop=bakery";
      if (has(/ice cream|es krim|gelato|dessert/)) return "amenity=ice_cream";
      if (has(/food ?court/)) return "amenity=food_court";
      if (has(/fast ?food|\bkfc\b|mcdonald|burger|pizza hut|richeese/)) return "amenity=fast_food";
      if (has(/caf[eé]|kopi|coffee|warkop|tea ?house|\bteh\b|カフェ|喫茶|珈琲|コーヒー/)) return "amenity=cafe";
      return "amenity=restaurant";
    case "drink":
      if (has(/night ?club|\bclub\b|disco/)) return "amenity=nightclub";
      if (has(/\bpub\b|brewery|beer|\bbir\b/)) return "amenity=pub";
      if (has(/\bbar\b|lounge|cocktail|rooftop|居酒屋|バー/)) return "amenity=bar";
      return "amenity=cafe"; // "drink" di Indonesia umumnya kafe/kedai kopi
    case "buy":
      if (has(/department|toserba|matahari|ramayana/)) return "shop=department_store";
      if (has(/mall|plaza|citywalk|galeria|town square/)) return "shop=mall";
      if (has(/market|pasar|bazaar|bazar/)) return "amenity=marketplace";
      if (has(/book|buku|gramedia/)) return "shop=books";
      if (has(/thrift|second ?hand|bekas|antique|antik|loak/)) return "shop=second_hand";
      if (has(/flor|plant|tanaman|nurser/)) return "shop=garden_centre";
      return "shop=gift";
    default:
      return null;
  }
}

/**
 * Urai semua listing pada satu artikel. Listing tanpa koordinat memakai koordinat artikel (approx = true).
 * Mengembalikan objek tempat siap pakai.
 */
export function parseListings(host, title, wikitext, pageCoord) {
  const out = [];
  const hs = headingsOf(wikitext);
  const seen = new Set();
  findListingTemplates(wikitext).forEach((tpl, idx) => {
    const params = {};
    for (const part of splitTopLevelPipes(tpl.body)) {
      const eq = part.indexOf("=");
      if (eq > -1) { const k = part.slice(0, eq).trim().toLowerCase(); if (k) params[k] = part.slice(eq + 1).trim(); }
    }
    for (const [canon, list] of Object.entries(PARAM_ALIASES)) if (!params[canon]) { const a = list.find((x) => params[x]); if (a) params[canon] = params[a]; }
    const name = cleanWikiText(params.name || params.alt || "");
    if (!name) return;
    const heading = headingAt(hs, tpl.index);
    if (INFO_RE.test(heading) || INFO_RE.test(name)) return;

    const cat = tpl.type === "listing" ? categoryFromType(params.type) : tpl.type;
    const typeKey = inferTypeKey(cat, `${name} ${params.type || ""} ${heading}`);
    if (!typeKey) return;

    let lat = parseCoord(params.lat), lon = parseCoord(params.long || params.lon || params.lng), approx = false;
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      if (!pageCoord) return;
      lat = pageCoord.lat; lon = pageCoord.lon; approx = true;
    }
    const dk = `${name.toLowerCase()}|${approx ? "a" : lat.toFixed(4) + "," + lon.toFixed(4)}`;
    if (seen.has(dk)) return;
    seen.add(dk);

    const tags = { name };
    const desc = cleanWikiText(params.content || params.description || "");
    if (desc) tags.description = desc.length > 260 ? desc.slice(0, 259) + "…" : desc;
    const hours = cleanWikiText(params.hours || "");
    if (hours) tags.opening_hours = hours;
    const url = (params.url || "").trim();
    if (/^https?:\/\//i.test(url)) tags.website = url;
    const phone = cleanWikiText(params.phone || "");
    if (phone) tags.phone = phone;
    const address = cleanWikiText(params.address || "");
    if (address) tags["addr:street"] = address;
    const price = cleanWikiText(params.price || "");
    if (price) tags.price = price;
    if (/^Q\d+$/i.test((params.wikidata || "").trim())) tags.wikidata = params.wikidata.trim().toUpperCase();

    out.push({
      id: `wv/${host}/${title}/${idx}`, name, lat, lon, typeKey, tags, approx,
      src: { label: "Wikivoyage", url: `https://${host}/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}` },
    });
  });
  return out;
}

/* ── Wikidata: tipe QID → kunci TYPES ── */

const WD_TYPES = ["Q33506", "Q4989906", "Q22698", "Q16970", "Q32815", "Q2977", "Q44539", "Q5393308", "Q570116", "Q839954", "Q16560", "Q23413",
  "Q179700", "Q860861", "Q1007870", "Q2065736", "Q1081138", "Q39715", "Q24354", "Q483110", "Q43501", "Q194195"];
const WD_TYPE_KEY = {
  Q33506: "tourism=museum", Q4989906: "historic=monument", Q22698: "leisure=park", Q16970: "amenity=place_of_worship", Q32815: "amenity=place_of_worship",
  Q2977: "amenity=place_of_worship", Q44539: "amenity=place_of_worship", Q5393308: "amenity=place_of_worship", Q570116: "tourism=attraction", Q839954: "historic=archaeological_site",
  Q16560: "historic=castle", Q23413: "historic=castle", Q179700: "tourism=artwork", Q860861: "tourism=artwork", Q1007870: "tourism=gallery",
  Q2065736: "historic=monument", Q1081138: "historic=monument", Q39715: "tourism=viewpoint", Q24354: "amenity=theatre", Q483110: "leisure=sports_centre",
  Q43501: "tourism=zoo", Q194195: "tourism=theme_park",
};

/**
 * v1 (Blazegraph) memakai SERVICE wikibase:around. v2 (QLever) tidak mendukungnya, jadi v2 memakai
 * kotak lintang/bujur dulu (cepat), jarak geof:distance (km), lalu baru tipe lewat P31/P279{0,2}.
 * Urutan itu penting: tipe lebih dulu membuat query v2 ~25 dtk, kotak lebih dulu ~1 dtk.
 */
export function buildSparql(lat, lon, radiusKm, langs = "id,en", v2 = false) {
  const center = '"Point(' + lon + " " + lat + ')"^^geo:wktLiteral';
  const typeValues = " VALUES ?t { " + WD_TYPES.map((t) => "wd:" + t).join(" ") + " }";
  let body;
  if (v2) {
    const dLat = radiusKm / 110.5;
    const dLon = Math.min(radiusKm / (110.5 * Math.max(Math.cos(lat * Math.PI / 180), 0.05)), 180);
    body = " { SELECT ?item ?c WHERE { ?item wdt:P625 ?c . BIND(geof:latitude(?c) AS ?la) BIND(geof:longitude(?c) AS ?lo)" +
      ` FILTER(?la > ${lat - dLat} && ?la < ${lat + dLat} && ?lo > ${lon - dLon} && ?lo < ${lon + dLon}) } }` +
      " BIND(geof:distance(?c, " + center + ") AS ?d) FILTER(?d < " + radiusKm + ")" +
      " ?item wdt:P31/wdt:P279{0,2} ?t ." + typeValues;
  } else {
    body = " SERVICE wikibase:around { ?item wdt:P625 ?c . bd:serviceParam wikibase:center " + center + " ." +
      ' bd:serviceParam wikibase:radius "' + radiusKm + '" . bd:serviceParam wikibase:distance ?d . }' + typeValues +
      " { ?item wdt:P31 ?t } UNION { ?item wdt:P31/wdt:P279 ?t } UNION { ?item wdt:P31/wdt:P279/wdt:P279 ?t }";
  }
  return "SELECT ?sitelinks ?item ?itemLabel ?itemDescription ?coord ?img ?dist ?type WHERE {" +
    " { SELECT ?item (SAMPLE(?c) AS ?coord) (SAMPLE(?i) AS ?img) (SAMPLE(?t) AS ?type) (MIN(?d) AS ?dist) (MAX(?sl) AS ?sitelinks) WHERE {" +
    body +
    " OPTIONAL { ?item wdt:P18 ?i } OPTIONAL { ?item wikibase:sitelinks ?sl } } GROUP BY ?item ORDER BY ?dist LIMIT " + WD_MAX_ITEMS + " }" +
    ' SERVICE wikibase:label { bd:serviceParam wikibase:language "' + langs + '". } } ORDER BY ?dist';
}

/** Hasil SPARQL → tempat. Foto Commons diubah jadi thumbnail 480 px lewat Special:FilePath. */
export function wikidataToPlaces(data) {
  const out = [];
  for (const b of data?.results?.bindings || []) {
    const qid = b.item.value.split("/").pop();
    const name = b.itemLabel?.value;
    const m = /^Point\(([-\d.eE]+) ([-\d.eE]+)\)$/i.exec(b.coord?.value || "");
    if (!name || name === qid || !m) continue;
    const typeKey = WD_TYPE_KEY[b.type?.value.split("/").pop()] || "tourism=attraction";
    const tags = { name, wikidata: qid };
    if (b.itemDescription?.value) tags.description = b.itemDescription.value;
    if (b.sitelinks) tags.sitelinks = String(parseInt(b.sitelinks.value, 10) || 0);
    if (b.img?.value) tags.image = b.img.value.replace(/^http:/, "https:") + (b.img.value.includes("?") ? "&" : "?") + "width=480";
    out.push({ id: `wd/${qid}`, name, lat: parseFloat(m[2]), lon: parseFloat(m[1]), typeKey, tags, approx: false,
      src: { label: "Wikidata", url: `https://www.wikidata.org/wiki/${qid}` } });
  }
  return out;
}

/** Gabungkan sumber: satu QID atau nama sama dalam ±300 m dianggap tempat yang sama (Wikivoyage menang, foto dari Wikidata). */
export function mergePlaces(lists) {
  const all = lists.flat();
  const out = [];
  const byQid = new Map();
  for (const p of all) {
    const q = p.tags.wikidata;
    const dup = (q && byQid.get(q)) || out.find((o) => o.name.toLowerCase() === p.name.toLowerCase() && haversine(o.lat, o.lon, p.lat, p.lon) < 300);
    if (dup) {
      for (const k of ["image", "sitelinks", "wikidata", "description", "website", "opening_hours"]) if (!dup.tags[k] && p.tags[k]) dup.tags[k] = p.tags[k];
      if (dup.approx && !p.approx) { dup.lat = p.lat; dup.lon = p.lon; dup.approx = false; }
      continue;
    }
    out.push(p);
    if (q) byQid.set(q, p);
  }
  return out;
}

/* ── Pengambilan data ── */

const apiUrl = (host, params) => {
  const u = new URL(`https://${host}/w/api.php`);
  for (const [k, v] of Object.entries({ origin: "*", format: "json", ...params })) u.searchParams.append(k, v);
  return u.toString();
};
const jsonParse = async (res) => {
  try { return await res.json(); } catch { throw new UpstreamError("Jawaban server bukan JSON.", { kind: "unavailable", status: res.status }); }
};

async function fetchWikivoyage(host, lat, lon, opts) {
  const get = (url) => resilientFetch({ ...opts, endpoints: [host], maxAttempts: 4, build: () => ({ url, init: NODE_INIT }), parse: jsonParse });
  const geo = await get(apiUrl(host, {
    action: "query", generator: "geosearch", ggscoord: `${lat}|${lon}`, ggsradius: MAX_API_RADIUS_M, ggslimit: 20, ggsnamespace: 0, prop: "coordinates",
  }));
  const pages = Object.values(geo.query?.pages || {}).filter((p) => p.coordinates?.[0]);
  const coords = {};
  const entries = pages.map((p) => {
    coords[p.title] = { lat: p.coordinates[0].lat, lon: p.coordinates[0].lon };
    return { title: p.title, dist: haversine(lat, lon, p.coordinates[0].lat, p.coordinates[0].lon) };
  }).sort((a, b) => a.dist - b.dist).slice(0, MAX_ARTICLES);
  if (!entries.length) return { places: [], articles: 0 };

  const rev = await get(apiUrl(host, {
    action: "query", titles: entries.map((e) => e.title).join("|"), prop: "revisions", rvprop: "content", rvslots: "main",
  }));
  const places = [];
  for (const rp of Object.values(rev.query?.pages || {})) {
    const r = rp.revisions?.[0];
    if (!r) continue;
    const text = (r.slots ? r.slots.main : r)["*"] || (r.slots ? r.slots.main : r).content || "";
    places.push(...parseListings(host, rp.title, text, coords[rp.title]));
  }
  return { places, articles: entries.length };
}

async function fetchWikidata(lat, lon, opts, langs = "id,en") {
  // Kueri berbeda per backend (v2 tanpa wikibase:around), jadi URL dibangun dari endpoint yang dipilih.
  const build = (ep) => ({
    url: `${ep}?format=json&query=${encodeURIComponent(buildSparql(lat, lon, MAX_API_RADIUS_M / 1000, langs, ep === WDQS_V2))}`,
    init: NODE_INIT,
  });
  const json = await resilientFetch({ ...opts, endpoints: WDQS_ENDPOINTS, maxAttempts: 4, build, parse: jsonParse });
  return { places: wikidataToPlaces(json) };
}

export function typeKeysFor(moodIds) {
  const set = new Set();
  for (const m of MOODS) if (moodIds.includes(m.id)) for (const k of Object.keys(m.types)) set.add(k);
  return set;
}

/**
 * Ambil tempat sekitar titik. Urutan: cache segar → tiga sumber paralel (masing-masing dengan retry/429) → cache lama sebagai cadangan.
 * Satu sumber boleh gagal selama sumber lain berhasil (meta.warnings mencatatnya).
 * Mengembalikan { places, meta:{ source:"network"|"cache"|"stale", ageMs, radius, expanded, warnings, counts } }.
 */
export async function fetchPlaces({ lat, lon, radius, moods, cc, minCandidates = 12, onStatus, signal, fetchImpl, sleep, useCache = true, demo = false }) {
  const opts = { onStatus, signal, fetchImpl, sleep };
  let code = cc;
  if (!code && !demo) code = await detectCountry(lat, lon, opts);
  const edition = editionFor(code);
  const hosts = hostsFor(code);
  const key = cacheKey({ lat, lon, edition });
  const cached = useCache ? cacheGet(key) : null;
  let all, source, ageMs = 0, warnings = [], counts = {};

  if (cached && !cached.partial && Date.now() - cached.t < CACHE_FRESH_MS) {
    all = cached.places; source = "cache"; ageMs = Date.now() - cached.t; counts = cached.counts || {};
  } else if (demo) {
    const json = await resilientFetch({ ...opts, endpoints: ["https://demo.invalid/"], maxAttempts: 4, build: (ep) => ({ url: `${ep}?lat=${lat}&lon=${lon}`, init: {} }), parse: jsonParse });
    all = json.places; source = "network"; counts = { demo: all.length };
  } else {
    const jobs = [
      ...hosts.map((h) => [`Wikivoyage (${h.split(".")[0]})`, () => fetchWikivoyage(h, lat, lon, opts)]),
      ["Wikidata", () => fetchWikidata(lat, lon, opts, edition === "en" ? "en" : `${edition},en`)],
    ];
    const settled = await Promise.allSettled(jobs.map(([, f]) => f()));
    const aborted = settled.find((s) => s.status === "rejected" && s.reason?.kind === "aborted");
    if (aborted) throw aborted.reason;
    const ok = settled.map((s, i) => (s.status === "fulfilled" ? { name: jobs[i][0], ...s.value } : null)).filter(Boolean);
    settled.forEach((s, i) => { if (s.status === "rejected") warnings.push({ source: jobs[i][0], kind: s.reason?.kind, message: s.reason?.message }); });
    if (!ok.length) {
      const err = settled.map((s) => s.reason).sort((a, b) => (b?.kind === "rate-limit") - (a?.kind === "rate-limit"))[0];
      if (cached) { all = cached.places; source = "stale"; ageMs = Date.now() - cached.t; counts = cached.counts || {}; warnings = [{ source: "semua", kind: err?.kind, message: err?.message }]; }
      else throw err;
    } else {
      all = mergePlaces(ok.map((o) => o.places));
      source = "network";
      counts = {
        wikivoyage: all.filter((p) => p.src.label === "Wikivoyage").length,
        wikidata: all.filter((p) => p.src.label === "Wikidata").length,
      };
      if (useCache) cachePut(key, all, { partial: warnings.length > 0, counts });
    }
  }

  // Filter radius di sisi klien; perluas sekali bila kandidat yang cocok suasana terlalu sedikit.
  const wanted = typeKeysFor(moods);
  const within = (R) => all.filter((p) => wanted.has(p.typeKey) && haversine(lat, lon, p.lat, p.lon) <= R);
  let R = Math.min(radius, MAX_API_RADIUS_M), expanded = false;
  let cand = within(R);
  if (cand.length < minCandidates && R < MAX_API_RADIUS_M) {
    onStatus?.({ type: "expand" });
    R = Math.min(MAX_API_RADIUS_M, Math.round(R * 2.5));
    expanded = true;
    cand = within(R);
  }
  return { places: all.filter((p) => haversine(lat, lon, p.lat, p.lon) <= R), meta: { source, ageMs, radius: R, expanded, warnings, counts, cc: code || "", edition, hosts } };
}

/* ───────────────────────── State di URL (tautan yang bisa dibagikan) ───────────────────────── */

export function encodeState(s) {
  const p = new URLSearchParams();
  p.set("lat", s.lat.toFixed(4)); p.set("lon", s.lon.toFixed(4)); p.set("n", s.name);
  p.set("m", s.moods.join(",")); if (s.prefs.length) p.set("p", s.prefs.join(","));
  if (s.budget !== "standar") p.set("b", s.budget);
  if (s.radiusId !== "near") p.set("r", s.radiusId);
  if (s.openNow) p.set("o", "1");
  p.set("s", String(s.seed));
  return p.toString().replace(/%2C/gi, ","); // koma boleh di fragmen; URL lebih pendek dan terbaca
}

export function decodeState(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ""));
  const lat = parseFloat(p.get("lat")), lon = parseFloat(p.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !p.get("m")) return null;
  const list = (k) => (p.get(k) || "").split(",").filter(Boolean);
  const moods = list("m").filter((id) => MOODS.some((m) => m.id === id));
  if (!moods.length) return null;
  return {
    lat, lon, name: p.get("n") || "Lokasi bersama", moods,
    prefs: list("p").filter((id) => PREFS.some((x) => x.id === id)),
    budget: BUDGETS.some((b) => b.id === p.get("b")) ? p.get("b") : "standar",
    radiusId: RADII.some((r) => r.id === p.get("r")) ? p.get("r") : "near",
    openNow: p.get("o") === "1",
    seed: parseInt(p.get("s"), 10) || 1,
  };
}

/* ───────────────────────── Mode demo (data contoh, BUKAN data nyata) ───────────────────────── */

const DEMO_A = ["Kopi", "Warung", "Taman", "Rumah", "Pojok", "Kedai", "Sudut", "Balai", "Lorong", "Studio"];
const DEMO_B = ["Senja", "Rindang", "Sore", "Hangat", "Tenang", "Riuh", "Lestari", "Mekar", "Cahaya", "Santai"];

/**
 * fetch palsu yang menjawab {places:[…]} berisi tempat karangan (nama diberi "(contoh)").
 * Hanya untuk menguji tampilan dan alur saat API Wikimedia tidak bisa dijangkau.
 */
export function makeDemoFetch() {
  return async (url) => {
    const u = new URL(url);
    const lat = parseFloat(u.searchParams.get("lat")) || 0, lon = parseFloat(u.searchParams.get("lon")) || 0;
    const rnd = mulberry32(Math.round(lat * 1000) * 31 + Math.round(lon * 1000));
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const hours = ["Mo-Su 08:00-22:00", "Mo-Fr 09:00-17:00", "24/7", "Mo-Su 10:00-23:30", "Mo-Su 16:00-02:00", null, null];
    const places = [];
    let id = 1;
    for (const key of Object.keys(TYPES)) {
      for (let n = 0; n < 4; n++) {
        const d = Math.sqrt(rnd()) * MAX_API_RADIUS_M, th = rnd() * 2 * Math.PI;
        const name = `${pick(DEMO_A)} ${pick(DEMO_B)} ${TYPES[key].label} (contoh)`;
        const tags = { name, description: "Tempat karangan untuk menguji tampilan. Bukan data nyata." };
        const h = pick(hours); if (h) tags.opening_hours = h;
        if (rnd() < .2) tags.website = "https://example.com";
        if (rnd() < .3) tags["addr:street"] = "Jl. Contoh " + (1 + Math.floor(rnd() * 40));
        if (rnd() < .3) tags.price = pick(["Rp 15.000–40.000", "Gratis", "Rp 50.000"]);
        if (rnd() < .3) tags.wikidata = "Q" + (1000 + id);
        places.push({
          id: `demo/${id++}`, name, typeKey: key, tags, approx: rnd() < .1,
          lat: lat + (d * Math.cos(th)) / 111320, lon: lon + (d * Math.sin(th)) / (111320 * Math.cos(toRad(lat))),
          src: { label: "Contoh", url: "https://example.com" },
        });
      }
    }
    await new Promise((r) => setTimeout(r, 450));
    return new Response(JSON.stringify({ places }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
}
