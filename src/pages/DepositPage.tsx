import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { dbRoleToAppRole, useAuth } from "@/lib/auth";
import { DEPOSIT_ACCOUNTS } from "@/lib/banks";
import { PageContainer } from "@/components/PageContainer";
import { Card, CardHeader } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Form";
import { Badge } from "@/components/ui/Badge";
import { formatRupiah, formatWaktu, knownMoney } from "@/lib/format";
import { CopyChip } from "@/components/deposit/CopyChip";
import { depositErrorText, depositRequest } from "@/lib/depositApi";
import { openDepositTicket, ticketPhase } from "@/lib/depositStatus";
import { TicketTransferCard } from "@/components/deposit/TicketTransferCard";

interface Ticket {
  id: string;
  loketId?: string;
  amount: number;
  baseAmount?: number;
  uniqueCode?: string;
  transferAmount?: number;
  loketName?: string;
  loketCode?: string;
  applicantRole?: string;
  bank: string;
  accountNumber: string;
  accountHolder?: string;
  status: "pending" | "approved" | "cancelled" | "reversed";
  decidedBy?: string | null;
  route?: "pusat" | "jaringan";
  uplineRole?: string;
  uplineName?: string;
  transferAt: string;
  expiresAt?: string;
  createdAt: string;
  claimedAt?: string | null;
}

const QUICK_AMOUNTS = [50000, 100000, 250000, 500000, 1000000];

function roleText(role?: string) {
  if (role === "super_admin" || role === "superadmin") return "Pusat";
  if (role === "mitra") return "Mitra";
  if (role === "submitra" || role === "sub_mitra") return "Sub Mitra";
  if (role === "loket") return "Loket";
  return "Pemohon";
}

function forLoketEyes(ticket: Ticket, viewer: string): Ticket {
  if (viewer === "superadmin") return ticket;
  const upline = String(ticket.uplineRole ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  if (upline !== "super_admin" && upline !== "superadmin") return ticket;
  return { ...ticket, uplineRole: undefined, uplineName: "Pusat" };
}

function publicNote(note: string, viewer: string) {
  if (viewer === "superadmin") return note;
  return note
    .replace(/pengajuan deposit menunggu persetujuan super admin sebelum saldo bertambah\.?/gi, "")
    .replace(/hanya super\s*admin[^.]*/gi, "Aksi ini tidak diizinkan")
    .replace(/super\s*admin/gi, "pusat")
    .replace(/\s+/g, " ")
    .trim();
}

function DestinationAccount({ account, amount, ticket }: { account: { bank: string; accountNumber: string; holder: string }; amount: string; ticket: Ticket | null }) {
  const base = ticket ? Number(ticket.baseAmount ?? ticket.amount) || 0 : Number(amount) || 0;
  const transfer = ticket ? Number(ticket.transferAmount ?? ticket.amount) || 0 : base;
  const digits = transfer > 0 ? String(transfer) : "";
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-800">
      <div className="font-semibold">{account.bank}</div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-slate-500">Nomor rekening</div>
          <div className="break-all font-mono text-base font-semibold">{account.accountNumber}</div>
        </div>
        <CopyChip value={account.accountNumber} done="Nomor rekening tersalin." />
      </div>
      <div>
        <div className="text-xs text-slate-500">Atas nama</div>
        <div className="break-words font-medium">{account.holder}</div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
        <div className="min-w-0">
          <div className="text-xs text-slate-500">Nilai yang ditransfer</div>
          <div className="break-words text-base font-semibold">{digits ? formatRupiah(transfer) : "Isi nominal terlebih dahulu"}</div>
          {ticket?.uniqueCode && <div className="font-mono text-xs text-slate-500">Kode {ticket.uniqueCode}</div>}
        </div>
        {copyableCode(ticket?.uniqueCode) ? <CopyChip value={digits} done="Nilai transfer tersalin." /> : <span className="text-[11px] font-semibold text-slate-400">Salin setelah kode unik</span>}
      </div>
    </div>
  );
}

function copyableCode(code?: string) {
  const digits = String(code || "").replace(/\D/g, "");
  return digits.length >= 3 && digits !== "000";
}

function scopeText(role: string) {
  if (role === "superadmin") return "Seluruh pengajuan di sistem.";
  return "Tiket deposit akun ini.";
}

function normalizeTicket(ticket: Ticket & { unique_code?: string }): Ticket {
  const uniqueCode = String(ticket.uniqueCode ?? ticket.unique_code ?? "").replace(/\D/g, "").padStart(3, "0").slice(-3);
  const baseAmount = Number(ticket.baseAmount ?? ticket.amount) || 0;
  const createdAt = ticket.createdAt || new Date().toISOString();
  const expiresAt = ticket.expiresAt || new Date(new Date(createdAt).getTime() + 6 * 60 * 60 * 1000).toISOString();
  return {
    ...ticket,
    uniqueCode,
    baseAmount,
    amount: Number(ticket.amount) || baseAmount,
    transferAmount: Number(ticket.transferAmount) || baseAmount + Number(uniqueCode),
    createdAt,
    expiresAt,
  };
}

export function DepositModal({ open, onClose, tick, requestRefresh }: { open: boolean; onClose: () => void; tick: number; requestRefresh: () => void }) {
  if (!open) return null;
  return (
    <div id="mentari-deposit" className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/45 px-3 pb-6 pt-16 handset:px-3 handset:pb-[calc(5.5rem+env(safe-area-inset-bottom))] handset:pt-3 sm:px-[1.5cm]" onClick={onClose}>
      <div className="max-h-[82vh] w-full max-w-2xl overflow-auto rounded-2xl bg-white shadow-2xl handset:max-h-[calc(100dvh-7rem-env(safe-area-inset-bottom))] handset:rounded-3xl" onClick={(event) => event.stopPropagation()}>
        <DepositPanel onClose={onClose} tick={tick} requestRefresh={requestRefresh} />
      </div>
    </div>
  );
}

interface MutationRow {
  id: string;
  at: string;
  note: string;
  direction: string;
  amount: number;
  balanceAfter?: number;
  accountId?: string;
}

function openingBalance(row: MutationRow) {
  const after = Number(row.balanceAfter ?? 0);
  const value = Number(row.amount) || 0;
  return row.direction === "credit" ? after - value : after + value;
}

function DepositPanel({ onClose, tick, requestRefresh, page = false }: { onClose: () => void; tick: number; requestRefresh: () => void; page?: boolean }) {
  const { profile } = useAuth();
  const role = profile ? dbRoleToAppRole(profile.role) : "loket";
  const canCreate = role === "loket" || role === "mitra" || role === "submitra";
  const [tab, setTab] = useState<"request" | "history" | "mutasi" | "pantauan">("request");
  const [balance, setBalance] = useState<number | null>(null);
  const [balanceStale, setBalanceStale] = useState(false);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [mutations, setMutations] = useState<MutationRow[]>([]);
  const [amount, setAmount] = useState("");
  const bank = DEPOSIT_ACCOUNTS[0].bank;
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const receiptRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [decideId, setDecideId] = useState("");
  const decideLock = useRef("");
  const seenPending = useRef<Set<string> | null>(null);
  const noteTimer = useRef(0);
  const [depositNote, setDepositNote] = useState("");

  const load = async () => {
    try {
      const session = await supabase.auth.getSession();
      const token = session.data.session?.access_token ?? "";
      if (!token) return null;
      const result = await depositRequest("/api/deposits", "GET", token);
      if (!result.ok || result.body.balanceUnavailable === true && !Array.isArray(result.body.tickets)) {
        setBalanceStale(true);
        return null;
      }
      const money = result.body.balanceUnavailable === true ? null : knownMoney(result.body.balance);
      if (money == null) setBalanceStale(true);
      else {
        setBalance(money);
        setBalanceStale(false);
      }
      if (Array.isArray(result.body.mutations)) setMutations(result.body.mutations as MutationRow[]);
      if (!Array.isArray(result.body.tickets)) return null;
      const next = (result.body.tickets as Ticket[]).map(normalizeTicket);
      setTickets(next);
      return next;
    } catch {
      setBalanceStale(true);
      return null;
    }
  };

  useEffect(() => { load(); }, [tick]);
  useEffect(() => {
    const mine = tickets.filter((ticket) => !profile?.id || ticket.loketId === profile.id || role === "superadmin");
    const pendingIds = mine.filter((ticket) => ticket.status === "pending").map((ticket) => ticket.id);
    const approved = new Set(mine.filter((ticket) => ticket.status === "approved").map((ticket) => ticket.id));
    if (seenPending.current === null) {
      seenPending.current = new Set(pendingIds);
      return;
    }
    let justApproved = false;
    for (const id of seenPending.current) {
      if (!approved.has(id)) continue;
      justApproved = true;
      seenPending.current.delete(id);
    }
    for (const id of pendingIds) seenPending.current.add(id);
    if (!justApproved) return;
    setDepositNote("Deposit berhasil. Saldo sudah bertambah.");
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setDepositNote(""), 8000);
  }, [tickets, profile?.id, role]);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);
  useEffect(() => {
    const timer = window.setInterval(load, 8000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const session = await supabase.auth.getSession();
      const token = session.data.session?.access_token ?? "";
      if (!token) {
        setError("Sesi login berakhir. Masuk kembali, lalu buat tiket.");
        return;
      }
      const clientRef = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}`;
      const result = await depositRequest("/api/deposits", "POST", token, { amount: Number(amount), bank, route: "pusat", clientRef });
      const rawTicket = result.body.ticket as (Ticket & { unique_code?: string }) | undefined;
      const ticket = rawTicket ? normalizeTicket(rawTicket) : null;
      if (!result.ok || !ticket?.id || !ticket.uniqueCode || ticket.uniqueCode === "000") {
        const listed = await load();
        const stillOpen = listed?.find((item) => item.status === "pending" && (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now()));
        if (stillOpen) {
          setError("");
          return;
        }
        setError(publicNote(depositErrorText(result.status, result.body, "Tiket belum terkonfirmasi. Muat ulang daftar sebelum membuat ulang."), role));
        return;
      }
      setTickets((current) => [ticket, ...current.filter((item) => item.id !== ticket.id)]);
      setAmount("");
      await load();
      requestRefresh();
      window.setTimeout(() => receiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 30);
    } catch {
      setError("Tiket gagal disimpan. Periksa koneksi, lalu coba lagi.");
    } finally {
      setBusy(false);
    }
  };

  const visibleTickets = tickets.map((ticket) => forLoketEyes(ticket, role));
  const ownTickets = visibleTickets.filter((ticket) => ticket.loketId === profile?.id);
  const listedTickets = (role === "superadmin" ? visibleTickets : ownTickets)
    .filter((ticket) => role !== "superadmin" || !(ticket.status === "cancelled" && !ticket.decidedBy));
  const phaseAudience = role === "superadmin" ? "admin" : "applicant";
  const openTicket = canCreate ? openDepositTicket(ownTickets, now) : null;
  const account = DEPOSIT_ACCOUNTS[0];
  const waiting = listedTickets.filter((ticket) => ticket.status === "pending" && ticketPhase(ticket, now, phaseAudience).label !== "Kedaluwarsa");
  const archive = listedTickets.filter((ticket) => !waiting.some((item) => item.id === ticket.id));
  const shownMutations = role === "superadmin" ? mutations : mutations.filter((row) => !row.accountId || row.accountId === profile?.id);
  const tabs = [
    ["request", "Request Tiket Deposit"],
    ["history", "History"],
    ["mutasi", "Mutasi Saldo"],
    ...(role === "superadmin" ? [["pantauan", "Pantauan Setoran"] as const] : []),
  ] as const;

  const refreshStatus = async () => {
    await load();
    requestRefresh();
  };

  const cancelTicket = async () => {
    if (!openTicket) return;
    const session = await supabase.auth.getSession();
    const result = await depositRequest("/api/deposits/cancel", "POST", session.data.session?.access_token ?? "", { id: openTicket.id });
    if (!result.ok) { setError(publicNote(depositErrorText(result.status, result.body, "Tiket gagal dibatalkan."), role)); return; }
    await load();
    requestRefresh();
  };

  const decide = async (id: string, action: "approve" | "cancel") => {
    if (role !== "superadmin") return;
    const lock = id + action;
    if (decideLock.current) return;
    decideLock.current = lock;
    setDecideId(lock);
    setError("");
    try {
      const session = await supabase.auth.getSession();
      const result = await depositRequest("/api/deposits/decide", "POST", session.data.session?.access_token ?? "", { id, action });
      const ticket = result.body.ticket as { status?: string } | undefined;
      if (!result.ok || (action === "approve" && ticket?.status !== "approved")) {
        setError(publicNote(depositErrorText(result.status, result.body, "Persetujuan gagal. Saldo tidak berubah."), role));
        return;
      }
      await load();
    } finally {
      decideLock.current = "";
      setDecideId("");
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 handset:px-3 handset:py-2 sm:px-[1.5cm]">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900">Deposit</div>
          <div className="truncate text-xs text-slate-500">Saldo {balance == null ? "belum terbaca" : formatRupiah(balance)}{balanceStale && balance != null ? " · pembaruan tertunda" : ""} · {scopeText(role)}</div>
        </div>
        <button onClick={onClose} className="shrink-0 rounded-full px-3 py-1 text-xs font-semibold text-slate-500">{page ? "Kembali" : "Tutup"}</button>
      </div>
      {depositNote && <div className="mx-4 mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 handset:mx-3 handset:mt-2 handset:py-1.5 sm:mx-[1.5cm]">{depositNote}</div>}
      <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-4 py-2 handset:grid handset:grid-cols-3 handset:gap-1 handset:px-3 handset:py-1.5 sm:px-[1.5cm]">
        {tabs.map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold handset:h-8 handset:rounded-lg handset:px-1 handset:text-[11px] ${tab === key ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-600"}`}>
            <span className="handset:hidden">{label}</span>
            <span className="hidden handset:inline">{key === "request" ? "Topup Saldo" : key === "history" ? "History" : key === "mutasi" ? "Mutasi Saldo" : label}</span>
          </button>
        ))}
      </div>
      <div className="space-y-3 px-4 py-4 handset:space-y-2 handset:px-3 handset:py-2 sm:px-[1.5cm]">
      {error && tab !== "request" && <p className="text-sm text-rose-600">{error}</p>}

      {tab === "request" && <div className="space-y-3">
        {!openTicket && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Tidak ada tiket yang sedang berjalan. Tiket dibatalkan dan kedaluwarsa tidak menghalangi pengajuan baru.</p>}
        {openTicket && (
          <div ref={receiptRef}>
            <TicketTransferCard ticket={openTicket} now={now} onRefresh={refreshStatus} onCancel={cancelTicket} />
          </div>
        )}
        {canCreate ? <div className="space-y-3">
        <div className="flex flex-wrap gap-2 handset:grid handset:grid-cols-3 handset:gap-1.5">
          {QUICK_AMOUNTS.filter((value) => value >= 100000).map((value) => (
            <button key={value} onClick={() => setAmount(String(value))} className={`rounded-full px-3 py-1.5 text-xs font-semibold handset:h-9 handset:rounded-xl handset:px-1 handset:text-[11px] ${amount === String(value) ? "bg-amber-400 text-slate-900" : "bg-slate-100 text-slate-600"}`}>{formatRupiah(value)}</button>
          ))}
          <button type="button" onClick={() => setAmount("50000")} className={`rounded-full px-3 py-1.5 text-xs font-semibold handset:hidden ${amount === "50000" ? "bg-amber-400 text-slate-900" : "bg-slate-100 text-slate-600"}`}>{formatRupiah(50000)}</button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nominal">
            <Input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} placeholder="100000" />
          </Field>
          <Field label="Rekening tujuan" className={openTicket ? "handset:hidden" : undefined}>
            <DestinationAccount account={account} amount={amount} ticket={openTicket} />
          </Field>
          {error && <div className="sm:col-span-2 text-sm text-rose-600">{error}</div>}
          <div className="sm:col-span-2 space-y-2">
            {openTicket && <p className="text-sm text-amber-800">Masih ada tiket yang berjalan ({ticketPhase(openTicket, now, phaseAudience).label}). Selesaikan atau batalkan tiket itu dulu. Tombol buat tiket baru baru bisa dipakai setelah tiket ini berhasil, kedaluwarsa, atau dibatalkan.</p>}
            <Button className="handset:h-10 handset:w-full handset:rounded-xl" onClick={create} disabled={busy || !!openTicket || Number(amount) < 10000}>{busy ? "Menyimpan..." : "Buat Tiket Deposit"}</Button>
          </div>
        </div>
        </div> : <p className="text-sm text-slate-600">Akun ini tidak membuat tiket. Buka tab Pantauan Setoran untuk menyetujui atau menolak pengajuan.</p>}
      </div>}

      {tab === "history" && <Card>
        <CardHeader title="Riwayat tiket yang sudah selesai" subtitle={`${archive.length} tiket selesai, dibatalkan, atau kedaluwarsa · ${scopeText(role)}`} />
        <div className="divide-y divide-slate-100">
          {archive.length === 0 && <div className="p-6 text-sm text-center text-slate-500">{role === "superadmin" ? "Belum ada riwayat. Tiket yang masih berjalan ada di tab Request atau Pantauan." : "Belum ada riwayat. Tiket yang masih berjalan ada di tab Request."}</div>}
          {archive.map((ticket) => (
            <div key={ticket.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <div className="break-words text-sm font-medium text-slate-800">{ticket.loketName || "Pemohon"} · {roleText(ticket.applicantRole)}</div>
                <div className="text-xs text-slate-500">Kode {ticket.uniqueCode || "-"} · {formatRupiah(ticket.transferAmount ?? ticket.amount)} · {formatWaktu(ticket.transferAt)}</div>
              </div>
              <Badge tone={ticketPhase(ticket, now, phaseAudience).tone}>{ticketPhase(ticket, now, phaseAudience).label}</Badge>
            </div>
          ))}
        </div>
      </Card>}

      {role === "superadmin" && tab === "pantauan" && <Card>
        <CardHeader title="Antrean yang menunggu keputusan" subtitle={`${waiting.length} tiket menunggu. Setujui menambah saldo pemohon. Saldo Utama tidak berkurang.`} />
        <div className="divide-y divide-slate-100">
          {waiting.length === 0 && <div className="p-6 text-center text-sm text-slate-500">Tidak ada tiket yang menunggu. Riwayat selesai ada di tab History.</div>}
          {waiting.map((ticket) => (
            <div key={ticket.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <div className="break-words text-sm font-medium text-slate-800">{ticket.loketName || "Pemohon"} · {roleText(ticket.applicantRole)}</div>
                <div className="text-xs text-slate-500">Kode {ticket.uniqueCode || "-"} · {formatRupiah(ticket.transferAmount ?? ticket.amount)}</div>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={ticketPhase(ticket, now, "admin").tone}>{ticketPhase(ticket, now, "admin").label}</Badge>
                {ticket.status === "pending" && (
                  <>
                    <Button size="sm" disabled={decideId === `${ticket.id}approve`} onClick={() => decide(ticket.id, "approve")}>Setujui</Button>
                    <Button size="sm" variant="outline" disabled={decideId === `${ticket.id}cancel`} onClick={() => decide(ticket.id, "cancel")}>Tolak</Button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </Card>}

      {tab === "mutasi" && <Card>
        <CardHeader title="Buku mutasi saldo" subtitle={role === "superadmin" ? "Seluruh perubahan saldo di sistem." : "Perubahan saldo akun ini."} />
        <div className="divide-y divide-slate-100">
          <div className="grid grid-cols-4 gap-2 bg-slate-50 px-5 py-2 text-[11px] font-semibold uppercase text-slate-500 handset:hidden"><span>Keterangan</span><span>Awal</span><span>Perubahan</span><span>Akhir</span></div>
          {shownMutations.length === 0 && <div className="px-5 py-6 text-center text-sm text-slate-500">Belum ada perubahan saldo pada akun ini.</div>}
          {shownMutations.map((row) => (
            <div key={row.id} className="grid grid-cols-4 gap-2 px-5 py-3 text-sm handset:grid-cols-1 handset:rounded-2xl handset:border handset:border-slate-100 handset:mx-3 handset:my-2">
              <div className="min-w-0 break-words font-medium text-slate-800">{row.direction === "credit" ? "Masuk" : "Keluar"} · {publicNote(row.note, role)}<div className="text-xs font-normal text-slate-500">{formatWaktu(row.at)}</div></div>
              <div>{formatRupiah(openingBalance(row))}</div>
              <div className={`font-semibold ${row.direction === "credit" ? "text-emerald-700" : "text-rose-700"}`}>{row.direction === "credit" ? "+" : "-"}{formatRupiah(row.amount)}</div>
              <div>{formatRupiah(Number(row.balanceAfter ?? 0))}</div>
            </div>
          ))}
        </div>
      </Card>}
      </div>
    </div>
  );
}
export function PusatDepositPage() {
  return (
    <PageContainer>
      <DepositPanel page tick={0} requestRefresh={() => undefined} onClose={() => { window.location.hash = "/dashboard"; }} />
    </PageContainer>
  );
}
