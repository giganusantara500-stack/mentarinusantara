-- Selisih admin transaksi masuk ke Saldo Utama (__pusat__), satu angka akumulasi.
-- Saldo __fee__ yang sudah ada dipindahkan sekali. Refund penjualan lama
-- mengembalikan selisih dari Saldo Utama setelah penggabungan. Aman dijalankan dua kali.

DO $fix$
DECLARE
  src text;
  credit_old text := $old$PERFORM public.ledger_move('__fee__', internal_fee, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Fee internal Mentari. Tidak mengurangi saldo DigiFlazz.', client_ref || ':fee');$old$;
  credit_new text := $new$PERFORM public.ledger_move('__pusat__', internal_fee, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Selisih admin ' || COALESCE(p_payload->>'product', '') || ' ' || COALESCE(p_payload->>'customerNumber', '') || '. Tidak mengurangi saldo penyedia H2H.', client_ref || ':admin');$new$;
  refund_old text := $old$PERFORM public.ledger_move('__fee__', -sale.profit, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Pengembalian fee internal Mentari ' || sale.invoice_code, client_ref || ':fee-reverse');$old$;
  refund_new text := $new$IF EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = client_ref || ':admin') THEN
        PERFORM public.ledger_move('__pusat__', -sale.profit, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Pengembalian selisih admin ' || sale.invoice_code, client_ref || ':admin-reverse');
      ELSIF EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = 'fee-merge:pusat:v1') THEN
        PERFORM public.ledger_move('__pusat__', -sale.profit, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Pengembalian selisih admin ' || sale.invoice_code, client_ref || ':fee-reverse');
      ELSE
        PERFORM public.ledger_move('__fee__', -sale.profit, p_actor, sale.id, p_actor::text, 'produksi', 'fee', 'Pengembalian fee internal Mentari ' || sale.invoice_code, client_ref || ':fee-reverse');
      END IF;$new$;
  fee_balance bigint;
  actor uuid;
BEGIN
  src := replace(pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure), chr(13), '');
  IF position('client_ref || '':admin''' IN src) = 0 THEN
    IF position(credit_old IN src) = 0 THEN
      RAISE EXCEPTION 'Pencatatan selisih admin pada ledger_api tidak dikenali.';
    END IF;
    src := replace(src, credit_old, credit_new);
  END IF;
  IF position('fee-merge:pusat:v1' IN src) = 0 THEN
    IF position(refund_old IN src) = 0 THEN
      RAISE EXCEPTION 'Pengembalian selisih admin pada ledger_api tidak dikenali.';
    END IF;
    src := replace(src, refund_old, refund_new);
  END IF;
  src := replace(src, 'Fee internal Mentari ', 'Selisih admin ');
  EXECUTE src;

  IF EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = 'fee-merge:pusat:v1') THEN
    RAISE NOTICE 'Selisih admin sudah masuk Saldo Utama.';
    RETURN;
  END IF;
  SELECT COALESCE(balance, 0) INTO fee_balance FROM public.platform_accounts WHERE id = '__fee__' FOR UPDATE;
  IF COALESCE(fee_balance, 0) <= 0 THEN
    RAISE NOTICE 'Tidak ada saldo fee yang perlu digabung.';
    RETURN;
  END IF;
  SELECT id INTO actor
  FROM public.profiles
  WHERE replace(lower(COALESCE(role, '')), '_', '') = 'superadmin'
  LIMIT 1;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Tidak ada Super Admin untuk mencatat penggabungan selisih admin.';
  END IF;
  PERFORM public.ledger_move('__fee__', -fee_balance, actor, NULL, actor::text, 'pusat', 'fee', 'Penggabungan akumulasi selisih admin ke Saldo Utama.', 'fee-merge:pusat:v1:fee');
  PERFORM public.ledger_move('__pusat__', fee_balance, actor, NULL, actor::text, 'pusat', 'fee', 'Penggabungan akumulasi selisih admin ke Saldo Utama.', 'fee-merge:pusat:v1');
  RAISE NOTICE 'Akumulasi selisih admin dipindahkan ke Saldo Utama.';
END
$fix$;
