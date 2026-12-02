-- Ganti rekening tujuan deposit ke rekening perusahaan.
-- Kode unik, nominal transfer, dan keputusan tiket yang sudah ada tidak diubah.

DO $account$
DECLARE
  src text;
BEGIN
  src := replace(pg_get_functiondef('public.own_deposit_request(text,jsonb)'::regprocedure), chr(13), '');
  src := replace(src, '686601009504534', '055901001164561');
  src := replace(src, '012301000001501', '055901001164561');
  src := replace(src, 'Aris Purwanto', 'Giga Mentari Nusantara');
  IF position('055901001164561' in src) = 0 OR position('Giga Mentari Nusantara' in src) = 0 THEN
    RAISE WARNING 'Rekening tujuan own_deposit_request tidak ditemukan untuk diperbarui.';
  ELSE
    EXECUTE src;
    RAISE NOTICE 'Rekening tujuan deposit sekarang Giga Mentari Nusantara 055901001164561.';
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'Pembaruan rekening own_deposit_request dilewati: %', SQLERRM;
END
$account$;

UPDATE public.deposit_tickets
SET account_number = '055901001164561',
    account_holder = 'Giga Mentari Nusantara',
    bank = 'BRI'
WHERE status = 'pending'
  AND (
    account_number IN ('686601009504534', '012301000001501')
    OR account_holder = 'Aris Purwanto'
  );
