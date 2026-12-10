-- Fee yang sudah masuk ke Saldo Utama dari transaksi gagal, refund,
-- pending, atau simulasi dikembalikan sekali. Transaksi sukses minimal
-- Rp1.000 tidak diubah. Aman dijalankan dua kali.

CREATE OR REPLACE FUNCTION public.ledger_release_failed_fee(p_actor uuid, p_sale uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  sale public.transactions%ROWTYPE;
  entry public.fund_entries%ROWTYPE;
  reverse_key text;
  released bigint := 0;
  kept boolean;
BEGIN
  IF p_sale IS NULL THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'missing');
  END IF;
  SELECT * INTO sale FROM public.transactions WHERE id = p_sale FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'missing');
  END IF;
  kept := sale.status = 'success'
    AND COALESCE(sale.amount, 0) >= 1000
    AND COALESCE(sale.channel, 'production') <> 'simulation';
  IF kept THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'success');
  END IF;

  FOR entry IN
    SELECT * FROM public.fund_entries
    WHERE ticket_id = p_sale
      AND kind = 'fee'
      AND direction = 'credit'
      AND amount > 0
      AND account_id IN ('__pusat__', '__fee__')
      AND COALESCE(idempotency_key, '') NOT LIKE '%reverse%'
      AND COALESCE(idempotency_key, '') NOT LIKE 'fee-merge:%'
    FOR UPDATE
  LOOP
    reverse_key := entry.idempotency_key || '-reverse';
    IF EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = reverse_key) THEN
      CONTINUE;
    END IF;
    BEGIN
      PERFORM public.ledger_move(
        entry.account_id,
        -entry.amount,
        COALESCE(p_actor, sale.user_id),
        sale.id,
        sale.user_id::text,
        'produksi',
        'fee',
        'Pengembalian fee transaksi tidak sukses ' || COALESCE(sale.invoice_code, sale.id::text),
        reverse_key
      );
      released := released + entry.amount;
    EXCEPTION
      WHEN OTHERS THEN
        IF SQLERRM LIKE 'SALDO:%' THEN
          CONTINUE;
        END IF;
        RAISE;
    END;
  END LOOP;

  UPDATE public.transactions
  SET profit = 0
  WHERE id = sale.id
    AND COALESCE(profit, 0) <> 0
    AND NOT EXISTS (
      SELECT 1
      FROM public.fund_entries credit
      WHERE credit.ticket_id = sale.id
        AND credit.kind = 'fee'
        AND credit.direction = 'credit'
        AND credit.amount > 0
        AND COALESCE(credit.idempotency_key, '') NOT LIKE '%reverse%'
        AND NOT EXISTS (
          SELECT 1 FROM public.fund_entries reversal
          WHERE reversal.idempotency_key = credit.idempotency_key || '-reverse'
        )
    );

  RETURN jsonb_build_object('released', released, 'status', sale.status);
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_release_failed_fee(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_release_failed_fee(uuid, uuid) TO service_role;

DO $cleanup$
DECLARE
  row record;
BEGIN
  FOR row IN
    SELECT DISTINCT tx.id, tx.user_id
    FROM public.transactions tx
    JOIN public.fund_entries entry ON entry.ticket_id = tx.id
    WHERE entry.kind = 'fee'
      AND entry.direction = 'credit'
      AND entry.amount > 0
      AND (
        tx.status IS DISTINCT FROM 'success'
        OR COALESCE(tx.amount, 0) < 1000
        OR COALESCE(tx.channel, 'production') = 'simulation'
      )
  LOOP
    PERFORM public.ledger_release_failed_fee(row.user_id, row.id);
  END LOOP;
END
$cleanup$;
