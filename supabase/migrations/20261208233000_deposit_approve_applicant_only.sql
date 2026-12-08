-- Persetujuan tiket deposit loket/mitra menambah saldo pemohon saja.
-- Saldo Utama (akumulasi fee) tidak dikurangi.
-- Tiket menunggu, termasuk yang belum diklaim atau sudah lewat waktu bayar, boleh disetujui atau ditolak.
-- Klik ganda tidak mengkredit dua kali: kunci baris + kunci idempotensi.
-- Mutasi menyimpan saldo awal, nominal, saldo akhir, kode tiket, dan waktu.
-- Aman dijalankan dua kali.

ALTER TABLE public.fund_entries
  ADD COLUMN IF NOT EXISTS balance_before bigint,
  ADD COLUMN IF NOT EXISTS reference_no text;

CREATE OR REPLACE FUNCTION public.ledger_apply_deposit_credit(p_actor uuid, p_ticket uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ticket public.deposit_tickets%ROWTYPE;
  base_value bigint;
  code_value bigint;
  transfer_value bigint;
  credit_amount bigint;
  booked bigint;
  gap bigint;
  balance bigint;
  opening bigint;
  move_key text;
  ref_code text;
  note_loket text;
  failure text;
BEGIN
  SELECT * INTO ticket FROM public.deposit_tickets WHERE id = p_ticket FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Tiket deposit tidak ditemukan. Saldo tidak berubah.', 'status', 404);
  END IF;
  IF ticket.route <> 'pusat' THEN
    RETURN jsonb_build_object('error', 'Tiket ini bukan setoran ke rekening pusat. Saldo tidak berubah.', 'status', 403);
  END IF;
  IF ticket.status IN ('cancelled', 'reversed') THEN
    RETURN jsonb_build_object('error', 'Tiket ini sudah ditutup. Saldo tidak berubah.', 'status', 409);
  END IF;
  IF ticket.status NOT IN ('pending', 'approved') THEN
    RETURN jsonb_build_object('error', 'Status tiket tidak bisa disetujui. Saldo tidak berubah.', 'status', 409);
  END IF;

  base_value := COALESCE(NULLIF(ticket.base_amount, 0), ticket.amount, 0);
  code_value := CASE
    WHEN COALESCE(ticket.unique_code, '') ~ '^[0-9]{1,3}$' THEN ticket.unique_code::bigint
    ELSE 0
  END;
  transfer_value := COALESCE(ticket.transfer_amount, 0);
  IF transfer_value >= base_value + code_value AND base_value + code_value > 0 THEN
    credit_amount := transfer_value;
  ELSIF code_value > 0 THEN
    credit_amount := base_value + code_value;
  ELSE
    credit_amount := GREATEST(transfer_value, base_value);
  END IF;
  IF credit_amount <= 0 THEN
    RETURN jsonb_build_object('error', 'Nominal transfer tidak valid. Saldo tidak berubah.', 'status', 400);
  END IF;

  SELECT COALESCE(SUM(fund_entries.amount), 0) INTO booked
  FROM public.fund_entries
  WHERE fund_entries.idempotency_key IN (
    ticket.id::text || ':approve:applicant',
    ticket.id::text || ':approve:unique',
    ticket.id::text || ':approve:topup'
  )
    AND fund_entries.account_id = ticket.applicant_id::text
    AND fund_entries.direction = 'credit';

  gap := credit_amount - booked;
  IF gap < 0 OR (ticket.status = 'approved' AND gap > 999) THEN
    gap := 0;
  END IF;

  IF gap > 0 THEN
    IF booked = 0 THEN
      move_key := ticket.id::text || ':approve:applicant';
    ELSIF NOT EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = ticket.id::text || ':approve:unique') THEN
      move_key := ticket.id::text || ':approve:unique';
    ELSE
      move_key := ticket.id::text || ':approve:topup';
    END IF;

    SELECT COALESCE(wallets.balance, 0) INTO opening
    FROM public.wallets
    WHERE wallets.user_id = ticket.applicant_id;
    opening := COALESCE(opening, 0);

    ref_code := COALESCE(NULLIF(ticket.unique_code, ''), left(ticket.id::text, 8));
    note_loket := left(
      'Deposit disetujui. Tiket ' || ref_code
      || '. Saldo awal ' || opening::text
      || '. Perubahan +' || gap::text
      || '. Saldo akhir ' || (opening + gap)::text
      || '. Waktu ' || to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')
      || '. Saldo Utama tidak dikurangi.',
      500
    );

    BEGIN
      balance := public.ledger_move(
        ticket.applicant_id::text,
        gap,
        p_actor,
        ticket.id,
        NULL,
        'pusat',
        'setoran',
        note_loket,
        move_key
      );
    EXCEPTION
      WHEN OTHERS THEN
        failure := SQLERRM;
        IF failure LIKE 'SALDO:%' THEN
          failure := substr(failure, 7);
        END IF;
        IF failure ILIKE '%saldo utama tidak cukup%' THEN
          failure := 'Persetujuan deposit tidak memotong Saldo Utama. Database menolak mutasi lain. Saldo tidak berubah.';
        END IF;
        RETURN jsonb_build_object('error', failure, 'status', 409);
    END;

    UPDATE public.fund_entries
    SET balance_before = balance - gap,
        reference_no = ref_code,
        note = left(
          'Deposit disetujui. Tiket ' || ref_code
          || '. Saldo awal ' || (balance - gap)::text
          || '. Perubahan +' || gap::text
          || '. Saldo akhir ' || balance::text
          || '. Waktu ' || to_char(COALESCE(at, now()) AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')
          || '. Saldo Utama tidak dikurangi.',
          500
        )
    WHERE idempotency_key = move_key
      AND account_id = ticket.applicant_id::text;

    UPDATE public.wallet_ledger
    SET description = (
      SELECT fund_entries.note
      FROM public.fund_entries
      WHERE fund_entries.idempotency_key = move_key
      LIMIT 1
    )
    WHERE wallet_ledger.reference_id = ticket.id
      AND wallet_ledger.user_id = ticket.applicant_id
      AND wallet_ledger.entry_type = 'credit'
      AND wallet_ledger.amount = gap;
  END IF;

  SELECT COALESCE(SUM(fund_entries.amount), 0) INTO booked
  FROM public.fund_entries
  WHERE fund_entries.idempotency_key IN (
    ticket.id::text || ':approve:applicant',
    ticket.id::text || ':approve:unique',
    ticket.id::text || ':approve:topup'
  )
    AND fund_entries.account_id = ticket.applicant_id::text
    AND fund_entries.direction = 'credit';

  IF booked <= 0 THEN
    RETURN jsonb_build_object('error', 'Nominal transfer tidak masuk ke saldo pemohon. Saldo tidak berubah.', 'status', 409);
  END IF;

  SELECT wallets.balance INTO balance FROM public.wallets WHERE wallets.user_id = ticket.applicant_id;

  IF ticket.status = 'pending' THEN
    UPDATE public.deposit_tickets
    SET status = 'approved',
        amount = booked,
        funded_by = 'setoran',
        decided_by = p_actor,
        decided_at = now()
    WHERE id = ticket.id
      AND status = 'pending'
    RETURNING * INTO ticket;
    IF NOT FOUND THEN
      SELECT * INTO ticket FROM public.deposit_tickets WHERE id = p_ticket;
    END IF;
  ELSIF ticket.amount IS DISTINCT FROM booked THEN
    UPDATE public.deposit_tickets
    SET amount = booked
    WHERE id = ticket.id
    RETURNING * INTO ticket;
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'duplicate', gap <= 0,
    'ticket', public.ledger_ticket_json(ticket),
    'balance', COALESCE(balance, 0),
    'credited', booked,
    'funderId', 'setoran'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ledger_approve_deposit(p_actor uuid, p_ticket uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  role text;
BEGIN
  role := public.ledger_role(p_actor);
  IF role <> 'super_admin' THEN
    RETURN jsonb_build_object('error', 'Hanya Super Admin yang dapat menyetujui tiket deposit. Saldo tidak berubah.', 'status', 403);
  END IF;
  RETURN public.ledger_apply_deposit_credit(p_actor, p_ticket);
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_apply_deposit_credit(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ledger_approve_deposit(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_apply_deposit_credit(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ledger_approve_deposit(uuid, uuid) TO service_role;
