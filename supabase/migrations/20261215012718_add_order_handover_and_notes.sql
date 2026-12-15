alter table public.orders
  add column if not exists handover_method text not null default 'Devant le bâtiment'
    check (handover_method in ('Devant le bâtiment','À votre porte')),
  add column if not exists notes text;
