# JibLi-vraison backend setup

This branch starts the secure backend foundation for three separate interfaces:
- `/app/`: customer order creation and tracking
- `/admin/`: administrator operations
- `/livreur/`: courier's assigned jobs and QR scan

## Backend choice
Supabase (Postgres, Auth, Row Level Security and Edge Functions). The browser will use only the project's publishable key. Never put a Supabase secret/service-role key in HTML or JavaScript.

## Initial database migration
Apply `supabase/migrations/202612130001_initial_schema.sql` in the Supabase SQL Editor.

The migration creates:
- profiles with admin/courier roles
- orders and order event history
- row-level security so couriers can only read assigned orders
- no direct public order insert or status mutation

Order creation, customer tracking, QR validation and delivery completion must be server-side Edge Functions. QR codes should contain an opaque one-time token; store only its SHA-256 hash in the database. A scan must verify the assigned courier and current order state, then atomically mark the order delivered and append an audit event.

## First account bootstrap
1. Create the Supabase project.
2. Enable email/password authentication.
3. Create your own user in Supabase Auth.
4. After the migration, promote only that user to admin in SQL Editor:
   `update public.profiles set role = 'admin' where id = 'YOUR_AUTH_USER_UUID';`
5. Create courier accounts from the admin workflow; new accounts default to courier.
6. Keep the project URL and publishable key for frontend configuration. Never share the secret/service-role key.

## Important
This is a database/security foundation, not a live booking system yet. The current customer app remains unchanged until the backend is configured and the order flow is migrated and tested.
