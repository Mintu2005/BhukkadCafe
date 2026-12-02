/*
# Migration: Create Cafe Settings and Enforce Orders Open/Closed Status
# File: supabase/migrations/20260917033000_create_cafe_settings_and_enforce_orders.sql

## Overview:
1. Creates `cafe_settings` table to store the global cafe ordering status (`is_open`).
2. Primary Key + CHECK constraint (id = 'global') guarantees at most one global row can ever exist.
3. Explicit initial INSERT ensures the table starts with the active global row.
4. RLS policies:
   - Public read (anon + authenticated) so customers can view current status.
   - Admin-only UPDATE/INSERT/DELETE (requires admin role via app_metadata or public.admins table).
5. Adds `cafe_settings` to `supabase_realtime` publication for instant customer updates without page refresh.
6. Creates a `BEFORE INSERT` trigger on `orders` to enforce cafe status at the database layer.
   If is_open = false, order insertion is rejected and transaction rolls back.
*/

-- ==============================================================================
-- 1. CAFE_SETTINGS TABLE
-- ==============================================================================
CREATE TABLE IF NOT EXISTS cafe_settings (
  id text PRIMARY KEY DEFAULT 'global',
  is_open boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id),
  CONSTRAINT single_cafe_settings_row CHECK (id = 'global')
);

-- Ensure RLS is active
ALTER TABLE cafe_settings ENABLE ROW LEVEL SECURITY;

-- 1.1 Public Read Policy: Customers and admins can read current status
DROP POLICY IF EXISTS "public_read_cafe_settings" ON cafe_settings;
CREATE POLICY "public_read_cafe_settings" ON cafe_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- 1.2 Admin-only UPDATE Policy
DROP POLICY IF EXISTS "admin_update_cafe_settings" ON cafe_settings;
CREATE POLICY "admin_update_cafe_settings" ON cafe_settings
  FOR UPDATE
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  )
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  );

-- 1.3 Admin-only INSERT Policy
DROP POLICY IF EXISTS "admin_insert_cafe_settings" ON cafe_settings;
CREATE POLICY "admin_insert_cafe_settings" ON cafe_settings
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  );

-- 1.4 Admin-only DELETE Policy
DROP POLICY IF EXISTS "admin_delete_cafe_settings" ON cafe_settings;
CREATE POLICY "admin_delete_cafe_settings" ON cafe_settings
  FOR DELETE
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  );

-- Automatic updated_at trigger for cafe_settings
DROP TRIGGER IF EXISTS cafe_settings_updated_at ON cafe_settings;
CREATE TRIGGER cafe_settings_updated_at BEFORE UPDATE ON cafe_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Seed initial global row to guarantee application starts with the active row
INSERT INTO cafe_settings (id, is_open, updated_at)
VALUES ('global', true, now())
ON CONFLICT (id) DO NOTHING;

-- Enable Supabase Realtime on cafe_settings table
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'cafe_settings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE cafe_settings;
  END IF;
END;
$$;

-- ==============================================================================
-- 2. SERVER-SIDE ORDER REJECTION TRIGGER
-- ==============================================================================
CREATE OR REPLACE FUNCTION check_cafe_is_open_before_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_is_open boolean;
BEGIN
  SELECT is_open INTO v_is_open
  FROM cafe_settings
  WHERE id = 'global'
  LIMIT 1;

  -- If setting exists and is_open is false, reject order creation immediately
  IF v_is_open IS NOT NULL AND v_is_open = false THEN
    RAISE EXCEPTION 'Bhukkad Cafe is currently closed and is not accepting orders.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_cafe_open ON orders;
CREATE TRIGGER trg_check_cafe_open
  BEFORE INSERT ON orders
  FOR EACH ROW
  EXECUTE FUNCTION check_cafe_is_open_before_order();
