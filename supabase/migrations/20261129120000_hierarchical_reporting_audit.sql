/*
  Rekap dan detail membaca kolom yang sama pada transactions.
  Setiap transaksi mengikat operator, loket, sub mitra, mitra, dan super admin.
  Perubahan status serta mutasi saldo menulis waktu dan id aktor ke audit_logs.
*/

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS operator_id uuid,
  ADD COLUMN IF NOT EXISTS loket_code text,
  ADD COLUMN IF NOT EXISTS loket_name text,
  ADD COLUMN IF NOT EXISTS tagihan bigint,
  ADD COLUMN IF NOT EXISTS denda bigint,
  ADD COLUMN IF NOT EXISTS admin_fee bigint,
  ADD COLUMN IF NOT EXISTS collfee bigint,
  ADD COLUMN IF NOT EXISTS period text,
  ADD COLUMN IF NOT EXISTS product_code text,
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS switcher_ref text,
  ADD COLUMN IF NOT EXISTS qris_reference text;

CREATE INDEX IF NOT EXISTS idx_transactions_operator ON public.transactions (operator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_loket_report ON public.transactions (loket_id, created_at DESC);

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
    IF NEW.operator_id IS NULL THEN
      NEW.operator_id := NEW.user_id;
    END IF;
    IF NEW.loket_id IS NULL THEN
      NEW.loket_id := owner;
    END IF;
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
    IF NULLIF(NEW.switcher_ref, '') IS NULL THEN
      NEW.switcher_ref := NULLIF(NEW.provider_reference, '');
    END IF;
    IF NULLIF(NEW.product_code, '') IS NULL AND NEW.provider_response IS NOT NULL THEN
      NEW.product_code := NULLIF(NEW.provider_response->>'buyerSkuCode', '');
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
    IF NULLIF(NEW.qris_reference, '') IS NULL
       AND (COALESCE(NEW.product_name_snapshot, '') ILIKE '%qris%' OR COALESCE(NEW.category_slug_snapshot, '') ILIKE '%qris%') THEN
      NEW.qris_reference := COALESCE(NULLIF(NEW.provider_reference, ''), NULLIF(NEW.provider_response->>'refId', ''), NULLIF(NEW.reference_no, ''));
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

CREATE OR REPLACE FUNCTION public.audit_transaction_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  actor uuid;
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  actor := COALESCE(NEW.operator_id, NEW.user_id);
  INSERT INTO public.transaction_status_history (transaction_id, old_status, new_status, changed_by, reason)
  VALUES (NEW.id, OLD.status, NEW.status, actor, 'Perubahan status tercatat otomatis');
  INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details)
  VALUES (
    actor,
    'transaction.status',
    'transactions',
    NEW.id,
    jsonb_build_object(
      'at', now(),
      'from', OLD.status,
      'to', NEW.status,
      'originId', NEW.id,
      'loketId', NEW.loket_id,
      'operatorId', NEW.operator_id,
      'submitraId', NEW.submitra_id,
      'mitraId', NEW.mitra_id,
      'superAdminId', NEW.super_admin_id,
      'invoice', NEW.invoice_code,
      'referenceNo', NEW.reference_no
    )
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS transactions_audit_status ON public.transactions;
CREATE TRIGGER transactions_audit_status
  AFTER UPDATE OF status ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.audit_transaction_status();

CREATE OR REPLACE FUNCTION public.audit_fund_entry()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  origin uuid;
BEGIN
  origin := COALESCE(NEW.ticket_id, NEW.id);
  INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details, created_at)
  VALUES (
    NEW.actor_id,
    'balance.mutation',
    CASE WHEN NEW.route = 'produksi' THEN 'transactions' ELSE 'fund_entries' END,
    origin,
    jsonb_build_object(
      'at', NEW.at,
      'entryId', NEW.id,
      'actorId', NEW.actor_id,
      'accountId', NEW.account_id,
      'direction', NEW.direction,
      'amount', NEW.amount,
      'balanceAfter', NEW.balance_after,
      'route', NEW.route,
      'kind', NEW.kind,
      'note', NEW.note,
      'originId', NEW.ticket_id
    ),
    COALESCE(NEW.at, now())
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS fund_entries_audit ON public.fund_entries;
CREATE TRIGGER fund_entries_audit
  AFTER INSERT ON public.fund_entries
  FOR EACH ROW EXECUTE FUNCTION public.audit_fund_entry();

UPDATE public.transactions
SET operator_id = COALESCE(operator_id, user_id),
    loket_id = COALESCE(loket_id, user_id)
WHERE operator_id IS NULL OR loket_id IS NULL;

UPDATE public.transactions AS tx
SET loket_code = COALESCE(tx.loket_code, p.loket_code),
    loket_name = COALESCE(tx.loket_name, NULLIF(p.full_name, ''), NULLIF(p.username, ''))
FROM public.profiles p
WHERE p.id = COALESCE(tx.loket_id, tx.user_id)
  AND (tx.loket_code IS NULL OR tx.loket_name IS NULL);

UPDATE public.transactions
SET reference_no = COALESCE(NULLIF(reference_no, ''), NULLIF(client_ref, ''), NULLIF(idempotency_key, ''), invoice_code),
    switcher_ref = COALESCE(NULLIF(switcher_ref, ''), NULLIF(provider_reference, '')),
    product_code = COALESCE(NULLIF(product_code, ''), NULLIF(provider_response->>'buyerSkuCode', '')),
    period = COALESCE(NULLIF(period, ''), NULLIF(provider_response->>'period', '')),
    tagihan = COALESCE(tagihan, CASE WHEN COALESCE(provider_response->>'tagihan', '') ~ '^[0-9]+$' THEN (provider_response->>'tagihan')::bigint ELSE NULL END),
    denda = COALESCE(denda, CASE WHEN COALESCE(provider_response->>'denda', '') ~ '^[0-9]+$' THEN (provider_response->>'denda')::bigint ELSE 0 END),
    admin_fee = COALESCE(admin_fee, CASE WHEN COALESCE(provider_response->>'adminFee', '') ~ '^[0-9]+$' THEN (provider_response->>'adminFee')::bigint ELSE 0 END),
    collfee = COALESCE(collfee, CASE WHEN COALESCE(provider_response->>'collfee', '') ~ '^[0-9]+$' THEN (provider_response->>'collfee')::bigint ELSE 0 END)
WHERE reference_no IS NULL
   OR tagihan IS NULL
   OR product_code IS NULL
   OR switcher_ref IS NULL;

UPDATE public.transactions AS tx
SET submitra_id = COALESCE(tx.submitra_id, chain.submitra_id),
    mitra_id = COALESCE(tx.mitra_id, chain.mitra_id),
    super_admin_id = COALESCE(tx.super_admin_id, chain.super_admin_id),
    loket_id = COALESCE(tx.loket_id, chain.loket_id)
FROM (
  SELECT row.id, hier.loket_id, hier.submitra_id, hier.mitra_id, hier.super_admin_id
  FROM public.transactions AS row
  CROSS JOIN LATERAL public.ledger_hierarchy(COALESCE(row.loket_id, row.user_id)) AS hier
) AS chain
WHERE tx.id = chain.id
  AND (tx.submitra_id IS NULL OR tx.mitra_id IS NULL OR tx.super_admin_id IS NULL OR tx.loket_id IS NULL);

UPDATE public.transactions
SET qris_reference = COALESCE(NULLIF(qris_reference, ''), NULLIF(provider_reference, ''), NULLIF(provider_response->>'refId', ''), NULLIF(reference_no, ''))
WHERE NULLIF(qris_reference, '') IS NULL
  AND (product_name_snapshot ILIKE '%qris%' OR category_slug_snapshot ILIKE '%qris%');

INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details, created_at)
SELECT
  COALESCE(tx.operator_id, tx.user_id),
  'transaction.recorded',
  'transactions',
  tx.id,
  jsonb_build_object(
    'at', tx.created_at,
    'status', tx.status,
    'originId', tx.id,
    'loketId', tx.loket_id,
    'operatorId', tx.operator_id,
    'submitraId', tx.submitra_id,
    'mitraId', tx.mitra_id,
    'superAdminId', tx.super_admin_id,
    'invoice', tx.invoice_code,
    'referenceNo', tx.reference_no,
    'total', tx.amount,
    'tagihan', tx.tagihan,
    'admin', tx.admin_fee,
    'denda', tx.denda
  ),
  tx.created_at
FROM public.transactions tx
WHERE NOT EXISTS (
  SELECT 1 FROM public.audit_logs log
  WHERE log.action = 'transaction.recorded' AND log.target_id = tx.id
);

INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details, created_at)
SELECT
  entry.actor_id,
  'balance.mutation',
  CASE WHEN entry.route = 'produksi' THEN 'transactions' ELSE 'fund_entries' END,
  COALESCE(entry.ticket_id, entry.id),
  jsonb_build_object(
    'at', entry.at,
    'entryId', entry.id,
    'actorId', entry.actor_id,
    'accountId', entry.account_id,
    'direction', entry.direction,
    'amount', entry.amount,
    'balanceAfter', entry.balance_after,
    'route', entry.route,
    'kind', entry.kind,
    'note', entry.note,
    'originId', entry.ticket_id
  ),
  entry.at
FROM public.fund_entries entry
WHERE NOT EXISTS (
  SELECT 1 FROM public.audit_logs log
  WHERE log.action = 'balance.mutation' AND log.details->>'entryId' = entry.id::text
);

REVOKE ALL ON FUNCTION public.audit_transaction_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_fund_entry() FROM PUBLIC, anon, authenticated;
