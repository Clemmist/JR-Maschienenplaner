-- =====================================================================
-- Maschinenplaner – Zählerstände (Anfangs- und Endstand)
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Menge = Endstand - Anfangsstand. Die Maschine merkt sich den aktuellen Stand.
-- =====================================================================

alter table public.usage_entries add column if not exists start_reading numeric(12,2);
alter table public.usage_entries add column if not exists end_reading   numeric(12,2);
alter table public.machines add column if not exists meter_base    numeric(12,2);  -- vom Admin gesetzter Stand
alter table public.machines add column if not exists meter_reading numeric(12,2);  -- aktueller Stand (automatisch)

create or replace function public.usage_set_unit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_unit text;
begin
  select usage_unit into v_unit from public.machines where id = new.machine_id;
  if v_unit is null then
    raise exception 'Bei dieser Maschine werden keine Leistungen erfasst.' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' or new.machine_id is distinct from old.machine_id then
    new.unit := v_unit;
  end if;
  if new.start_reading is not null or new.end_reading is not null then
    if new.start_reading is null or new.end_reading is null then
      raise exception 'Bitte Anfangs- und Endstand angeben.' using errcode = 'check_violation';
    end if;
    if new.end_reading <= new.start_reading then
      raise exception 'Der Endstand muss größer als der Anfangsstand sein.' using errcode = 'check_violation';
    end if;
    new.amount := new.end_reading - new.start_reading;
  end if;
  return new;
end $$;

create or replace function public.machine_recalc_meter(p_machine bigint) returns void
language sql security definer set search_path = public as $$
  update public.machines m
     set meter_reading = nullif(greatest(
           coalesce(m.meter_base, 0),
           coalesce((select max(u.end_reading) from public.usage_entries u where u.machine_id = m.id), 0)
         ), 0)
   where m.id = p_machine
$$;
revoke execute on function public.machine_recalc_meter(bigint) from public, anon, authenticated;

create or replace function public.usage_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then perform public.machine_recalc_meter(new.machine_id); end if;
  if tg_op in ('UPDATE', 'DELETE') then perform public.machine_recalc_meter(old.machine_id); end if;
  return null;
end $$;
revoke execute on function public.usage_after_change() from public, anon, authenticated;

drop trigger if exists usage_meter_trigger on public.usage_entries;
create trigger usage_meter_trigger
  after insert or update or delete on public.usage_entries
  for each row execute function public.usage_after_change();

create or replace function public.machine_meter_base() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.meter_reading := nullif(greatest(
    coalesce(new.meter_base, 0),
    coalesce((select max(u.end_reading) from public.usage_entries u where u.machine_id = new.id), 0)
  ), 0);
  return new;
end $$;
revoke execute on function public.machine_meter_base() from public, anon, authenticated;

drop trigger if exists machine_meter_trigger on public.machines;
create trigger machine_meter_trigger
  before insert or update of meter_base on public.machines
  for each row execute function public.machine_meter_base();
