-- =====================================================================
-- Maschinenplaner – Anmeldung mit Telefonnummer, E-Mail freiwillig
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Neue Konten melden sich intern mit <nummer>@telefon.invalid an (die Website
-- rechnet die Telefonnummer automatisch um). Angelegt werden sie über register_member() (siehe unten).
-- profiles.email ist nur noch Kontakt-Info (freiwillig).
-- =====================================================================
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  v_email := case
    when new.email like '%@telefon.invalid' then coalesce(nullif(btrim(new.raw_user_meta_data ->> 'contact_email'), ''), '')
    else coalesce(new.email, '')
  end;
  insert into public.profiles (id, full_name, email, phone)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''), v_email, nullif(new.raw_user_meta_data ->> 'phone', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create or replace function public.admin_reset_password(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_pw text;
begin
  if not private.is_admin() then
    raise exception 'Nur der Administrator darf Passwörter zurücksetzen.' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from auth.users where id = p_id) then
    raise exception 'Konto nicht gefunden.' using errcode = 'no_data_found';
  end if;
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz', 1 + floor(random() * 23)::int, 1), '') into v_pw from generate_series(1, 4);
  v_pw := v_pw || '-' || lpad(floor(random() * 10000)::int::text, 4, '0');
  update auth.users set encrypted_password = extensions.crypt(v_pw, extensions.gen_salt('bf')), updated_at = now() where id = p_id;
  return v_pw;
end $$;
revoke execute on function public.admin_reset_password(uuid) from public, anon;
grant execute on function public.admin_reset_password(uuid) to authenticated;

create or replace function public.protect_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not private.is_admin() then
    new.role := old.role;
  end if;
  new.id := old.id;
  return new;
end $$;

-- =====================================================================
-- Nachtrag 15.12.2026: Registrierung über eigene Funktion (ohne E-Mail-Versand)
-- Supabase lehnt "@telefon.invalid" bei signUp ab und würde mit eingeschalteter
-- E-Mail-Bestätigung Mails schicken (stark begrenzt). register_member() legt das
-- Konto direkt an (bestätigt, Rolle "pending" bis zur Freischaltung).
-- =====================================================================
create or replace function private.phone_key(p text) returns text
language plpgsql immutable set search_path = public as $$
declare raw text := btrim(coalesce(p, '')); d text;
begin
  d := regexp_replace(raw, '\D', '', 'g');
  if left(raw, 1) = '+' then return d; end if;
  if left(d, 2) = '00' then return substr(d, 3); end if;
  if left(d, 1) = '0' then return '43' || substr(d, 2); end if;
  return d;
end $$;

create or replace function public.register_member(p_name text, p_phone text, p_password text, p_email text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text := private.phone_key(p_phone);
  v_login text;
  v_uid uuid := gen_random_uuid();
  v_contact text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'Bitte deinen Namen angeben.' using errcode = 'check_violation';
  end if;
  if length(v_key) < 6 or btrim(p_phone) !~ '^[+0-9 ()/-]+$' then
    raise exception 'Bitte eine gültige Telefonnummer eingeben.' using errcode = 'check_violation';
  end if;
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'Das Passwort muss mindestens 8 Zeichen haben.' using errcode = 'check_violation';
  end if;
  if v_contact is not null and v_contact !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Die E-Mail-Adresse ist ungültig.' using errcode = 'check_violation';
  end if;
  if (select count(*) from auth.users where created_at > now() - interval '10 minutes') >= 200 then
    raise exception 'Gerade registrieren sich sehr viele – bitte in ein paar Minuten nochmal versuchen.' using errcode = 'check_violation';
  end if;
  v_login := v_key || '@telefon.invalid';
  if exists (select 1 from auth.users where email = v_login)
     or exists (select 1 from public.profiles where private.phone_key(phone) = v_key) then
    raise exception 'Diese Telefonnummer ist bereits registriert. Bitte melde dich an.' using errcode = 'unique_violation';
  end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_login,
    extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}',
    jsonb_build_object('full_name', btrim(p_name), 'phone', btrim(p_phone), 'contact_email', coalesce(v_contact, '')),
    now(), now(), '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, identity_data, provider, provider_id, created_at, updated_at)
  values (gen_random_uuid(), v_uid, jsonb_build_object('sub', v_uid::text, 'email', v_login, 'email_verified', true),
          'email', v_uid::text, now(), now());
end $$;
revoke execute on function public.register_member(text, text, text, text) from public;
grant execute on function public.register_member(text, text, text, text) to anon, authenticated;
