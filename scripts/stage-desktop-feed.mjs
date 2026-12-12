import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.argv[2] === "embed-icon") {
  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Get-Location
$exe = Join-Path $root 'rilis\\win-ia32-unpacked\\MentariNusantara-Loket.exe'
if (-not (Test-Path $exe)) { throw 'Exe loket belum ada' }
$cache = Join-Path $env:LOCALAPPDATA 'electron-builder\\Cache\\winCodeSign'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
$rcedit = Get-ChildItem $cache -Filter rcedit-x64.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $rcedit) {
  $arc = Join-Path $cache 'winCodeSign-2.6.0.7z'
  if (-not (Test-Path $arc)) {
    Invoke-WebRequest -Uri 'https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z' -OutFile $arc
  }
  $dest = Join-Path $cache 'tools'
  $seven = Join-Path $root 'node_modules\\7zip-bin\\win\\x64\\7za.exe'
  & $seven x -y -bd $arc "-o$dest" | Out-Null
  $rcedit = Get-ChildItem $dest -Filter rcedit-x64.exe -Recurse | Select-Object -First 1
}
if (-not $rcedit) { throw 'rcedit tidak ditemukan' }
$src = [System.Drawing.Bitmap]::FromFile((Resolve-Path (Join-Path $root 'build\\icon.png')))
$sizes = 16, 32, 48, 256
$chunks = New-Object System.Collections.Generic.List[byte[]]
foreach ($s in $sizes) {
  $b = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $s, $s)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b.Dispose()
  $chunks.Add($ms.ToArray())
}
$src.Dispose()
$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $out
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$chunks.Count)
$offset = 6 + (16 * $chunks.Count)
for ($i = 0; $i -lt $chunks.Count; $i++) {
  $s = [int]$sizes[$i]
  $dim = [byte]$(if ($s -ge 256) { 0 } else { $s })
  $bw.Write($dim)
  $bw.Write($dim)
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$chunks[$i].Length)
  $bw.Write([uint32]$offset)
  $offset += $chunks[$i].Length
}
foreach ($c in $chunks) { $bw.Write($c) }
$bw.Flush()
$ico = Join-Path $env:TEMP 'mentari-loket.ico'
[System.IO.File]::WriteAllBytes($ico, $out.ToArray())
& $rcedit.FullName $exe --set-icon $ico
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
`;
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], { stdio: "inherit" });
  process.exit(0);
}
const source = process.env.LOKET_FEED_YML || path.join(root, "desktop-loket", "rilis", "latest.yml");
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
