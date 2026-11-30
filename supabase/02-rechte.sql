-- Trainingsplan-App · Zugriffsrechte für angemeldete Nutzer
-- Neue Supabase-Projekte geben Tabellen nicht automatisch frei.
-- Angemeldete Nutzer dürfen grundsätzlich zugreifen; WAS sie sehen,
-- regeln weiterhin die Regeln aus 01-datenbank.sql. Nicht angemeldete bekommen nichts.

grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.members, public.plans, public.comments, public.leaves, public.rooms, public.settings
  to authenticated;

grant execute on function public.my_member_id()                   to authenticated;
grant execute on function public.is_trainer()                     to authenticated;
grant execute on function public.team_names()                     to authenticated;
grant execute on function public.athlete_set_status(uuid, text)   to authenticated;

revoke execute on function public.team_names()                    from anon, public;
revoke execute on function public.athlete_set_status(uuid, text)  from anon, public;
