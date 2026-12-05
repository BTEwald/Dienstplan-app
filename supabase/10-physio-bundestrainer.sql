-- Trainingsplan-App · Bundestrainer darf Physio-Termine ändern
-- Einmal im Supabase SQL Editor ausführen (Run).
-- Danach kann der Bundestrainer alles, was der Physio kann: freie Zeiten eintragen,
-- Anfragen bestätigen oder absagen, Termine entfernen. Der Greco-Trainer sieht weiter nur zu.

drop policy if exists "Bundestrainer verwaltet Physio-Termine" on public.physio_slots;
create policy "Bundestrainer verwaltet Physio-Termine" on public.physio_slots for all
  using (is_trainer()) with check (is_trainer());

-- Kontrolle: sollte 2 zeigen (Physio und Bundestrainer)
select count(*) as verwalter_regeln from pg_policies
 where tablename = 'physio_slots' and policyname in ('Physio verwaltet Termine', 'Bundestrainer verwaltet Physio-Termine');
