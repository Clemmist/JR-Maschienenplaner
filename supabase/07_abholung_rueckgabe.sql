-- =====================================================================
-- Maschinenplaner – Abhol- und Rückgabedatum bei Leistungen
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- created_at (wann eingetragen) wird seit Beginn automatisch gespeichert.
-- =====================================================================

alter table public.usage_entries add column if not exists pickup_date date;
alter table public.usage_entries add column if not exists return_date date;
update public.usage_entries set pickup_date = work_date where pickup_date is null;
update public.usage_entries set return_date = work_date where return_date is null;
alter table public.usage_entries drop constraint if exists usage_dates_check;
alter table public.usage_entries add constraint usage_dates_check
  check (return_date is null or pickup_date is null or return_date >= pickup_date);

-- work_date (für die Jahresauswertung) = Abholdatum
create or replace function public.usage_set_work_date() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.pickup_date is not null then new.work_date := new.pickup_date; end if;
  return new;
end $$;
revoke execute on function public.usage_set_work_date() from public, anon, authenticated;

drop trigger if exists usage_work_date_trigger on public.usage_entries;
create trigger usage_work_date_trigger
  before insert or update on public.usage_entries
  for each row execute function public.usage_set_work_date();

-- Nachtrag: mit Uhrzeit (pickup_at / return_at als timestamptz)
alter table public.usage_entries drop constraint if exists usage_dates_check;
alter table public.usage_entries rename column pickup_date to pickup_at;
alter table public.usage_entries rename column return_date to return_at;
alter table public.usage_entries alter column pickup_at type timestamptz using (pickup_at::timestamp at time zone 'Europe/Vienna');
alter table public.usage_entries alter column return_at type timestamptz using (return_at::timestamp at time zone 'Europe/Vienna');
alter table public.usage_entries add constraint usage_dates_check
  check (return_at is null or pickup_at is null or return_at >= pickup_at);

create or replace function public.usage_set_work_date() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.pickup_at is not null then
    new.work_date := (new.pickup_at at time zone 'Europe/Vienna')::date;
  end if;
  return new;
end $$;
