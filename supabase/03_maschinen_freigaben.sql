-- =====================================================================
-- Maschinenplaner – Freigaben pro Maschine
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Mitglieder sehen und buchen nur Maschinen, die der Admin freigegeben hat.
-- Verantwortliche dürfen ihre eigene Maschine immer, Admins alle.
-- =====================================================================

create table if not exists public.machine_access (
  machine_id  bigint not null references public.machines(id) on delete cascade,
  user_id     uuid   not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (machine_id, user_id)
);
create index if not exists machine_access_user on public.machine_access (user_id);
alter table public.machine_access enable row level security;

drop policy if exists "access_select" on public.machine_access;
create policy "access_select" on public.machine_access for select to authenticated
  using (private.is_admin() or user_id = auth.uid());

drop policy if exists "access_admin" on public.machine_access;
create policy "access_admin" on public.machine_access for all to authenticated
  using (private.is_admin()) with check (private.is_admin());

create or replace function private.can_use(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_member() and (
    private.is_admin()
    or exists (select 1 from public.machines m where m.id = p_machine and m.manager_id = auth.uid())
    or exists (select 1 from public.machine_access a where a.machine_id = p_machine and a.user_id = auth.uid())
  )
$$;
revoke execute on function private.can_use(bigint) from public, anon;
grant  execute on function private.can_use(bigint) to authenticated;

drop policy if exists "machines_select" on public.machines;
create policy "machines_select" on public.machines for select to authenticated
  using (private.can_use(id));

drop policy if exists "bookings_select" on public.bookings;
create policy "bookings_select" on public.bookings for select to authenticated
  using (private.can_use(machine_id));

drop policy if exists "bookings_insert" on public.bookings;
create policy "bookings_insert" on public.bookings for insert to authenticated
  with check (
    private.can_use(machine_id)
    and user_id = auth.uid()
    and exists (select 1 from public.machines m where m.id = machine_id and m.active)
  );
