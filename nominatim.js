/* Klien Nominatim (OpenStreetMap) yang patuh kebijakan penggunaan:
 *  - maksimal 1 request/detik (antrean bersama untuk reverse, search, dan deteksi negara)
 *  - cache reverse geocode per koordinat yang dibulatkan (memori + sessionStorage)
 *  - bisa dibatalkan (AbortController), retry eksponensial maks 3× hanya untuk 429/5xx/jaringan
 *  - 4xx lain (mis. 403 = diblokir) tidak dicoba ulang
 * Browser tidak boleh mengatur User-Agent; identifikasi lewat Referer otomatis dan, bila diisi, `email`.
 */
import { resilientFetch, UpstreamError, defaultSleep, NODE_INIT } from "./net.js";
import { buildLocationParts, areaName, detailLine, AddressNotFoundError } from "./locationParts.js";

export { buildLocationParts, areaName, detailLine, AddressNotFoundError, PartType } from "./locationParts.js";

export const NOMINATIM_BASE = "https://nominatim.openstreetmap.org";

/** Bisa diubah dari app/tes. `email` opsional: isi kontak sendiri bila ingin ikut dikirim sebagai identifikasi. */
export const config = { email: "", minGapMs: 1100, cacheDecimals: 4 };

const FATAL = [400, 401, 403, 404, 405, 406, 410, 414];

/* ── Antrean 1 req/detik ── */

export function makeThrottle(minGapMs) {
  let last = -Infinity;
  let tail = Promise.resolve();
  return (signal, { sleep = defaultSleep, now = () => Date.now() } = {}) => {
    const run = tail.then(async () => {
      if (signal?.aborted) throw new UpstreamError("Dibatalkan", { kind: "aborted" });
      const wait = last + (typeof minGapMs === "function" ? minGapMs() : minGapMs) - now();
      if (wait > 0) await sleep(wait, signal);
      last = now();
    });
    tail = run.catch(() => {}); // satu kegagalan/pembatalan tidak boleh memacetkan antrean
    return run;
  };
}
const gate = makeThrottle(() => config.minGapMs);

/* ── Cache reverse geocode ── */

const mem = new Map();
const session = () => { try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; } catch { return null; } };
const cacheKey = (lat, lon, lang) => `kk:rg:${lang}:${lat.toFixed(config.cacheDecimals)},${lon.toFixed(config.cacheDecimals)}`;
const readCache = (k) => {
  if (mem.has(k)) return mem.get(k);
  try { const v = session()?.getItem(k); if (v) { const o = JSON.parse(v); mem.set(k, o); return o; } } catch { /* abaikan */ }
  return null;
};
const writeCache = (k, v) => { mem.set(k, v); try { session()?.setItem(k, JSON.stringify(v)); } catch { /* kuota penuh: cukup memori */ } };
export function clearNominatimCache() {
  mem.clear();
  try { const s = session(); if (s) Object.keys(s).filter((k) => k.startsWith("kk:rg:")).forEach((k) => s.removeItem(k)); } catch { /* abaikan */ }
}

/* ── Permintaan ── */

function request(path, opts = {}) {
  const real = opts.fetchImpl || ((...a) => fetch(...a));
  const email = config.email ? `&email=${encodeURIComponent(config.email)}` : "";
  return resilientFetch({
    endpoints: [NOMINATIM_BASE],
    build: (ep) => ({ url: `${ep}${path}${email}`, init: { headers: { Accept: "application/json", ...(NODE_INIT.headers || {}) } } }),
    parse: (r) => r.json(),
    signal: opts.signal, onStatus: opts.onStatus, sleep: opts.sleep,
    fetchImpl: async (url, init) => { await gate(init?.signal ?? opts.signal, { sleep: opts.sleep, now: opts.now }); return real(url, init); },
    maxAttempts: 3, timeoutMs: 15000, deadlineMs: 40000, fatalStatuses: FATAL,
  });
}

const validCoord = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/**
 * Koordinat → alamat. Mengembalikan { lat, lon, name, detail, parts, cc, displayName, osmType, osmId }.
 * Error bertipe: UpstreamError (kind "rate-limit" | "unavailable" | "bad-request" | "aborted") atau AddressNotFoundError.
 */
export async function reverseGeocode(lat, lon, lang = "id", opts = {}) {
  if (!validCoord(lat, lon)) throw new UpstreamError("Koordinat tidak valid.", { kind: "bad-request" });
  const d = config.cacheDecimals;
  const rlat = Number(lat.toFixed(d)), rlon = Number(lon.toFixed(d));
  const key = cacheKey(rlat, rlon, lang);
  const hit = readCache(key);
  if (hit) return hit;

  const data = await request(`/reverse?format=json&zoom=18&addressdetails=1&accept-language=${encodeURIComponent(lang)}&lat=${rlat}&lon=${rlon}`, opts);
  const parts = buildLocationParts(data); // melempar AddressNotFoundError bila {error} / tanpa address
  const result = {
    lat: rlat, lon: rlon, parts,
    name: areaName(data.address) || data.display_name?.split(",")[0] || null,
    detail: detailLine(parts),
    cc: String(data.address.country_code || "").toLowerCase(),
    displayName: data.display_name || "",
    osmType: data.osm_type || null, osmId: data.osm_id ?? null,
  };
  writeCache(key, result);
  return result;
}

/** Cari nama tempat → [{ label, name, lat, lon, cc }] (hasil dengan koordinat tidak valid dibuang). */
export async function searchPlaces(query, lang = "id", opts = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await request(`/search?q=${encodeURIComponent(q)}&accept-language=${encodeURIComponent(lang)}&format=json&limit=5&addressdetails=1`, opts);
  if (!Array.isArray(data)) return [];
  return data
    .map((d) => ({
      label: String(d.display_name || ""),
      name: String(d.name || d.display_name || "").split(",")[0].trim(),
      lat: parseFloat(d.lat), lon: parseFloat(d.lon),
      cc: String(d.address?.country_code || "").toLowerCase(),
    }))
    .filter((p) => p.label && validCoord(p.lat, p.lon));
}

/** Kode negara titik ini ("" bila gagal). Memakai reverseGeocode, jadi ikut cache dan antrean. */
export async function detectCountry(lat, lon, opts = {}) {
  try {
    return (await reverseGeocode(lat, lon, opts.lang || "en", opts)).cc;
  } catch (e) {
    if (e.kind === "aborted") throw e;
    return "";
  }
}

/** Jenis galat untuk pesan ke pengguna: network | rate-limit | unavailable | not-found | aborted | other. */
export function describeError(e) {
  if (!e) return "other";
  if (e.kind === "aborted") return "aborted";
  if (e.kind === "not-found") return "not-found";
  if (e.kind === "rate-limit") return "rate-limit";
  if (e.kind === "unavailable") return e.status === 0 ? "network" : "unavailable";
  return "other";
}
