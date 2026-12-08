-- Mode simulasi dimatikan.
-- Channel selain production tidak lagi menulis payment_simulations dan tidak memotong saldo.
-- Aman dijalankan ulang.

DO $patch$
DECLARE
  src text;
BEGIN
  src := pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure);
  src := replace(src, E'\r', '');
  IF position('Mode simulasi dimatikan' IN src) > 0 THEN
    RAISE NOTICE 'ledger_api sudah menolak simulasi.';
    RETURN;
  END IF;
  IF position('IF channel = ''simulation'' THEN' IN src) = 0 THEN
    RAISE EXCEPTION 'Blok simulasi pada ledger_api tidak ditemukan. Tidak ada data yang diubah.';
  END IF;
  src := replace(
    src,
    'IF channel = ''simulation'' THEN',
    'IF channel = ''simulation'' THEN' || chr(10) ||
    '      RETURN jsonb_build_object(''error'', ''Mode simulasi dimatikan. Transaksi hanya dicatat dari biller pada akun yang login. Saldo tidak berubah.'', ''status'', 403);'
  );
  EXECUTE src;
END
$patch$;
