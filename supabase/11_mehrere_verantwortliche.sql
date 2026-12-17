-- =====================================================================
-- Maschinenplaner – mehrere Verantwortliche pro Maschine
-- Bereits in deinem Projekt eingespielt (15.12.2026).
-- Ersetzt die Spalte machines.manager_id durch die Tabelle machine_managers.
-- =====================================================================
create table if not exists public.machine_managers (
  machine_id  bigint not null references public.machines(id) on delete cascade,
  user_id     uuid   not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (machine_id, user_id)
);
create index if not exists machine_managers_user on public.machine_managers (user_id);
insert into public.machine_managers (machine_id, user_id)
select id, manager_id from public.machines where manager_id is not null on conflict do nothing;

alter table public.machine_managers enable row level security;
drop policy if exists "managers_select" on public.machine_managers;
create policy "managers_select" on public.machine_managers for select to authenticated using (private.is_member());
drop policy if exists "managers_admin" on public.machine_managers;
create policy "managers_admin" on public.machine_managers for all to authenticated
  using (private.is_admin()) with check (private.is_admin());

create or replace function private.is_manager(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.machine_managers where machine_id = p_machine and user_id = auth.uid())
$$;
revoke execute on function private.is_manager(bigint) from public, anon;
grant execute on function private.is_manager(bigint) to authenticated;

create or replace function private.can_use(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_member() and (
    private.is_admin() or private.is_manager(p_machine)
    or exists (select 1 from public.machine_access a where a.machine_id = p_machine and a.user_id = auth.uid())
  )
$$;
create or replace function private.can_book_for_others(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_member() and (private.is_admin() or private.is_manager(p_machine))
$$;

drop policy if exists "usage_select" on public.usage_entries;
create policy "usage_select" on public.usage_entries for select to authenticated
  using (private.is_member() and (private.is_admin() or user_id = auth.uid() or created_by = auth.uid() or private.is_manager(machine_id)));
drop policy if exists "usage_update" on public.usage_entries;
create policy "usage_update" on public.usage_entries for update to authenticated
  using (private.is_member() and (private.is_admin() or created_by = auth.uid() or private.is_manager(machine_id)))
  with check (private.can_use(machine_id));
drop policy if exists "usage_delete" on public.usage_entries;
create policy "usage_delete" on public.usage_entries for delete to authenticated
  using (private.is_member() and (private.is_admin() or created_by = auth.uid() or private.is_manager(machine_id)));

create or replace function public.bookings_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_machine text; v_for text; v_body text; r record;
begin
  select name into v_machine from public.machines where id = new.machine_id;
  v_for := case when new.user_id is not null then private.person(new.user_id) else new.guest_name || ' (ohne Konto)' end;
  v_body := v_for || ': ' || private.fmt_dt(new.starts_at) || ' – ' || private.fmt_dt(new.ends_at);
  if new.created_by is distinct from new.user_id then
    v_body := v_body || ' (eingetragen von ' || coalesce(private.person(new.created_by), 'jemandem') || ')';
  end if;
  if new.note is not null and btrim(new.note) <> '' then v_body := v_body || ' – ' || new.note; end if;
  for r in
    select distinct uid from (
      select user_id as uid from public.machine_managers where machine_id = new.machine_id
      union select id from public.profiles where role = 'admin'
      union select new.user_id
    ) x where uid is not null and uid is distinct from new.created_by
  loop
    perform private.notify(r.uid, 'Neue Buchung: ' || v_machine, v_body, '/?tab=kalender');
  end loop;
  return null;
exception when others then return null;
end $$;

create or replace function public.admin_delete_user(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if not private.is_admin() then
    raise exception 'Nur der Administrator darf Konten löschen.' using errcode = 'insufficient_privilege';
  end if;
  if p_id = auth.uid() then
    raise exception 'Du kannst dein eigenes Konto nicht löschen.' using errcode = 'check_violation';
  end if;
  select coalesce(nullif(full_name, ''), email, 'Gelöschtes Konto') into v_name from public.profiles where id = p_id;
  if v_name is null then raise exception 'Konto nicht gefunden.' using errcode = 'no_data_found'; end if;
  perform set_config('app.usage_respond', 'on', true);
  update public.usage_entries set status = 'rejected', responded_at = now(), response_note = 'Konto gelöscht'
   where user_id = p_id and status = 'pending';
  perform set_config('app.usage_respond', 'off', true);
  update public.usage_entries set guest_name = v_name, user_id = null where user_id = p_id;
  update public.bookings      set guest_name = v_name, user_id = null where user_id = p_id;
  delete from auth.users where id = p_id;
end $$;

alter table public.machines drop column if exists manager_id;
