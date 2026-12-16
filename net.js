/* Lapisan jaringan bersama: penyimpanan aman, cooldown per host, fetch tahan 429/5xx.
 * Tidak menyentuh DOM, bisa diuji di Node. Dipakai engine.js dan nominatim.js.
 */

/* ───────────────────────── Penyimpanan aman (Node & browser) ───────────────────────── */

export const store = {
  get(k) { try { return typeof localStorage !== "undefined" ? localStorage.getItem(k) : null; } catch { return null; } },
  set(k, v) { try { if (typeof localStorage !== "undefined") localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { if (typeof localStorage !== "undefined") localStorage.removeItem(k); } catch { /* abaikan */ } },
};

/* Cooldown per endpoint: tersimpan lintas muat ulang supaya refresh beruntun tidak memperparah 429. */
const COOL_KEY = "kk:cool";
const memCool = {};
function readCool() {
  try { return { ...JSON.parse(store.get(COOL_KEY) || "{}"), ...memCool }; } catch { return { ...memCool }; }
}
export function coolRemaining(endpoint, now = Date.now()) {
  return Math.max(0, (readCool()[endpoint] || 0) - now);
}
export function setCool(endpoint, until) {
  memCool[endpoint] = until;
  const all = readCool();
  for (const k of Object.keys(all)) if (all[k] < Date.now()) delete all[k];
  store.set(COOL_KEY, JSON.stringify(all));
}
export function clearCooldowns() {
  for (const k of Object.keys(memCool)) delete memCool[k];
  store.del(COOL_KEY);
}

/* ───────────────────────── Fetch tahan 429 ───────────────────────── */

export class UpstreamError extends Error {
  constructor(message, { kind = "unavailable", status = 0, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.kind = kind;            // "rate-limit" | "unavailable" | "bad-request" | "aborted"
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new UpstreamError("Dibatalkan", { kind: "aborted" })); }, { once: true });
});

/** Retry-After boleh berupa detik atau tanggal HTTP. Hasil dibatasi 1–60 detik; null jika tidak ada. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const s = String(value).trim();
  let ms = null;
  if (/^\d+(\.\d+)?$/.test(s)) ms = parseFloat(s) * 1000;
  else { const d = Date.parse(s); if (!Number.isNaN(d)) ms = d - now; }
  if (ms == null) return null;
  return Math.min(60000, Math.max(1000, ms));
}

export function backoffMs(attempt, rnd = Math.random) {
  return Math.min(30000, 2000 * 2 ** attempt) * (0.8 + 0.4 * rnd());
}



const hostOf = (u) => { try { return new URL(u).host; } catch { return u; } };

/**
 * Permintaan dengan: rotasi mirror, hormati Retry-After, backoff eksponensial + jitter,
 * cooldown tersimpan per endpoint, timeout, dan hitung mundur ke UI lewat onStatus.
 *
 *  build(endpoint) → { url, init }
 *  parse(response) → data   (lempar UpstreamError / Error biasa untuk memicu retry)
 */
export async function resilientFetch({
  endpoints, build, parse, onStatus = () => {}, signal,
  maxAttempts = 5, timeoutMs = 22000, deadlineMs = 70000, fatalStatuses = [400, 404],
  fetchImpl = (...a) => fetch(...a), sleep = defaultSleep, rnd = Math.random, now = () => Date.now(),
}) {
  let last = null;
  const reason = {};
  const t0 = now();

  const wait = async (ms, info) => {
    let left = ms;
    while (left > 0) {
      onStatus({ ...info, remainingMs: left, waitMs: ms });
      const step = Math.min(250, left);
      await sleep(step, signal);
      left -= step;
    }
    onStatus({ ...info, remainingMs: 0, waitMs: ms });
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) throw new UpstreamError("Dibatalkan", { kind: "aborted" });
    if (attempt > 0 && now() - t0 > deadlineMs) break;

    // pilih endpoint dengan sisa cooldown terkecil; seri → putar bergantian
    const ranked = endpoints
      .map((ep, i) => ({ ep, left: coolRemaining(ep, now()), order: (i - attempt + endpoints.length * 10) % endpoints.length }))
      .sort((a, b) => a.left - b.left || a.order - b.order);
    const { ep, left } = ranked[0];
    if (left > 0) await wait(left, { type: "cooldown", status: reason[ep] || 429, attempt: attempt + 1, max: maxAttempts, host: hostOf(ep) });

    onStatus({ type: "try", attempt: attempt + 1, max: maxAttempts, host: hostOf(ep) });

    const { url, init } = build(ep);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onAbort = () => ctl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    // Setiap kegagalan menandai mirror itu "dingin" sementara. Percobaan berikutnya langsung pindah ke mirror
    // yang masih bebas; hanya jika SEMUA mirror dingin, awal iterasi berikutnya menunggu dengan hitung mundur.
    const fail = (error, coolMs, status) => {
      last = error;
      reason[ep] = status;
      setCool(ep, now() + coolMs);
      onStatus({
        type: error.kind === "rate-limit" ? "rate-limit" : "retry-error",
        status, attempt: attempt + 1, max: maxAttempts, host: hostOf(ep), waitMs: coolMs, remainingMs: coolMs, switching: true,
      });
    };

    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: ctl.signal });
    } catch (e) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) throw new UpstreamError("Dibatalkan", { kind: "aborted" });
      fail(new UpstreamError(ctl.signal.aborted ? "Server terlalu lama menjawab." : "Koneksi ke server peta gagal.", { kind: "unavailable" }), 5000, 0);
      continue;
    }
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);

    if (fatalStatuses.includes(res.status)) throw new UpstreamError("Permintaan ditolak server.", { kind: "bad-request", status: res.status });
    if (res.status === 429) {
      const ms = parseRetryAfter(res.headers?.get?.("Retry-After"), now()) ?? backoffMs(attempt, rnd);
      fail(new UpstreamError("Server peta sedang membatasi permintaan (429).", { kind: "rate-limit", status: 429, retryAfterMs: ms }), ms, 429);
      continue;
    }
    if (res.status >= 500 || res.status === 403 || res.status === 406) {
      // 5xx = server penuh; 403/406 = ditolak oleh mirror tertentu (mis. Overpass menolak klien tanpa User-Agent)
      const ms = Math.min(parseRetryAfter(res.headers?.get?.("Retry-After"), now()) ?? backoffMs(attempt, rnd) * .6, 15000);
      fail(new UpstreamError(`Server peta sedang sibuk (${res.status}).`, { kind: "unavailable", status: res.status, retryAfterMs: ms }), ms, res.status);
      continue;
    }
    if (!res.ok) {
      fail(new UpstreamError(`Server peta menjawab ${res.status}.`, { kind: "unavailable", status: res.status }), 10000, res.status);
      continue;
    }

    try {
      const data = await parse(res);
      onStatus({ type: "ok", host: hostOf(ep), attempt: attempt + 1 });
      return data;
    } catch (e) {
      // 200 tapi isinya bukan data (mis. halaman error XML dari mirror yang database-nya mati)
      fail(e instanceof UpstreamError ? e : new UpstreamError("Jawaban server peta tidak terbaca.", { kind: "unavailable", status: res.status }), 20000, res.status);
    }
  }
  throw last || new UpstreamError("Server peta tidak bisa dihubungi.");
}

/** fetch palsu untuk demo/uji: N permintaan pertama dijawab 429. */
export function makeFlakyFetch(n, retryAfterSec = 3, real = (...a) => fetch(...a)) {
  let left = n;
  return async (url, init) => {
    if (left > 0) {
      left--;
      return new Response("Too Many Requests", { status: 429, headers: retryAfterSec ? { "Retry-After": String(retryAfterSec) } : {} });
    }
    return real(url, init);
  };
}


// Wikimedia dan Nominatim menolak klien tanpa User-Agent (403). Browser mengirim sendiri; di Node kita isi.
export const NODE_INIT = typeof document === "undefined" ? { headers: { "User-Agent": "kongkow/1.0 (no AI)" } } : {};
