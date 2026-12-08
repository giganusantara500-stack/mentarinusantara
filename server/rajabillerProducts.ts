import { faceValue, foldLabel } from "../src/lib/billerCatalog";

export interface RajaRoute {
  code: string;
  kind: "prepaid" | "postpaid";
  nominal: number;
  tahun: string;
  quoteOnly: boolean;
}

const PDAM: [RegExp, string][] = [
  [/banjarnegara/, "WABJRNGR"],
  [/kota tegal|kotategal/, "WAKOTEG"],
  [/tegal/, "WATEGAL"],
  [/banyumas/, "WABYMS"],
  [/batang/, "WABATANG"],
  [/blora/, "WABLORA"],
  [/boyolali/, "WABYL"],
  [/brebes/, "WABREBES"],
  [/cilacap/, "WACLCP"],
  [/grobogan/, "WAGROBGAN"],
  [/jepara/, "WAJPR"],
  [/karanganyar/, "WAKARANGA"],
  [/kebumen/, "WAKBMN"],
  [/kendal/, "WAKNDL"],
  [/klaten/, "WAKLATEN"],
  [/magelang/, "WAMAGLG"],
  [/pati/, "WAPATI"],
  [/kota pekalongan/, "WAPEKAL"],
  [/pekalongan/, "WAKPKLNGAN"],
  [/pemalang/, "WAPEMALANG"],
  [/purbalingga/, "WAPBLINGGA"],
  [/purworejo/, "WAPURWORE"],
  [/rembang/, "WAREMBANG"],
  [/kota semarang/, "WASMG"],
  [/semarang/, "WAKABSMG"],
  [/sragen/, "WASRAGEN"],
  [/sukoharjo/, "WASKHJ"],
  [/temanggung/, "WATEMANGG"],
  [/wonogiri/, "WAWONOGIRI"],
  [/wonosobo/, "WAWONOSB"],
  [/salatiga/, "WASLTIGA"],
  [/surakarta/, "WASRKT"],
  [/solo/, "WAKOSOLO"],
  [/kudus/, "WAKUDUS"],
  [/demak/, "WADEMAK"],
];

const OPEN = new Set([
  "PLNPRAH", "PLNNONH", "PLNPASCH", "SPEEDY",
  "HPFREN", "HPMTRIX", "HPSMART", "HPTSELM", "HPTSEL", "HPTHREE", "HPXL",
  "ASRBPJSTK", "ASRBPJSTKD", "ASRBPJSKSH", "ASRCAR", "ASRIFG",
  "EMDANA", "EMOVO", "EMGOPAY", "EMSHOPEE", "EMLINKAJA",
  ...PDAM.map((row) => row[1]),
]);

function thousands(label: string) {
  const face = faceValue(label);
  return face >= 5000 ? Math.round(face / 1000) : 0;
}

function pulsa(prefix: string, suffix: string, label: string): RajaRoute | null {
  const nominal = thousands(label);
  const face = faceValue(label);
  if (!nominal || face < 1000) return null;
  return { code: `${prefix}${nominal}${suffix}`, kind: "prepaid", nominal: face, tahun: "", quoteOnly: true };
}

function wallet(code: string, label: string): RajaRoute | null {
  const face = faceValue(label);
  if (face < 1000) return null;
  return { code, kind: "prepaid", nominal: face, tahun: "", quoteOnly: false };
}

export function rajaRoute(category: string, product: string, taxYear = ""): RajaRoute | null {
  const blob = foldLabel(`${category} ${product}`);
  const tahun = /^\d{4}$/.test(taxYear) ? taxYear : "";
  if (/\bpln\b|token listrik|nontaglis/.test(blob)) return null;
  const explicit = `${category} ${product}`.toUpperCase().match(/\b(PAJAK[A-Z0-9]+|[A-Z][A-Z0-9]{2,14})\b/g) || [];
  const opened = explicit.find((code) => OPEN.has(code) || /^PAJAK[A-Z0-9]{2,}$/.test(code));
  if (opened) {
    const em = opened.startsWith("EM");
    const face = faceValue(product) || faceValue(blob);
    return {
      code: opened,
      kind: em ? "prepaid" : "postpaid",
      nominal: em ? face : 0,
      tahun: opened.startsWith("PAJAK") ? tahun : "",
      quoteOnly: false,
    };
  }
  if (/pajak|pbb/.test(blob) && /jateng|jawa tengah/.test(blob)) {
    return { code: "PAJAKJTNG", kind: "postpaid", nominal: 0, tahun, quoteOnly: false };
  }
  if (/bpjs/.test(blob) && /denda/.test(blob)) return { code: "ASRBPJSTKD", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/bpjs/.test(blob) && /tenaga|ketenagakerjaan|bpjstk/.test(blob)) return { code: "ASRBPJSTK", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/bpjs/.test(blob) && /kesehatan|kes\b/.test(blob)) return { code: "ASRBPJSKSH", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/asuransi/.test(blob) && /kendaraan|mobil|motor|\bcar\b/.test(blob)) return { code: "ASRCAR", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/asuransi/.test(blob) && /ifg/.test(blob)) return { code: "ASRIFG", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/speedy|indihome|\btelkom\b|pstn/.test(blob)) return { code: "SPEEDY", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/halo|hptselm|hptsel/.test(blob)) return { code: /hptsel(?!m)/.test(blob.replace(/\s/g, "")) ? "HPTSEL" : "HPTSELM", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/matrix|indosat/.test(blob) && /postpaid|pascabayar|matrix|tagihan/.test(blob)) return { code: "HPMTRIX", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/smartfren|fren/.test(blob) && /postpaid|pascabayar|tagihan/.test(blob)) return { code: "HPFREN", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/\bsmart\b/.test(blob) && /postpaid|pascabayar|tagihan/.test(blob)) return { code: "HPSMART", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/three|\btri\b/.test(blob) && /postpaid|pascabayar|tagihan/.test(blob)) return { code: "HPTHREE", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (/\bxl\b/.test(blob) && /postpaid|pascabayar|tagihan/.test(blob)) return { code: "HPXL", kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  if (foldLabel(category) === "pdam" || /\bpdam\b|\bkab\b|\bkota\b/.test(blob)) {
    const area = PDAM.find(([pattern]) => pattern.test(blob));
    if (area) return { code: area[1], kind: "postpaid", nominal: 0, tahun: "", quoteOnly: false };
  }
  if (/shopee/.test(blob)) return wallet("EMSHOPEE", product);
  if (/\bovo\b/.test(blob)) return wallet("EMOVO", product);
  if (/gopay|gojek/.test(blob)) return wallet("EMGOPAY", product);
  if (/linkaja|link aja/.test(blob)) return wallet("EMLINKAJA", product);
  if (/\bdana\b/.test(blob)) return wallet("EMDANA", product);
  if (/telkomsel|simpati|kartu as/.test(blob)) return pulsa("S", "P", product);
  if (/indosat|im3|mentari/.test(blob)) return pulsa("I", "H", product);
  if (/axis|\bax\b/.test(blob)) return pulsa("AX", "H", product);
  if (/smartfren|\bfren\b/.test(blob)) return pulsa("CM", "H", product);
  if (/\btri\b|three/.test(blob)) return pulsa("T", "H", product);
  if (/\bxl\b/.test(blob)) return pulsa("XR", "H", product);
  return null;
}
