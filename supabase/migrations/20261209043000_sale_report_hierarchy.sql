-- Catatan transaksi, laporan Mitra/Sub Mitra, dan muara Super Admin
-- membaca loket_id, mitra_id, submitra_id, serta kolom buku.
-- Daftar loket memakai user_id, jadi transaksi sukses yang hierarkinya
-- kosong tidak muncul di Detail, Rekap, fee, dan kurva jenjang.
-- Skrip ini mengisi rantai dan buku dari data yang sudah ada.
-- Tidak membuat transaksi baru ke biller dan tidak mengubah saldo.
-- Aman dijalankan dua kali.

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS full_name text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS loket_code text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS mitra_id uuid;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS loket_id uuid,
  ADD COLUMN IF NOT EXISTS operator_id uuid,
  ADD COLUMN IF NOT EXISTS submitra_id uuid,
  ADD COLUMN IF NOT EXISTS mitra_id uuid,
  ADD COLUMN IF NOT EXISTS super_admin_id uuid,
  ADD COLUMN IF NOT EXISTS loket_code text,
  ADD COLUMN IF NOT EXISTS loket_name text,
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS client_ref text,
  ADD COLUMN IF NOT EXISTS tagihan bigint,
  ADD COLUMN IF NOT EXISTS denda bigint,
  ADD COLUMN IF NOT EXISTS admin_fee bigint,
  ADD COLUMN IF NOT EXISTS collfee bigint,
  ADD COLUMN IF NOT EXISTS period text,
  ADD COLUMN IF NOT EXISTS product_code text,
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS switcher_ref text,
  ADD COLUMN IF NOT EXISTS qris_reference text;

CREATE INDEX IF NOT EXISTS idx_transactions_mitra_status
  ON public.transactions (mitra_id, status, created_at DESC)
  WHERE mitra_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_submitra_status
  ON public.transactions (submitra_id, status, created_at DESC)
  WHERE submitra_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_loket_report
  ON public.transactions (loket_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.ledger_hierarchy(p_loket uuid)
RETURNS TABLE (loket_id uuid, submitra_id uuid, mitra_id uuid, super_admin_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  current_id uuid := p_loket;
  seen uuid[] := ARRAY[]::uuid[];
  row_role text;
  parent uuid;
  steps integer := 0;
  found_submitra uuid;
  found_mitra uuid;
BEGIN
  loket_id := p_loket;
  SELECT id INTO super_admin_id
  FROM public.profiles
  WHERE lower(replace(COALESCE(role, ''), '-', '_')) IN ('super_admin', 'superadmin')
  ORDER BY created_at
  LIMIT 1;

  WHILE current_id IS NOT NULL AND steps < 6 AND NOT (current_id = ANY(seen)) LOOP
    seen := array_append(seen, current_id);
    steps := steps + 1;
    SELECT
      CASE
        WHEN lower(replace(COALESCE(p.role, ''), '-', '_')) IN ('superadmin', 'super_admin') THEN 'super_admin'
        WHEN lower(replace(COALESCE(p.role, ''), '-', '_')) IN ('sub_mitra', 'submitra') THEN 'submitra'
        WHEN lower(replace(COALESCE(p.role, ''), '-', '_')) = 'mitra' THEN 'mitra'
        WHEN lower(replace(COALESCE(p.role, ''), '-', '_')) = 'loket' THEN 'loket'
        ELSE ''
      END,
      COALESCE(p.parent_id, p.created_by, p.mitra_id)
    INTO row_role, parent
    FROM public.profiles p
    WHERE p.id = current_id;

    IF row_role = 'submitra' AND found_submitra IS NULL THEN found_submitra := current_id; END IF;
    IF row_role = 'mitra' AND found_mitra IS NULL THEN found_mitra := current_id; END IF;
    IF row_role = 'super_admin' OR parent IS NULL OR parent = current_id THEN EXIT; END IF;
    current_id := parent;
  END LOOP;

  IF found_mitra IS NULL THEN
    SELECT p.mitra_id INTO found_mitra FROM public.profiles p WHERE p.id = p_loket AND p.mitra_id IS NOT NULL;
  END IF;
  IF found_mitra IS NULL AND found_submitra IS NOT NULL THEN
    SELECT COALESCE(
      p.mitra_id,
      CASE WHEN lower(replace(COALESCE(up.role, ''), '-', '_')) = 'mitra' THEN up.id ELSE NULL END
    )
    INTO found_mitra
    FROM public.profiles p
    LEFT JOIN public.profiles up ON up.id = COALESCE(p.parent_id, p.created_by)
    WHERE p.id = found_submitra;
  END IF;

  submitra_id := found_submitra;
  mitra_id := found_mitra;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.stamp_sale_hierarchy()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  owner uuid;
  chain record;
  code text;
  label text;
BEGIN
  IF TG_TABLE_NAME = 'transactions' THEN
    owner := COALESCE(NEW.loket_id, NEW.user_id);
    IF NEW.operator_id IS NULL THEN NEW.operator_id := NEW.user_id; END IF;
    IF NEW.loket_id IS NULL THEN NEW.loket_id := owner; END IF;
    IF NEW.loket_code IS NULL OR NEW.loket_name IS NULL THEN
      SELECT p.loket_code, COALESCE(NULLIF(p.full_name, ''), NULLIF(p.username, ''))
        INTO code, label
      FROM public.profiles p
      WHERE p.id = owner;
      IF NEW.loket_code IS NULL THEN NEW.loket_code := code; END IF;
      IF NEW.loket_name IS NULL THEN NEW.loket_name := label; END IF;
    END IF;
    IF NULLIF(NEW.reference_no, '') IS NULL THEN
      NEW.reference_no := COALESCE(NULLIF(NEW.client_ref, ''), NULLIF(NEW.idempotency_key, ''), NEW.invoice_code);
    END IF;
    IF NULLIF(NEW.switcher_ref, '') IS NULL OR NEW.switcher_ref ~ '^[0-9][0-9 -]{15,}$' THEN
      NEW.switcher_ref := COALESCE(NULLIF(NEW.provider_response->>'billerRef', ''), NULLIF(NEW.provider_reference, ''), NULLIF(NEW.switcher_ref, ''));
    END IF;
    IF NULLIF(NEW.product_code, '') IS NULL AND NEW.provider_response IS NOT NULL THEN
      NEW.product_code := NULLIF(NEW.provider_response->>'buyerSkuCode', '');
    END IF;
    IF NULLIF(NEW.customer_name, '') IS NULL THEN
      NEW.customer_name := COALESCE(NULLIF(NEW.provider_response->>'customerName', ''), NULLIF(NEW.note, ''));
    END IF;
    IF NULLIF(NEW.period, '') IS NULL AND NEW.provider_response IS NOT NULL THEN
      NEW.period := NULLIF(NEW.provider_response->>'period', '');
    END IF;
    IF NEW.tagihan IS NULL AND COALESCE(NEW.provider_response->>'tagihan', '') ~ '^[0-9]+$' THEN
      NEW.tagihan := (NEW.provider_response->>'tagihan')::bigint;
    END IF;
    IF NEW.denda IS NULL AND COALESCE(NEW.provider_response->>'denda', '') ~ '^[0-9]+$' THEN
      NEW.denda := (NEW.provider_response->>'denda')::bigint;
    END IF;
    IF NEW.admin_fee IS NULL AND COALESCE(NEW.provider_response->>'adminFee', '') ~ '^[0-9]+$' THEN
      NEW.admin_fee := (NEW.provider_response->>'adminFee')::bigint;
    END IF;
    IF NEW.collfee IS NULL AND COALESCE(NEW.provider_response->>'collfee', '') ~ '^[0-9]+$' THEN
      NEW.collfee := (NEW.provider_response->>'collfee')::bigint;
    END IF;
    IF NEW.tagihan IS NOT NULL AND NEW.admin_fee IS NULL AND NEW.amount >= NEW.tagihan THEN
      NEW.admin_fee := GREATEST(0, NEW.amount - NEW.tagihan - COALESCE(NEW.denda, 0));
    END IF;
  ELSE
    owner := NEW.loket_id;
  END IF;

  IF owner IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'transactions' AND NEW.submitra_id IS NOT NULL AND NEW.mitra_id IS NOT NULL AND NEW.super_admin_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME <> 'transactions' AND NEW.submitra_id IS NOT NULL AND NEW.mitra_id IS NOT NULL AND NEW.super_admin_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO chain FROM public.ledger_hierarchy(owner);
  IF TG_TABLE_NAME = 'transactions' AND NEW.loket_id IS NULL THEN
    NEW.loket_id := chain.loket_id;
  END IF;
  IF NEW.submitra_id IS NULL THEN NEW.submitra_id := chain.submitra_id; END IF;
  IF NEW.mitra_id IS NULL THEN NEW.mitra_id := chain.mitra_id; END IF;
  IF NEW.super_admin_id IS NULL THEN NEW.super_admin_id := chain.super_admin_id; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS transactions_stamp_hierarchy ON public.transactions;
CREATE TRIGGER transactions_stamp_hierarchy
  BEFORE INSERT OR UPDATE OF status, provider_response, client_ref, idempotency_key, provider_reference
  ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.stamp_sale_hierarchy();

UPDATE public.transactions
SET loket_id = COALESCE(loket_id, user_id),
    operator_id = COALESCE(operator_id, user_id)
WHERE COALESCE(channel, 'production') <> 'simulation'
  AND (loket_id IS NULL OR operator_id IS NULL);

UPDATE public.transactions
SET customer_name = COALESCE(NULLIF(btrim(customer_name), ''), NULLIF(provider_response->>'customerName', ''), NULLIF(btrim(note), '')),
    reference_no = COALESCE(NULLIF(btrim(reference_no), ''), NULLIF(btrim(client_ref), ''), NULLIF(btrim(idempotency_key), ''), invoice_code),
    product_code = COALESCE(NULLIF(btrim(product_code), ''), NULLIF(provider_response->>'buyerSkuCode', '')),
    period = COALESCE(NULLIF(btrim(period), ''), NULLIF(provider_response->>'period', '')),
    tagihan = COALESCE(tagihan, CASE WHEN COALESCE(provider_response->>'tagihan', '') ~ '^[0-9]+$' THEN (provider_response->>'tagihan')::bigint ELSE NULL END),
    denda = COALESCE(denda, CASE WHEN COALESCE(provider_response->>'denda', '') ~ '^[0-9]+$' THEN (provider_response->>'denda')::bigint ELSE 0 END),
    admin_fee = COALESCE(admin_fee, CASE WHEN COALESCE(provider_response->>'adminFee', '') ~ '^[0-9]+$' THEN (provider_response->>'adminFee')::bigint ELSE NULL END),
    switcher_ref = CASE
      WHEN COALESCE(provider_response->>'billerRef', '') <> ''
           AND (NULLIF(btrim(switcher_ref), '') IS NULL OR switcher_ref ~ '^[0-9][0-9 -]{15,}$')
        THEN provider_response->>'billerRef'
      ELSE COALESCE(NULLIF(btrim(switcher_ref), ''), NULLIF(provider_response->>'billerRef', ''), NULLIF(btrim(provider_reference), ''))
    END
WHERE COALESCE(channel, 'production') <> 'simulation'
  AND (
    NULLIF(btrim(customer_name), '') IS NULL
    OR NULLIF(btrim(reference_no), '') IS NULL
    OR tagihan IS NULL
    OR admin_fee IS NULL
    OR NULLIF(btrim(switcher_ref), '') IS NULL
    OR switcher_ref ~ '^[0-9][0-9 -]{15,}$'
  );

UPDATE public.transactions
SET admin_fee = GREATEST(0, amount - tagihan - COALESCE(denda, 0))
WHERE admin_fee IS NULL
  AND tagihan IS NOT NULL
  AND amount >= tagihan
  AND COALESCE(channel, 'production') <> 'simulation';

UPDATE public.transactions
SET cost_price = COALESCE(NULLIF(cost_price, 0), CASE WHEN COALESCE(provider_response->>'providerCost', '') ~ '^[0-9]+$' THEN (provider_response->>'providerCost')::bigint ELSE NULL END)
WHERE status = 'success'
  AND COALESCE(cost_price, 0) = 0
  AND COALESCE(provider_response->>'providerCost', '') ~ '^[0-9]+$'
  AND COALESCE(channel, 'production') <> 'simulation';

UPDATE public.transactions
SET profit = GREATEST(0, amount - cost_price)
WHERE status = 'success'
  AND COALESCE(profit, 0) = 0
  AND COALESCE(cost_price, 0) > 0
  AND amount >= cost_price
  AND COALESCE(channel, 'production') <> 'simulation';

UPDATE public.transactions AS tx
SET submitra_id = COALESCE(tx.submitra_id, chain.submitra_id),
    mitra_id = COALESCE(tx.mitra_id, chain.mitra_id),
    super_admin_id = COALESCE(tx.super_admin_id, chain.super_admin_id),
    loket_id = COALESCE(tx.loket_id, chain.loket_id, tx.user_id)
FROM (
  SELECT row.id, hier.loket_id, hier.submitra_id, hier.mitra_id, hier.super_admin_id
  FROM public.transactions AS row
  CROSS JOIN LATERAL public.ledger_hierarchy(COALESCE(row.loket_id, row.user_id)) AS hier
  WHERE COALESCE(row.channel, 'production') <> 'simulation'
) AS chain
WHERE tx.id = chain.id
  AND (
    tx.mitra_id IS NULL
    OR tx.super_admin_id IS NULL
    OR tx.loket_id IS NULL
    OR (tx.submitra_id IS NULL AND chain.submitra_id IS NOT NULL)
  );

UPDATE public.transactions AS tx
SET loket_code = COALESCE(NULLIF(btrim(tx.loket_code), ''), NULLIF(btrim(p.loket_code), ''), NULLIF(btrim(p.username), '')),
    loket_name = COALESCE(NULLIF(btrim(tx.loket_name), ''), NULLIF(btrim(p.full_name), ''), NULLIF(btrim(p.username), ''))
FROM public.profiles p
WHERE p.id = COALESCE(tx.loket_id, tx.user_id)
  AND COALESCE(tx.channel, 'production') <> 'simulation'
  AND (NULLIF(btrim(tx.loket_code), '') IS NULL OR NULLIF(btrim(tx.loket_name), '') IS NULL);

UPDATE public.fund_entries AS entry
SET ticket_id = tx.id
FROM public.transactions AS tx
WHERE entry.ticket_id IS NULL
  AND entry.idempotency_key IS NOT NULL
  AND COALESCE(NULLIF(btrim(tx.idempotency_key), ''), NULLIF(btrim(tx.client_ref), '')) IS NOT NULL
  AND entry.idempotency_key IN (
    COALESCE(NULLIF(btrim(tx.idempotency_key), ''), NULLIF(btrim(tx.client_ref), '')) || ':debit',
    COALESCE(NULLIF(btrim(tx.idempotency_key), ''), NULLIF(btrim(tx.client_ref), '')) || ':admin',
    COALESCE(NULLIF(btrim(tx.idempotency_key), ''), NULLIF(btrim(tx.client_ref), '')) || ':fee',
    COALESCE(NULLIF(btrim(tx.idempotency_key), ''), NULLIF(btrim(tx.client_ref), '')) || ':refund'
  );

INSERT INTO public.transaction_status_history (transaction_id, old_status, new_status, changed_by, reason)
SELECT tx.id, 'pending', tx.status, COALESCE(tx.operator_id, tx.user_id), 'Status sukses tercatat dari saldo yang sudah terpotong'
FROM public.transactions tx
WHERE tx.status = 'success'
  AND COALESCE(tx.channel, 'production') <> 'simulation'
  AND NOT EXISTS (
    SELECT 1 FROM public.transaction_status_history history
    WHERE history.transaction_id = tx.id AND history.new_status = 'success'
  )
  AND EXISTS (
    SELECT 1 FROM public.fund_entries entry
    WHERE entry.ticket_id = tx.id
      AND entry.idempotency_key LIKE '%:debit'
  );

DO $curve$
BEGIN
  IF to_regclass('public.sale_daily_scope') IS NULL THEN
    RAISE NOTICE 'sale_daily_scope belum ada. Hierarki transaksi tetap diisi.';
    RETURN;
  END IF;

  INSERT INTO public.sale_daily_scope (day, scope_role, scope_id, success_count, success_amount, pending_count, pending_amount, failed_count)
  SELECT book, 'loket', owner,
         COUNT(*) FILTER (WHERE status = 'success'),
         COALESCE(SUM(amount) FILTER (WHERE status = 'success'), 0),
         COUNT(*) FILTER (WHERE status = 'pending'),
         COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0),
         COUNT(*) FILTER (WHERE status = 'failed')
  FROM (
    SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS book,
           COALESCE(loket_id, user_id) AS owner,
           status,
           COALESCE(amount, 0) AS amount
    FROM public.transactions
    WHERE COALESCE(channel, 'production') <> 'simulation'
      AND status IN ('success', 'pending', 'failed')
      AND COALESCE(loket_id, user_id) IS NOT NULL
  ) AS sourced
  GROUP BY book, owner
  ON CONFLICT (day, scope_role, scope_id) DO UPDATE SET
    success_count = EXCLUDED.success_count,
    success_amount = EXCLUDED.success_amount,
    pending_count = EXCLUDED.pending_count,
    pending_amount = EXCLUDED.pending_amount,
    failed_count = EXCLUDED.failed_count,
    updated_at = now();

  INSERT INTO public.sale_daily_scope (day, scope_role, scope_id, success_count, success_amount, pending_count, pending_amount, failed_count)
  SELECT book, scope_role, scope_id,
         COUNT(*) FILTER (WHERE status = 'success'),
         COALESCE(SUM(amount) FILTER (WHERE status = 'success'), 0),
         COUNT(*) FILTER (WHERE status = 'pending'),
         COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0),
         COUNT(*) FILTER (WHERE status = 'failed')
  FROM (
    SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS book,
           scope.scope_role,
           scope.scope_id,
           status,
           COALESCE(amount, 0) AS amount
    FROM public.transactions
    CROSS JOIN LATERAL (
      VALUES
        ('submitra', submitra_id),
        ('mitra', mitra_id),
        ('super_admin', super_admin_id)
    ) AS scope(scope_role, scope_id)
    WHERE COALESCE(channel, 'production') <> 'simulation'
      AND status IN ('success', 'pending', 'failed')
      AND scope.scope_id IS NOT NULL
  ) AS sourced
  GROUP BY book, scope_role, scope_id
  ON CONFLICT (day, scope_role, scope_id) DO UPDATE SET
    success_count = EXCLUDED.success_count,
    success_amount = EXCLUDED.success_amount,
    pending_count = EXCLUDED.pending_count,
    pending_amount = EXCLUDED.pending_amount,
    failed_count = EXCLUDED.failed_count,
    updated_at = now();
END
$curve$;

REVOKE ALL ON FUNCTION public.ledger_hierarchy(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stamp_sale_hierarchy() FROM PUBLIC, anon, authenticated;
