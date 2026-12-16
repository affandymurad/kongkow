/* Fungsi murni: respons Nominatim → daftar bagian lokasi. Tanpa jaringan, mudah diuji. */

export class AddressNotFoundError extends Error {
  constructor() {
    super("Address not found");
    this.name = "AddressNotFoundError";
    this.kind = "not-found";
  }
}

export const PartType = Object.freeze({
  ROAD: "ROAD", POSTCODE: "POSTCODE", SUBURB: "SUBURB", TOWN: "TOWN", CITY: "CITY", VILLAGE: "VILLAGE", STATE: "STATE", COUNTRY: "COUNTRY",
});

const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * Urutan: jalan → kode pos → area terkecil (suburb → town → municipality) → desa → kota → provinsi → negara,
 * yaitu dari yang paling spesifik ke yang paling umum. Field kosong dilewati.
 * `roadWikidataId` opsional (null bila tidak diketahui). Melempar AddressNotFoundError bila tidak ada address.
 */
export function buildLocationParts(response, roadWikidataId = null) {
  const a = response?.address;
  if (!a || typeof a !== "object" || !Object.keys(a).length) throw new AddressNotFoundError();

  const parts = [];
  const push = (type, value, extra) => {
    const name = clean(value);
    if (name) parts.push({ type, name, ...(extra || {}) });
  };

  push(PartType.ROAD, a.road, { wikidataId: roadWikidataId ?? null });
  push(PartType.POSTCODE, a.postcode);
  if (clean(a.suburb)) push(PartType.SUBURB, a.suburb);
  else if (clean(a.town)) push(PartType.TOWN, a.town);
  else if (clean(a.municipality)) push(PartType.CITY, a.municipality);
  push(PartType.VILLAGE, a.village);
  push(PartType.CITY, a.city);
  push(PartType.STATE, a.state ?? a.province);
  push(PartType.COUNTRY, a.country);
  return parts;
}

/** Nama area singkat untuk label lokasi (kelurahan/kawasan; jatuh ke kota atau provinsi). */
export function areaName(address) {
  const a = address || {};
  for (const k of ["suburb", "neighbourhood", "quarter", "village", "city_district", "city", "town", "municipality", "county", "state", "province", "country"]) {
    const v = clean(a[k]);
    if (v) return v;
  }
  return null;
}

/** Baris alamat ringkas: jalan, area, kota, provinsi (tanpa kode pos dan negara), tanpa duplikat. */
export function detailLine(parts, max = 4) {
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    if (p.type === PartType.POSTCODE || p.type === PartType.COUNTRY) continue;
    const k = p.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p.name);
  }
  return out.slice(0, max).join(", ");
}
