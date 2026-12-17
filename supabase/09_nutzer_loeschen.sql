-- =====================================================================
-- Maschinenplaner – Admin kann Konten löschen
-- Bereits in deinem Projekt eingespielt (14.12.2026).
-- Buchungen und Leistungen bleiben als "Name (ohne Konto)" erhalten.
-- =====================================================================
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
  if v_name is null then
    raise exception 'Konto nicht gefunden.' using errcode = 'no_data_found';
  end if;
  perform set_config('app.usage_respond', 'on', true);
  update public.usage_entries
     set status = 'rejected', responded_at = now(), response_note = 'Konto gelöscht'
   where user_id = p_id and status = 'pending';
  perform set_config('app.usage_respond', 'off', true);
  update public.usage_entries set guest_name = v_name, user_id = null where user_id = p_id;
  update public.bookings      set guest_name = v_name, user_id = null where user_id = p_id;
  update public.machines      set manager_id = null where manager_id = p_id;
  delete from auth.users where id = p_id;
end $$;
revoke execute on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;
