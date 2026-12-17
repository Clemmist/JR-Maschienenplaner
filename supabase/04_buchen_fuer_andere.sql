-- =====================================================================
-- Maschinenplaner – Buchen für andere Personen
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Admin (alle Maschinen) und Verantwortliche (eigene Maschine) dürfen
-- für Mitglieder oder für Personen ohne Konto (guest_name) buchen.
-- =====================================================================

alter table public.bookings alter column user_id drop not null;
alter table public.bookings add column if not exists guest_name text;
alter table public.bookings add column if not exists created_by uuid
  references public.profiles(id) on delete set null default auth.uid();
update public.bookings set created_by = user_id where created_by is null;
alter table public.bookings drop constraint if exists bookings_who_check;
alter table public.bookings add constraint bookings_who_check
  check (user_id is not null or coalesce(btrim(guest_name), '') <> '');

create or replace function private.can_book_for_others(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_member() and (
    private.is_admin()
    or exists (select 1 from public.machines m where m.id = p_machine and m.manager_id = auth.uid())
  )
$$;
revoke execute on function private.can_book_for_others(bigint) from public, anon;
grant  execute on function private.can_book_for_others(bigint) to authenticated;

drop policy if exists "bookings_insert" on public.bookings;
create policy "bookings_insert" on public.bookings for insert to authenticated
  with check (
    created_by = auth.uid()
    and exists (select 1 from public.machines m where m.id = machine_id and m.active)
    and (
      (user_id = auth.uid() and private.can_use(machine_id))
      or private.can_book_for_others(machine_id)
    )
  );

drop policy if exists "bookings_update" on public.bookings;
create policy "bookings_update" on public.bookings for update to authenticated
  using (
    private.is_member() and (
      user_id = auth.uid() or created_by = auth.uid()
      or private.can_book_for_others(machine_id)
    )
  )
  with check (
    (user_id = auth.uid() and private.can_use(machine_id))
    or private.can_book_for_others(machine_id)
  );

drop policy if exists "bookings_delete" on public.bookings;
create policy "bookings_delete" on public.bookings for delete to authenticated
  using (
    private.is_member() and (
      user_id = auth.uid() or created_by = auth.uid()
      or private.can_book_for_others(machine_id)
    )
  );
