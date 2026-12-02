-- Pembacaan saldo tidak lagi jatuh ke Rp0 bila angka tidak ada.
-- Tiket deposit yang masih terbuka dikembalikan apa adanya, jadi pengulangan
-- setelah sambungan putus tidak membuat tiket kedua.
-- Indeks mempercepat saldo dan transaksi harian tiap loket.

CREATE INDEX IF NOT EXISTS idx_transactions_user_status_created
  ON public.transactions (user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_deposit_pending_code
  ON public.deposit_tickets (bank, account_number, unique_code)
  WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.deposit_reject_duplicate_code()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'pending' AND EXISTS (
    SELECT 1
    FROM public.deposit_tickets AS open_ticket
    WHERE open_ticket.status = 'pending'
      AND open_ticket.unique_code = NEW.unique_code
      AND open_ticket.bank = NEW.bank
      AND open_ticket.account_number = NEW.account_number
      AND (open_ticket.expires_at IS NULL OR open_ticket.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'Kode unik transfer sedang dipakai' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deposit_reject_duplicate_code ON public.deposit_tickets;
CREATE TRIGGER deposit_reject_duplicate_code
  BEFORE INSERT ON public.deposit_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.deposit_reject_duplicate_code();

CREATE OR REPLACE FUNCTION public.own_deposit_request(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor uuid := auth.uid();
  role text;
  amount bigint;
  fresh_code text;
  code_try integer;
  ticket public.deposit_tickets%ROWTYPE;
  profile jsonb;
  parent jsonb;
  actor_name text;
  actor_code text;
  parent_name text;
  parent_role text;
  listed jsonb;
  balance_row jsonb;
BEGIN
  IF actor IS NULL THEN
    RETURN jsonb_build_object('error', 'Sesi tidak valid. Silakan login ulang.', 'status', 401);
  END IF;

  role := public.ledger_role(actor);
  IF role = '' THEN
    RETURN jsonb_build_object('error', 'Sesi tidak valid atau akun tidak aktif.', 'status', 401);
  END IF;

  IF p_action = 'list' THEN
    balance_row := public.ledger_api('balance', actor, jsonb_build_object('userId', actor));
    listed := jsonb_build_object(
      'status', 200,
      'tickets', COALESCE((public.ledger_api('tickets', actor, '{}'::jsonb))->'tickets', '[]'::jsonb),
      'mutations', COALESCE((public.ledger_api('mutations', actor, '{}'::jsonb))->'mutations', '[]'::jsonb)
    );
    IF balance_row ? 'error' OR jsonb_typeof(balance_row->'balance') IS DISTINCT FROM 'number' THEN
      listed := listed || jsonb_build_object('balanceUnavailable', true);
    ELSE
      listed := listed || jsonb_build_object('balance', (balance_row->>'balance')::numeric);
    END IF;
    IF role <> 'super_admin' THEN
      listed := jsonb_set(listed, '{tickets}', COALESCE((
        SELECT jsonb_agg(item ORDER BY item->>'createdAt' DESC)
        FROM jsonb_array_elements(COALESCE(listed->'tickets', '[]'::jsonb)) AS item
        WHERE COALESCE(item->>'loketId', '') = actor::text
           OR COALESCE(item->>'status', '') <> 'pending'
      ), '[]'::jsonb));
      listed := jsonb_set(listed, '{mutations}', COALESCE((
        SELECT jsonb_agg(jsonb_set(item, '{note}', to_jsonb(regexp_replace(COALESCE(item->>'note', ''), 'super[[:space:]]*admin', 'pusat', 'gi'))) ORDER BY item->>'at' DESC)
        FROM jsonb_array_elements(COALESCE(listed->'mutations', '[]'::jsonb)) AS item
        WHERE COALESCE(item->>'accountId', '') = actor::text
      ), '[]'::jsonb));
    END IF;
    RETURN listed;
  END IF;

  IF p_action = 'create' THEN
    IF role NOT IN ('loket', 'mitra', 'submitra') THEN
      RETURN jsonb_build_object('error', 'Hanya Mitra, Sub Mitra, atau Loket yang dapat membuat tiket deposit.', 'status', 403);
    END IF;
    IF COALESCE(p_payload->>'bank', 'BRI') <> 'BRI' THEN
      RETURN jsonb_build_object('error', 'Rekening tujuan yang dipilih tidak dikenali.', 'status', 400);
    END IF;
    IF COALESCE(p_payload->>'route', 'pusat') = 'jaringan' THEN
      RETURN jsonb_build_object('error', 'Setoran deposit hanya ke rekening pusat.', 'status', 400);
    END IF;
    amount := round(COALESCE((p_payload->>'amount')::numeric, 0))::bigint;
    IF amount < 10000 THEN
      RETURN jsonb_build_object('error', 'Nominal deposit minimal Rp10.000.', 'status', 400);
    END IF;

    SELECT to_jsonb(p) INTO profile FROM public.profiles p WHERE p.id = actor;
    actor_name := COALESCE(NULLIF(profile->>'full_name', ''), NULLIF(profile->>'username', ''), 'Pemohon');
    actor_code := NULLIF(profile->>'loket_code', '');
    IF NULLIF(profile->>'parent_id', '') IS NOT NULL THEN
      SELECT to_jsonb(parent_profile) INTO parent
      FROM public.profiles AS parent_profile
      WHERE parent_profile.id = (profile->>'parent_id')::uuid;
      parent_name := COALESCE(NULLIF(parent->>'full_name', ''), NULLIF(parent->>'username', ''), 'Upline');
      parent_role := public.ledger_role((profile->>'parent_id')::uuid);
    END IF;
    IF parent_name IS NULL THEN
      parent_name := 'Pusat';
      parent_role := 'super_admin';
    END IF;

    UPDATE public.deposit_tickets
    SET status = 'cancelled', decided_at = now()
    WHERE applicant_id = actor AND status = 'pending' AND expires_at IS NOT NULL AND expires_at <= now();

    SELECT * INTO ticket
    FROM public.deposit_tickets AS open_ticket
    WHERE open_ticket.applicant_id = actor
      AND open_ticket.route = 'pusat'
      AND open_ticket.status = 'pending'
    ORDER BY open_ticket.created_at DESC
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 200, 'duplicate', true, 'ticket', public.ledger_ticket_json(ticket));
    END IF;

    FOR code_try IN 1..40 LOOP
      fresh_code := lpad(((floor(random() * 900) + 100)::int)::text, 3, '0');
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.deposit_tickets
        WHERE status = 'pending'
          AND unique_code = fresh_code
          AND bank = 'BRI'
          AND account_number = '055901001164561'
          AND (expires_at IS NULL OR expires_at > now())
      );
      fresh_code := NULL;
    END LOOP;
    IF fresh_code IS NULL THEN
      RETURN jsonb_build_object('error', 'Kode unik transfer sedang penuh. Ulangi beberapa menit lagi. Saldo tidak berubah.', 'status', 409);
    END IF;

    INSERT INTO public.deposit_tickets (
      applicant_id, applicant_name, applicant_code, applicant_role, amount, base_amount, unique_code,
      transfer_amount, bank, account_number, account_holder, transfer_at, expires_at, status, route,
      approver_id, upline_name, upline_role
    ) VALUES (
      actor,
      actor_name,
      actor_code,
      role,
      amount,
      amount,
      fresh_code,
      amount + fresh_code::bigint,
      'BRI',
      '055901001164561',
      'Giga Mentari Nusantara',
      now(),
      now() + interval '6 hours',
      'pending',
      'pusat',
      NULL,
      NULLIF(parent_name, ''),
      NULLIF(COALESCE(NULLIF(parent_role, ''), 'super_admin'), '')
    ) RETURNING * INTO ticket;

    RETURN jsonb_build_object('status', 200, 'ticket', public.ledger_ticket_json(ticket));
  END IF;

  IF COALESCE(p_payload->>'id', '') = '' THEN
    RETURN jsonb_build_object('error', 'Tiket yang dipilih tidak ditemukan.', 'status', 400);
  END IF;

  IF p_action = 'cancel' THEN
    RETURN public.ledger_api('cancel_ticket', actor, jsonb_build_object('id', p_payload->>'id'));
  END IF;
  IF p_action = 'claim' THEN
    RETURN public.ledger_api('claim_ticket', actor, jsonb_build_object('id', p_payload->>'id'));
  END IF;
  IF p_action = 'decide' THEN
    IF role <> 'super_admin' THEN
      RETURN jsonb_build_object('error', 'Aksi ini tidak diizinkan.', 'status', 403);
    END IF;
    RETURN CASE
      WHEN COALESCE(p_payload->>'decision', '') = 'approve'
        THEN public.ledger_approve_deposit(actor, (p_payload->>'id')::uuid)
      ELSE public.ledger_api('decide_ticket', actor, jsonb_build_object('id', p_payload->>'id', 'action', p_payload->>'decision'))
    END;
  END IF;

  RETURN jsonb_build_object('error', 'Aksi tiket deposit tidak dikenali.', 'status', 404);
EXCEPTION
  WHEN unique_violation THEN
    SELECT * INTO ticket
    FROM public.deposit_tickets AS open_ticket
    WHERE open_ticket.applicant_id = actor
      AND open_ticket.status = 'pending'
      AND open_ticket.route = 'pusat'
    ORDER BY open_ticket.created_at DESC
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 200, 'duplicate', true, 'ticket', public.ledger_ticket_json(ticket));
    END IF;
    RETURN jsonb_build_object('error', 'Kode unik transfer bentrok. Ulangi pembuatan tiket. Saldo tidak berubah.', 'status', 409);
  WHEN OTHERS THEN
    RETURN jsonb_build_object('error', SQLERRM, 'status', 500);
END;
$$;

REVOKE ALL ON FUNCTION public.own_deposit_request(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.own_deposit_request(text, jsonb) TO authenticated;
