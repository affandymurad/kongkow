# Kongkow tanpa AI

Tempat nongkrong dari **Wikivoyage + Wikidata** (cara yang sama dengan proyek megacity), dipilih dengan skor dan undian berbobot. Tidak ada Gemini, backend, maupun API key.

## Menjalankan

Cukup file statis, tanpa build. Harus lewat server (bukan klik dua kali pada `index.html`):

```bash
npx serve .                  # dev lokal (atau: npm start)
node test.mjs          # 68 uji offline
node test.mjs --live   # + satu panggilan nyata ke API Wikimedia (Bandung)
```

Parameter URL untuk uji:

| Parameter | Fungsi |
|---|---|
| `?demo=1` | Data contoh karangan (nama diberi "(contoh)"), melewati seluruh pipeline. Untuk uji tampilan saat offline. |
| `?sim429=3&ra=8` | 3 permintaan pertama ke API nyata dijawab 429 dengan `Retry-After: 8`, untuk melihat penanganannya. |

## Sumber data (disalin dari megacity)

0. **Edisi mengikuti negara** (tabel `COUNTRY_EDITION` disalin dari megacity). Negara titik dicari lewat Nominatim (atau kode negara dari preset/hasil pencarian). Edisi lokal dibaca lebih dulu dan edisi Inggris melengkapi: Indonesia → `id` + `en`, Jepang → `ja` + `en`, Prancis → `fr` + `en`; negara tanpa edisi sendiri (mis. Singapura) → `en` saja. Label Wikidata mengikuti bahasa edisi.
1. **MediaWiki geosearch** (`generator=geosearch`, radius 10 km) pada edisi-edisi di atas → artikel terdekat.
2. **Wikitext 12 artikel terdekat** → template `{{see}} {{do}} {{eat}} {{drink}} {{buy}} {{listing}}` diurai (kurung seimbang, template bersarang aman) jadi nama, koordinat, jam, harga, situs, deskripsi. Listing tanpa koordinat memakai koordinat artikel dan ditandai "lokasi perkiraan".
3. **Wikidata SPARQL** (`wikibase:around`, 300 objek terdekat dari 22 tipe wisata) beserta foto Commons dan jumlah halaman Wikipedia.
4. Tiga sumber dipanggil paralel. Satu sumber boleh gagal selama yang lain berhasil (tampil sebagai peringatan). Hasil digabung: QID sama atau nama sama dalam ±300 m dianggap satu tempat.
5. Jenis tempat ({{eat}} → kafe/restoran/roti, {{see}} → museum/taman/pantai, dst.) ditebak dari kata kunci pada nama dan bagian artikel. Kategori `sleep`, `go`, dan kantor informasi dibuang.

## Lokasi: koordinat → alamat (Nominatim)

Modul: `nominatim.js` (klien), `locationParts.js` (fungsi murni), `net.js` (fetch tahan 429, dipakai bersama engine).

- **GPS bertahap** (`app.js`): akurasi biasa dulu (8 dtk, cache 10 menit), baru akurasi tinggi (20 dtk). Ditolak = berhenti.
- **`reverseGeocode(lat, lon, lang, opts)`**: `/reverse?format=json&zoom=18&addressdetails=1&accept-language=…`. Mengembalikan `{ name, detail, parts, cc, … }`.
- **`buildLocationParts(response)`**: ROAD → POSTCODE → area terkecil (suburb → town → municipality) → VILLAGE → CITY → STATE (`state ?? province`) → COUNTRY; field kosong dilewati. Tanpa address melempar `Address not found`. ID Wikidata jalan belum diambil (`wikidataId` selalu null) karena Kongkow tidak memerlukannya.
- **`searchPlaces(query, lang, opts)`**: `/search?…&limit=5&addressdetails=1`, hasil dengan lat/lon tidak valid dibuang. Pencarian hanya saat submit (kebijakan Nominatim melarang autocomplete) dan pencarian lama dibatalkan dengan `AbortController`.
- **Kepatuhan**: antrean maks 1 req/detik untuk semua panggilan Nominatim; cache per koordinat dibulatkan 4 desimal (memori + `sessionStorage`; koordinat yang dikirim juga dibulatkan); retry eksponensial maks 3× hanya untuk 429/5xx/jaringan dengan `Retry-After` dihormati; 4xx lain (mis. 403) langsung gagal; atribusi © OpenStreetMap di footer. `config.email` (opsional, kosong bawaan) ditambahkan sebagai `email=` bila diisi.
- **Galat dibedakan** lewat `describeError`: `network`, `rate-limit`, `unavailable`, `not-found`. Kegagalan reverse tidak menghentikan pencarian: koordinat tetap dipakai, hanya label areanya yang generik.
- Respons yang sama memuat `country_code`, jadi edisi Wikivoyage ditentukan tanpa panggilan tambahan.

## Deploy

Netlify membangun dengan `npm run build` (uji offline lalu `build.mjs` menyalin berkas ke `dist/`) dan menyajikan `dist/`. Tidak ada dependensi dan tidak ada fungsi server. Versi React + Gemini sebelumnya ada di branch `legacy-react-gemini`.

## Kartu bagikan (gambar)

Tombol **🖼️ Bagikan kartu** menggantikan "Salin tautan". Modul `share.js` menggambar PNG 1080×1350 (rasio 4:5) di `<canvas>` dengan tema yang sama dengan situs: latar kertas berbintik, border tebal, bayangan keras, ubin pastel per jenis tempat, font Fraunces + Instrument Sans, enam tempat dengan persen kecocokan, QR ke kocokan yang sama, dan kredit Affandy Murad. Isi kartu mengikuti bahasa yang dipilih.

Domain dan URL QR dicetak di kaki kartu dan ditampilkan juga di modal. Modal menyediakan **Simpan PNG**, **Salin gambar** (clipboard), **Bagikan** (Web Share dengan berkas gambar; di perangkat tanpa dukungan diganti tombol WhatsApp berisi teks dan tautan), serta **Salin tautan** sebagai cadangan. Tautan di QR selalu memakai alamat situs asli (`SITE_URL` di `share.js`, bukan origin halaman, jadi kartu yang dibuat dari localhost pun menuju situs sungguhan) dengan hash (lokasi, suasana, seed); nilai bawaan dibuang dan koordinat dibulatkan 4 desimal supaya QR kecil. QR dimuat dari `esm.sh/qrcode-generator` (MIT) saat kartu dibuat; bila gagal (offline), kartu tetap jadi tanpa QR. Foto tempat sengaja tidak dimasukkan karena canvas butuh izin CORS dari Commons.

## Bahasa (ID/EN)

Tombol ID/EN di pojok kanan atas. Pilihan disimpan di `localStorage` (`kk:lang`), bisa dipaksa lewat `?lang=en`, dan bawaannya mengikuti bahasa browser. Teks antarmuka, nama suasana, jenis tempat, dan alasan skor ikut berganti tanpa memanggil jaringan (hasil di-rank ulang dengan seed dan kunci 📌 yang sama). Deskripsi dari Wikivoyage/Wikidata tetap dalam bahasa aslinya. Kamus ada di `i18n.js`.

## Cara memilih tempat

1. Setiap suasana memetakan jenis tempat ke bobot (kafe 1.0 untuk "Ngopi santai", dst.).
2. Skor = bobot jenis × peluruhan jarak × kualitas data (Wikivoyage dikurasi, Wikidata dengan banyak sitelink naik, lokasi perkiraan turun) × budget × status buka.
3. Enam tempat diundi dari 40 skor teratas (Efraimidis–Spirakis, bobot = skor²). Jenis/grup/merek yang sudah terpilih dikurangi bobotnya agar variatif.
4. Seed ikut tersimpan di URL, jadi tautan yang dibagikan menampilkan kocokan yang sama. Kocok ulang tidak memanggil jaringan.

## Penanganan 429 dan server sibuk (`resilientFetch`)

- Setiap host punya cooldown sendiri, tersimpan di `localStorage` sehingga muat ulang beruntun tidak memperparah.
- `Retry-After` dibaca (detik atau tanggal HTTP, dibatasi 1–60 dtk); tanpa header dipakai backoff eksponensial + jitter.
- Selama menunggu, UI menampilkan hitung mundur dan catatan koneksi.
- 5xx, 403/406, timeout, dan jawaban 200 yang bukan JSON diperlakukan sebagai kegagalan sementara. 400/404 langsung gagal.
- Batas total 70 detik per sumber, bisa dibatalkan pengguna.
- Cache 6 jam per area (~1 km); jika semua sumber gagal, cache lama dipakai sebagai cadangan.

## Pembuat

Dibuat oleh [Affandy Murad](https://affandymurad.github.io/). Atribusi juga tampil di footer aplikasi (ID/EN).

## Batasan yang diketahui

- **Cakupan tipis untuk kafe dan warung.** Wikivoyage ditulis untuk wisatawan, jadi suasana seperti "Ngopi santai" atau "Lapar berat" hanya dapat sebagian kecil tempat; suasana wisata (budaya, alam, foto) jauh lebih kaya. Di luar kota besar hasilnya bisa kurang dari enam.
- Tidak ada info metode bayar (QRIS) maupun filter WiFi/AC; field `price` Wikivoyage berupa teks bebas.
- Jam buka dari Wikivoyage berupa teks bebas; hanya yang berformat OSM (`Mo-Su 08:00-22:00`) yang dihitung buka/tutup.
- Jenis tempat ditebak dari kata kunci (Inggris, Indonesia, Prancis/Spanyol/Portugis dasar, dan Jepang). Edisi lain jatuh ke kategori bawaan (atraksi/restoran/kafe/toko), jadi sesekali salah kategori. Nama template edisi lain hanya didukung untuk Inggris, Indonesia, Prancis, Spanyol, Portugis, serta `vcard` (Jerman/Jepang).
- Wikimedia menolak klien tanpa User-Agent (403). Browser mengirimnya otomatis; di Node mesin mengisinya sendiri.
- Nominatim (OSM) tetap dipakai untuk mencari nama lokasi dan reverse geocoding GPS.
