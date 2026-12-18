-- JibLi-vraison: secure backend foundation
-- Apply in Supabase SQL Editor. Public clients must create/track orders through Edge Functions,
-- never by writing directly to these tables with an anon/publishable key.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'courier' check (role in ('admin','courier')),
  display_name text not null default '',
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique,
  status text not null default 'new'
    check (status in ('new','confirmed','refused','assigned','in_delivery','delivered','cancelled')),
  sender_name text not null,
  sender_phone text not null,
  receiver_name text not null,
  receiver_phone text not null,
  pickup_label text not null,
  pickup_lat double precision,
  pickup_lng double precision,
  destination_label text not null,
  destination_lat double precision,
  destination_lng double precision,
  parcel_category text not null,
  parcel_description text not null,
  parcel_declared_legal boolean not null default false,
  terms_accepted boolean not null default false,
  distance_km numeric(7,2) not null check (distance_km > 0 and distance_km <= 13),
  price_mad numeric(8,2) not null check (price_mad >= 0),
  assigned_courier_id uuid references public.profiles(id),
  client_tracking_token_hash text not null unique,
  qr_token_hash text not null unique,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  assigned_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz
);

create table if not exists public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  actor_user_id uuid references public.profiles(id),
  event_type text not null,
  old_status text,
  new_status text,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists orders_status_created_idx on public.orders(status, created_at desc);
create index if not exists orders_courier_status_idx on public.orders(assigned_courier_id, status);
create index if not exists order_events_order_created_idx on public.order_events(order_id, created_at desc);

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin' and p.active = true
  );
$$;

create or replace function private.is_assigned_courier(target_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.orders o
    join public.profiles p on p.id = o.assigned_courier_id
    where o.id = target_order_id
      and o.assigned_courier_id = (select auth.uid())
      and p.role = 'courier' and p.active = true
  );
$$;

revoke all on function private.is_admin() from public;
revoke all on function private.is_assigned_courier(uuid) from public;
grant execute on function private.is_admin() to authenticated;
grant execute on function private.is_assigned_courier(uuid) to authenticated;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, role, display_name)
  values (
    new.id,
    'courier',
    coalesce(new.raw_user_meta_data ->> 'display_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_jibli on auth.users;
create trigger on_auth_user_created_jibli
after insert on auth.users
for each row execute procedure public.handle_new_auth_user();

alter table public.profiles enable row level security;
alter table public.orders enable row level security;
alter table public.order_events enable row level security;

drop policy if exists "profile_read_self_or_admin" on public.profiles;
create policy "profile_read_self_or_admin"
on public.profiles for select to authenticated
using (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists "admin_manage_profiles" on public.profiles;
create policy "admin_manage_profiles"
on public.profiles for all to authenticated
using ((select private.is_admin()))
with check ((select private.is_admin()));

drop policy if exists "admin_manage_orders" on public.orders;
create policy "admin_manage_orders"
on public.orders for all to authenticated
using ((select private.is_admin()))
with check ((select private.is_admin()));

drop policy if exists "courier_read_assigned_orders" on public.orders;
create policy "courier_read_assigned_orders"
on public.orders for select to authenticated
using ((select private.is_assigned_courier(id)));

drop policy if exists "admin_read_order_events" on public.order_events;
create policy "admin_read_order_events"
on public.order_events for select to authenticated
using ((select private.is_admin()));

drop policy if exists "courier_read_assigned_order_events" on public.order_events;
create policy "courier_read_assigned_order_events"
on public.order_events for select to authenticated
using ((select private.is_assigned_courier(order_id)));

-- No direct anon/authenticated INSERT on orders or order_events.
-- Order creation, customer tracking, QR verification and delivery completion
-- will be implemented as server-side Edge Functions with validation and audit events.
