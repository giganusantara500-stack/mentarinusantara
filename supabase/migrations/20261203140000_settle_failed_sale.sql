-- Transaksi yang sempat gagal di pembukuan boleh diselesaikan bila penyedia
-- sudah Sukses. Potongan tetap satu kali lewat kunci idempotensi :debit.
-- Aman dijalankan dua kali.

DO $fix$
DECLARE
  src text;
  old_gate text := $old$IF FOUND AND sale.status IN ('success', 'failed', 'refunded') THEN$old$;
  new_gate text := $new$IF FOUND AND sale.status IN ('success', 'refunded') THEN$new$;
BEGIN
  src := replace(pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure), chr(13), '');
  IF position(new_gate IN src) > 0 THEN
    RAISE NOTICE 'Pembukuan transaksi gagal yang kemudian sukses sudah terbuka.';
    RETURN;
  END IF;
  IF position(old_gate IN src) = 0 THEN
    RAISE NOTICE 'Pintu status gagal pada ledger_api tidak persis. Aplikasi tetap membuka transaksi gagal sebelum memotong saldo.';
    RETURN;
  END IF;
  src := replace(src, old_gate, new_gate);
  EXECUTE src;
  RAISE NOTICE 'Transaksi gagal dapat diselesaikan bila penyedia sudah Sukses.';
END
$fix$;
