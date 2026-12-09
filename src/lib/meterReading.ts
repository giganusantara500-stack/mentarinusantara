const TARIF = new Set(["tarif", "tariff", "golongan", "gol", "kodetarif", "kdtarif", "tarip", "kdgol", "kodegol", "subscribersegmentation", "segment"]);
const DAYA = new Set(["daya", "power", "va", "dayalistrik", "dayaterpasang", "voltampere", "volt"]);
const PACKED = new Set(["tarifdaya", "segmentpower", "dayatarif", "goldaya"]);
const AWAL = new Set(["meterawal", "standawal", "stanawal", "slalwbp", "lwbpawal"]);
const AKHIR = new Set(["meterakhir", "standakhir", "stanakhir", "sahlwbp", "lwbpakhir"]);
const STAND = new Set(["standmeter", "stand", "stmeter", "standmtr"]);

function normKey(key: string) {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function scalar(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return typeof value === "string" ? value.trim() : "";
}

function powerPair(value: string) {
  const match = value.match(/([A-Za-z]\d[A-Za-z0-9]{0,2})\s*[/\-]\s*0*(\d{2,6})\s*(?:VA)?/i);
  return match ? { tarif: match[1].toUpperCase(), daya: match[2] } : null;
}

function walk(value: unknown, depth: number, visit: (record: Record<string, unknown>) => void) {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 20000) {
      try { walk(JSON.parse(trimmed), depth + 1, visit); } catch { /* teks biasa */ }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => walk(item, depth + 1, visit));
    return;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    visit(record);
    for (const child of Object.values(record)) walk(child, depth + 1, visit);
  }
}

export function meterReading(payload: unknown): { tarif: string; daya: string; stand: string } {
  let tarif = "";
  let daya = "";
  let awal = "";
  let akhir = "";
  let stand = "";
  const texts: string[] = [];
  walk(payload, 0, (record) => {
    for (const [key, value] of Object.entries(record)) {
      const name = normKey(key);
      const raw = scalar(value);
      if (!raw) continue;
      if (raw.length < 160) texts.push(raw);
      if (!tarif && TARIF.has(name)) tarif = raw;
      else if (!daya && DAYA.has(name) && raw !== "0") daya = raw;
      else if (PACKED.has(name)) {
        const pair = powerPair(raw);
        if (pair) {
          if (!tarif) tarif = pair.tarif;
          if (!daya) daya = pair.daya;
        }
      } else if (!awal && AWAL.has(name)) awal = raw.replace(/\s+/g, "");
      else if (AKHIR.has(name)) akhir = raw.replace(/\s+/g, "");
      else if (!stand && STAND.has(name)) stand = raw.replace(/\s+/g, "");
    }
  });
  const joined = texts.join("\n");
  const labeledTarif = /TARIF\s*\/?\s*DAYA\s*[:：]\s*([^\r\n]+)/i.exec(joined);
  if (labeledTarif) {
    const pair = powerPair(labeledTarif[1]);
    if (!tarif) tarif = pair?.tarif || labeledTarif[1].trim();
    if (!daya && pair?.daya) daya = pair.daya;
  }
  if (!tarif || !daya) {
    const pair = powerPair(joined);
    if (pair) {
      if (!tarif) tarif = pair.tarif;
      if (!daya) daya = pair.daya;
    }
  }
  const own = powerPair(tarif);
  if (own) {
    tarif = own.tarif;
    if (!daya) daya = own.daya;
  }
  const labeledStand = /STAND\s*METER\s*[:：]\s*([0-9][0-9\s-]*[0-9])/i.exec(joined);
  const range = awal && akhir ? `${awal}-${akhir}` : "";
  if (range) stand = range;
  else if (!stand && labeledStand) stand = labeledStand[1].replace(/\s+/g, "");
  else if (!stand && /stand|meter/i.test(joined)) {
    const loose = /(\d{4,10})\s*-\s*(\d{4,10})/.exec(joined);
    if (loose) stand = `${loose[1]}-${loose[2]}`;
  }
  return { tarif, daya, stand: stand.replace(/\s+/g, "") };
}

export function keepMeter(primary: { tarif?: string; daya?: string; stand?: string }, extra: { tarif?: string; daya?: string; stand?: string }) {
  return {
    tarif: primary.tarif?.trim() || extra.tarif?.trim() || "",
    daya: primary.daya?.trim() || extra.daya?.trim() || "",
    stand: primary.stand?.trim() || extra.stand?.trim() || "",
  };
}
