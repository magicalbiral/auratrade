-- =============================================================================
-- Fexova-style Automatic BEP-20 Deposit System & Dual Notifications (User + Admin)
-- =============================================================================

-- 1. Add permanent deposit address tracking to customers
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS deposit_address text,
  ADD COLUMN IF NOT EXISTS unswept_credited_wei text NOT NULL DEFAULT '0';

CREATE INDEX IF NOT EXISTS idx_customers_deposit_address
  ON public.customers (lower(deposit_address))
  WHERE deposit_address IS NOT NULL;

-- 2. Dedicated server-only table storing per-user permanent EVM deposit wallets
--    RLS is enabled with NO client policies so private keys are strictly server-only (service_role).
CREATE TABLE IF NOT EXISTS public.user_deposit_wallets (
  address text PRIMARY KEY,
  user_id uuid NOT NULL,
  email text,
  private_key text NOT NULL,
  unswept_credited_wei text NOT NULL DEFAULT '0',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_deposit_wallets ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_user_deposit_wallets_user_id
  ON public.user_deposit_wallets (user_id);

DROP TRIGGER IF EXISTS trg_user_deposit_wallets_updated ON public.user_deposit_wallets;
CREATE TRIGGER trg_user_deposit_wallets_updated
  BEFORE UPDATE ON public.user_deposit_wallets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. User Notifications table (real-time bell + toast alerts when deposit credits)
CREATE TABLE IF NOT EXISTS public.user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  type text NOT NULL DEFAULT 'info',
  title text NOT NULL,
  message text NOT NULL,
  link text,
  is_read boolean NOT NULL DEFAULT false,
  meta jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users view own notifications" ON public.user_notifications;
CREATE POLICY "Users view own notifications"
  ON public.user_notifications
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users mark own notifications read" ON public.user_notifications;
CREATE POLICY "Users mark own notifications read"
  ON public.user_notifications
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Admins manage user notifications" ON public.user_notifications;
CREATE POLICY "Admins manage user notifications"
  ON public.user_notifications
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
  ON public.user_notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread
  ON public.user_notifications (user_id)
  WHERE is_read = false;

-- 4. Admin Notifications table (real-time bell + toast alerts for admin on every deposit)
CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL DEFAULT 'info',
  title text NOT NULL,
  message text NOT NULL,
  user_id uuid,
  user_email text,
  link text NOT NULL DEFAULT '/admin/operations',
  is_read boolean NOT NULL DEFAULT false,
  meta jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage admin notifications" ON public.admin_notifications;
CREATE POLICY "Admins manage admin notifications"
  ON public.admin_notifications
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_admin_notifications_created
  ON public.admin_notifications (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_notifications_unread
  ON public.admin_notifications (created_at DESC)
  WHERE is_read = false;

-- 5. Enable Supabase Realtime for both notification tables
ALTER TABLE public.user_notifications REPLICA IDENTITY FULL;
ALTER TABLE public.admin_notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.user_notifications;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_notifications;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
