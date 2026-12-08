import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/apiBase";

interface FeeSheetRow {
  mitra_name?: string;
  submitra_name?: string;
  loket_name?: string;
  loket_code?: string;
  product?: string;
  sheets?: number;
  fee_each?: number;
  fee_total?: number;
  gross?: number;
  outstanding?: number;
  deducted?: number;
  note?: string;
}

export async function downloadFeeSheet(from: string, to: string, q = "") {
  const session = await supabase.auth.getSession();
  const params = new URLSearchParams({ from, to });
  if (q.trim()) params.set("q", q.trim());
  const response = await fetch(apiUrl(`/api/fee-sheet?${params.toString()}`), {
    headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
  });
  const body = await response.json().catch(() => ({})) as { error?: string; notice?: string; complete?: boolean; rows?: FeeSheetRow[] };
  if (!response.ok) throw new Error(body.error || "Rekap fee belum dapat diunduh.");
  if (body.complete === false) throw new Error(body.notice || "Rekap terlalu besar. Persempit tanggal atau akun.");
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const mapped = rows.map((row) => ({
    Mitra: row.mitra_name || "",
    "Sub Mitra": row.submitra_name || "",
    Loket: row.loket_name || "",
    Kode: row.loket_code || "",
    Produk: row.product || "",
    Lembar: Number(row.sheets) || 0,
    "Fee per lembar": Number(row.fee_each) || 0,
    "Total fee": Number(row.fee_total) || 0,
    Bruto: Number(row.gross) || 0,
    OS: Number(row.outstanding) || 0,
    Potongan: Number(row.deducted) || 0,
    Catatan: row.note || "",
  }));
  const sheet = XLSX.utils.json_to_sheet(mapped.length > 0 ? mapped : [{
    Mitra: "",
    "Sub Mitra": "",
    Loket: "",
    Kode: "",
    Produk: "",
    Lembar: 0,
    "Fee per lembar": 0,
    "Total fee": 0,
    Bruto: 0,
    OS: 0,
    Potongan: 0,
    Catatan: "",
  }]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Fee");
  XLSX.writeFile(book, `rekap-fee-${from}-${to}.xlsx`);
}
