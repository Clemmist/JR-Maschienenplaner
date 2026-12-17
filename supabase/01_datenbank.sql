-- =====================================================================
-- Maschinenplaner – Datenbank
-- Bereits in deinem Projekt eingespielt (14.12.2026). Nur für ein neues Projekt erneut ausführen.
-- =====================================================================

create extension if not exists btree_gist with schema extensions;
create schema if not exists private;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------

-- Mitglieder (wird bei jeder Registrierung automatisch angelegt)
-- role: pending = wartet auf Freischaltung, user = Nutzer,
--       admin = Hauptadministrator, blocked = gesperrt
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null default '',
  email       text not null default '',
  phone       text,
  role        text not null default 'pending'
              check (role in ('pending', 'user', 'admin', 'blocked')),
  created_at  timestamptz not null default now()
);

-- Maschinen; manager_id = Maschinenverantwortlicher
create table if not exists public.machines (
  id           bigint generated always as identity primary key,
  name         text not null,
  description  text,
  manager_id   uuid references public.profiles(id) on delete set null,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- Buchungen; die Sperre verhindert Überschneidungen pro Maschine
create table if not exists public.bookings (
  id          bigint generated always as identity primary key,
  machine_id  bigint not null references public.machines(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  note        text,
  created_at  timestamptz not null default now(),
  constraint bookings_time_check check (ends_at > starts_at),
  constraint bookings_no_overlap exclude using gist (
    machine_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
);

create index if not exists bookings_machine_time on public.bookings (machine_id, starts_at);
create index if not exists bookings_user_time    on public.bookings (user_id, starts_at);

-- ---------------------------------------------------------------------
-- Hilfsfunktionen für die Rechte
-- ---------------------------------------------------------------------

create or replace function private.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(private.my_role() = 'admin', false)
$$;

create or replace function private.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(private.my_role() in ('user', 'admin'), false)
$$;

revoke execute on function private.my_role(), private.is_admin(), private.is_member() from public, anon;
grant  execute on function private.my_role(), private.is_admin(), private.is_member() to authenticated;

-- ---------------------------------------------------------------------
-- Neues Mitglied: Profil automatisch anlegen
-- ---------------------------------------------------------------------

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, email, phone)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce(new.email, ''),
    nullif(new.raw_user_meta_data ->> 'phone', '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Nur Admins dürfen Rollen und E-Mail ändern.
-- (Im SQL-Editor ist auth.uid() leer – dort ist alles erlaubt.)
create or replace function public.protect_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not private.is_admin() then
    new.role  := old.role;
    new.email := old.email;
  end if;
  new.id := old.id;
  return new;
end $$;

drop trigger if exists profiles_protect on public.profiles;
create trigger profiles_protect
  before update on public.profiles
  for each row execute function public.protect_profile();

-- Trigger-Funktionen dürfen nicht direkt aufgerufen werden
revoke execute on function public.handle_new_user(), public.protect_profile() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Zugriffsrechte (Row Level Security)
-- ---------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.machines enable row level security;
alter table public.bookings enable row level security;

-- Mitglieder
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select to authenticated
  using (id = auth.uid() or private.is_member());

drop policy if exists "profiles_update" on public.profiles;
create policy "profiles_update" on public.profiles for update to authenticated
  using (id = auth.uid() or private.is_admin())
  with check (id = auth.uid() or private.is_admin());

-- Maschinen: alle Mitglieder sehen sie, nur Admins ändern sie
drop policy if exists "machines_select" on public.machines;
create policy "machines_select" on public.machines for select to authenticated
  using (private.is_member());

drop policy if exists "machines_admin" on public.machines;
create policy "machines_admin" on public.machines for all to authenticated
  using (private.is_admin()) with check (private.is_admin());

-- Buchungen
drop policy if exists "bookings_select" on public.bookings;
create policy "bookings_select" on public.bookings for select to authenticated
  using (private.is_member());

drop policy if exists "bookings_insert" on public.bookings;
create policy "bookings_insert" on public.bookings for insert to authenticated
  with check (
    private.is_member()
    and user_id = auth.uid()
    and exists (select 1 from public.machines m where m.id = machine_id and m.active)
  );

-- Ändern/Löschen: wer gebucht hat, der Maschinenverantwortliche oder ein Admin
drop policy if exists "bookings_update" on public.bookings;
create policy "bookings_update" on public.bookings for update to authenticated
  using (
    private.is_member() and (
      user_id = auth.uid() or private.is_admin()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  )
  with check (
    private.is_member() and (
      user_id = auth.uid() or private.is_admin()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  );

drop policy if exists "bookings_delete" on public.bookings;
create policy "bookings_delete" on public.bookings for delete to authenticated
  using (
    private.is_member() and (
      user_id = auth.uid() or private.is_admin()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  );
