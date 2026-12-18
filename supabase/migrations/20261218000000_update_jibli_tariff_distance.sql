-- JibLi-vraison: remove the former 13 km pricing ceiling.
-- The approved tariff adds 2 DH for each billed kilometre beyond 10 km.
alter table public.orders
  drop constraint if exists orders_distance_km_check;
alter table public.orders
  add constraint orders_distance_km_check check (distance_km > 0);
