-- =====================================================================
-- Maschinenplaner – Bestätigung von Leistungen, Benachrichtigungen, Push
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Die Edge Function dazu liegt in supabase/functions/send-push/index.ts
-- (deployt mit verify_jwt = false; sie prüft selbst den hook_secret).
-- =====================================================================

create extension if not exists pg_net with schema extensions;

-- 1) Bestätigung -------------------------------------------------------
alter table public.usage_entries add column if not exists status text not null default 'confirmed'
  check (status in ('pending', 'confirmed', 'rejected'));
alter table public.usage_entries add column if not exists responded_at timestamptz;
alter table public.usage_entries add column if not exists response_note text;

create or replace function public.usage_status_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.user_id is not null and new.user_id is distinct from new.created_by then
      new.status := 'pending';
      if coalesce(btrim(new.note), '') = '' then
        raise exception 'Bitte einen Grund angeben, wenn du für jemand anderen einträgst.' using errcode = 'check_violation';
      end if;
    else
      new.status := 'confirmed';
    end if;
    new.responded_at := null;
    new.response_note := null;
  elsif coalesce(current_setting('app.usage_respond', true), '') <> 'on' then
    new.status := old.status;
    new.responded_at := old.responded_at;
    new.response_note := old.response_note;
  end if;
  return new;
end $$;
revoke execute on function public.usage_status_guard() from public, anon, authenticated;
drop trigger if exists usage_status_trigger on public.usage_entries;
create trigger usage_status_trigger before insert or update on public.usage_entries
  for each row execute function public.usage_status_guard();

-- 2) Benachrichtigungen ------------------------------------------------
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  body text not null default '',
  url text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_user on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
drop policy if exists "notif_select" on public.notifications;
create policy "notif_select" on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists "notif_update" on public.notifications;
create policy "notif_update" on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "notif_delete" on public.notifications;
create policy "notif_delete" on public.notifications for delete to authenticated using (user_id = auth.uid());

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_sub_user on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push_select" on public.push_subscriptions;
create policy "push_select" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
drop policy if exists "push_delete" on public.push_subscriptions;
create policy "push_delete" on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());

create table if not exists private.app_config (
  id int primary key default 1 check (id = 1),
  hook_secret text not null default gen_random_uuid()::text
);
insert into private.app_config default values on conflict do nothing;
create table if not exists private.push_keys (
  id int primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null
);
revoke all on private.app_config, private.push_keys from public, anon, authenticated;

create or replace function public.get_push_public_key() returns text
language sql stable security definer set search_path = public as $$
  select public_key from private.push_keys where id = 1
$$;
revoke execute on function public.get_push_public_key() from public, anon;
grant execute on function public.get_push_public_key() to authenticated;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not private.is_member() then
    raise exception 'Nicht angemeldet.' using errcode = 'insufficient_privilege';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;
revoke execute on function public.save_push_subscription(text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;

create or replace function private.fmt_amount(p numeric, p_unit text) returns text
language sql immutable as $$
  select replace(rtrim(rtrim(p::text, '0'), '.'), '.', ',') || ' ' ||
         case p_unit when 'stunden' then 'Stunden' when 'fuhren' then 'Fuhren' else 'ha' end
$$;
create or replace function private.fmt_dt(p timestamptz) returns text
language sql immutable as $$ select to_char(p at time zone 'Europe/Vienna', 'DD.MM. HH24:MI') $$;
create or replace function private.person(p uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(full_name, ''), email, 'Jemand') from public.profiles where id = p
$$;
create or replace function private.notify(p_user uuid, p_title text, p_body text, p_url text) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, title, body, url)
  select p_user, p_title, coalesce(p_body, ''), p_url
  where p_user is not null
    and exists (select 1 from public.profiles where id = p_user and role in ('user', 'admin'))
$$;
revoke execute on function private.notify(uuid, text, text, text), private.person(uuid) from public, anon, authenticated;

create or replace function public.send_test_notification() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not private.is_member() then raise exception 'Nicht angemeldet.' using errcode = 'insufficient_privilege'; end if;
  perform private.notify(auth.uid(), 'Test 🚜', 'Benachrichtigungen funktionieren!', '/');
end $$;
revoke execute on function public.send_test_notification() from public, anon;
grant execute on function public.send_test_notification() to authenticated;

-- Neue Buchung -> Admins, Verantwortlicher, gebuchte Person (nicht an den, der eingetragen hat)
create or replace function public.bookings_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_machine text; v_mgr uuid; v_for text; v_body text; r record;
begin
  select name, manager_id into v_machine, v_mgr from public.machines where id = new.machine_id;
  v_for := case when new.user_id is not null then private.person(new.user_id) else new.guest_name || ' (ohne Konto)' end;
  v_body := v_for || ': ' || private.fmt_dt(new.starts_at) || ' – ' || private.fmt_dt(new.ends_at);
  if new.created_by is distinct from new.user_id then
    v_body := v_body || ' (eingetragen von ' || coalesce(private.person(new.created_by), 'jemandem') || ')';
  end if;
  if new.note is not null and btrim(new.note) <> '' then v_body := v_body || ' – ' || new.note; end if;
  for r in
    select distinct uid from (
      select v_mgr as uid
      union select id from public.profiles where role = 'admin'
      union select new.user_id
    ) x where uid is not null and uid is distinct from new.created_by
  loop
    perform private.notify(r.uid, 'Neue Buchung: ' || v_machine, v_body, '/?tab=kalender');
  end loop;
  return null;
exception when others then return null;
end $$;
revoke execute on function public.bookings_notify() from public, anon, authenticated;
drop trigger if exists bookings_notify_trigger on public.bookings;
create trigger bookings_notify_trigger after insert on public.bookings
  for each row execute function public.bookings_notify();

-- Leistung für jemand anderen -> Bitte bestätigen
create or replace function public.usage_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_machine text;
begin
  if new.status = 'pending' then
    select name into v_machine from public.machines where id = new.machine_id;
    perform private.notify(
      new.user_id,
      'Bitte bestätigen: ' || private.fmt_amount(new.amount, new.unit) || ' ' || v_machine,
      coalesce(private.person(new.created_by), 'Jemand') || ' möchte dir ' || private.fmt_amount(new.amount, new.unit)
        || ' (' || v_machine || ') einbuchen. Grund: ' || coalesce(new.note, '–'),
      '/?tab=leistungen');
  end if;
  return null;
exception when others then return null;
end $$;
revoke execute on function public.usage_notify() from public, anon, authenticated;
drop trigger if exists usage_notify_trigger on public.usage_entries;
create trigger usage_notify_trigger after insert on public.usage_entries
  for each row execute function public.usage_notify();

-- Bestätigen / Ablehnen (nur die Person, für die eingetragen wurde)
create or replace function public.respond_usage(p_id bigint, p_accept boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare e public.usage_entries; v_machine text;
begin
  select * into e from public.usage_entries where id = p_id;
  if e.id is null or e.user_id is distinct from auth.uid() or not private.is_member() then
    raise exception 'Dieser Eintrag kann von dir nicht bestätigt werden.' using errcode = 'insufficient_privilege';
  end if;
  if e.status <> 'pending' then
    raise exception 'Dieser Eintrag wurde bereits beantwortet.' using errcode = 'check_violation';
  end if;
  perform set_config('app.usage_respond', 'on', true);
  update public.usage_entries
     set status = case when p_accept then 'confirmed' else 'rejected' end,
         responded_at = now(),
         response_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_id;
  perform set_config('app.usage_respond', 'off', true);
  select name into v_machine from public.machines where id = e.machine_id;
  perform private.notify(
    e.created_by,
    coalesce(private.person(auth.uid()), 'Jemand') || case when p_accept then ' hat bestätigt' else ' hat abgelehnt' end,
    private.fmt_amount(e.amount, e.unit) || ' ' || v_machine
      || case when nullif(btrim(coalesce(p_note, '')), '') is not null then ' – ' || btrim(p_note) else '' end,
    '/?tab=leistungen');
end $$;
revoke execute on function public.respond_usage(bigint, boolean, text) from public, anon;
grant execute on function public.respond_usage(bigint, boolean, text) to authenticated;

-- 3) Neue Benachrichtigung -> Push über die Edge Function --------------
create or replace function public.notifications_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.push_subscriptions where user_id = new.user_id) then
    perform net.http_post(
      url     := 'https://zsylqbrfimuzovmpznjw.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object('Content-Type', 'application/json',
                   'x-hook-secret', (select hook_secret from private.app_config where id = 1)),
      body    := jsonb_build_object('id', new.id));
  end if;
  return null;
exception when others then return null;
end $$;
revoke execute on function public.notifications_push() from public, anon, authenticated;
drop trigger if exists notifications_push_trigger on public.notifications;
create trigger notifications_push_trigger after insert on public.notifications
  for each row execute function public.notifications_push();

alter function private.fmt_amount(numeric, text) set search_path = public;
alter function private.fmt_dt(timestamptz) set search_path = public;
