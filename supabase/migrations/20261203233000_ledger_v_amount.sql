-- ledger_api (dan fungsi saldo lain) menyimpan nominal di variabel PL/pgSQL
-- bernama amount. INSERT transaksi/simulasi/tiket juga punya kolom amount.
-- Postgres menolak ekspresi amount di VALUES dengan 42702:
-- column reference "amount" is ambiguous.
-- Kolom tetap amount. Variabel menjadi v_amount.
-- tx.amount, e.amount, sale.amount, simulation.amount, dan teks 'amount' tidak diubah.
-- Aman dijalankan dua kali.

DO $fix$
DECLARE
  fn record;
  src text;
  original text;
  changed integer := 0;
  bare text := '(^|[^[:alnum:]_.''])amount([^[:alnum:]_]|$)';
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
      AND p.prosrc ~ '(^|[^[:alnum:]_])amount[[:space:]]+bigint([^[:alnum:]_]|$)'
      AND p.prosrc !~ '(^|[^[:alnum:]_])v_amount[[:space:]]+bigint([^[:alnum:]_]|$)'
  LOOP
    src := replace(pg_get_functiondef(fn.sig), chr(13), '');
    original := src;

    src := regexp_replace(src, ',[[:space:]]*amount[[:space:]]*,[[:space:]]*base_amount', ', @@COL_BASE@@, base_amount', 'g');
    src := regexp_replace(src, ',[[:space:]]*amount[[:space:]]*,[[:space:]]*tagihan', ', @@COL_TAGIHAN@@, tagihan', 'g');
    src := regexp_replace(src, '(^|[^[:alnum:]_])amount[[:space:]]*,[[:space:]]*cost_price', '\1@@COL_COST@@, cost_price', 'g');
    src := regexp_replace(src, ',[[:space:]]*amount[[:space:]]*,[[:space:]]*balance_after', ', @@COL_BAL@@, balance_after', 'g');
    src := regexp_replace(src, bare, '\1v_amount\2', 'g');
    src := replace(src, '@@COL_BASE@@', 'amount');
    src := replace(src, '@@COL_TAGIHAN@@', 'amount');
    src := replace(src, '@@COL_COST@@', 'amount');
    src := replace(src, '@@COL_BAL@@', 'amount');

    IF src !~ '(^|[^[:alnum:]_])v_amount[[:space:]]+bigint' THEN
      RAISE EXCEPTION '% tidak mendapat deklarasi v_amount.', fn.sig;
    END IF;
    IF src ~ '(^|[^[:alnum:]_])amount[[:space:]]+bigint' THEN
      RAISE EXCEPTION '% masih mendeklarasikan variabel amount.', fn.sig;
    END IF;
    IF position('@@COL_' IN src) > 0 OR position('v_v_amount' IN src) > 0 THEN
      RAISE EXCEPTION '% rusak saat memisahkan variabel amount.', fn.sig;
    END IF;
    IF original ~ 'amount[[:space:]]*,[[:space:]]*cost_price' AND src !~ 'amount[[:space:]]*,[[:space:]]*cost_price' THEN
      RAISE EXCEPTION '% kehilangan kolom amount pada transaksi.', fn.sig;
    END IF;
    IF original ~ 'amount[[:space:]]*,[[:space:]]*tagihan' AND src !~ 'amount[[:space:]]*,[[:space:]]*tagihan' THEN
      RAISE EXCEPTION '% kehilangan kolom amount pada simulasi.', fn.sig;
    END IF;
    IF original ~ 'amount[[:space:]]*,[[:space:]]*base_amount' AND src !~ 'amount[[:space:]]*,[[:space:]]*base_amount' THEN
      RAISE EXCEPTION '% kehilangan kolom amount pada tiket deposit.', fn.sig;
    END IF;
    IF original ~ 'amount[[:space:]]*:=' AND src !~ 'v_amount[[:space:]]*:=' THEN
      RAISE EXCEPTION '% kehilangan penugasan v_amount.', fn.sig;
    END IF;
    IF src ~ '(^|[^[:alnum:]_.''])amount[[:space:]]*:='
       OR src ~ '(^|[^[:alnum:]_])-amount([^[:alnum:]_]|$)' THEN
      RAISE EXCEPTION '% masih memakai amount sebagai ekspresi.', fn.sig;
    END IF;

    IF src IS NOT DISTINCT FROM original THEN
      RAISE NOTICE '% sudah memisahkan amount.', fn.sig;
      CONTINUE;
    END IF;

    EXECUTE src;
    changed := changed + 1;
    RAISE NOTICE '% variabel amount sekarang v_amount. Kolom amount tidak diubah.', fn.sig;
  END LOOP;

  IF changed = 0 THEN
    RAISE NOTICE 'Tidak ada fungsi yang masih mendeklarasikan variabel amount.';
  END IF;
END
$fix$;
