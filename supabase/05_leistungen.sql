-- =====================================================================
-- Maschinenplaner – Leistungen erfassen (Stunden / Fuhren / Hektar)
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Jedes Mitglied kann für sich oder andere Mitglieder (Lohndienst) eintragen.
-- =====================================================================

alter table public.machines add column if not exists usage_unit text
  check (usage_unit in ('stunden', 'fuhren', 'hektar'));

create table if not exists public.usage_entries (
  id          bigint generated always as identity primary key,
  machine_id  bigint not null references public.machines(id) on delete cascade,
  user_id     uuid references public.profiles(id) on delete cascade,
  guest_name  text,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  work_date   date not null default current_date,
  amount      numeric(10,2) not null check (amount > 0),
  unit        text not null check (unit in ('stunden', 'fuhren', 'hektar')),
  note        text,
  created_at  timestamptz not null default now(),
  constraint usage_who_check check (user_id is not null or coalesce(btrim(guest_name), '') <> '')
);
create index if not exists usage_user_date    on public.usage_entries (user_id, work_date);
create index if not exists usage_machine_date on public.usage_entries (machine_id, work_date);
create index if not exists usage_creator      on public.usage_entries (created_by);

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
  return new;
end $$;
revoke execute on function public.usage_set_unit() from public, anon, authenticated;

drop trigger if exists usage_unit_trigger on public.usage_entries;
create trigger usage_unit_trigger
  before insert or update on public.usage_entries
  for each row execute function public.usage_set_unit();

alter table public.usage_entries enable row level security;

drop policy if exists "usage_select" on public.usage_entries;
create policy "usage_select" on public.usage_entries for select to authenticated
  using (
    private.is_member() and (
      private.is_admin() or user_id = auth.uid() or created_by = auth.uid()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  );

drop policy if exists "usage_insert" on public.usage_entries;
create policy "usage_insert" on public.usage_entries for insert to authenticated
  with check (created_by = auth.uid() and private.can_use(machine_id));

drop policy if exists "usage_update" on public.usage_entries;
create policy "usage_update" on public.usage_entries for update to authenticated
  using (
    private.is_member() and (
      private.is_admin() or created_by = auth.uid()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  )
  with check (private.can_use(machine_id));

drop policy if exists "usage_delete" on public.usage_entries;
create policy "usage_delete" on public.usage_entries for delete to authenticated
  using (
    private.is_member() and (
      private.is_admin() or created_by = auth.uid()
      or exists (select 1 from public.machines m where m.id = machine_id and m.manager_id = auth.uid())
    )
  );

-- Wer Leistungen verrechnet bekommt, sieht den Namen der Maschine (darf sie aber nicht buchen)
create or replace function private.has_usage_on(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.usage_entries u where u.machine_id = p_machine and u.user_id = auth.uid())
$$;
revoke execute on function private.has_usage_on(bigint) from public, anon;
grant  execute on function private.has_usage_on(bigint) to authenticated;

drop policy if exists "machines_select_usage" on public.machines;
create policy "machines_select_usage" on public.machines for select to authenticated
  using (private.is_member() and private.has_usage_on(id));

-- Fuhren nur als ganze Zahl
alter table public.usage_entries drop constraint if exists usage_fuhren_whole;
alter table public.usage_entries add constraint usage_fuhren_whole
  check (unit <> 'fuhren' or amount = trunc(amount));
