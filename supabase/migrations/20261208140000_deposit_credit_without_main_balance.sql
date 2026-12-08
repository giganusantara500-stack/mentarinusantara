-- Persetujuan deposit menambah saldo pemohon dan tidak mengurangi Saldo Utama.
-- Saldo Utama tetap khusus akumulasi fee. Tiket yang sudah masuk tidak dikredit dua kali.

CREATE OR REPLACE FUNCTION public.ledger_apply_deposit_credit(p_actor uuid, p_ticket uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ticket public.deposit_tickets%ROWTYPE;
  v_base bigint;
  v_code bigint;
  v_transfer bigint;
  v_credit bigint;
  v_booked bigint;
  v_gap bigint;
  v_balance bigint;
  v_key text;
  failure text;
BEGIN
  SELECT * INTO ticket FROM public.deposit_tickets WHERE id = p_ticket FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Tiket deposit tidak ditemukan.', 'status', 404);
  END IF;
  IF ticket.route <> 'pusat' THEN
    RETURN jsonb_build_object('error', 'Anda tidak dapat memutuskan tiket deposit ini.', 'status', 403);
  END IF;
  IF ticket.status NOT IN ('pending', 'approved') THEN
    RETURN jsonb_build_object('error', 'Hanya setoran menunggu yang dapat disetujui.', 'status', 409);
  END IF;
  IF ticket.status = 'pending' AND ticket.expires_at IS NOT NULL AND ticket.expires_at <= now() THEN
    RETURN jsonb_build_object('error', 'Waktu tiket sudah lewat. Tiket ini tidak menambah saldo.', 'status', 409);
  END IF;

  v_base := COALESCE(NULLIF(ticket.base_amount, 0), ticket.amount, 0);
  v_code := CASE
    WHEN COALESCE(ticket.unique_code, '') ~ '^[0-9]{1,3}$' THEN ticket.unique_code::bigint
    ELSE 0
  END;
  v_transfer := COALESCE(ticket.transfer_amount, 0);
  IF v_transfer >= v_base + v_code AND v_base + v_code > 0 THEN
    v_credit := v_transfer;
  ELSIF v_code > 0 THEN
    v_credit := v_base + v_code;
  ELSE
    v_credit := GREATEST(v_transfer, v_base);
  END IF;
  IF v_credit <= 0 THEN
    RETURN jsonb_build_object('error', 'Nominal transfer tidak valid.', 'status', 400);
  END IF;

  SELECT COALESCE(SUM(fund_entries.amount), 0) INTO v_booked
  FROM public.fund_entries
  WHERE fund_entries.idempotency_key IN (
    ticket.id::text || ':approve:applicant',
    ticket.id::text || ':approve:unique',
    ticket.id::text || ':approve:topup'
  );
  v_gap := v_credit - COALESCE(v_booked, 0);
  IF v_gap < 0 THEN
    v_gap := 0;
  END IF;

  IF v_gap > 0 THEN
    v_key := ticket.id::text || CASE WHEN COALESCE(v_booked, 0) = 0 THEN ':approve:applicant' ELSE ':approve:topup' END;
    BEGIN
      v_balance := public.ledger_move(
        ticket.applicant_id::text,
        v_gap,
        p_actor,
        ticket.id,
        NULL,
        'pusat',
        NULL,
        'Deposit disetujui untuk ' || ticket.applicant_name || '. Saldo Utama tidak dikurangi.',
        v_key
      );
    EXCEPTION
      WHEN OTHERS THEN
        failure := SQLERRM;
        IF failure LIKE 'SALDO:%' THEN
          failure := substr(failure, 7);
        END IF;
        RETURN jsonb_build_object('error', failure, 'status', 409);
    END;
  END IF;

  SELECT COALESCE(SUM(fund_entries.amount), 0) INTO v_booked
  FROM public.fund_entries
  WHERE fund_entries.idempotency_key IN (
    ticket.id::text || ':approve:applicant',
    ticket.id::text || ':approve:unique',
    ticket.id::text || ':approve:topup'
  );
  SELECT wallets.balance INTO v_balance FROM public.wallets WHERE wallets.user_id = ticket.applicant_id;
  IF COALESCE(v_booked, 0) <= 0 THEN
    RETURN jsonb_build_object('error', 'Nominal transfer tidak masuk ke saldo.', 'status', 409);
  END IF;

  IF ticket.status = 'pending' THEN
    UPDATE public.deposit_tickets
    SET status = 'approved',
        amount = v_booked,
        funded_by = 'setoran',
        decided_by = p_actor,
        decided_at = now()
    WHERE id = ticket.id
    RETURNING * INTO ticket;
  ELSIF ticket.amount IS DISTINCT FROM v_booked THEN
    UPDATE public.deposit_tickets
    SET amount = v_booked
    WHERE id = ticket.id
    RETURNING * INTO ticket;
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'duplicate', v_gap = 0,
    'ticket', public.ledger_ticket_json(ticket),
    'balance', COALESCE(v_balance, 0),
    'poolBalance', COALESCE((SELECT platform_accounts.balance FROM public.platform_accounts WHERE platform_accounts.id = '__pusat__'), 0),
    'funderId', COALESCE(ticket.funded_by, 'setoran')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_apply_deposit_credit(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_apply_deposit_credit(uuid, uuid) TO service_role;
