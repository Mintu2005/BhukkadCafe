/*
# ==============================================================================
# BHUKKAD CAFE — HARDENED PRODUCTION ORDERING, PAYMENT & LIFECYCLE MIGRATION
# Migration File: supabase/migrations/20261031200000_zomato_upgrade_ordering_platform.sql
#
# Audited & Hardened: 2026-10-31
# Safety Guarantees:
#   1. 100% NON-DESTRUCTIVE: Uses ADD COLUMN IF NOT EXISTS, CREATE TABLE IF NOT EXISTS.
#      Zero DROP TABLE, zero TRUNCATE, zero data deletion. Existing orders and menu items untouched.
#   2. ORDER PRIVACY & STRICT VIEW_TOKEN:
#      - Eliminates all id::text fallbacks. Orders retrieved solely by secret view_token.
#      - Safely resolves NULL and duplicate tokens before creating genuinely UNIQUE index.
#      - Direct SELECT on orders and order_items blocked for anonymous users.
#   3. ORDER STATUS HISTORY PRIVACY:
#      - Unrestricted public read policy DROPPED.
#      - Customers receive only their own sanitized history via get_order_by_token().
#      - Direct SELECT restricted to authenticated administrators.
#   4. HARDENED PAYMENT VERIFICATION (admin_verify_payment):
#      - UPI verification allowed ONLY for payment_method = 'qr' AND payment_status = 'verification_pending'.
#      - Strict validation: requires non-empty, 12-digit numeric UPI UTR before approving UPI.
#      - COD settlement allowed ONLY for payment_method = 'cod' AND payment_status = 'cod_pending'.
#      - Transitions to 'paid' ONLY upon explicit authorized staff confirmation.
#      - Rejection requires non-empty rejection reason (min 3 chars).
#      - Finalized payments (paid/verified) cannot be rejected or modified.
#      - Row-level locking (FOR UPDATE) prevents race conditions.
#   5. HARDENED ORDER STATUS TRANSITIONS (admin_update_order_status):
#      - Strict state machine: blocks invalid state jumps (e.g. pending -> delivered).
#      - Input validation: estimated_minutes must be between 1 and 300; 10-digit phone.
#      - Full audit trail recorded in order_status_history.
#   6. RPC SECURITY & LEAST PRIVILEGE:
#      - Explicit REVOKE ALL FROM PUBLIC on all SECURITY DEFINER functions.
#      - Admin functions executable ONLY by authenticated administrators.
#      - Internal authorization checks inside every privileged RPC.
#      - Explicit "SET search_path = public, pg_temp" on all functions to defeat search-path attacks.
#   7. STORAGE & PAYMENT PROOF:
#      - payment-proofs bucket set to STRICTLY PRIVATE (public = false).
#      - No public upload policy. Admin-only read/manage.
# ==============================================================================
*/

-- Enable pgcrypto for gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ==============================================================================
-- 0. ENSURE ADMINS TABLE EXISTS FOR RLS HELPER CHECKS
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_read_admins" ON public.admins;
CREATE POLICY "admin_read_admins" ON public.admins
  FOR SELECT
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR user_id = auth.uid()
  );

-- ==============================================================================
-- 1. EXTEND ORDERS TABLE WITH NATIVE DELIVERY & PAYMENT COLUMNS
-- ==============================================================================
ALTER TABLE public.orders 
  ADD COLUMN IF NOT EXISTS view_token text,
  ADD COLUMN IF NOT EXISTS delivery_address text,
  ADD COLUMN IF NOT EXISTS landmark text,
  ADD COLUMN IF NOT EXISTS delivery_instructions text,
  ADD COLUMN IF NOT EXISTS delivery_charge numeric(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cod',
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'cod_pending',
  ADD COLUMN IF NOT EXISTS payment_screenshot_url text,
  ADD COLUMN IF NOT EXISTS utr_number text,
  ADD COLUMN IF NOT EXISTS payment_rejection_reason text,
  ADD COLUMN IF NOT EXISTS payment_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS payment_verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_partner_name text,
  ADD COLUMN IF NOT EXISTS delivery_partner_phone text,
  ADD COLUMN IF NOT EXISTS assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

-- 1.1 Backfill view_token for any existing orders with NULL or empty tokens
UPDATE public.orders
SET view_token = gen_random_uuid()::text
WHERE view_token IS NULL OR TRIM(view_token) = '';

-- 1.2 Detect and resolve any duplicate view_tokens before creating the unique index
DO $$
DECLARE
  dup RECORD;
BEGIN
  FOR dup IN
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY view_token ORDER BY created_at ASC) AS rn
      FROM public.orders
      WHERE view_token IS NOT NULL AND TRIM(view_token) <> ''
    ) sub
    WHERE rn > 1
  LOOP
    UPDATE public.orders
    SET view_token = gen_random_uuid()::text
    WHERE id = dup.id;
  END LOOP;
END $$;

-- 1.3 Ensure view_token has NOT NULL constraint and default generator
ALTER TABLE public.orders ALTER COLUMN view_token SET NOT NULL;
ALTER TABLE public.orders ALTER COLUMN view_token SET DEFAULT gen_random_uuid()::text;

-- 1.4 Create performant and genuinely UNIQUE index on view_token
DROP INDEX IF EXISTS public.idx_orders_view_token;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_view_token ON public.orders(view_token);

-- 1.5 Supporting indexes for admin filters and sorting
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON public.orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_payment_method ON public.orders(payment_method);
CREATE INDEX IF NOT EXISTS idx_orders_order_type ON public.orders(order_type);
CREATE INDEX IF NOT EXISTS idx_orders_created_at_desc ON public.orders(created_at DESC);

-- ==============================================================================
-- 2. ORDER STATUS HISTORY TABLE (Hardened Audit Log)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  old_status text,
  new_status text NOT NULL,
  changed_by text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;

-- 2.1 SECURITY FIX: Remove unrestricted anonymous SELECT access
-- Customers retrieve only their own order history via get_order_by_token(view_token).
DROP POLICY IF EXISTS "public_read_order_status_history" ON public.order_status_history;

-- 2.2 Admin-only management policy for order_status_history
DROP POLICY IF EXISTS "admin_all_order_status_history" ON public.order_status_history;
CREATE POLICY "admin_all_order_status_history" ON public.order_status_history
  FOR ALL
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  )
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  );

-- 2.3 Explicit table privilege lockdown
REVOKE ALL ON TABLE public.order_status_history FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.order_status_history TO authenticated;

CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON public.order_status_history(order_id, created_at ASC);

-- ==============================================================================
-- 3. CAFE PAYMENT SETTINGS TABLE
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.cafe_payment_settings (
  id text PRIMARY KEY DEFAULT 'global',
  upi_id text NOT NULL DEFAULT '8544723922@upi',
  merchant_name text NOT NULL DEFAULT 'Bhukkad Cafe',
  qr_image_url text,
  delivery_charge numeric(10,2) NOT NULL DEFAULT 50.00,
  free_delivery_above numeric(10,2) DEFAULT 1000.00,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT single_payment_settings_row CHECK (id = 'global')
);

ALTER TABLE public.cafe_payment_settings ENABLE ROW LEVEL SECURITY;

-- 3.1 Public read policy: Customers and staff read active cafe payment configuration
DROP POLICY IF EXISTS "public_read_cafe_payment_settings" ON public.cafe_payment_settings;
CREATE POLICY "public_read_cafe_payment_settings" ON public.cafe_payment_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- 3.2 Admin-only manage policy
DROP POLICY IF EXISTS "admin_manage_cafe_payment_settings" ON public.cafe_payment_settings;
CREATE POLICY "admin_manage_cafe_payment_settings" ON public.cafe_payment_settings
  FOR ALL
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  )
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  );

-- Seed global payment settings non-destructively: preserve existing customizations
INSERT INTO public.cafe_payment_settings (id, upi_id, merchant_name, qr_image_url, delivery_charge, free_delivery_above, is_active)
VALUES ('global', '8544723922@upi', 'Bhukkad Cafe', NULL, 50.00, 1000.00, true)
ON CONFLICT (id) DO NOTHING;

-- ==============================================================================
-- 4. PRIVATE STORAGE BUCKET: payment-proofs (Historical records only)
-- ==============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'payment-proofs',
  'payment-proofs',
  false, -- STRICTLY PRIVATE
  5242880, -- 5MB limit
  ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false;

-- Drop obsolete public upload and read policies
DROP POLICY IF EXISTS "public_upload_payment_proofs" ON storage.objects;
DROP POLICY IF EXISTS "public_read_payment_proofs" ON storage.objects;

-- Admin-only read/manage for historical proof records
DROP POLICY IF EXISTS "admin_manage_payment_proofs" ON storage.objects;
CREATE POLICY "admin_manage_payment_proofs" ON storage.objects
  FOR ALL
  TO authenticated
  USING (
    bucket_id = 'payment-proofs' AND (
      (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
    )
  )
  WITH CHECK (
    bucket_id = 'payment-proofs' AND (
      (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
    )
  );

-- ==============================================================================
-- 5. ORDER NUMBER GENERATION FUNCTION (SECURITY DEFINER)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.generate_order_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  next_num int;
  order_num text;
BEGIN
  -- Safe regex pattern prevents casting errors on non-numeric suffixes
  SELECT COALESCE(MAX(CAST(SUBSTRING(order_number FROM 4) AS int)), 1000) + 1
  INTO next_num
  FROM public.orders
  WHERE order_number ~ '^BC-[0-9]+$';

  order_num := 'BC-' || next_num::text;
  RETURN order_num;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_order_number() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_order_number() TO anon, authenticated;

-- ==============================================================================
-- 6. UPGRADED SECURE ORDER PLACEMENT RPC: create_order_secure
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_order_secure(p_payload jsonb)
RETURNS TABLE (
  order_id uuid,
  view_token text,
  order_number text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_customer_name text;
  v_mobile_number text;
  v_order_type text;
  v_table_number text;
  v_delivery_address text;
  v_landmark text;
  v_delivery_instructions text;
  v_special_instructions text;
  v_payment_method text;
  v_payment_status text;
  v_payment_screenshot_url text;
  v_utr_number text;
  v_items jsonb;
  v_item record;
  v_menu_item record;
  v_calculated_subtotal numeric(10,2) := 0;
  v_delivery_charge numeric(10,2) := 0;
  v_free_delivery_above numeric(10,2) := 1000.00;
  v_standard_delivery_fee numeric(10,2) := 50.00;
  v_total numeric(10,2) := 0;
  v_new_order_id uuid;
  v_new_order_number text;
  v_view_token text;
  v_is_cafe_open boolean := true;
BEGIN
  -- 1. Check cafe operational status
  SELECT is_open INTO v_is_cafe_open FROM public.cafe_settings WHERE id = 'global';
  IF v_is_cafe_open IS FALSE THEN
    RAISE EXCEPTION 'Bhukkad Cafe is currently closed and is not accepting orders.';
  END IF;

  -- 2. Extract payload fields
  v_customer_name := TRIM(COALESCE(p_payload->>'customer_name', ''));
  v_mobile_number := REGEXP_REPLACE(COALESCE(p_payload->>'mobile_number', ''), '\s+', '', 'g');
  v_order_type := LOWER(COALESCE(p_payload->>'order_type', 'takeaway'));
  v_table_number := NULLIF(TRIM(COALESCE(p_payload->>'table_number', '')), '');
  v_delivery_address := NULLIF(TRIM(COALESCE(p_payload->>'delivery_address', '')), '');
  v_landmark := NULLIF(TRIM(COALESCE(p_payload->>'landmark', '')), '');
  v_delivery_instructions := NULLIF(TRIM(COALESCE(p_payload->>'delivery_instructions', '')), '');
  v_special_instructions := NULLIF(TRIM(COALESCE(p_payload->>'special_instructions', '')), '');
  v_payment_method := LOWER(COALESCE(p_payload->>'payment_method', 'cod'));
  v_payment_screenshot_url := NULLIF(TRIM(COALESCE(p_payload->>'payment_screenshot_url', '')), '');
  v_utr_number := NULLIF(REGEXP_REPLACE(COALESCE(p_payload->>'utr_number', ''), '\s+', '', 'g'), '');
  v_items := p_payload->'items';

  -- 3. Customer & Input Validation
  IF LENGTH(v_customer_name) < 2 THEN
    RAISE EXCEPTION 'Please enter a valid customer name.';
  END IF;

  IF v_mobile_number !~ '^[6-9][0-9]{9}$' THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit Indian mobile number.';
  END IF;

  IF v_order_type NOT IN ('delivery', 'takeaway', 'dine_in') THEN
    v_order_type := 'takeaway';
  END IF;

  IF v_order_type = 'dine_in' AND v_table_number IS NULL THEN
    RAISE EXCEPTION 'Please enter a table number for dine-in orders.';
  END IF;

  IF v_order_type = 'delivery' AND v_delivery_address IS NULL THEN
    RAISE EXCEPTION 'Please enter your delivery address.';
  END IF;

  IF v_payment_method NOT IN ('qr', 'cod') THEN
    v_payment_method := 'cod';
  END IF;

  -- SERVER-ENFORCED INITIAL PAYMENT STATUS:
  -- Client can NEVER directly mark an order paid or verified upon creation.
  -- QR / UPI orders start as verification_pending.
  -- Cash on Delivery orders start as cod_pending.
  IF v_payment_method = 'qr' THEN
    v_payment_status := 'verification_pending';
  ELSE
    v_payment_status := 'cod_pending';
  END IF;

  IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'create_order_secure: items array is empty or missing';
  END IF;

  -- 4. Calculate Subtotal using Authoritative Database Prices
  FOR v_item IN SELECT * FROM jsonb_to_recordset(v_items) AS x(menu_item_id uuid, quantity int)
  LOOP
    IF v_item.quantity IS NULL OR v_item.quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid item quantity: %', v_item.quantity;
    END IF;

    SELECT id, name, price, is_available
    INTO v_menu_item
    FROM public.menu_items
    WHERE id = v_item.menu_item_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu item not found: %', v_item.menu_item_id;
    END IF;

    IF v_menu_item.is_available IS FALSE THEN
      RAISE EXCEPTION 'Item "%" is currently unavailable.', v_menu_item.name;
    END IF;

    v_calculated_subtotal := v_calculated_subtotal + (v_menu_item.price * v_item.quantity);
  END LOOP;

  -- 5. Calculate Delivery Charge from Cafe Settings
  IF v_order_type = 'delivery' THEN
    SELECT delivery_charge, free_delivery_above 
    INTO v_standard_delivery_fee, v_free_delivery_above
    FROM public.cafe_payment_settings
    WHERE id = 'global';

    IF v_free_delivery_above IS NOT NULL AND v_calculated_subtotal >= v_free_delivery_above THEN
      v_delivery_charge := 0.00;
    ELSE
      v_delivery_charge := COALESCE(v_standard_delivery_fee, 50.00);
    END IF;
  ELSE
    v_delivery_charge := 0.00;
  END IF;

  v_total := v_calculated_subtotal + v_delivery_charge;

  -- 6. Generate order numbers and secret view token
  v_new_order_number := public.generate_order_number();
  v_new_order_id := gen_random_uuid();
  v_view_token := gen_random_uuid()::text;

  -- 7. Insert into public.orders
  INSERT INTO public.orders (
    id,
    order_number,
    view_token,
    customer_name,
    mobile_number,
    order_type,
    table_number,
    delivery_address,
    landmark,
    delivery_instructions,
    special_instructions,
    status,
    payment_method,
    payment_status,
    payment_screenshot_url,
    utr_number,
    subtotal,
    delivery_charge,
    total,
    estimated_minutes,
    created_at,
    updated_at
  ) VALUES (
    v_new_order_id,
    v_new_order_number,
    v_view_token,
    v_customer_name,
    v_mobile_number,
    v_order_type,
    v_table_number,
    v_delivery_address,
    v_landmark,
    v_delivery_instructions,
    v_special_instructions,
    'pending',
    v_payment_method,
    v_payment_status,
    v_payment_screenshot_url,
    v_utr_number,
    v_calculated_subtotal,
    v_delivery_charge,
    v_total,
    25,
    now(),
    now()
  );

  -- 8. Insert Order Items
  FOR v_item IN SELECT * FROM jsonb_to_recordset(v_items) AS x(menu_item_id uuid, quantity int)
  LOOP
    SELECT name, price INTO v_menu_item FROM public.menu_items WHERE id = v_item.menu_item_id;

    INSERT INTO public.order_items (
      order_id,
      menu_item_id,
      item_name,
      price,
      quantity
    ) VALUES (
      v_new_order_id,
      v_item.menu_item_id,
      v_menu_item.name,
      v_menu_item.price,
      v_item.quantity
    );
  END LOOP;

  -- 9. Insert initial status history entry
  INSERT INTO public.order_status_history (
    order_id,
    old_status,
    new_status,
    changed_by,
    note
  ) VALUES (
    v_new_order_id,
    NULL,
    'pending',
    'customer',
    'Order placed via web application'
  );

  -- 10. Return result
  RETURN QUERY SELECT v_new_order_id, v_view_token, v_new_order_number;
END;
$$;

REVOKE ALL ON FUNCTION public.create_order_secure(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_order_secure(jsonb) TO anon, authenticated;

-- ==============================================================================
-- 7. SECURE ORDER RETRIEVAL RPC: get_order_by_token (SECURITY DEFINER)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.get_order_by_token(p_view_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_token text;
  v_order_row record;
  v_items jsonb;
  v_history jsonb;
  v_payment_settings jsonb;
BEGIN
  -- Strict input check: clean token must be a valid non-empty string
  v_clean_token := TRIM(COALESCE(p_view_token, ''));
  IF v_clean_token = '' OR LENGTH(v_clean_token) < 10 THEN
    RETURN NULL;
  END IF;

  -- STRICT LOOKUP: Match solely by secret view_token.
  -- Zero fallback to id::text or id UUID is allowed.
  SELECT *
  INTO v_order_row
  FROM public.orders
  WHERE view_token = v_clean_token
  LIMIT 1;

  IF NOT FOUND OR v_order_row.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Collect order items
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'menu_item_id', oi.menu_item_id,
    'item_name', oi.item_name,
    'unit_price', oi.price,
    'quantity', oi.quantity,
    'line_total', (oi.price * oi.quantity)
  )), '[]'::jsonb)
  INTO v_items
  FROM public.order_items oi
  WHERE oi.order_id = v_order_row.id;

  -- Collect status history (strictly for this specific order)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', osh.id,
    'old_status', osh.old_status,
    'new_status', osh.new_status,
    'changed_by', osh.changed_by,
    'note', osh.note,
    'created_at', osh.created_at
  ) ORDER BY osh.created_at ASC), '[]'::jsonb)
  INTO v_history
  FROM public.order_status_history osh
  WHERE osh.order_id = v_order_row.id;

  -- Cafe payment settings snapshot for tracking context
  SELECT to_jsonb(ps) INTO v_payment_settings
  FROM (
    SELECT upi_id, merchant_name, qr_image_url, delivery_charge 
    FROM public.cafe_payment_settings 
    WHERE id = 'global'
  ) ps;

  RETURN jsonb_build_object(
    'order', jsonb_build_object(
      'id', v_order_row.id,
      'order_number', v_order_row.order_number,
      'view_token', v_order_row.view_token,
      'customer_name', v_order_row.customer_name,
      'mobile_number', v_order_row.mobile_number,
      'order_type', v_order_row.order_type,
      'table_number', v_order_row.table_number,
      'delivery_address', v_order_row.delivery_address,
      'landmark', v_order_row.landmark,
      'delivery_instructions', v_order_row.delivery_instructions,
      'special_instructions', v_order_row.special_instructions,
      'status', v_order_row.status,
      'payment_method', v_order_row.payment_method,
      'payment_status', v_order_row.payment_status,
      'payment_screenshot_url', v_order_row.payment_screenshot_url,
      'utr_number', v_order_row.utr_number,
      'payment_rejection_reason', v_order_row.payment_rejection_reason,
      'payment_verified_at', v_order_row.payment_verified_at,
      'delivery_partner_name', v_order_row.delivery_partner_name,
      'delivery_partner_phone', v_order_row.delivery_partner_phone,
      'subtotal', v_order_row.subtotal,
      'delivery_charge', v_order_row.delivery_charge,
      'total', v_order_row.total,
      'estimated_minutes', v_order_row.estimated_minutes,
      'created_at', v_order_row.created_at,
      'updated_at', v_order_row.updated_at,
      'assigned_at', v_order_row.assigned_at,
      'delivered_at', v_order_row.delivered_at
    ),
    'items', v_items,
    'history', v_history,
    'payment_settings', v_payment_settings
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_order_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_by_token(text) TO anon, authenticated;

-- ==============================================================================
-- 8. ADMIN ORDER STATUS UPDATE RPC (SECURITY DEFINER)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.admin_update_order_status(
  p_order_id uuid,
  p_new_status text,
  p_note text DEFAULT NULL,
  p_estimated_minutes int DEFAULT NULL,
  p_delivery_partner_name text DEFAULT NULL,
  p_delivery_partner_phone text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_status text;
  v_clean_status text;
  v_clean_phone text;
  v_clean_name text;
  v_clean_note text;
  v_is_valid_transition boolean := false;
  v_updated_order public.orders;
  v_is_admin boolean := false;
BEGIN
  -- 1. Strictly verify caller is an authorized administrator
  IF (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
     OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    v_is_admin := true;
  END IF;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Unauthorized: only cafe administrators can update order status.';
  END IF;

  -- 2. Validate status argument
  v_clean_status := LOWER(TRIM(COALESCE(p_new_status, '')));
  IF v_clean_status NOT IN ('pending', 'confirmed', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'completed', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid order status: "%".', p_new_status;
  END IF;

  -- 3. Validate estimated_minutes range if provided
  IF p_estimated_minutes IS NOT NULL THEN
    IF p_estimated_minutes < 1 OR p_estimated_minutes > 300 THEN
      RAISE EXCEPTION 'estimated_minutes must be between 1 and 300 minutes (got %).', p_estimated_minutes;
    END IF;
  END IF;

  -- 4. Validate delivery partner phone format if provided
  v_clean_phone := NULLIF(REGEXP_REPLACE(COALESCE(p_delivery_partner_phone, ''), '\s+', '', 'g'), '');
  IF v_clean_phone IS NOT NULL AND v_clean_phone !~ '^[0-9]{10}$' THEN
    RAISE EXCEPTION 'Delivery partner phone must be a valid 10-digit number (got: "%").', p_delivery_partner_phone;
  END IF;

  v_clean_name := NULLIF(TRIM(COALESCE(p_delivery_partner_name, '')), '');
  v_clean_note := NULLIF(TRIM(COALESCE(p_note, '')), '');

  -- 5. Lock and retrieve current order status
  SELECT status INTO v_old_status FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found: %', p_order_id;
  END IF;

  -- 6. Enforce State Machine Transition Rules
  IF v_clean_status <> v_old_status THEN
    v_is_valid_transition := CASE
      WHEN v_old_status = 'pending' AND v_clean_status IN ('confirmed', 'accepted', 'rejected', 'cancelled') THEN true
      WHEN v_old_status IN ('confirmed', 'accepted') AND v_clean_status IN ('preparing', 'cancelled', 'rejected') THEN true
      WHEN v_old_status = 'preparing' AND v_clean_status IN ('ready', 'cancelled') THEN true
      WHEN v_old_status = 'ready' AND v_clean_status IN ('out_for_delivery', 'delivered', 'completed', 'cancelled') THEN true
      WHEN v_old_status = 'out_for_delivery' AND v_clean_status IN ('delivered', 'completed', 'cancelled') THEN true
      WHEN v_old_status IN ('delivered', 'completed', 'rejected', 'cancelled') THEN false -- Terminal states
      ELSE false
    END;

    IF NOT v_is_valid_transition THEN
      RAISE EXCEPTION 'Invalid order status transition from "%" to "%". Jumping states is not permitted.', v_old_status, v_clean_status;
    END IF;
  END IF;

  -- 7. Perform update
  UPDATE public.orders
  SET
    status = v_clean_status,
    estimated_minutes = COALESCE(p_estimated_minutes, estimated_minutes),
    delivery_partner_name = COALESCE(v_clean_name, delivery_partner_name),
    delivery_partner_phone = COALESCE(v_clean_phone, delivery_partner_phone),
    assigned_at = CASE WHEN v_clean_status = 'out_for_delivery' AND assigned_at IS NULL THEN now() ELSE assigned_at END,
    delivered_at = CASE WHEN v_clean_status IN ('delivered', 'completed') AND delivered_at IS NULL THEN now() ELSE delivered_at END,
    updated_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_updated_order;

  -- 8. Audit log in order_status_history
  INSERT INTO public.order_status_history (
    order_id,
    old_status,
    new_status,
    changed_by,
    note
  ) VALUES (
    p_order_id,
    v_old_status,
    v_clean_status,
    'admin',
    v_clean_note
  );

  RETURN v_updated_order;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_order_status(uuid, text, text, int, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_order_status(uuid, text, text, int, text, text) TO authenticated;

-- ==============================================================================
-- 9. ADMIN PAYMENT VERIFICATION RPC (SECURITY DEFINER)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.admin_verify_payment(
  p_order_id uuid,
  p_action text, -- 'verify' or 'reject'
  p_rejection_reason text DEFAULT NULL,
  p_utr_number text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders;
  v_is_admin boolean := false;
  v_new_payment_status text;
  v_effective_utr text;
  v_clean_reason text;
BEGIN
  -- 1. Strictly verify caller is an authorized administrator
  IF (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
     OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    v_is_admin := true;
  END IF;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Unauthorized: only cafe administrators can verify or reject payments.';
  END IF;

  -- 2. Validate action input
  IF p_action NOT IN ('verify', 'reject') THEN
    RAISE EXCEPTION 'Invalid payment action: %. Must be "verify" or "reject".', p_action;
  END IF;

  -- 3. Lock and retrieve the target order row
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found: %', p_order_id;
  END IF;

  -- 4. Prevent modifying already settled or verified payments
  IF v_order.payment_status IN ('verified', 'paid') THEN
    RAISE EXCEPTION 'Payment is already finalized as "%" and cannot be changed.', v_order.payment_status;
  END IF;

  -- 5. Process verification action
  IF p_action = 'verify' THEN
    IF v_order.payment_method = 'qr' THEN
      -- UPI verification allowed only when payment_status = 'verification_pending'
      IF v_order.payment_status <> 'verification_pending' THEN
        RAISE EXCEPTION 'UPI verification not allowed: order payment_status is "%", expected "verification_pending".', v_order.payment_status;
      END IF;

      -- Require a valid, non-empty 12-digit numeric UTR
      v_effective_utr := REGEXP_REPLACE(COALESCE(NULLIF(TRIM(p_utr_number), ''), NULLIF(TRIM(v_order.utr_number), ''), ''), '\s+', '', 'g');
      IF v_effective_utr !~ '^[0-9]{12}$' THEN
        RAISE EXCEPTION 'A valid 12-digit numeric UPI transaction reference (UTR) is required before approving UPI payment (received: "%").', v_effective_utr;
      END IF;

      v_new_payment_status := 'verified';

    ELSIF v_order.payment_method = 'cod' THEN
      -- COD settlement allowed only when payment_status = 'cod_pending'
      IF v_order.payment_status <> 'cod_pending' THEN
        RAISE EXCEPTION 'COD settlement not allowed: order payment_status is "%", expected "cod_pending".', v_order.payment_status;
      END IF;

      -- Explicit authorized staff confirmation settles COD to 'paid'
      v_new_payment_status := 'paid';
    ELSE
      RAISE EXCEPTION 'Unsupported payment method: %', v_order.payment_method;
    END IF;

    -- Update order payment state
    UPDATE public.orders
    SET
      payment_status = v_new_payment_status,
      utr_number = CASE WHEN v_new_payment_status = 'verified' THEN v_effective_utr ELSE utr_number END,
      payment_verified_at = now(),
      payment_verified_by = auth.uid(),
      payment_rejection_reason = NULL,
      updated_at = now()
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    -- Log payment verification in status history
    INSERT INTO public.order_status_history (
      order_id,
      old_status,
      new_status,
      changed_by,
      note
    ) VALUES (
      p_order_id,
      v_order.status,
      v_order.status,
      'admin',
      CASE
        WHEN v_new_payment_status = 'verified' THEN 'UPI payment verified by administrator (UTR: ' || v_effective_utr || ')'
        ELSE 'Cash payment confirmed collected by staff'
      END
    );

  -- 6. Process rejection action
  ELSIF p_action = 'reject' THEN
    -- Prevent repeated rejection
    IF v_order.payment_status = 'rejected' THEN
      RAISE EXCEPTION 'Payment is already marked as rejected.';
    END IF;

    -- Require a non-empty, clear rejection reason
    v_clean_reason := TRIM(COALESCE(p_rejection_reason, ''));
    IF LENGTH(v_clean_reason) < 3 THEN
      RAISE EXCEPTION 'A specific rejection reason (minimum 3 characters) is required when rejecting payment.';
    END IF;

    v_new_payment_status := 'rejected';

    UPDATE public.orders
    SET
      payment_status = v_new_payment_status,
      payment_rejection_reason = v_clean_reason,
      payment_verified_at = NULL,
      payment_verified_by = NULL,
      updated_at = now()
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    -- Log payment rejection in status history
    INSERT INTO public.order_status_history (
      order_id,
      old_status,
      new_status,
      changed_by,
      note
    ) VALUES (
      p_order_id,
      v_order.status,
      v_order.status,
      'admin',
      'Payment rejected by administrator: ' || v_clean_reason
    );
  END IF;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_verify_payment(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(uuid, text, text, text) TO authenticated;

-- ==============================================================================
-- 10. ADMIN RLS POLICIES FOR ORDERS AND ORDER_ITEMS (PII PROTECTION)
-- ==============================================================================
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

-- Drop obsolete public access policies to ensure customer PII is never exposed
DROP POLICY IF EXISTS "public_read_orders" ON public.orders;
DROP POLICY IF EXISTS "anon_read_orders" ON public.orders;
DROP POLICY IF EXISTS "public_read_order_items" ON public.order_items;
DROP POLICY IF EXISTS "anon_read_order_items" ON public.order_items;

-- Allow authenticated administrators to read and update orders directly
DROP POLICY IF EXISTS "admin_select_orders" ON public.orders;
CREATE POLICY "admin_select_orders" ON public.orders
  FOR SELECT
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  );

DROP POLICY IF EXISTS "admin_update_orders" ON public.orders;
CREATE POLICY "admin_update_orders" ON public.orders
  FOR UPDATE
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  )
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  );

DROP POLICY IF EXISTS "admin_select_order_items" ON public.order_items;
CREATE POLICY "admin_select_order_items" ON public.order_items
  FOR SELECT
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid())
  );

-- ==============================================================================
-- 11. REALTIME PUBLICATION REGISTRATION
-- ==============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'orders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'order_status_history'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.order_status_history;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'cafe_payment_settings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cafe_payment_settings;
  END IF;
END $$;
