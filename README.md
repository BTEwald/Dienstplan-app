# Trainingsplan · SFG Ringen

Web-App, mit der Bundestrainer und Sportler den monatlichen Dienstplan abstimmen,
Urlaubsanträge (Bw-2050) stellen und die wöchentliche Zimmereinteilung ansehen.

- **Oberfläche:** `index.html` (eine Seite, ohne Build-Schritt)
- **Verbindung zur Datenbank:** `server.js` (Login per E-Mail-Link, Laden und Speichern)
- **Zugangsdaten:** `config.js`. Hier stehen nur die öffentliche Projekt-Adresse und der publishable Key.
- **Datenbank:** `supabase/*.sql`, in Nummernreihenfolge im Supabase SQL Editor ausführen
- **Mitteilungen:** `push.js` (Glocke, Anmelden fürs Handy), `sw.js` (zeigt Mitteilungen an) und die Edge Function `supabase/functions/push` (prüft und verschickt). Die Schlüssel dafür erzeugt die Funktion selbst; sie liegen nur in Supabase.
- **Urlaubsantrag als PDF:** `bwpdf.js` baut das Formular Bw-2050 als echte PDF-Datei (Scan + Text + Unterschrift, ohne Bibliothek). Genehmigte Anträge kann der Sportler speichern oder per „Teilen“ direkt als Mail-Anhang verschicken. Die Unterschrift zeichnet er einmal im Profil; sie liegt als Strichzüge in `members.extra.sig`.
- **Physio-Termine und Rollen:** `physio.js`. Der Physio (Rolle `physio`) trägt freie Zeit ein, die App teilt sie in Termine (Tabelle `physio_slots`). Sportler und Greco-Sportler (Rolle `greco`, sehen nur Physio) buchen über `physio_book`/`physio_cancel`. Der Bundestrainer darf bei den Physio-Terminen alles, was der Physio darf (`supabase/10-physio-bundestrainer.sql`). Der Greco-Trainer (Rolle `viewer`) sieht alles wie der Bundestrainer, darf aber nichts ändern. Datenbank: `supabase/09-physio-und-gaeste.sql`.

## Datenschutz

In diesem Code stehen keine Namen, E-Mails oder Telefonnummern. Personen und Pläne
liegen in Supabase (Region Frankfurt). Zugriffsregeln in der Datenbank sorgen dafür, dass
- sich nur eingetragene E-Mails anmelden können,
- Sportler nur ihren eigenen Plan, Urlaub und ihr eigenes Profil sehen,
- nur der Bundestrainer Pläne ändert, Anträge entscheidet und Zimmer-PDFs hochlädt.

## Lokal testen

```
python3 -m http.server 8766
```
Danach http://localhost:8766 öffnen. Die Adresse muss in Supabase unter
Authentication → URL Configuration → Redirect URLs eingetragen sein.
