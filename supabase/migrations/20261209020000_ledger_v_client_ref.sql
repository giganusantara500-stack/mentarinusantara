-- Variabel kunci pembayaran di ledger_api pernah bernama client_ref, lalu
-- pay_ref atau v_client_ref. Jejak mutasi (20261208150000) menyisipkan lagi
-- client_ref || ':debit'. Nama itu bukan variabel, jadi Postgres membaca
-- kolom dan mengembalikan 42703: column "client_ref" does not exist.
-- Bila variabel masih client_ref sementara kolom sudah ada, hasilnya 42702.
-- Skrip ini menyeragamkan variabel menjadi v_client_ref.
-- Kolom transactions.client_ref, daftar INSERT, ON CONFLICT, dan
-- simulation.client_ref tidak diubah. Saldo tidak diubah.
-- Aman dijalankan dua kali.

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS client_ref text;

DO $tables$
BEGIN
  IF to_regclass('public.payment_simulations') IS NOT NULL THEN
    ALTER TABLE public.payment_simulations ADD COLUMN IF NOT EXISTS client_ref text;
  END IF;
END
$tables$;

UPDATE public.transactions
SET client_ref = btrim(idempotency_key)
WHERE (client_ref IS NULL OR btrim(client_ref) = '')
  AND idempotency_key IS NOT NULL
  AND btrim(idempotency_key) <> '';

CREATE INDEX IF NOT EXISTS idx_transactions_client_ref
  ON public.transactions (user_id, client_ref);

DO $unique_ref$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.transactions
    WHERE client_ref IS NOT NULL AND btrim(client_ref) <> ''
    GROUP BY user_id, client_ref
    HAVING count(*) > 1
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'transactions_user_client_ref_uidx'
  ) THEN
    CREATE UNIQUE INDEX transactions_user_client_ref_uidx
      ON public.transactions (user_id, client_ref)
      WHERE client_ref IS NOT NULL AND btrim(client_ref) <> '';
  END IF;
END
$unique_ref$;

CREATE OR REPLACE FUNCTION public.sync_transaction_client_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NULLIF(btrim(COALESCE(NEW.client_ref, '')), '') IS NULL THEN
    NEW.client_ref := NULLIF(btrim(COALESCE(NEW.idempotency_key, '')), '');
  END IF;
  IF NULLIF(btrim(COALESCE(NEW.idempotency_key, '')), '') IS NULL THEN
    NEW.idempotency_key := NULLIF(btrim(COALESCE(NEW.client_ref, '')), '');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS transactions_sync_client_ref ON public.transactions;
CREATE TRIGGER transactions_sync_client_ref
  BEFORE INSERT OR UPDATE OF client_ref, idempotency_key ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.sync_transaction_client_ref();

REVOKE ALL ON FUNCTION public.sync_transaction_client_ref() FROM PUBLIC, anon, authenticated;

DO $repair_ref$
DECLARE
  fn record;
  src text;
  original text;
  changed integer := 0;
  bare_key text := '(^|[^[:alnum:]_.])client_ref';
  decl_client text := '(^|[^[:alnum:]_])client_ref[[:space:]]+text';
  decl_pay text := '(^|[^[:alnum:]_])pay_ref[[:space:]]+text';
  decl_v text := '(^|[^[:alnum:]_])v_client_ref[[:space:]]+text';
BEGIN
  IF to_regprocedure('public.ledger_api(text,uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Fungsi public.ledger_api(text,uuid,jsonb) belum terpasang.';
  END IF;

  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
      AND (
        p.prosrc ~ decl_client
        OR p.prosrc ~ decl_pay
        OR p.prosrc ~ (bare_key || '[[:space:]]*\|\|')
        OR p.prosrc ~ (bare_key || '[[:space:]]*:=')
      )
  LOOP
    src := replace(pg_get_functiondef(fn.sig), chr(13), '');
    original := src;

    IF src ~ decl_v AND src ~ decl_pay THEN
      RAISE EXCEPTION '% mendeklarasikan v_client_ref dan pay_ref sekaligus.', fn.sig;
    END IF;
    IF src ~ decl_v AND src ~ decl_client THEN
      RAISE EXCEPTION '% mendeklarasikan v_client_ref dan client_ref sekaligus.', fn.sig;
    END IF;

    IF src ~ decl_pay THEN
      src := replace(src, 'simulation.pay_ref', 'simulation.client_ref');
      src := regexp_replace(src, 'loket_id,[[:space:]]*pay_ref', 'loket_id, client_ref', 'g');
      src := regexp_replace(src, '\(loket_id,[[:space:]]*pay_ref\)', '(loket_id, client_ref)', 'g');
      src := replace(src, 'AND pay_ref = pay_ref', 'AND client_ref = pay_ref');
      src := regexp_replace(src, '(^|[^[:alnum:]_])pay_ref([^[:alnum:]_]|$)', '\1v_client_ref\2', 'g');
    END IF;

    IF src ~ decl_client THEN
      src := regexp_replace(src, '(^|[^[:alnum:]_])client_ref([[:space:]]+text[[:space:]]*;)', '\1v_client_ref\2', 'g');
    END IF;

    IF src !~ decl_v THEN
      RAISE EXCEPTION '% tidak punya variabel v_client_ref setelah pemisahan. client_ref || tidak diubah.', fn.sig;
    END IF;

    src := regexp_replace(src, bare_key || '([[:space:]]*\|\|)', '\1v_client_ref\2', 'g');
    src := regexp_replace(src, bare_key || '([[:space:]]*:=)', '\1v_client_ref\2', 'g');
    src := regexp_replace(src, '(=[[:space:]]*)client_ref([^[:alnum:]_]|$)', '\1v_client_ref\2', 'g');
    src := regexp_replace(src, '(p_actor,[[:space:]]*)client_ref([^[:alnum:]_])', '\1v_client_ref\2', 'g');
    src := regexp_replace(src, '(''production'',[[:space:]]*)client_ref([^[:alnum:]_])', '\1v_client_ref\2', 'g');
    src := regexp_replace(src, bare_key || '([[:space:]]+IS[[:space:]])', '\1v_client_ref\2', 'g');

    IF src ~ (bare_key || '[[:space:]]*\|\|')
       OR src ~ (bare_key || '[[:space:]]*:=')
       OR src ~ (bare_key || '[[:space:]]+IS[[:space:]]')
       OR src ~ '=[[:space:]]*client_ref([^[:alnum:]_]|$)'
       OR src ~ decl_client
       OR src ~ decl_pay THEN
      RAISE EXCEPTION '% masih memakai client_ref atau pay_ref sebagai variabel.', fn.sig;
    END IF;
    IF src !~ decl_v THEN
      RAISE EXCEPTION '% kehilangan deklarasi v_client_ref.', fn.sig;
    END IF;
    IF position('v_v_client_ref' IN src) > 0 OR position('v_pay_ref' IN src) > 0 THEN
      RAISE EXCEPTION '% rusak saat memisahkan variabel client_ref.', fn.sig;
    END IF;
    IF (fn.sig::text ILIKE '%ledger_api%' OR original ~ (bare_key || '[[:space:]]*\|\|') OR original ~ '(^|[^[:alnum:]_])pay_ref[[:space:]]*\|\|')
       AND position('v_client_ref ||' IN src) = 0
       AND position('v_client_ref||' IN src) = 0 THEN
      RAISE EXCEPTION '% tidak memakai v_client_ref pada kunci debit/refund/admin.', fn.sig;
    END IF;
    IF position('ledger_stamp_sale_mutation' IN original) > 0
       AND position('ledger_stamp_sale_mutation(v_client_ref' IN src) = 0 THEN
      RAISE EXCEPTION '% jejak mutasi belum memakai v_client_ref.', fn.sig;
    END IF;
    IF (original ~ 'loket_id[[:space:]]*,[[:space:]]*client_ref' OR original ~ 'loket_id[[:space:]]*,[[:space:]]*pay_ref')
       AND src !~ 'loket_id[[:space:]]*,[[:space:]]*client_ref' THEN
      RAISE EXCEPTION '% kehilangan kolom client_ref pada daftar INSERT.', fn.sig;
    END IF;
    IF (original ~ 'simulation[[:space:]]*\.[[:space:]]*client_ref' OR original ~ 'simulation[[:space:]]*\.[[:space:]]*pay_ref')
       AND src !~ 'simulation[[:space:]]*\.[[:space:]]*client_ref' THEN
      RAISE EXCEPTION '% kehilangan kolom simulation.client_ref.', fn.sig;
    END IF;
    IF original ~ '\(loket_id,[[:space:]]*client_ref\)'
       AND src !~ '\(loket_id,[[:space:]]*client_ref\)' THEN
      RAISE EXCEPTION '% kehilangan kolom client_ref pada ON CONFLICT.', fn.sig;
    END IF;

    IF src IS NOT DISTINCT FROM original THEN
      RAISE NOTICE '% sudah memakai v_client_ref. Kolom client_ref tidak diubah.', fn.sig;
      CONTINUE;
    END IF;

    EXECUTE src;
    changed := changed + 1;
    RAISE NOTICE '% variabel kunci sekarang v_client_ref. Kolom client_ref tidak diubah.', fn.sig;
  END LOOP;

  IF changed = 0 THEN
    RAISE NOTICE 'Tidak ada fungsi saldo yang masih membenturkan client_ref.';
  END IF;
END
$repair_ref$;
