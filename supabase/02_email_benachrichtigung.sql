-- =====================================================================
-- Maschinenplaner – E-Mail an den Maschinenverantwortlichen
-- Erst ausführen, wenn 01_datenbank.sql gelaufen ist.
--
-- VORHER (einmalig, im SQL-Editor, Werte selbst eintragen):
--   select vault.create_secret('re_DEIN_RESEND_KEY', 'resend_api_key');
--   select vault.create_secret('Maschinenplaner <planer@deine-domain.at>', 'mail_absender');
-- =====================================================================

create extension if not exists pg_net;

create or replace function public.notify_machine_manager() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_key        text;
  v_from       text;
  v_machine    text;
  v_manager_id uuid;
  v_to         text;
  v_booker     text;
  v_phone      text;
  v_text       text;
begin
  select m.name, m.manager_id into v_machine, v_manager_id
    from public.machines m where m.id = new.machine_id;

  -- Kein Verantwortlicher, oder er bucht selbst: keine Mail
  if v_manager_id is null or v_manager_id = new.user_id or v_manager_id = new.created_by then
    return new;
  end if;

  select email into v_to from public.profiles where id = v_manager_id;
  select full_name, phone into v_booker, v_phone from public.profiles where id = new.user_id;
  if new.user_id is null then
    v_booker := new.guest_name || ' (ohne Konto)';
  end if;

  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'resend_api_key';
  select decrypted_secret into v_from from vault.decrypted_secrets where name = 'mail_absender';

  if v_key is null or v_from is null or coalesce(v_to, '') = '' then
    return new;
  end if;

  v_text := format(
    E'Hallo,\n\n%s hat die Maschine "%s" gebucht.\n\nVon: %s\nBis: %s%s%s\n\nDiese Nachricht wurde automatisch vom Maschinenplaner verschickt.',
    coalesce(nullif(v_booker, ''), 'Ein Mitglied'),
    v_machine,
    to_char(new.starts_at at time zone 'Europe/Vienna', 'DD.MM.YYYY HH24:MI'),
    to_char(new.ends_at   at time zone 'Europe/Vienna', 'DD.MM.YYYY HH24:MI'),
    case when coalesce(new.note, '') <> '' then E'\nNotiz: ' || new.note else '' end,
    case when coalesce(v_phone, '') <> '' then E'\nTelefon: ' || v_phone else '' end
  );

  perform net.http_post(
    url     := 'https://api.resend.com/emails',
    headers := jsonb_build_object(
                 'Authorization', 'Bearer ' || v_key,
                 'Content-Type',  'application/json'),
    body    := jsonb_build_object(
                 'from',    v_from,
                 'to',      jsonb_build_array(v_to),
                 'subject', 'Neue Buchung: ' || v_machine,
                 'text',    v_text)
  );

  return new;
exception when others then
  -- Ein Mail-Problem darf nie eine Buchung verhindern
  return new;
end $$;

drop trigger if exists bookings_notify on public.bookings;
create trigger bookings_notify
  after insert on public.bookings
  for each row execute function public.notify_machine_manager();
