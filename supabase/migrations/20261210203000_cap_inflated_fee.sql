-- Fee sah adalah selisih harga jual dan biaya H2H, paling besar admin
-- yang ditagihkan loket. Admin loket paling tinggi Rp15.800 per lembar.
-- Nilai tagihan yang tersimpan sebagai laba diturunkan. Kelebihannya
-- ditarik dari akun fee. Aman dijalankan dua kali. Saldo loket tidak dipotong.

CREATE OR REPLACE FUNCTION public.ledger_cap_inflated_fee(p_actor uuid, p_sale uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  sale public.transactions%ROWTYPE;
  entry public.fund_entries%ROWTYPE;
  sheets integer := 1;
  limit_fee bigint;
  admin_fee bigint := 0;
  spread bigint := 0;
  new_profit bigint;
  excess bigint;
  take bigint;
  released bigint := 0;
BEGIN
  IF p_sale IS NULL THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'missing');
  END IF;
  SELECT * INTO sale FROM public.transactions WHERE id = p_sale FOR UPDATE;
  IF NOT FOUND OR sale.status IS DISTINCT FROM 'success' OR COALESCE(sale.amount, 0) < 1000 THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'skip');
  END IF;
  IF to_regprocedure('public.bill_sheets(text,bigint,text)') IS NOT NULL THEN
    sheets := public.bill_sheets(COALESCE(sale.period, ''), sale.amount, sale.status);
  END IF;
  IF sheets < 1 THEN sheets := 1; END IF;
  limit_fee := 15800 * sheets;
  admin_fee := COALESCE((to_jsonb(sale)->>'admin_fee')::bigint, 0);
  IF admin_fee < 0 OR admin_fee > limit_fee THEN admin_fee := 0; END IF;
  IF COALESCE(sale.cost_price, 0) > 0 AND sale.cost_price < sale.amount THEN
    spread := sale.amount - sale.cost_price;
  END IF;
  IF spread > limit_fee THEN spread := 0; END IF;
  IF admin_fee > 0 AND spread > admin_fee THEN spread := admin_fee; END IF;
  IF spread = 0 AND admin_fee > 0 AND COALESCE(sale.profit, 0) > admin_fee THEN
    spread := admin_fee;
  ELSIF spread = 0 AND COALESCE(sale.profit, 0) > 0 AND sale.profit <= limit_fee AND (admin_fee = 0 OR sale.profit <= admin_fee) THEN
    spread := sale.profit;
  END IF;
  new_profit := spread;
  IF new_profit >= COALESCE(sale.profit, 0) THEN
    RETURN jsonb_build_object('released', 0, 'reason', 'kept', 'profit', sale.profit);
  END IF;
  excess := sale.profit - new_profit;

  FOR entry IN
    SELECT * FROM public.fund_entries
    WHERE ticket_id = sale.id
      AND kind = 'fee'
      AND direction = 'credit'
      AND amount > 0
      AND account_id IN ('__pusat__', '__fee__')
      AND COALESCE(idempotency_key, '') NOT LIKE '%:cap'
      AND COALESCE(idempotency_key, '') NOT LIKE '%reverse%'
    ORDER BY amount DESC
    FOR UPDATE
  LOOP
    EXIT WHEN excess <= 0;
    IF EXISTS (SELECT 1 FROM public.fund_entries WHERE idempotency_key = COALESCE(entry.idempotency_key, entry.id::text) || ':cap') THEN
      CONTINUE;
    END IF;
    take := LEAST(excess, entry.amount);
    BEGIN
      PERFORM public.ledger_move(
        entry.account_id,
        -take,
        COALESCE(p_actor, sale.user_id),
        sale.id,
        sale.user_id::text,
        'produksi',
        'fee',
        'Pengembalian fee di atas admin loket ' || COALESCE(sale.invoice_code, sale.id::text),
        COALESCE(entry.idempotency_key, entry.id::text) || ':cap'
      );
      released := released + take;
      excess := excess - take;
    EXCEPTION
      WHEN OTHERS THEN
        IF SQLERRM LIKE 'SALDO:%' THEN
          CONTINUE;
        END IF;
        RAISE;
    END;
  END LOOP;

  UPDATE public.transactions SET profit = new_profit WHERE id = sale.id;
  RETURN jsonb_build_object('released', released, 'profit', new_profit, 'status', sale.status);
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_cap_inflated_fee(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_cap_inflated_fee(uuid, uuid) TO service_role;

DO $cleanup$
DECLARE
  row record;
BEGIN
  FOR row IN
    SELECT id, user_id
    FROM public.transactions
    WHERE status = 'success'
      AND COALESCE(amount, 0) >= 1000
      AND COALESCE(profit, 0) > 15800
  LOOP
    PERFORM public.ledger_cap_inflated_fee(row.user_id, row.id);
  END LOOP;
END
$cleanup$;
