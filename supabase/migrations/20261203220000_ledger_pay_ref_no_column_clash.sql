-- Fungsi produksi mendeklarasikan v_client_ref text, tetapi refund, debit,
-- dan admin masih menulis client_ref || ':refund' / ':debit' / ':admin'.
-- Nama itu lalu terbaca sebagai kolom, sehingga Postgres mengembalikan
-- 42703 atau 42702 walaupun kolom client_ref sudah ada.
-- Skrip ini tidak mengganti seluruh teks client_ref. Yang diganti hanya
-- pemakaian kunci pembayaran yang belum mengikuti variabel aktif.
-- Kolom simulation.client_ref, daftar INSERT, dan ON CONFLICT tetap client_ref.
-- Aman dijalankan dua kali. Guard memakai batas kata, jadi v_client_ref
-- tidak dikira deklarasi client_ref.

DO $fix$
DECLARE
  src text;
  original text;
  var_name text;
  bare_key text := '(^|[^[:alnum:]_.])client_ref';
BEGIN
  BEGIN
    src := replace(pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure), chr(13), '');
  EXCEPTION
    WHEN undefined_function THEN
      RAISE EXCEPTION 'Fungsi public.ledger_api(text,uuid,jsonb) belum terpasang.';
  END;
  original := src;

  IF src ~ ('(^|[^[:alnum:]_])v_client_ref[[:space:]]+text[[:space:]]*;') THEN
    var_name := 'v_client_ref';
  ELSIF src ~ ('(^|[^[:alnum:]_])pay_ref[[:space:]]+text[[:space:]]*;') THEN
    var_name := 'pay_ref';
  ELSIF src ~ ('(^|[^[:alnum:]_])client_ref[[:space:]]+text[[:space:]]*;') THEN
    var_name := 'v_client_ref';
    src := regexp_replace(src, '(^|[^[:alnum:]_])client_ref([[:space:]]+text[[:space:]]*;)', '\1v_client_ref\2', 'g');
  ELSE
    RAISE EXCEPTION 'Deklarasi kunci pembayaran pada ledger_api tidak ditemukan. Harus ada v_client_ref, pay_ref, atau client_ref.';
  END IF;

  src := regexp_replace(src, bare_key || '([[:space:]]*\|\|)', '\1' || var_name || '\2', 'g');
  src := regexp_replace(src, bare_key || '([[:space:]]*:=)', '\1' || var_name || '\2', 'g');
  src := regexp_replace(src, '(=[[:space:]]*)client_ref([^[:alnum:]_]|$)', '\1' || var_name || '\2', 'g');
  src := regexp_replace(src, '(p_actor,[[:space:]]*)client_ref([^[:alnum:]_])', '\1' || var_name || '\2', 'g');
  src := regexp_replace(src, bare_key || '([[:space:]]+IS[[:space:]])', '\1' || var_name || '\2', 'g');

  IF src ~ (bare_key || '[[:space:]]*\|\|') THEN
    RAISE EXCEPTION 'ledger_api masih memakai client_ref || pada refund, debit, atau admin.';
  END IF;
  IF position(var_name || ' ||' IN src) = 0 AND position(var_name || '||' IN src) = 0 THEN
    RAISE EXCEPTION 'ledger_api tidak memakai % pada refund, debit, atau admin.', var_name;
  END IF;
  IF src !~ ('(^|[^[:alnum:]_])' || var_name || '[[:space:]]+text[[:space:]]*;') THEN
    RAISE EXCEPTION 'Deklarasi % hilang dari hasil ledger_api.', var_name;
  END IF;
  IF position('v_pay_ref' IN src) > 0 OR position('v_v_client_ref' IN src) > 0 THEN
    RAISE EXCEPTION 'Nama variabel pembayaran rusak saat dipisahkan dari kolom client_ref.';
  END IF;
  IF src !~ 'simulation[[:space:]]*\.[[:space:]]*client_ref'
     AND src !~ 'loket_id[[:space:]]*,[[:space:]]*client_ref'
     AND src !~ '(^|[^[:alnum:]_.])client_ref[[:space:]]*=' THEN
    RAISE EXCEPTION 'Kolom client_ref pada blok simulation tidak ditemukan di hasil ledger_api.';
  END IF;

  IF src = original THEN
    RAISE NOTICE 'ledger_api sudah memisahkan % dari kolom client_ref.', var_name;
    RETURN;
  END IF;

  EXECUTE src;
  RAISE NOTICE 'Kunci pembayaran ledger_api memakai %. Kolom client_ref tidak diubah.', var_name;
END
$fix$;
