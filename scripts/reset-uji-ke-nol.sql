-- =====================================================================
-- PERINGATAN KERAS
-- Skrip ini BUKAN migrasi dan TIDAK boleh dijalankan otomatis.
-- Ia menghapus transaksi, mutasi saldo, riwayat status, dan tiket deposit,
-- lalu mengatur saldo uji ke 0.
-- Skema tabel, akun pengguna, dan konfigurasi H2H/produk tidak dihapus.
-- JANGAN jalankan di produksi bila angka di bawah ini masih uang atau
-- transaksi yang harus dipertanggungjawabkan.
--
-- Cara menjalankan, hanya bila Anda sengaja mengosongkan data uji:
-- 1. Hapus tanda komentar pada SELECT set_config di bawah.
-- 2. Jalankan seluruh berkas ini dalam SATU sesi SQL Editor.
-- Tanpa baris set_config, skrip berhenti dan tidak menghapus apa pun.
-- =====================================================================

-- SELECT set_config('mentari.reset_uji', 'SAYA-MENGERTI-DATA-UJI-AKAN-HILANG', false);

DO $$
BEGIN
  IF current_setting('mentari.reset_uji', true) IS DISTINCT FROM 'SAYA-MENGERTI-DATA-UJI-AKAN-HILANG' THEN
    RAISE EXCEPTION 'Dibatalkan. Tidak ada data yang dihapus. Hapus komentar pada set_config di skrip ini, lalu jalankan ulang dalam sesi yang sama.';
  END IF;

  IF to_regclass('public.transaction_status_history') IS NOT NULL THEN
    DELETE FROM public.transaction_status_history;
  END IF;
  IF to_regclass('public.wallet_ledger') IS NOT NULL THEN
    DELETE FROM public.wallet_ledger;
  END IF;
  IF to_regclass('public.fund_entries') IS NOT NULL THEN
    DELETE FROM public.fund_entries;
  END IF;
  IF to_regclass('public.payment_simulations') IS NOT NULL THEN
    DELETE FROM public.payment_simulations;
  END IF;
  IF to_regclass('public.sale_daily_scope') IS NOT NULL THEN
    DELETE FROM public.sale_daily_scope;
  END IF;
  IF to_regclass('public.transactions') IS NOT NULL THEN
    DELETE FROM public.transactions;
  END IF;
  IF to_regclass('public.deposit_tickets') IS NOT NULL THEN
    DELETE FROM public.deposit_tickets;
  END IF;
  IF to_regclass('public.wallets') IS NOT NULL THEN
    UPDATE public.wallets SET balance = 0;
  END IF;
  IF to_regclass('public.platform_accounts') IS NOT NULL THEN
    UPDATE public.platform_accounts
    SET balance = 0
    WHERE id IN ('__pusat__', '__fee__');
  END IF;
END $$;
