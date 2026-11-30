-- Trainingsplan-App · Korrektur: Änderungen direkt im Supabase-Dashboard erlauben
-- (Die Sperre soll nur Sportler in der App betreffen, nicht den Admin im Dashboard.)

create or replace function public.guard_member_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not is_trainer() then
    if new.email is distinct from old.email or new.role is distinct from old.role
       or new.user_id is distinct from old.user_id or new.active is distinct from old.active
       or new.room_member is distinct from old.room_member or new.sort is distinct from old.sort then
      raise exception 'Nur der Bundestrainer darf das ändern.';
    end if;
  end if;
  return new;
end $$;
