// Menyalin berkas situs ke dist/ (folder yang disajikan Netlify). Tanpa bundler: semuanya modul ES biasa.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const FILES = ["index.html", "style.css", "app.js", "engine.js", "i18n.js", "locationParts.js", "net.js", "nominatim.js", "share.js"];

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
for (const f of FILES) cpSync(f, `dist/${f}`);
console.log(`dist/ siap: ${FILES.length} berkas`);
