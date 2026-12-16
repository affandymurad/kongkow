/* Kartu hasil yang bisa dibagikan: gambar PNG 1080×1350 (rasio 4:5) bertema sama dengan situs
 * (kertas krem, border tebal, bayangan keras, ubin pastel, font Fraunces + Instrument Sans).
 * Menggambar di <canvas>; QR menuju kocokan yang sama dimuat dari CDN dan boleh gagal (kartu tetap jadi).
 */
import { formatDistance, travelEstimate } from "./engine.js";

export const CARD = { w: 1080, h: 1350 };

/** Alamat situs yang dituju QR. Tetap, bukan location.origin, supaya kartu yang dibuat dari localhost/preview pun menuju situs asli. */
export const SITE_URL = "https://kongkow.netlify.app/";

/** URL lengkap QR: alamat situs + hash (lokasi, suasana, seed). Murni, bisa diuji. */
export function shareUrl(hash) {
  const h = String(hash || "").replace(/^#/, "");
  return h ? `${SITE_URL}#${h}` : SITE_URL;
}

/** Tampilan tanpa skema ("kongkow.netlify.app/#lat=…") dan hostnya. */
export function displayUrl(url) {
  const bare = String(url).replace(/^https?:\/\//, "");
  let host = bare.split(/[/#?]/)[0];
  return { bare, host };
}

/** Bagi teks tanpa spasi (URL) menjadi maks `maxLines` baris sesuai lebar; sisanya dipotong dengan "…". */
function wrapChars(ctx, text, maxW, maxLines) {
  const lines = [];
  let line = "";
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxW && line) {
      lines.push(line);
      line = ch;
      if (lines.length === maxLines) break;
    } else line += ch;
  }
  if (lines.length < maxLines && line) lines.push(line);
  const used = lines.join("").length;
  if (used < text.length) lines[lines.length - 1] = ellipsize(ctx, lines[lines.length - 1] + "…" + "", maxW);
  return lines.slice(0, maxLines);
}

const INK = "#231e17", PAPER = "#f6f1e7", CARD_BG = "#fffdf8", MUTED = "#6e665a", LINE = "#ddd4c4", ACCENT = "#b4451f", BUTTER = "#ffe08a";
export const TONE_FILL = { food: "#ffc3a6", cafe: "#ffe08a", sweet: "#f9c6da", night: "#dccbf7", play: "#b8dcf6", culture: "#f2d9a6", calm: "#bfe6cc", nature: "#c9e9a8", view: "#a9e0e0", shop: "#f7bfe9" };

const DISPLAY = '"Fraunces", Georgia, serif';
const SANS = '"Instrument Sans", system-ui, sans-serif';
const EMOJI = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji"';

const LIST_TOP = 352, LIST_BOTTOM = 1128, ROW_GAP = 12, ROW_MAX = 150;

/** Tinggi dan posisi baris untuk n tempat (murni, bisa diuji). */
export function layoutRows(n) {
  const rows = Math.max(1, n);
  const h = Math.min(ROW_MAX, Math.floor((LIST_BOTTOM - LIST_TOP - ROW_GAP * (rows - 1)) / rows));
  return { h, ys: Array.from({ length: n }, (_, i) => LIST_TOP + i * (h + ROW_GAP)) };
}

/** Teks yang dikirim bersama gambar (WhatsApp, share sheet). */
export function shareText({ t, locName, picked, url }) {
  const lines = picked.map((p, i) => `${i + 1}. ${p.name} (${formatDistance(p.dist)})`);
  return `${t("share.text", { n: picked.length, loc: locName })}\n${lines.join("\n")}\n\n${t("share.textLink", { url })}`;
}

export function shareFileName(locName, seed) {
  const slug = String(locName).normalize("NFKD").replace(/[^\w]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "lokasi";
  return `kongkow-${slug}-${seed}.png`;
}

/* ── Util gambar ── */

function rr(ctx, x, y, w, h, r) {
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

/** Kotak bergaya stiker: bayangan keras + isi + border tebal. */
function sticker(ctx, x, y, w, h, { r = 22, fill = CARD_BG, shadow = 6, border = 3 } = {}) {
  if (shadow) { rr(ctx, x + shadow, y + shadow, w, h, r); ctx.fillStyle = INK; ctx.fill(); }
  rr(ctx, x, y, w, h, r);
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = border; ctx.strokeStyle = INK; ctx.stroke();
}

function ellipsize(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + "…").width <= maxW) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + "…";
}

function fitFont(ctx, text, weight, startPx, maxW, family = DISPLAY, minPx = 40) {
  let px = startPx;
  do { ctx.font = `${weight} ${px}px ${family}`; px -= 2; } while (ctx.measureText(text).width > maxW && px >= minPx);
}

async function ensureFonts() {
  if (typeof document === "undefined" || !document.fonts?.load) return;
  const jobs = ["700 56px Fraunces", "600 34px Fraunces", "700 26px Fraunces", "500 24px 'Instrument Sans'", "700 24px 'Instrument Sans'"].map((f) => document.fonts.load(f));
  await Promise.race([Promise.allSettled(jobs), new Promise((r) => setTimeout(r, 2500))]);
}

/* ── QR (opsional, dari CDN) ── */

let qrLib;
async function loadQr() {
  if (qrLib !== undefined) return qrLib;
  try {
    const m = await Promise.race([import("https://esm.sh/qrcode-generator@1.4.4"), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 5000))]);
    qrLib = m.default || m;
  } catch { qrLib = null; }
  return qrLib;
}

async function makeQr(url) {
  const lib = await loadQr();
  if (!lib) return null;
  try {
    const qr = lib(0, "L");
    qr.addData(url);
    qr.make();
    return qr;
  } catch { return null; }
}

/* ── Kartu ── */

/**
 * opts = { picked, locName, moods:[{emoji,label}], lang, t, seed, url }
 * Mengembalikan { blob, hasQr }.
 */
export async function renderShareCard({ picked, locName, moods, t, seed, url }) {
  await ensureFonts();
  const qr = await makeQr(url);

  const canvas = document.createElement("canvas");
  canvas.width = CARD.w; canvas.height = CARD.h;
  const ctx = canvas.getContext("2d");
  const W = CARD.w, H = CARD.h, PAD = 56;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  // latar kertas berbintik
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(35,30,23,.09)";
  for (let y = 11; y < H; y += 22) for (let x = 11; x < W; x += 22) ctx.fillRect(x, y, 2, 2);

  // bar atas
  ctx.fillStyle = "rgba(246,241,231,.94)"; ctx.fillRect(0, 0, W, 112);
  ctx.fillStyle = INK; ctx.fillRect(0, 110, W, 3);
  ctx.font = `700 58px ${DISPLAY}`;
  ctx.fillStyle = INK; ctx.fillText("kongkow", PAD, 80);
  const lw = ctx.measureText("kongkow").width;
  ctx.fillStyle = ACCENT; ctx.fillText(".", PAD + lw, 80);

  // stiker miring
  ctx.save();
  ctx.translate(W - PAD - 150, 58);
  ctx.rotate((-3 * Math.PI) / 180);
  ctx.font = `700 22px ${SANS}`;
  const stickerText = t("top.sticker");
  const sw = ctx.measureText(stickerText).width + 40;
  sticker(ctx, -sw / 2 - 0, -22, sw, 44, { r: 22, fill: BUTTER, shadow: 3, border: 3 });
  ctx.fillStyle = INK; ctx.textAlign = "center"; ctx.fillText(stickerText, 0, 8);
  ctx.restore();
  ctx.textAlign = "left";

  // judul
  const title = t("res.h", { n: picked.length });
  fitFont(ctx, title, 700, 78, W - PAD * 2);
  ctx.fillStyle = INK; ctx.fillText(title, PAD, 206);
  // penanda sorot di bawah judul
  ctx.fillStyle = BUTTER; ctx.fillRect(PAD, 222, Math.min(ctx.measureText(title).width, 520), 12);

  ctx.font = `600 31px ${SANS}, ${EMOJI}`;
  ctx.fillStyle = INK;
  ctx.fillText(ellipsize(ctx, `📍 ${locName}`, W - PAD * 2), PAD, 276);
  ctx.font = `500 28px ${SANS}, ${EMOJI}`;
  ctx.fillStyle = MUTED;
  ctx.fillText(ellipsize(ctx, moods.map((m) => `${m.emoji} ${m.label}`).join("  +  "), W - PAD * 2), PAD, 318);

  // baris tempat
  const { h: rowH, ys } = layoutRows(picked.length);
  picked.forEach((p, i) => {
    const x = PAD, y = ys[i], w = W - PAD * 2;
    ctx.save();
    ctx.translate(x + w / 2, y + rowH / 2);
    ctx.rotate(((i % 2 ? 0.35 : -0.35) * Math.PI) / 180);
    ctx.translate(-(x + w / 2), -(y + rowH / 2));

    sticker(ctx, x, y, w, rowH, { r: 22, shadow: 6 });

    // nomor
    const cy = y + rowH / 2;
    ctx.beginPath(); ctx.arc(x + 46, cy, 25, 0, Math.PI * 2); ctx.fillStyle = INK; ctx.fill();
    ctx.fillStyle = PAPER; ctx.font = `700 28px ${DISPLAY}`; ctx.textAlign = "center";
    ctx.fillText(String(i + 1), x + 46, cy + 10);
    ctx.textAlign = "left";

    // ubin emoji
    const tile = Math.min(84, rowH - 28);
    const tx = x + 90, ty = cy - tile / 2;
    ctx.save();
    ctx.translate(tx + tile / 2, cy); ctx.rotate((-4 * Math.PI) / 180); ctx.translate(-(tx + tile / 2), -cy);
    sticker(ctx, tx, ty, tile, tile, { r: 18, fill: TONE_FILL[p.type.group] || BUTTER, shadow: 0, border: 3 });
    ctx.font = `${Math.round(tile * 0.58)}px ${EMOJI}`;
    ctx.textAlign = "center"; ctx.fillStyle = INK;
    ctx.fillText(p.type.emoji, tx + tile / 2, cy + tile * 0.2);
    ctx.restore();
    ctx.textAlign = "left";

    // teks
    const textX = tx + tile + 24;
    const rightW = 124;
    const textW = x + w - rightW - 18 - textX;
    ctx.fillStyle = INK; ctx.font = `600 ${rowH < 130 ? 33 : 36}px ${DISPLAY}`;
    ctx.fillText(ellipsize(ctx, p.name, textW), textX, cy - 6);
    const tr = travelEstimate(p.dist);
    const sub = `${p.type.label} · ${formatDistance(p.dist)} · ${tr.emoji} ±${tr.minutes} ${t("card.min")}`;
    ctx.font = `500 24px ${SANS}, ${EMOJI}`; ctx.fillStyle = MUTED;
    ctx.fillText(ellipsize(ctx, sub, textW), textX, cy + 30);

    // kecocokan
    const bx = x + w - rightW - 6, bw = rightW - 8;
    ctx.fillStyle = INK; ctx.font = `700 34px ${DISPLAY}`; ctx.textAlign = "right";
    ctx.fillText(`${p.match}%`, x + w - 24, cy - 4);
    ctx.textAlign = "left";
    rr(ctx, bx, cy + 8, bw, 14, 7); ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = INK; ctx.stroke();
    ctx.save(); rr(ctx, bx, cy + 8, bw, 14, 7); ctx.clip();
    ctx.fillStyle = TONE_FILL[p.type.group] || BUTTER; ctx.fillRect(bx, cy + 8, (bw * p.match) / 100, 14);
    ctx.restore();
    rr(ctx, bx, cy + 8, bw, 14, 7); ctx.lineWidth = 2.5; ctx.strokeStyle = INK; ctx.stroke();

    ctx.restore();
  });

  // kaki
  ctx.fillStyle = INK; ctx.fillRect(0, 1150, W, 3);
  ctx.fillStyle = "rgba(255,253,248,.85)"; ctx.fillRect(0, 1153, W, H - 1153);
  const boxS = 170, boxX = PAD, boxY = 1166;
  sticker(ctx, boxX, boxY, boxS, boxS, { r: 18, fill: "#fff", shadow: 5, border: 3 });
  if (qr) {
    const n = qr.getModuleCount();
    const m = Math.max(3, Math.floor((boxS - 20) / n));
    const size = m * n, ox = boxX + (boxS - size) / 2, oy = boxY + (boxS - size) / 2;
    ctx.fillStyle = INK;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect(ox + c * m, oy + r * m, m, m);
  } else {
    ctx.font = `64px ${EMOJI}`; ctx.textAlign = "center"; ctx.fillStyle = INK;
    ctx.fillText("🎲", boxX + boxS / 2, boxY + boxS / 2 + 22);
    ctx.textAlign = "left";
  }

  const fx = boxX + boxS + 30, fw = W - fx - PAD;
  const { bare, host } = displayUrl(url);

  ctx.fillStyle = INK; ctx.font = `700 28px ${SANS}`;
  ctx.fillText(ellipsize(ctx, qr ? t("card.scan") : t("card.noqr"), fw), fx, 1196);

  // domain situs (besar) dan nomor kocokan di kanan
  ctx.fillStyle = ACCENT; ctx.font = `700 38px ${DISPLAY}`;
  ctx.fillText(ellipsize(ctx, host, fw - 200), fx, 1240);
  ctx.fillStyle = MUTED; ctx.font = `500 23px ${SANS}, ${EMOJI}`; ctx.textAlign = "right";
  ctx.fillText(t("meta.roll", { s: seed }), W - PAD, 1240);
  ctx.textAlign = "left";

  // URL persis seperti yang dikodekan QR
  ctx.fillStyle = INK; ctx.font = `500 21px ${SANS}`;
  wrapChars(ctx, bare, fw, 2).forEach((ln, i) => ctx.fillText(ln, fx, 1272 + i * 26));

  // pembuat
  ctx.font = `700 23px ${SANS}`; ctx.fillStyle = INK;
  const by = `${t("card.by")}  ·  `;
  ctx.fillText(by, fx, 1328);
  const byW = ctx.measureText(by).width;
  ctx.fillStyle = ACCENT; ctx.font = `600 23px ${SANS}`;
  ctx.fillText("affandymurad.github.io", fx + byW, 1328);

  // garis tepi kartu
  ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.strokeRect(3, 3, W - 6, H - 6);

  const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
  if (!blob) throw new Error("toBlob gagal");
  return { blob, hasQr: !!qr };
}
