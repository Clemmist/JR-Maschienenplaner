-- =====================================================================
-- JR Maschinenplaner – jedes Mitglied darf alle Maschinen buchen
-- Eingespielt am 17.12.2026. Ersetzt die Freigaben pro Maschine (03):
-- jedes freigeschaltete Mitglied sieht und bucht alle aktiven Maschinen.
-- Die Tabelle machine_access bleibt bestehen, wird aber nicht mehr geprüft.
-- =====================================================================
create or replace function private.can_use(p_machine bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_member()
$$;
