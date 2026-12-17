// Jalankan: node test.mjs          (uji offline)
//           node test.mjs --live   (+ satu panggilan nyata ke Wikimedia, Bandung)
import assert from "node:assert/strict";
import * as E from "./engine.js";
import * as S from "./share.js";

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log("  ✓", name); }
  catch (e) { console.error("  ✗", name, "\n   ", e.message); process.exitCode = 1; }
};
const fastSleep = async () => {};

console.log("Jam buka");
await t("24/7", () => assert.equal(E.openState("24/7").open, true));
await t("Mo-Su 08:00-22:00 saat 10:00 Senin", () => {
  const r = E.openState("Mo-Su 08:00-22:00", new Date(2026, 0, 5, 10, 0)); // Senin
  assert.equal(r.open, true); assert.equal(r.closes, "22:00"); assert.equal(r.late, true);
});
await t("tutup di luar jam", () => assert.equal(E.openState("Mo-Fr 09:00-17:00", new Date(2026, 0, 5, 20, 0)).open, false));
await t("hari tidak tercantum = tutup", () => assert.equal(E.openState("Mo-Fr 09:00-17:00", new Date(2026, 0, 10, 10, 0)).open, false)); // Sabtu
await t("lewat tengah malam", () => {
  assert.equal(E.openState("Fr-Sa 18:00-02:00", new Date(2026, 0, 10, 1, 0)).open, true); // Sabtu 01:00 ← Jumat malam
  assert.equal(E.openState("Fr-Sa 18:00-02:00", new Date(2026, 0, 9, 23, 0)).open, true);
});
await t("aturan yang menimpa (Su off)", () => assert.equal(E.openState("Mo-Su 08:00-22:00; Su off", new Date(2026, 0, 4, 12, 0)).open, false));
await t("format tak dikenal → null", () => assert.equal(E.openState("sunrise-sunset").open, null));

console.log("Retry-After & backoff");
await t("detik", () => assert.equal(E.parseRetryAfter("5"), 5000));
await t("tanggal HTTP", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(E.parseRetryAfter("Thu, 01 Jan 2026 00:00:12 GMT", now), 12000);
});
await t("dibatasi 1–60 dtk", () => { assert.equal(E.parseRetryAfter("9999"), 60000); assert.equal(E.parseRetryAfter("0"), 1000); });
await t("kosong → null", () => assert.equal(E.parseRetryAfter(null), null));
await t("backoff naik & dibatasi 30 dtk", () => {
  const mid = () => .5;
  assert.equal(E.backoffMs(0, mid), 2000); assert.equal(E.backoffMs(1, mid), 4000); assert.equal(E.backoffMs(9, mid), 30000);
});

console.log("resilientFetch");
const mk = (seq) => { let i = 0; const calls = []; const fn = async (url) => { calls.push(url); const s = seq[Math.min(i++, seq.length - 1)]; return new Response(s.body ?? "{}", { status: s.status, headers: s.headers || {} }); }; fn.calls = calls; fn.urls = []; return fn; };
const base = (extra) => ({
  endpoints: ["https://a.test/i", "https://b.test/i", "https://c.test/i"],
  build: (ep) => ({ url: ep, init: {} }), parse: (r) => r.json(), sleep: fastSleep, rnd: () => .5, ...extra,
});

await t("429 dua kali lalu sukses, ganti mirror, hormati Retry-After", async () => {
  E.clearCooldowns();
  const f = mk([{ status: 429, headers: { "Retry-After": "3" } }, { status: 429 }, { status: 200, body: '{"ok":1}' }]);
  const events = [];
  const out = await E.resilientFetch(base({ fetchImpl: f, onStatus: (e) => events.push(e) }));
  assert.deepEqual(out, { ok: 1 });
  assert.equal(f.calls.length, 3);
  assert.equal(new Set(f.calls).size, 3, "tiap percobaan memakai mirror berbeda");
  const rl = events.filter((e) => e.type === "rate-limit");
  assert.ok(rl.length === 2 && rl.every((e) => e.switching), "pindah mirror tanpa menunggu selagi masih ada yang bebas");
  assert.equal(rl[0].waitMs, 3000, "Retry-After dibaca");
});

await t("satu endpoint saja: tunggu Retry-After dengan hitung mundur", async () => {
  E.clearCooldowns();
  let clock = Date.now();
  const sleep = async (ms) => { clock += ms; };
  const f = mk([{ status: 429, headers: { "Retry-After": "3" } }, { status: 200, body: '{"ok":2}' }]);
  const events = [];
  const out = await E.resilientFetch({ ...base({ fetchImpl: f, sleep, now: () => clock, onStatus: (e) => events.push(e) }), endpoints: ["https://only.test/i"] });
  assert.deepEqual(out, { ok: 2 });
  const ticks = events.filter((e) => e.type === "cooldown");
  assert.ok(ticks.length >= 12 && ticks[0].remainingMs === 3000 && ticks.at(-1).remainingMs === 0, `ticks=${ticks.length}`);
  assert.ok(ticks.every((e, i) => i === 0 || e.remainingMs <= ticks[i - 1].remainingMs), "hitung mundur menurun");
});

await t("semua 429 → UpstreamError kind=rate-limit", async () => {
  E.clearCooldowns();
  const f = mk([{ status: 429 }]);
  await assert.rejects(E.resilientFetch(base({ fetchImpl: f, maxAttempts: 3 })), (e) => e.kind === "rate-limit" && e.status === 429);
  assert.equal(f.calls.length, 3);
});

await t("cooldown tersimpan: endpoint yang kena 429 dihindari", async () => {
  E.clearCooldowns();
  const f1 = mk([{ status: 429, headers: { "Retry-After": "30" } }]);
  await assert.rejects(E.resilientFetch(base({ fetchImpl: f1, maxAttempts: 1 })));
  const f2 = mk([{ status: 200, body: "{}" }]);
  await E.resilientFetch(base({ fetchImpl: f2 }));
  assert.notEqual(f2.calls[0], f1.calls[0], "mirror pertama sedang cooldown, pakai yang lain");
});

await t("504 dicoba ulang, 400 langsung gagal", async () => {
  E.clearCooldowns();
  const f = mk([{ status: 504 }, { status: 200, body: "{}" }]);
  await E.resilientFetch(base({ fetchImpl: f }));
  assert.equal(f.calls.length, 2);
  E.clearCooldowns();
  await assert.rejects(E.resilientFetch(base({ fetchImpl: mk([{ status: 400 }]) })), (e) => e.kind === "bad-request");
});

await t("JSON rusak dicoba ulang", async () => {
  E.clearCooldowns();
  const f = mk([{ status: 200, body: "<html>oops" }, { status: 200, body: '{"a":1}' }]);
  assert.deepEqual(await E.resilientFetch(base({ fetchImpl: f })), { a: 1 });
});

await t("makeFlakyFetch", async () => {
  const f = E.makeFlakyFetch(2, 1, async () => new Response("{}", { status: 200 }));
  assert.equal((await f("x")).status, 429); assert.equal((await f("x")).status, 429); assert.equal((await f("x")).status, 200);
});

console.log("Skor & pemilihan");
const mkPlace = (i, key, dLat, tags = {}) => ({ id: `node/${i}`, name: `T${i}`, lat: -6.9 + dLat, lon: 107.6, typeKey: key, tags: { name: `T${i}`, ...tags } });
const places = [
  mkPlace(1, "amenity=cafe", .001, { opening_hours: "Mo-Su 08:00-23:00", internet_access: "wlan", website: "x" }),
  mkPlace(2, "amenity=cafe", .002, { internet_access: "no" }),
  mkPlace(3, "amenity=cafe", .02),
  mkPlace(4, "amenity=restaurant", .003),
  mkPlace(5, "leisure=park", .004),
  mkPlace(6, "amenity=library", .005),
  mkPlace(7, "amenity=coworking_space", .006),
  mkPlace(8, "amenity=cafe", .007, { brand: "X" }),
  mkPlace(9, "amenity=cafe", .008, { brand: "X" }),
];
const ctx = { lat: -6.9, lon: 107.6, radius: 3000, moods: ["kerja"], prefs: ["wifi"], budget: "standar", openNow: false, now: new Date(2026, 0, 5, 10) };

await t("hanya jenis yang cocok mood yang lolos; park & restoran tidak", () => {
  const s = E.rank(places, ctx).map((x) => x.id);
  assert.ok(!s.includes("node/4") && !s.includes("node/5"));
  assert.ok(s.includes("node/1") && s.includes("node/7"));
});
await t("preferensi wifi: ada > tidak ada", () => {
  const s = Object.fromEntries(E.rank(places, ctx).map((x) => [x.id, x.score]));
  assert.ok(s["node/1"] > s["node/2"] * 2);
});
await t("lebih dekat lebih tinggi (jenis sama)", () => {
  const s = Object.fromEntries(E.rank(places, { ...ctx, prefs: [] }).map((x) => [x.id, x.score]));
  assert.ok(s["node/2"] > s["node/3"]);
});
await t("pick deterministik per seed, bervariasi antar seed", () => {
  const sc = E.rank(places, { ...ctx, prefs: [] });
  const a = E.pick(sc, { seed: 42, n: 4 }).map((x) => x.id).join();
  const b = E.pick(sc, { seed: 42, n: 4 }).map((x) => x.id).join();
  assert.equal(a, b);
  const others = new Set(Array.from({ length: 30 }, (_, i) => E.pick(sc, { seed: i + 1, n: 4 }).map((x) => x.id).sort().join()));
  assert.ok(others.size > 3, "kocokan berbeda memberi kombinasi berbeda");
});
await t("pin dipertahankan & tidak duplikat; peluang jumlahnya ≤ 1", () => {
  const sc = E.rank(places, { ...ctx, prefs: [] });
  const first = E.pick(sc, { seed: 1, n: 4 });
  const again = E.pick(sc, { seed: 99, n: 4, pinned: [first[0]] });
  assert.ok(again.some((x) => x.id === first[0].id && x.pinned));
  assert.equal(new Set(again.map((x) => x.id)).size, again.length);
  assert.ok(again.filter((x) => !x.pinned).every((x) => x.chance > 0 && x.chance <= 1));
});
await t("brand sama jarang muncul dua kali", () => {
  const sc = E.rank(places, { ...ctx, prefs: [] });
  let both = 0;
  for (let i = 1; i <= 200; i++) { const ids = E.pick(sc, { seed: i, n: 3 }).map((x) => x.id); if (ids.includes("node/8") && ids.includes("node/9")) both++; }
  assert.ok(both < 60, `terlalu sering: ${both}/200`);
});
await t("openNow menurunkan tempat yang tutup", () => {
  const closed = [mkPlace(1, "amenity=cafe", .001, { opening_hours: "Mo-Su 18:00-23:00" }), mkPlace(2, "amenity=cafe", .001, { opening_hours: "Mo-Su 08:00-23:00" })];
  const s = Object.fromEntries(E.rank(closed, { ...ctx, prefs: [], openNow: true }).map((x) => [x.id, x.score]));
  assert.ok(s["node/2"] > s["node/1"] * 5);
});

console.log("Wikivoyage: wikitext → tempat");
const WT = `
== See ==
{{see | name=[[Museum Geologi]] | alt= | url=http://geologi.example | lat=-6.9005 | long=107.6209 | hours=Mo-Th 09:00-15:00 | price=Rp 5.000 | wikidata=Q123 | content=Museum batuan dan fosil.<ref>x</ref>}}
{{see | name=Taman Lansia | content=Taman kota yang teduh.}}
== Eat ==
{{eat | name=Kopi Toko Djawa | lat=-6.9190 | long=107.6070 | phone={{phone|+62 22 1234}} | content=Kedai kopi legendaris. | hours=Daily 08:00-22:00}}
{{eat | name=Sate Hadori | lat=-6.9200 | long=107.6100}}
== Drink ==
{{drink | name=Rooftop Lounge | lat=-6.9210 | long=107.6080}}
{{drink | name=Warung Teh Poci | lat=-6.9211 | long=107.6081}}
== Sleep ==
{{sleep | name=Hotel Bagus | lat=-6.92 | long=107.6}}
== Get around ==
{{listing | name=Info Wisata | type=info | lat=-6.9 | long=107.6}}
{{listing | name=Gramedia | type=shop | lat=-6.9215 | long=107.6090}}
`;
await t("parseListings: kategori, koordinat, template bersarang", () => {
  const r = E.parseListings("en.wikivoyage.org", "Bandung", WT, { lat: -6.92, lon: 107.62 });
  const by = Object.fromEntries(r.map((x) => [x.name, x]));
  assert.equal(by["Museum Geologi"].typeKey, "tourism=museum");
  assert.equal(by["Museum Geologi"].tags.wikidata, "Q123");
  assert.equal(by["Museum Geologi"].tags.description, "Museum batuan dan fosil.");
  assert.equal(by["Museum Geologi"].tags.website, "http://geologi.example");
  assert.equal(by["Taman Lansia"].approx, true);
  assert.equal(by["Taman Lansia"].typeKey, "leisure=park");
  assert.equal(by["Kopi Toko Djawa"].typeKey, "amenity=cafe");
  assert.equal(by["Kopi Toko Djawa"].tags.phone, undefined); // {{phone}} bersarang tidak merusak parsing
  assert.equal(by["Sate Hadori"].typeKey, "amenity=restaurant");
  assert.equal(by["Rooftop Lounge"].typeKey, "amenity=bar");
  assert.equal(by["Warung Teh Poci"].typeKey, "amenity=cafe");
  assert.equal(by["Gramedia"].typeKey, "shop=books");
  assert.ok(!by["Hotel Bagus"], "sleep tidak dipakai");
  assert.ok(!by["Info Wisata"], "kantor informasi dibuang");
  assert.equal(by["Sate Hadori"].src.url, "https://en.wikivoyage.org/wiki/Bandung");
});
await t("inferTypeKey kasus campuran", () => {
  assert.equal(E.inferTypeKey("see", "Candi Borobudur"), "historic=archaeological_site");
  assert.equal(E.inferTypeKey("see", "Pantai Kuta"), "natural=beach");
  assert.equal(E.inferTypeKey("do", "Karaoke Keluarga"), "amenity=karaoke_box");
  assert.equal(E.inferTypeKey("eat", "Gerai KFC"), "amenity=fast_food");
  assert.equal(E.inferTypeKey("buy", "Pasar Baru"), "amenity=marketplace");
  assert.equal(E.inferTypeKey("sleep", "Hotel"), null);
  assert.equal(E.inferTypeKey("see", "Masjid Jami Al-Barkah"), "amenity=place_of_worship");
  assert.equal(E.inferTypeKey("see", "Gereja Katedral"), "amenity=place_of_worship");
  assert.equal(E.inferTypeKey("see", "Candi Prambanan"), "historic=archaeological_site");
});

console.log("Wikidata");
const WD = { results: { bindings: [
  { item: { value: "http://www.wikidata.org/entity/Q3171723" }, itemLabel: { value: "Museum Konferensi Asia Afrika" }, coord: { value: "Point(107.6094 -6.9211)" }, type: { value: "http://www.wikidata.org/entity/Q33506" }, dist: { value: "0.4" }, sitelinks: { value: "7" }, img: { value: "http://commons.wikimedia.org/wiki/Special:FilePath/Gedung.jpg" }, itemDescription: { value: "museum di Bandung" } },
  { item: { value: "http://www.wikidata.org/entity/Q999" }, itemLabel: { value: "Q999" }, coord: { value: "Point(107.6 -6.9)" }, type: { value: "http://www.wikidata.org/entity/Q22698" }, dist: { value: "1" } },
] } };
await t("wikidataToPlaces: peta tipe, foto https, buang tanpa label", () => {
  const r = E.wikidataToPlaces(WD);
  assert.equal(r.length, 1);
  assert.equal(r[0].typeKey, "tourism=museum"); assert.equal(r[0].lat, -6.9211); assert.equal(r[0].lon, 107.6094);
  assert.equal(r[0].tags.image, "https://commons.wikimedia.org/wiki/Special:FilePath/Gedung.jpg?width=480");
  assert.equal(r[0].tags.sitelinks, "7");
});
await t("tempat ibadah tidak cocok untuk Kencan/Main, hanya sedikit untuk Foto", () => {
  const mosque = { id: "wd/Q1", name: "Masjid X", lat: -6.9, lon: 107.6, typeKey: "amenity=place_of_worship", tags: { name: "Masjid X" }, approx: false, src: { label: "Wikidata" } };
  const base = { lat: -6.9, lon: 107.6, radius: 3000, prefs: [], budget: "standar", openNow: false };
  assert.equal(E.rank([mosque], { ...base, moods: ["kencan", "main"] }).length, 0);
  const foto = E.rank([mosque], { ...base, moods: ["foto"] })[0], atr = E.rank([{ ...mosque, typeKey: "tourism=attraction" }], { ...base, moods: ["foto"] })[0];
  assert.ok(foto.score < atr.score * .6 && foto.matched.includes("foto"));
});
await t("buildSparql memuat pusat dan radius", () => {
  const q = E.buildSparql(-6.9, 107.6, 10);
  assert.match(q, /Point\(107\.6 -6\.9\)/); assert.match(q, /radius "10"/); assert.match(q, /LIMIT 300/);
});
await t("buildSparql v2: tanpa wikibase:around, kotak lintang/bujur sebelum tipe, jarak km", () => {
  const q = E.buildSparql(-6.9, 107.6, 10, "id,en", true);
  assert.doesNotMatch(q, /wikibase:around/); assert.match(q, /geof:distance\(\?c, "Point\(107\.6 -6\.9\)"\^\^geo:wktLiteral\)/);
  assert.match(q, /FILTER\(\?d < 10\)/); assert.match(q, /LIMIT 300/); assert.match(q, /wdt:P31\/wdt:P279\{0,2\}/);
  assert.ok(q.indexOf("geof:latitude") < q.indexOf("wdt:P31"));
});
await t("wikidataToPlaces menerima POINT huruf besar (format QLever)", () => {
  const r = E.wikidataToPlaces({ results: { bindings: [{ item: { value: "http://www.wikidata.org/entity/Q9" }, itemLabel: { value: "Tugu" }, coord: { value: "POINT(107.6 -6.9)" }, img: { value: "http://commons.wikimedia.org/wiki/Special:FilePath/a.jpg" } }] } });
  assert.equal(r.length, 1); assert.equal(r[0].lon, 107.6); assert.equal(r[0].lat, -6.9); assert.match(r[0].tags.image, /^https:/);
});
await t("mergePlaces: QID sama digabung, nama sama ±300 m digabung, jauh dibiarkan", () => {
  const a = { id: "wv/1", name: "Museum Geologi", lat: -6.9, lon: 107.6, typeKey: "tourism=museum", tags: { name: "Museum Geologi", wikidata: "Q1" }, approx: true, src: { label: "Wikivoyage" } };
  const b = { id: "wd/Q1", name: "Museum Geologi Bandung", lat: -6.9001, lon: 107.6001, typeKey: "tourism=museum", tags: { name: "x", wikidata: "Q1", image: "img", sitelinks: "9" }, approx: false, src: { label: "Wikidata" } };
  const c = { id: "wv/2", name: "Museum Geologi", lat: -6.9002, lon: 107.6, typeKey: "tourism=museum", tags: { name: "Museum Geologi" }, approx: false, src: { label: "Wikivoyage" } };
  const d = { id: "wv/3", name: "Museum Geologi", lat: -6.95, lon: 107.6, typeKey: "tourism=museum", tags: { name: "Museum Geologi" }, approx: false, src: { label: "Wikivoyage" } };
  const m = E.mergePlaces([[a], [b, c, d]]);
  assert.equal(m.length, 2);
  assert.equal(m[0].tags.image, "img"); assert.equal(m[0].approx, false);
});

console.log("Query, URL");
await t("encode/decode state bolak-balik", () => {
  const s = { lat: -6.9, lon: 107.6, name: "Dago & sekitar", moods: ["ngopi", "alam"], prefs: ["wifi"], budget: "hemat", radiusId: "mid", openNow: true, seed: 777 };
  const d = E.decodeState("#" + E.encodeState(s));
  assert.deepEqual(d, { ...s, lat: -6.9, lon: 107.6 });
  assert.equal(E.decodeState("#foo=bar"), null);
});
await t("paymentInfo", () => assert.deepEqual(E.paymentInfo({ "payment:qris": "yes", "payment:cash": "yes", "payment:gopay": "yes" }), ["QRIS", "Tunai", "GoPay"]));

console.log("fetchPlaces (fetch palsu per host)");
const wikiFetch = (over = {}) => {
  const calls = [];
  const fn = async (url) => {
    const u = new URL(url); fn.urls.push(url);
    if (u.host === "nominatim.openstreetmap.org") return over.nom ? over.nom(u) : new Response("{}", { status: 200 }); calls.push(u.host + (u.searchParams.get("generator") ? "#geo" : u.searchParams.get("prop") === "revisions" ? "#rev" : ""));
    const h = (k) => over[k] ? over[k](u) : null;
    if (u.host === "query.wikidata.org" || u.host === "query-next.wikidata.org") { calls.push(u.host); return h("wd") || new Response(JSON.stringify(WD), { status: 200 }); }
    if (u.searchParams.get("generator")) return h("geo") || new Response(JSON.stringify({ query: { pages: { 1: { title: "Bandung", coordinates: [{ lat: -6.92, lon: 107.62 }] } } } }), { status: 200 });
    return h("rev") || new Response(JSON.stringify({ query: { pages: { 1: { title: "Bandung", revisions: [{ slots: { main: { "*": WT } } }] } } } }), { status: 200 });
  };
  fn.calls = calls; fn.urls = []; return fn;
};
const fpArgs = { cc: "id", lat: -6.92, lon: 107.61, radius: 3000, moods: ["ngopi", "budaya"], sleep: fastSleep, useCache: false, minCandidates: 1 };
await t("tiga sumber digabung; radius disaring", async () => {
  E.clearCooldowns();
  const f = wikiFetch();
  const r = await E.fetchPlaces({ ...fpArgs, fetchImpl: f });
  assert.ok(f.calls.includes("query-next.wikidata.org") && !f.calls.includes("query.wikidata.org") && f.calls.includes("en.wikivoyage.org#geo") && f.calls.includes("id.wikivoyage.org#rev"));
  const names = r.places.map((p) => p.name);
  assert.ok(names.includes("Kopi Toko Djawa") && names.includes("Museum Konferensi Asia Afrika"));
  assert.equal(r.meta.source, "network"); assert.deepEqual(r.meta.warnings, []);
  assert.ok(r.meta.counts.wikivoyage > 0 && r.meta.counts.wikidata === 1);
});
await t("satu sumber 429 lalu pulih (Retry-After dihormati, tidak gagal)", async () => {
  E.clearCooldowns();
  let n = 0;
  const f = wikiFetch({ wd: () => (n++ < 2 ? new Response("slow", { status: 429, headers: { "Retry-After": "2" } }) : null) });
  const ev = [];
  const r = await E.fetchPlaces({ ...fpArgs, fetchImpl: f, onStatus: (e) => ev.push(e) });
  assert.deepEqual(r.meta.warnings, []);
  assert.ok(ev.some((e) => e.type === "cooldown" && /wikidata\.org$/.test(e.host) && e.waitMs > 1500 && e.waitMs <= 2000));
  assert.equal(r.meta.counts.wikidata, 1);
});
await t("WDQS v2 gagal → v1 dipakai dengan kueri wikibase:around", async () => {
  E.clearCooldowns();
  const f = wikiFetch({ wd: (u) => (u.host === "query-next.wikidata.org" ? new Response("down", { status: 503 }) : null) });
  const r = await E.fetchPlaces({ ...fpArgs, fetchImpl: f });
  assert.deepEqual(r.meta.warnings, []); assert.equal(r.meta.counts.wikidata, 1);
  assert.ok(f.calls.indexOf("query-next.wikidata.org") < f.calls.indexOf("query.wikidata.org"));
  const v1 = f.urls.find((u) => u.startsWith("https://query.wikidata.org/")), v2 = f.urls.find((u) => u.startsWith("https://query-next.wikidata.org/"));
  assert.match(decodeURIComponent(v1), /wikibase:around/); assert.doesNotMatch(decodeURIComponent(v2), /wikibase:around/);
});
await t("Wikidata mati total tapi Wikivoyage hidup → hasil sebagian + peringatan", async () => {
  E.clearCooldowns();
  const f = wikiFetch({ wd: () => new Response("busy", { status: 503 }) });
  const r = await E.fetchPlaces({ ...fpArgs, fetchImpl: f });
  assert.ok(r.places.length > 0 && r.meta.warnings.length === 1 && r.meta.warnings[0].source === "Wikidata");
});
await t("semua sumber 429 → UpstreamError rate-limit", async () => {
  E.clearCooldowns();
  const f = async () => new Response("no", { status: 429, headers: { "Retry-After": "1" } });
  await assert.rejects(E.fetchPlaces({ ...fpArgs, fetchImpl: f }), (e) => e.kind === "rate-limit");
});
await t("radius diperluas bila kandidat kurang", async () => {
  E.clearCooldowns();
  const r = await E.fetchPlaces({ ...fpArgs, radius: 200, minCandidates: 50, fetchImpl: wikiFetch() });
  assert.equal(r.meta.expanded, true); assert.equal(r.meta.radius, 500);
});
await t("mode demo lewat pipeline penuh (tanpa cache) + 429 simulasi", async () => {
  E.clearCooldowns();
  const f = E.makeFlakyFetch(1, 1, E.makeDemoFetch());
  const r = await E.fetchPlaces({ lat: -6.9, lon: 107.6, radius: 6000, moods: ["ngopi", "alam"], fetchImpl: f, sleep: fastSleep, useCache: false, demo: true });
  assert.ok(r.places.length > 10 && r.places.every((p) => p.name.endsWith("(contoh)")));
  const sc = E.rank(r.places, { lat: -6.9, lon: 107.6, radius: r.meta.radius, moods: ["ngopi"], prefs: [], budget: "standar", openNow: false });
  assert.equal(E.pick(sc, { seed: 3 }).length, 6);
});

console.log("Edisi Wikivoyage per negara");
await t("hostsFor: lokal dulu, Inggris melengkapi", () => {
  assert.deepEqual(E.hostsFor("id"), ["id.wikivoyage.org", "en.wikivoyage.org"]);
  assert.deepEqual(E.hostsFor("JP"), ["ja.wikivoyage.org", "en.wikivoyage.org"]);
  assert.deepEqual(E.hostsFor("sg"), ["en.wikivoyage.org"]);
  assert.deepEqual(E.hostsFor(""), ["en.wikivoyage.org"]);
  assert.equal(E.editionFor("br"), "pt"); assert.equal(E.editionFor("ch"), "de"); assert.equal(E.editionFor("us"), "en");
});
await t("alias template Prancis: {{manger}} {{voir}} dan parameter nom/adresse", () => {
  const r = E.parseListings("fr.wikivoyage.org", "Paris", "{{manger | nom=Chez Paul | adresse=1 rue X | lat=48.85 | long=2.35 | description=Bistrot.}}\n{{voir | nom=Musée du Louvre | lat=48.86 | long=2.33}}", null);
  assert.equal(r.length, 2); assert.equal(r[0].typeKey, "amenity=restaurant"); assert.equal(r[0].tags["addr:street"], "1 rue X"); assert.equal(r[1].typeKey, "tourism=museum");
});
await t("kata kunci Jepang", () => {
  assert.equal(E.inferTypeKey("see", "京都国立博物館"), "tourism=museum");
  assert.equal(E.inferTypeKey("drink", "スターバックス カフェ"), "amenity=cafe");
  assert.equal(E.inferTypeKey("see", "大阪城"), "historic=castle");
});
await t("Jepang: baca ja + en, label Wikidata ja,en", async () => {
  E.clearCooldowns();
  const f = wikiFetch();
  const r = await E.fetchPlaces({ ...fpArgs, cc: "jp", lat: 35.68, lon: 139.76, fetchImpl: f });
  assert.ok(f.calls.includes("ja.wikivoyage.org#geo") && f.calls.includes("en.wikivoyage.org#geo") && !f.calls.some((c) => c.startsWith("id.")));
  assert.deepEqual(r.meta.hosts, ["ja.wikivoyage.org", "en.wikivoyage.org"]); assert.equal(r.meta.edition, "ja");
  assert.ok(f.urls.some((u) => decodeURIComponent(u).includes('wikibase:language "ja,en"')));
});
await t("negara tak dikenal/tak terdeteksi → hanya Inggris; deteksi memakai Nominatim", async () => {
  E.clearCooldowns();
  const f = wikiFetch({ nom: () => new Response(JSON.stringify({ address: { country_code: "jp" } }), { status: 200 }) });
  assert.equal(await E.detectCountry(35.1, 139.1, { fetchImpl: f }), "jp");
  const f2 = async () => new Response("x", { status: 500 });
  assert.equal(await E.detectCountry(10.1, 10.1, { fetchImpl: f2, sleep: fastSleep }), "");
});

console.log("Bagian lokasi (buildLocationParts)");
const FIX_ID = { address: { road: "Jalan Sabang", postcode: "10350", suburb: "Gondangdia", village: "Menteng", city: "Jakarta Pusat", state: "DKI Jakarta", country: "Indonesia", country_code: "id" } };
await t("alamat Indonesia: urutan spesifik → umum, wikidataId jalan null", () => {
  assert.deepEqual(E.buildLocationParts(FIX_ID), [
    { type: "ROAD", name: "Jalan Sabang", wikidataId: null },
    { type: "POSTCODE", name: "10350" },
    { type: "SUBURB", name: "Gondangdia" },
    { type: "VILLAGE", name: "Menteng" },
    { type: "CITY", name: "Jakarta Pusat" },
    { type: "STATE", name: "DKI Jakarta" },
    { type: "COUNTRY", name: "Indonesia" },
  ]);
  assert.equal(E.buildLocationParts(FIX_ID, "Q123")[0].wikidataId, "Q123");
});
await t("alamat luar negeri: town menang atas municipality, province jadi STATE", () => {
  const p = E.buildLocationParts({ address: { road: "Via Roma", town: "Montepulciano", municipality: "Siena", province: "Siena", country: "Italia" } });
  assert.deepEqual(p.map((x) => `${x.type}:${x.name}`), ["ROAD:Via Roma", "TOWN:Montepulciano", "STATE:Siena", "COUNTRY:Italia"]);
  assert.deepEqual(E.buildLocationParts({ address: { municipality: "Siena" } }), [{ type: "CITY", name: "Siena" }]);
  assert.equal(E.buildLocationParts({ address: { state: "A", province: "B" } })[0].name, "A", "state diutamakan dari province");
});
await t("tanpa road: tidak ada bagian ROAD; field kosong/spasi dilewati", () => {
  const p = E.buildLocationParts({ address: { suburb: "Dago", city: "Bandung", postcode: "  ", country: "Indonesia" } });
  assert.deepEqual(p.map((x) => x.type), ["SUBURB", "CITY", "COUNTRY"]);
});
await t("tanpa address → Address not found", () => {
  for (const bad of [{}, { address: {} }, { error: "Unable to geocode" }, null, undefined]) {
    assert.throws(() => E.buildLocationParts(bad), (e) => e.message === "Address not found" && e.kind === "not-found");
  }
});
await t("areaName & detailLine", () => {
  assert.equal(E.areaName(FIX_ID.address), "Gondangdia");
  assert.equal(E.areaName({ state: "Bali" }), "Bali");
  assert.equal(E.detailLine(E.buildLocationParts(FIX_ID)), "Jalan Sabang, Gondangdia, Menteng, Jakarta Pusat");
});

console.log("Klien Nominatim");
const nom = (seq) => { let i = 0; const urls = []; const fn = async (url, init) => { urls.push(url); const s = seq[Math.min(i++, seq.length - 1)]; if (s.throw) throw new TypeError("net"); return new Response(typeof s.body === "string" ? s.body : JSON.stringify(s.body ?? {}), { status: s.status ?? 200, headers: s.headers || {} }); }; fn.urls = urls; return fn; };
const nopts = (f) => ({ fetchImpl: f, sleep: fastSleep });
const REV_OK = { place_id: 1, osm_type: "way", osm_id: 5, display_name: "Jalan Sabang, Gondangdia, Jakarta", address: FIX_ID.address };
const reset = () => { E.clearCooldowns(); E.clearNominatimCache(); };

await t("reverse: parameter wajib, hasil dan pembulatan koordinat", async () => {
  reset();
  const f = nom([{ body: REV_OK }]);
  const r = await E.reverseGeocode(-6.1950049, 106.8300049, "id", nopts(f));
  const u = new URL(f.urls[0]);
  assert.equal(u.pathname, "/reverse");
  assert.deepEqual([u.searchParams.get("format"), u.searchParams.get("zoom"), u.searchParams.get("addressdetails"), u.searchParams.get("accept-language")], ["json", "18", "1", "id"]);
  assert.equal(u.searchParams.get("lat"), "-6.195"); assert.equal(u.searchParams.get("lon"), "106.83");
  assert.equal(r.name, "Gondangdia"); assert.equal(r.cc, "id"); assert.equal(r.osmType, "way");
  assert.equal(r.parts[0].type, "ROAD"); assert.match(r.detail, /Jalan Sabang/);
});
await t("reverse: cache per koordinat bulat (sekali request), bahasa berbeda = entri berbeda", async () => {
  reset();
  const f = nom([{ body: REV_OK }]);
  await E.reverseGeocode(-6.19500, 106.83000, "id", nopts(f));
  await E.reverseGeocode(-6.19501, 106.83001, "id", nopts(f));
  assert.equal(f.urls.length, 1);
  await E.reverseGeocode(-6.19500, 106.83000, "en", nopts(f));
  assert.equal(f.urls.length, 2);
});
await t("reverse: 429 dengan Retry-After lalu sukses", async () => {
  reset();
  const f = nom([{ status: 429, headers: { "Retry-After": "1" } }, { body: REV_OK }]);
  const r = await E.reverseGeocode(-6.2, 106.8, "id", nopts(f));
  assert.equal(f.urls.length, 2); assert.equal(r.cc, "id");
});
await t("reverse: 5xx dicoba maks 3× lalu galat 'unavailable'", async () => {
  reset();
  const f = nom([{ status: 503 }]);
  await assert.rejects(E.reverseGeocode(-6.3, 106.8, "id", nopts(f)), (e) => E.describeError(e) === "unavailable");
  assert.equal(f.urls.length, 3);
});
await t("reverse: galat jaringan dibedakan dari 5xx", async () => {
  reset();
  const f = nom([{ throw: true }]);
  await assert.rejects(E.reverseGeocode(-6.4, 106.8, "id", nopts(f)), (e) => E.describeError(e) === "network");
});
await t("reverse: 429 terus-menerus → rate-limit", async () => {
  reset();
  const f = nom([{ status: 429, headers: { "Retry-After": "1" } }]);
  await assert.rejects(E.reverseGeocode(-6.5, 106.8, "id", nopts(f)), (e) => E.describeError(e) === "rate-limit");
});
await t("reverse: 4xx lain (403/404) tidak dicoba ulang", async () => {
  for (const status of [403, 404, 400]) {
    reset();
    const f = nom([{ status }]);
    await assert.rejects(E.reverseGeocode(-6.6, 106.8, "id", nopts(f)), (e) => e.kind === "bad-request");
    assert.equal(f.urls.length, 1, `status ${status}`);
  }
});
await t("reverse: {error} 200 → Address not found, tanpa retry", async () => {
  reset();
  const f = nom([{ body: { error: "Unable to geocode" } }]);
  await assert.rejects(E.reverseGeocode(0.1, -30.1, "en", nopts(f)), (e) => e.message === "Address not found" && E.describeError(e) === "not-found");
  assert.equal(f.urls.length, 1);
});
await t("reverse: koordinat tidak valid ditolak sebelum request", async () => {
  reset();
  const f = nom([{ body: REV_OK }]);
  for (const [la, lo] of [[NaN, 1], [91, 0], [0, 181], [undefined, 3]]) await assert.rejects(E.reverseGeocode(la, lo, "id", nopts(f)), (e) => e.kind === "bad-request");
  assert.equal(f.urls.length, 0);
});
await t("email opsional ikut sebagai query bila dikonfigurasi", async () => {
  reset();
  E.nominatimConfig.email = "kontak@contoh.test";
  try {
    const f = nom([{ body: REV_OK }]);
    await E.reverseGeocode(-7.1, 110.1, "id", nopts(f));
    assert.equal(new URL(f.urls[0]).searchParams.get("email"), "kontak@contoh.test");
  } finally { E.nominatimConfig.email = ""; }
});
await t("search: parameter, pemetaan, buang lat/lon tidak valid", async () => {
  reset();
  const f = nom([{ body: [
    { display_name: "Dago, Bandung, Jawa Barat, Indonesia", name: "Dago", lat: "-6.88", lon: "107.61", address: { country_code: "ID" } },
    { display_name: "Rusak", lat: "abc", lon: "1" },
    { display_name: "Di luar jangkauan", lat: "95", lon: "1" },
    { display_name: "Tanpa koordinat" },
  ] }]);
  const r = await E.searchPlaces("  Dago ", "en", nopts(f));
  const u = new URL(f.urls[0]);
  assert.deepEqual([u.pathname, u.searchParams.get("q"), u.searchParams.get("limit"), u.searchParams.get("format"), u.searchParams.get("accept-language")], ["/search", "Dago", "5", "json", "en"]);
  assert.deepEqual(r, [{ label: "Dago, Bandung, Jawa Barat, Indonesia", name: "Dago", lat: -6.88, lon: 107.61, cc: "id" }]);
  assert.deepEqual(await E.searchPlaces("   ", "id", nopts(f)), []);
  assert.equal(f.urls.length, 1);
});
await t("search dapat dibatalkan", async () => {
  reset();
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(E.searchPlaces("x", "id", { ...nopts(nom([{ body: [] }])), signal: ctl.signal }), (e) => e.kind === "aborted");
});
await t("throttle: jarak antar request ≥ batas; pembatalan tidak memacetkan antrean", async () => {
  let clock = 1000;
  const sleep = async (ms) => { clock += ms; };
  const env = { sleep, now: () => clock };
  const gate = E.makeThrottle(1000);
  const starts = [];
  await Promise.all([1, 2, 3].map(async () => { await gate(undefined, env); starts.push(clock); }));
  assert.deepEqual(starts.map((s, i) => i === 0 ? true : s - starts[i - 1] >= 1000), [true, true, true]);
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(gate(ctl.signal, env), (e) => e.kind === "aborted");
  await gate(undefined, env); // tetap jalan
});
await t("detectCountry memakai reverse (ikut cache) dan memberi '' saat gagal", async () => {
  reset();
  const f = nom([{ body: { address: { country_code: "JP" } } }]);
  assert.equal(await E.detectCountry(35.12, 139.12, nopts(f)), "jp");
  assert.equal(await E.detectCountry(35.12, 139.12, nopts(f)), "jp");
  assert.equal(f.urls.length, 1);
  assert.equal(await E.detectCountry(1.5, 1.5, nopts(nom([{ body: { error: "x" } }]))), "");
});

console.log("Kartu bagikan");
await t("layoutRows: 6 baris muat di area daftar, sedikit baris dibatasi tinggi maks", () => {
  const six = S.layoutRows(6);
  assert.equal(six.ys.length, 6); assert.ok(six.h >= 110 && six.h <= 150);
  assert.equal(six.ys[0], 352); assert.ok(six.ys[5] + six.h <= 1128, "baris terakhir tidak menembus kaki kartu");
  assert.ok(six.ys.every((y, i) => i === 0 || y - six.ys[i - 1] === six.h + 12));
  assert.equal(S.layoutRows(2).h, 150);
  assert.equal(S.layoutRows(0).ys.length, 0);
});
await t("nama file kartu", () => {
  assert.equal(S.shareFileName("Pasar Baru & Sekitar", 1234), "kongkow-pasar-baru-sekitar-1234.png");
  assert.equal(S.shareFileName("京都", 1), "kongkow-lokasi-1.png");
});
await t("QR hanya ke situs (tanpa parameter) agar pemindai mencoba kocokan sendiri", () => {
  assert.equal(S.SITE_URL, "https://kongkow.netlify.app/");
  assert.ok(!/[?#]/.test(S.SITE_URL));
});
await t("encodeState ringkas: nilai bawaan dibuang, tetap bisa dipulihkan", () => {
  const base = { lat: -6.1950049, lon: 106.8300049, name: "Menteng", moods: ["ngopi", "alam"], prefs: [], budget: "standar", radiusId: "near", openNow: false, seed: 4321 };
  const h = E.encodeState(base);
  assert.equal(h, "lat=-6.1950&lon=106.8300&n=Menteng&m=ngopi,alam&s=4321");
  assert.deepEqual(E.decodeState("#" + h), { ...base, lat: -6.195, lon: 106.83 });
  assert.match(E.encodeState({ ...base, budget: "hemat", radiusId: "far" }), /b=hemat&r=far/);
});

if (process.argv.includes("--live")) {
  console.log("Live (Bandung, API Wikimedia sungguhan)");
  await t("Wikivoyage + Wikidata", async () => {
    E.clearCooldowns();
    const seen = new Set();
    const onStatus = (e) => { const k = e.type + e.host + e.status + e.attempt; if (e.type !== "try" && !seen.has(k)) { seen.add(k); console.log("   status:", JSON.stringify(e)); } };
    const args = { lat: -6.9218, lon: 107.6071, radius: 3000, moods: ["ngopi", "budaya", "alam"], onStatus, useCache: false };
    const r = await E.fetchPlaces(args);
    console.log("   dipindai:", r.places.length, "meta:", JSON.stringify(r.meta));
    const sc = E.rank(r.places, { lat: args.lat, lon: args.lon, radius: r.meta.radius, moods: args.moods, prefs: [], budget: "standar", openNow: false });
    E.pick(sc, { seed: 7 }).forEach((s, i) => console.log(`   ${i + 1}. ${s.type.emoji} ${s.name} [${s.src.label}] — ${E.formatDistance(s.dist)} · cocok ${s.match}% · peluang ${(s.chance * 100).toFixed(0)}%`));
    assert.ok(r.places.length > 6);
  });
}

console.log(`\n${pass} uji lulus${process.exitCode ? ", ADA YANG GAGAL" : ""}.`);
