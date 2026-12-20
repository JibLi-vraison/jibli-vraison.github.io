alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check check (status in ('new','confirmed','refused','assigned','to_pickup','in_delivery','delivered','cancelled'));
