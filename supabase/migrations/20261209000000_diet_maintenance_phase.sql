-- Allow a third diet phase: maintenance (hold weight).
alter table public.diet_settings drop constraint if exists diet_settings_phase_check;
alter table public.diet_settings
  add constraint diet_settings_phase_check
  check (phase in ('cut', 'bulk', 'maintenance'));
