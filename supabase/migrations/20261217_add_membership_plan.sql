-- VIPREMIXESTOOLS: guardar el tipo de membresía para separar usuarios en el panel admin.
-- Los usuarios activos existentes quedan NULL y aparecerán en "Por clasificar".
alter table public.profiles
  add column if not exists membership_plan text;

alter table public.profiles
  drop constraint if exists profiles_membership_plan_check;

alter table public.profiles
  add constraint profiles_membership_plan_check
  check (
    membership_plan is null
    or membership_plan in ('monthly', '6m', '12m')
  );
