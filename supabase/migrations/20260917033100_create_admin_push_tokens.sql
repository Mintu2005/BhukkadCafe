/*
# Migration: Create Admin Push Tokens Table
# File: supabase/migrations/20260917033100_create_admin_push_tokens.sql

## Overview:
1. Creates `admin_push_tokens` table to store FCM device registration tokens for administrators.
2. Applies strict RLS:
   - Only verified admins can register, update, or view their device push tokens.
3. Automatically updates `updated_at` on token refresh.
*/

CREATE TABLE IF NOT EXISTS admin_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  token text UNIQUE NOT NULL,
  platform text NOT NULL DEFAULT 'android',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure RLS is active
ALTER TABLE admin_push_tokens ENABLE ROW LEVEL SECURITY;

-- 1.1 Admin-only full management policy
DROP POLICY IF EXISTS "admin_manage_push_tokens" ON admin_push_tokens;
CREATE POLICY "admin_manage_push_tokens" ON admin_push_tokens
  FOR ALL
  TO authenticated
  USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  )
  WITH CHECK (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    OR EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid())
  );

-- Automatic updated_at trigger
DROP TRIGGER IF EXISTS admin_push_tokens_updated_at ON admin_push_tokens;
CREATE TRIGGER admin_push_tokens_updated_at BEFORE UPDATE ON admin_push_tokens
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Performance index
CREATE INDEX IF NOT EXISTS idx_admin_push_tokens_user ON admin_push_tokens(user_id);
