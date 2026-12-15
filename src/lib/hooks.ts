import { useCallback, useEffect, useState } from "react";
import { accountHolderName } from "./brand";
import { knownMoney } from "./format";
import { apiUrl, operatorMessage, readApiJson } from "./apiBase";
import { supabase } from "./supabase";
import { useAuth } from "./auth";
import { accountInNetwork, networkAccountIds } from "./network";
import type { Profile, AppRole } from "./supabase";

export interface ProductRow {
  id: string;
  category_id: string;
  category_slug: string;
  category_name: string;
  sku: string;
  name: string;
  provider: string;
  base_price: number;
  default_sell_price: number;
  editable_by_mitra: boolean;
  status: string;
  description: string | null;
}

export interface WalletRow {
  id: string;
  user_id: string;
  balance: number;
  pending_balance: number;
  status: string;
}

export interface LedgerRow {
  id: string;
  wallet_id: string;
  user_id: string;
  entry_type: "credit" | "debit";
  amount: number;
  balance_after: number;
  reference_type: string | null;
  reference_id: string | null;
  description: string | null;
  created_by: string | null;
  created_at: string;
}

export interface TransactionRow {
  id: string;
  invoice_code: string;
  user_id: string;
  product_id: string;
  product_name_snapshot: string;
  category_slug_snapshot: string;
  customer_number: string;
  amount: number;
  cost_price: number;
  sell_price: number;
  profit: number;
  status: "pending" | "success" | "failed" | "refunded" | "simulated";
  provider_reference: string | null;
  note: string | null;
  created_at: string;
  completed_at: string | null;
  submitra_id?: string | null;
  mitra_id?: string | null;
  super_admin_id?: string | null;
}

export interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  audience: string;
  pinned: boolean;
  status: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditLogRow {
  id: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
  created_at: string;
}

// Helper untuk dapatkan scope user IDs yang terlihat oleh current user
export function useVisibleScope() {
  const { profile, isSuperAdmin } = useAuth();
  const [descendantIds, setDescendantIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!profile) { setDescendantIds([]); setLoading(false); return; }
      if (isSuperAdmin) {
        // super admin lihat semua (kecuali diri sendiri untuk list jaringan)
        setDescendantIds([]);
        setLoading(false);
        return;
      }
      const loaded = await loadProfiles();
      const ids = networkAccountIds(profile, loaded.rows).filter((id) => id !== profile.id);
      if (active) {
        setDescendantIds(ids);
        setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [profile, isSuperAdmin]);

  return { descendantIds, loading, isSuperAdmin };
}

function canonicalRole(role: unknown) {
  const value = String(role ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  if (value === "superadmin" || value === "super_admin") return "super_admin";
  if (value === "sub_mitra" || value === "submitra") return "submitra";
  if (value === "role_loket" || value === "loket") return "loket";
  if (value === "mitra") return value;
  return value;
}

function mapProfileRow(row: Record<string, unknown>): Profile {
  const username = (row.username as string | null) ?? null;
  const active = row.is_active !== false && row.status !== "suspended";
  return {
    id: String(row.id),
    email: String(row.email ?? ""),
    full_name: accountHolderName(username, String(row.full_name || username || "")),
    username,
    phone: (row.phone as string | null) ?? null,
    business_name: (row.business_name as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    role: canonicalRole(row.role) as AppRole,
    parent_id: (row.parent_id as string | null) ?? null,
    mitra_id: (row.mitra_id as string | null) ?? null,
    status: active ? "active" : "suspended",
    must_change_password: Boolean(row.must_change_password),
    loket_type: (row.loket_type as Profile["loket_type"]) ?? null,
    loket_code: (row.loket_code as string | null) ?? null,
    deleted_at: (row.deleted_at as string | null) ?? null,
    last_login_at: (row.last_login_at as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    wallet_owner_id: (row.wallet_owner_id as string | null) ?? null,
    wallet_owner_username: (row.wallet_owner_username as string | null) ?? null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

const PROFILE_COLUMNS = "id,email,full_name,username,phone,business_name,address,city,role,parent_id,mitra_id,created_by,is_active,status,loket_type,loket_code,deleted_at,last_login_at,must_change_password,created_at,updated_at";

function isLoketProfile(row: Profile) {
  return row.role === "loket" || /^\d{7}$/.test((row.loket_code || "").trim());
}

function earliestProfile(rows: Profile[]) {
  return rows.slice().sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "") || a.id.localeCompare(b.id))[0];
}

function attachDeskOwners(rows: Profile[]) {
  const lokets = rows.filter(isLoketProfile);
  return rows.map((row) => {
    if (row.wallet_owner_id || !isLoketProfile(row)) return row;
    const name = (row.username || "").trim().toLowerCase();
    let owner: Profile | undefined;
    let bestLength = -1;
    if (name) {
      for (const item of lokets) {
        if (item.id === row.id) continue;
        const other = (item.username || "").trim().toLowerCase();
        if (!other || other.length >= name.length || !name.startsWith(other)) continue;
        const rest = name.slice(other.length).replace(/^[\s._-]+/, "");
        if (!/^\d{1,3}$/.test(rest)) continue;
        if (bestLength === -1 || other.length < bestLength) {
          bestLength = other.length;
          owner = item;
        }
      }
    }
    if (!owner && name) {
      const root = earliestProfile(lokets.filter((item) => (item.username || "").trim().toLowerCase() === name));
      if (root && root.id !== row.id) owner = root;
    }
    if (!owner) {
      const code = (row.loket_code || "").trim();
      if (/^\d{7}$/.test(code)) {
        const peers = lokets.filter((item) => (item.loket_code || "").trim() === code);
        if (peers.length > 1) {
          const names = new Set(peers.map((item) => (item.username || "").trim().toLowerCase()));
          const roots = peers.filter((item) => {
            const itemName = (item.username || "").trim().toLowerCase();
            for (const other of names) {
              if (!other || other === itemName || itemName.length <= other.length || !itemName.startsWith(other)) continue;
              const rest = itemName.slice(other.length).replace(/^[\s._-]+/, "");
              if (/^\d{1,3}$/.test(rest)) return false;
            }
            return true;
          });
          const root = earliestProfile(roots.length ? roots : peers);
          if (root && root.id !== row.id) owner = root;
        }
      }
    }
    if (!owner) return row;
    return { ...row, wallet_owner_id: owner.id, wallet_owner_username: owner.username };
  });
}

async function profilesFromSupabase() {
  const narrow = await supabase.from("profiles").select(PROFILE_COLUMNS).limit(2000).abortSignal(AbortSignal.timeout(8_000));
  if (!narrow.error && Array.isArray(narrow.data)) return narrow.data as Record<string, unknown>[];
  const wide = await supabase.from("profiles").select("*").limit(1000).abortSignal(AbortSignal.timeout(8_000));
  if (wide.error || !Array.isArray(wide.data)) return null;
  return wide.data as Record<string, unknown>[];
}

async function loadProfiles() {
  const session = await supabase.auth.getSession();
  const token = session.data.session?.access_token;
  if (!token) return { rows: [] as Profile[], scoped: true, error: "Sesi tidak ada." };
  const listed = await fetch(apiUrl("/api/accounts"), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12_000),
  }).then(async (response) => {
    const body = await response.json().catch(() => null) as { rows?: unknown } | null;
    return response.ok && Array.isArray(body?.rows) ? body.rows as Record<string, unknown>[] : null;
  }).catch(() => null);
  const source = listed ?? await profilesFromSupabase().catch(() => null);
  if (!source || (listed == null && source.length === 0)) {
    return { rows: [] as Profile[], scoped: true, error: "Daftar loket belum terbaca tepat waktu. Muat ulang halaman. Data loket yang sudah ada tidak dihapus." };
  }
  return { rows: attachDeskOwners(source.map((row) => mapProfileRow(row))), scoped: true, error: null as string | null };
}
export function useProfiles() {
  const { profile, isSuperAdmin } = useAuth();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!profile) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const loaded = await loadProfiles();
      if (loaded.error) {
        setError(loaded.error);
        return;
      }
      const rows = loaded.rows.filter((row) => !row.deleted_at && row.id !== profile.id);
      const visible = isSuperAdmin ? rows : rows.filter((row) => accountInNetwork(profile, row, [profile, ...rows]));
      setProfiles(visible);
      setError(null);
    } finally {
      setLoading(false);
    }
  }, [profile, isSuperAdmin]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { profiles, loading, error, refresh };
}

// Hook: semua profiles (untuk dropdown parent)
export function useAllProfiles() {
  const { isSuperAdmin, profile } = useAuth();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      if (!profile) return;
      const loaded = await loadProfiles();
      if (isSuperAdmin) {
        setProfiles(loaded.rows);
      } else {
        setProfiles(loaded.rows.filter((row) => row.id === profile.id || accountInNetwork(profile, row, loaded.rows)));
      }
      setLoading(false);
    })();
  }, [isSuperAdmin, profile]);

  return { profiles, loading };
}

// Hook: products + categories
export function useProducts() {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await supabase
      .from("products")
      .select(`
        id, sku, name, provider, base_price, default_sell_price,
        editable_by_mitra, status, description, category_id,
        product_categories(slug, name)
      `)
      .order("name");
    if (err) { setError(operatorMessage(err)); setProducts([]); }
    else {
      const rows = (data ?? []).map((p: any) => ({
        id: p.id,
        category_id: p.category_id,
        category_slug: p.product_categories?.slug ?? "",
        category_name: p.product_categories?.name ?? "",
        sku: p.sku,
        name: p.name,
        provider: p.provider,
        base_price: p.base_price,
        default_sell_price: p.default_sell_price,
        editable_by_mitra: p.editable_by_mitra,
        status: p.status,
        description: p.description,
      }));
      setProducts(rows);
    }
    setLoading(false);
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  return { products, loading, error, refresh };
}

// Hook: product categories
export function useProductCategories() {
  const [cats, setCats] = useState<{ id: string; slug: string; name: string }[]>([]);
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("product_categories").select("id, slug, name").order("display_order");
      setCats((data as any[]) ?? []);
    })();
  }, []);
  return cats;
}

// Hook: wallets dalam scope
export function useWallets() {
  const { profile, isSuperAdmin } = useAuth();
  const { descendantIds, loading: scopeLoading } = useVisibleScope();
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!profile) return;
    setLoading(true);
    const session = await supabase.auth.getSession();
    const response = await fetch(apiUrl("/api/balances"), { headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` } }).catch(() => null);
    const parsed = response ? await readApiJson<{ wallets?: Record<string, number> }>(response) : null;
    const body = parsed?.ok ? parsed.body : null;
    const rows = Object.entries(body?.wallets ?? {}).map(([userId, balance]) => ({
      id: userId,
      user_id: userId,
      balance: Number(balance) || 0,
      pending_balance: 0,
      status: "active",
    }));
    setWallets(rows);
    setLoading(false);
  }, [profile, isSuperAdmin, descendantIds]);

  useEffect(() => { if (!scopeLoading) refresh(); }, [scopeLoading, refresh]);
  return { wallets, loading: loading || scopeLoading, refresh };
}

// Hook: wallet milik current user saja
export function useMyWallet() {
  const { user } = useAuth();
  const [wallet, setWallet] = useState<WalletRow | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const session = await supabase.auth.getSession();
    const response = await fetch(apiUrl("/api/wallet"), {
      headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
    }).catch(() => null);
    if (!response?.ok) {
      setLoading(false);
      return;
    }
    const parsed = await readApiJson<{ balance?: unknown; balanceUnavailable?: boolean }>(response);
    const body = parsed.body;
    if (!parsed.ok || !body) {
      setLoading(false);
      return;
    }
    const money = body?.balanceUnavailable ? null : knownMoney(body?.balance);
    if (money == null) {
      setLoading(false);
      return;
    }
    setWallet({
      id: user.id,
      user_id: user.id,
      balance: money,
      pending_balance: 0,
      status: "active",
    });
    setLoading(false);
  }, [user]);

  useEffect(() => { refresh(); }, [refresh]);
  return { wallet, loading, refresh };
}

// Hook: ledger dalam scope
export function useLedger() {
  const { profile, isSuperAdmin } = useAuth();
  const { descendantIds, loading: scopeLoading } = useVisibleScope();
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!profile) return;
    setLoading(true);
    const rows: LedgerRow[] = [];
    const session = await supabase.auth.getSession();
    const response = await fetch("/api/deposits", { headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` } });
    const body = response.ok ? await response.json() : null;
    const fromDeposits: LedgerRow[] = Array.isArray(body?.mutations) ? body.mutations.map((row: { id: string; accountId: string; direction: "credit" | "debit"; amount: number; balanceAfter: number; route: string; kind?: string; ticketId: string; note: string; actorId: string; at: string }) => ({
      id: row.id,
      wallet_id: row.accountId,
      user_id: row.accountId,
      entry_type: row.direction,
      amount: row.amount,
      balance_after: row.balanceAfter,
      reference_type: row.kind === "distribusi" ? "distribusi" : row.route === "jaringan" ? "deposit_jaringan" : "deposit_pusat",
      reference_id: row.ticketId,
      description: row.note,
      created_by: row.actorId,
      created_at: row.at,
    })) : [];
    const scoped = isSuperAdmin ? rows : rows.filter((row) => row.user_id === profile.id || descendantIds.includes(row.user_id));
    const merged = new Map<string, LedgerRow>();
    for (const row of [...fromDeposits, ...scoped]) merged.set(row.id, row);
    setLedger([...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setLoading(false);
  }, [profile, isSuperAdmin, descendantIds]);

  useEffect(() => { if (!scopeLoading) refresh(); }, [scopeLoading, refresh]);
  return { ledger, loading: loading || scopeLoading, refresh };
}

// Hook: transactions dalam scope
export function useTransactions() {
  const { profile, isSuperAdmin } = useAuth();
  const { descendantIds, loading: scopeLoading } = useVisibleScope();
  const [tx, setTx] = useState<TransactionRow[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (silent = false) => {
    if (!profile) return;
    if (!silent) setLoading(true);
    const session = await supabase.auth.getSession();
    const response = await fetch(apiUrl("/api/transactions"), { headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` } }).catch(() => null);
    const parsed = response ? await readApiJson<{ rows?: TransactionRow[]; unavailable?: boolean }>(response) : null;
    const body = parsed?.body;
    if (!response?.ok || !parsed?.ok || body?.unavailable || !Array.isArray(body?.rows)) {
      setLoading(false);
      return;
    }
    setTx(body.rows);
    setLoading(false);
  }, [profile, isSuperAdmin, descendantIds]);

  useEffect(() => {
    if (scopeLoading) return;
    void refresh(false);
    const timer = window.setInterval(() => void refresh(true), 12_000);
    return () => window.clearInterval(timer);
  }, [scopeLoading, refresh]);
  return { transactions: tx, loading: loading || scopeLoading, refresh };
}

// Hook: announcements
export function useAnnouncements() {
  const { profile } = useAuth();
  const [announcements, setAnnouncements] = useState<AnnouncementRow[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    const { data } = await supabase
      .from("announcements")
      .select("*")
      .eq("status", "published")
      .order("pinned", { ascending: false })
      .order("created_at", { ascending: false });
    setAnnouncements((data as AnnouncementRow[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  return { announcements, loading, refresh };
}

// Hook: audit logs (super admin only)
export function useAuditLogs() {
  const { isSuperAdmin } = useAuth();
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!isSuperAdmin) { setLogs([]); setLoading(false); return; }
    setLoading(true);
    const { data } = await supabase
      .from("audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    setLogs((data as AuditLogRow[]) ?? []);
    setLoading(false);
  }, [isSuperAdmin]);

  useEffect(() => { refresh(); }, [refresh]);
  return { logs, loading, refresh };
}

// Hook: network summary via RPC
export function useNetworkSummary() {
  const { user } = useAuth();
  const [summary, setSummary] = useState<Record<string, number | string> | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const { data } = await supabase.rpc("get_network_summary");
    setSummary((data as Record<string, number | string>) ?? null);
    setLoading(false);
  }, [user]);

  useEffect(() => { refresh(); }, [refresh]);
  return { summary, loading, refresh };
}

interface SaleWire {
  id: string;
  loketId: string;
  loketCode?: string;
  loketName?: string;
  category?: string;
  product: string;
  customerNumber: string;
  customerName?: string;
  amount: number;
  createdAt: string;
  status?: string;
  profit?: number;
  providerCost?: number;
  sellPrice?: number;
  channel?: string;
  submitraId?: string | null;
  mitraId?: string | null;
  superAdminId?: string | null;
}

function saleStatus(sale: SaleWire): TransactionRow["status"] | null {
  if (sale.channel === "simulation" || sale.status === "simulated") return null;
  if (sale.status === "pending" || sale.status === "failed" || sale.status === "refunded" || sale.status === "success") return sale.status;
  return null;
}

function mapSale(sale: SaleWire): TransactionRow | null {
  const status = saleStatus(sale);
  if (!status) return null;
  return {
    id: sale.id,
    invoice_code: sale.loketCode || sale.id.slice(0, 8),
    user_id: sale.loketId,
    product_id: "",
    product_name_snapshot: sale.product,
    category_slug_snapshot: (sale.category || "kolektif").toLowerCase(),
    customer_number: sale.customerNumber,
    amount: Number(sale.amount),
    cost_price: Number(sale.providerCost ?? 0),
    sell_price: Number(sale.sellPrice ?? sale.amount),
    profit: Number(sale.profit ?? 0),
    status,
    provider_reference: sale.loketName ?? null,
    note: sale.customerName ?? null,
    created_at: sale.createdAt,
    completed_at: sale.createdAt,
    submitra_id: Object.prototype.hasOwnProperty.call(sale, "submitraId") ? (sale.submitraId ?? null) : undefined,
    mitra_id: Object.prototype.hasOwnProperty.call(sale, "mitraId") ? (sale.mitraId ?? null) : undefined,
    super_admin_id: Object.prototype.hasOwnProperty.call(sale, "superAdminId") ? (sale.superAdminId ?? null) : undefined,
  };
}

function saleInRole(role: string, selfId: string, sale: TransactionRow, ownerId = "") {
  if (role === "super_admin") return true;
  if (role === "loket") return sale.user_id === selfId || (ownerId !== "" && sale.user_id === ownerId);
  if (role === "submitra") return !sale.submitra_id || sale.submitra_id === selfId;
  if (role === "mitra") return !sale.mitra_id || sale.mitra_id === selfId;
  return sale.user_id === selfId;
}

export function useNetworkLoketSales() {
  const { profile } = useAuth();
  const [rows, setRows] = useState<TransactionRow[]>([]);

  useEffect(() => {
    if (!profile) return;
    let stop = false;
    const load = async () => {
      try {
      const session = await supabase.auth.getSession();
      const response = await fetch(apiUrl("/api/loket-sales"), {
        headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
      });
      const parsed = await readApiJson<{ sales?: SaleWire[]; salesUnavailable?: boolean }>(response);
      const body = parsed.body;
      if (stop || !response.ok || !parsed.ok || !body || body.salesUnavailable || !Array.isArray(body.sales)) return;
      const role = canonicalRole(profile.role);
      const merged = new Map<string, TransactionRow>();
      for (const sale of (body.sales ?? []) as SaleWire[]) {
        const row = mapSale(sale);
        if (row && saleInRole(role, profile.id, row, profile.wallet_owner_id || "")) merged.set(row.id, row);
      }
      setRows([...merged.values()]);
      } catch {
        return;
      }
    };
    load();
    const timer = window.setInterval(load, 20_000);
    return () => { stop = true; window.clearInterval(timer); };
  }, [profile]);

  return rows;
}

// Mapping AppRole DB -> role UI lama
export function roleToUi(role: AppRole): "superadmin" | "mitra" | "submitra" | "loket" {
  if (role === "super_admin") return "superadmin";
  if (role === "mitra") return "mitra";
  if (role === "submitra") return "submitra";
  return "loket";
}
