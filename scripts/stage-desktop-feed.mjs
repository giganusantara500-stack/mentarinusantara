import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = [process.env.LOKET_FEED_YML, path.join(root, "desktop-loket", "dist-v16", "latest.yml"), path.join(root, "desktop-loket", "dist", "latest.yml")].find((item) => item && fs.existsSync(item));
const target = path.join(root, "public", "desktop", "latest.yml");
const setup = process.env.LOKET_SETUP_URL || "";

if (!source) {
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
const releasePath = path.join(root, "public", "desktop-release.json");
const release = fs.existsSync(releasePath) ? JSON.parse(fs.readFileSync(releasePath, "utf8")) : {};
const version = (text.match(/^version:\s*['"]?([^'"\n#]+)/m) || [])[1] || release.version || "";
release.version = version.trim();
const ymlMin = (text.match(/^minVersion:\s*['"]?([^'"\n#]+)/m) || [])[1] || "";
release.minVersion = (process.env.LOKET_MIN_VERSION || ymlMin || release.minVersion || "").trim();
const hashes = [...text.matchAll(/^sha512:\s*['"]?([^'"\s#]+)/gm)].map((match) => match[1]).filter(Boolean);
if (hashes.length) release.sha512 = hashes[hashes.length - 1];
const sizes = [...text.matchAll(/^size:\s*(\d+)/gm)].map((match) => Number(match[1])).filter((value) => value > 0);
if (sizes.length) release.size = sizes[sizes.length - 1];
const rawRollout = process.env.LOKET_ROLLOUT;
const rollout = Number(rawRollout !== undefined && rawRollout !== "" ? rawRollout : 25);
release.rollout = Number.isFinite(rollout) ? Math.max(0, Math.min(100, Math.round(rollout))) : 25;
if (setup) release.url = setup;
if (!/^https:\/\//i.test(String(release.url || ""))) {
  console.error("LOKET_SETUP_URL kosong. Feed tidak ditulis agar loket tidak mengunduh installer yang tidak ada.");
  process.exit(1);
}
release.notes = "Aplikasi mengunduh dan memasang sendiri. Di bawah versi minimum, pemasangan mulai tanpa tombol. Angka rollout adalah persen loket per hari.";
if (release.minVersion) {
  if (/^minVersion:/m.test(text)) text = text.replace(/^minVersion:\s*.+$/m, `minVersion: ${release.minVersion}`);
  else text = text.replace(/^(version:\s*.+)$/m, `$1\nminVersion: ${release.minVersion}`);
}
if (!/^rollout:\s*\d+/m.test(text)) text += `rollout: ${release.rollout}\n`;
else text = text.replace(/^rollout:\s*\d+/m, `rollout: ${release.rollout}`);
fs.writeFileSync(target, text);
fs.writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);
console.log(`Feed pembaruan ${release.version} rollout ${release.rollout}% ditulis ke public/desktop/latest.yml`);
