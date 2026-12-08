import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "desktop-loket", "dist", "latest.yml");
const target = path.join(root, "public", "desktop", "latest.yml");
const setup = process.env.LOKET_SETUP_URL || "";

if (!fs.existsSync(source)) {
  console.error("latest.yml belum ada. Bangun installer dulu dari folder desktop-loket.");
  process.exit(1);
}
if (setup && !/^https:\/\//i.test(setup)) {
  console.error("LOKET_SETUP_URL harus alamat https.");
  process.exit(1);
}

let text = fs.readFileSync(source, "utf8");
if (setup) {
  text = text.replace(/^(\s*-?\s*url:\s*).+$/gm, `$1${setup}`);
  text = text.replace(/^path:\s*.+$/m, `path: ${setup}`);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, text);
const releasePath = path.join(root, "public", "desktop-release.json");
const release = fs.existsSync(releasePath) ? JSON.parse(fs.readFileSync(releasePath, "utf8")) : {};
const version = (text.match(/^version:\s*['"]?([^'"\n#]+)/m) || [])[1] || release.version || "";
release.version = version.trim();
const ymlMin = (text.match(/^minVersion:\s*['"]?([^'"\n#]+)/m) || [])[1] || "";
release.minVersion = (process.env.LOKET_MIN_VERSION || ymlMin || release.minVersion || "").trim();
if (setup) release.url = setup;
release.notes = "Jika ada versi baru, aplikasi menampilkan Perbarui Sekarang. Di bawah versi minimum, pemasangan mulai sendiri. Tidak perlu menghapus aplikasi lama.";
fs.writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);
console.log(`Feed pembaruan ${release.version} ditulis ke public/desktop/latest.yml`);
