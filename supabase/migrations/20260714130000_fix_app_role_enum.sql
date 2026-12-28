-- Extend app_role in place so existing policies and functions retain their type dependencies.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'super_admin';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'device_user_admin';
