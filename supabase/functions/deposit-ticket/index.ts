// Tiket deposit untuk hosting statis. Browser memanggil fungsi ini bila
// POST /api/deposits tidak tersedia (misalnya 405 pada Cloudflare Workers).

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

function corsHeaders(req?: Request) {
  const requested = req?.headers.get("Access-Control-Request-Headers");
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": requested || "authorization, apikey, content-type, x-client-info, x-region, prefer",
    "Access-Control-Max-Age": "86400",
  };
}

const DEPOSIT_ACCOUNT = {
  bank: "BRI",
  accountNumber: "055901001164561",
  holder: "Giga Mentari Nusantara",
};

function json(obj: unknown, status = 200, req?: Request) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function canonRole(value: unknown) {
  const stored = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (stored === "super_admin" || stored === "superadmin") return "super_admin";
  if (stored === "mitra") return "mitra";
  if (stored === "submitra" || stored === "sub_mitra") return "submitra";
  if (stored === "loket" || stored === "role_loket") return "loket";
  return "";
}

function databaseMessage(error: { message?: string; details?: string; hint?: string; code?: string } | null) {
  const parts = [error?.message, error?.details, error?.hint, error?.code].map((part) => clean(part)).filter(Boolean);
  return parts.join(" — ") || "Database menolak permintaan tiket deposit.";
}

async function ledger(
  admin: SupabaseClient,
  action: string,
  actorId: string,
  payload: Record<string, unknown>,
) {
  const result = await admin.rpc("ledger_api", { p_action: action, p_actor: actorId, p_payload: payload });
  if (result.error) return { status: 500, body: { error: databaseMessage(result.error) } };
  const data = (result.data ?? {}) as { error?: string; status?: number; ticket?: unknown; tickets?: unknown; mutations?: unknown; balance?: number };
  if (data.error) return { status: data.status || 400, body: { error: data.error } };
  return { status: data.status || 200, body: data };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders(req) });
  if (req.method !== "POST") return json({ error: "Metode tidak didukung." }, 405, req);
  try {
  const respond = (obj: unknown, status = 200) => json(obj, status, req);

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !anon || !service) return respond({ error: "Konfigurasi Supabase pada fungsi tiket belum lengkap." }, 500);

  const authorization = req.headers.get("Authorization") ?? "";
  const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } } });
  const userResult = await userClient.auth.getUser();
  const user = userResult.data.user;
  if (userResult.error || !user) return respond({ error: "Sesi tidak valid. Silakan login ulang." }, 401);

  const admin = createClient(url, service);
  const profileResult = await admin.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (profileResult.error) return respond({ error: `Profil tidak terbaca: ${profileResult.error.message}` }, 500);
  const profile = (profileResult.data ?? null) as Record<string, unknown> | null;
  if (!profile || profile.is_active === false || profile.status === "suspended") {
    return respond({ error: "Akun tidak aktif, jadi tiket deposit tidak dapat dibuat." }, 403);
  }
  const role = canonRole(profile.role) || canonRole(user.user_metadata?.role);
  if (!role) return respond({ error: "Peran akun tidak dikenali, jadi tiket deposit tidak dapat dibuat." }, 403);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = clean(body.action) || "create";

  if (action === "list") {
    const [tickets, mutations, balance] = await Promise.all([
      ledger(admin, "tickets", user.id, {}),
      ledger(admin, "mutations", user.id, {}),
      ledger(admin, "balance", user.id, { userId: user.id }),
    ]);
    const failure = [tickets, mutations, balance].find((item) => item.status >= 400);
    if (failure) return respond(failure.body, failure.status);
    const ticketRows = Array.isArray(tickets.body.tickets) ? tickets.body.tickets as Array<Record<string, unknown>> : [];
    const mutationRows = Array.isArray(mutations.body.mutations) ? mutations.body.mutations as Array<Record<string, unknown>> : [];
    const visibleTickets = role === "super_admin"
      ? ticketRows
      : ticketRows.filter((ticket) => ticket.loketId === user.id || ticket.status !== "pending");
    const visibleMutations = role === "super_admin"
      ? mutationRows
      : mutationRows
        .filter((row) => row.accountId === user.id)
        .map((row) => ({ ...row, note: String(row.note ?? "").replace(/super\s*admin/gi, "pusat") }));
    return respond({
      tickets: visibleTickets,
      mutations: visibleMutations,
      balance: balance.body.balance ?? 0,
      accounts: [DEPOSIT_ACCOUNT],
    });
  }

  if (action === "create") {
    if (!["loket", "mitra", "submitra"].includes(role)) {
      return respond({ error: "Hanya Mitra, Sub Mitra, atau Loket yang dapat membuat tiket deposit." }, 403);
    }
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount < 10000) return respond({ error: "Nominal deposit minimal Rp10.000." }, 400);
    const bank = clean(body.bank) || DEPOSIT_ACCOUNT.bank;
    if (bank !== DEPOSIT_ACCOUNT.bank) return respond({ error: "Rekening tujuan yang dipilih tidak dikenali." }, 400);
    const parentId = clean(profile.parent_id);
    const parent = parentId
      ? await admin.from("profiles").select("role,full_name,username").eq("id", parentId).maybeSingle()
      : null;
    const parentRow = (parent?.data ?? null) as Record<string, unknown> | null;
    const created = await ledger(admin, "create_ticket", user.id, {
      amount: Math.round(amount),
      bank: DEPOSIT_ACCOUNT.bank,
      accountNumber: DEPOSIT_ACCOUNT.accountNumber,
      accountHolder: DEPOSIT_ACCOUNT.holder,
      loketName: clean(profile.full_name) || clean(profile.username) || user.email || "Pemohon",
      loketCode: clean(profile.loket_code),
      route: "pusat",
      uplineName: parentRow ? (clean(parentRow.full_name) || clean(parentRow.username) || "Upline") : "Pusat",
      uplineRole: canonRole(parentRow?.role) || "super_admin",
    });
    if (created.status >= 400 || !created.body.ticket) {
      return respond({ error: created.body.error || "Database tidak mengembalikan tiket deposit." }, created.status || 500);
    }
    return respond({ ticket: created.body.ticket });
  }

  if (action === "cancel" || action === "claim" || action === "decide") {
    const id = clean(body.id);
    if (!id) return respond({ error: "Tiket yang dipilih tidak ditemukan." }, 400);
    const decision = clean(body.decision);
    if (action === "decide") {
      if (role !== "super_admin") return respond({ error: "Aksi ini tidak diizinkan." }, 403);
      if (!["approve", "cancel", "pending", "void"].includes(decision)) {
        return respond({ error: "Aksi keputusan tiket tidak valid." }, 400);
      }
    }
    if (action === "decide" && decision === "approve") {
      const approved = await admin.rpc("ledger_approve_deposit", { p_actor: user.id, p_ticket: id });
      const missing = approved.error && /schema cache|could not find the function|PGRST202/i.test(databaseMessage(approved.error));
      if (!missing) {
        if (approved.error) return respond({ error: databaseMessage(approved.error) }, 500);
        const approvedBody = (approved.data ?? {}) as { error?: string; status?: number; ticket?: { status?: string }; balance?: number };
        if (approvedBody.error || approvedBody.ticket?.status !== "approved") {
          return respond({ error: approvedBody.error || "Persetujuan tidak mengubah status tiket. Saldo tidak dipindahkan." }, approvedBody.status || 409);
        }
        return respond({ ticket: approvedBody.ticket, balance: approvedBody.balance });
      }
      const row = await admin.from("deposit_tickets").select("status,route,amount,base_amount,unique_code,transfer_amount").eq("id", id).maybeSingle();
      if (row.error) return respond({ error: `Tiket deposit tidak terbaca. Saldo tidak berubah. ${row.error.message}` }, 500);
      const current = row.data as { status?: string; route?: string; amount?: number; base_amount?: number; unique_code?: string; transfer_amount?: number } | null;
      if (current?.status === "pending" && current.route === "pusat") {
        const base = Number(current.base_amount) || Number(current.amount) || 0;
        const codeText = String(current.unique_code ?? "");
        const code = /^[0-9]{1,3}$/.test(codeText) ? Number(codeText) : 0;
        const transfer = Number(current.transfer_amount) || 0;
        const credit = transfer >= base + code && base + code > 0 ? transfer : code > 0 ? base + code : Math.max(transfer, base);
        if (credit > 0 && credit !== Number(current.amount)) {
          const raised = await admin.from("deposit_tickets").update({ amount: credit }).eq("id", id).eq("status", "pending");
          if (raised.error) return respond({ error: `Nominal transfer gagal disiapkan. Saldo tidak berubah. ${raised.error.message}` }, 500);
        }
      }
    }
    const ledgerAction = action === "cancel" ? "cancel_ticket" : action === "claim" ? "claim_ticket" : "decide_ticket";
    const result = await ledger(admin, ledgerAction, user.id, action === "decide" ? { id, action: decision } : { id });
    if (result.status >= 400 || !result.body.ticket) {
      return respond({ error: result.body.error || "Status tiket gagal diperbarui. Saldo tidak berubah." }, result.status || 500);
    }
    const decided = result.body.ticket as { status?: string };
    if (action === "decide" && decision === "approve" && decided.status !== "approved") {
      return respond({ error: "Persetujuan tidak mengubah status tiket. Saldo tidak dipindahkan." }, 409);
    }
    return respond({ ticket: result.body.ticket, balance: result.body.balance });
  }

  return respond({ error: "Aksi tiket deposit tidak dikenali." }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fungsi tiket deposit gagal diproses.";
    return json({ error: message }, 500, req);
  }
});
