# Maschinenplaner – Anleitung

Online-Reservierung für gemeinsam genutzte Maschinen.

- **Administrator** (du): schaltet Mitglieder frei, legt Maschinen an und bestimmt die Verantwortlichen.
- **Maschinenverantwortliche**: buchen wie alle anderen. Zusätzlich sehen sie unter „Meine Maschinen“ alle Buchungen ihrer Maschine, dürfen dort Buchungen löschen und **bekommen bei jeder neuen Buchung eine E-Mail**.
- **Mitglieder**: buchen und stornieren ihre eigenen Buchungen.

Doppelbuchungen verhindert die Datenbank selbst. Zwei Leute können dieselbe Maschine also nie zur gleichen Zeit buchen.

---

## Einrichtung Schritt für Schritt

Plane dafür ungefähr 1 bis 2 Stunden ein. Bei jedem Schritt kannst du Claude um Hilfe bitten.

### 1. Supabase (Datenbank & Anmeldung) – ✅ erledigt
Das Projekt `zsylqbrfimuzovmpznjw` ("JR Maschinenplaner", Region eu-west-1, Irland) ist angelegt, alle SQL-Dateien 01–11 sind eingespielt, die Edge Function `send-push` ist deployt und `config.js` ist ausgefüllt. (Kopie des Flottenplaners, 17.12.2026)

### 2. GitHub (Ablage für den Code)
1. Auf **github.com** ein kostenloses Konto anlegen.
2. **New repository** wählen, als Namen `maschinenplaner` eintragen und die Option **Private** wählen.
3. **uploading an existing file** wählen, alle Dateien aus diesem Ordner hineinziehen und dann **Commit** klicken. Den Unterordner `supabase` kannst du mit hochladen.

### 3. Vercel (macht die Seite online erreichbar)
1. Auf **vercel.com** gehen und **Continue with GitHub** wählen.
2. **Add New → Project** wählen, das Repository `maschinenplaner` importieren und **Deploy** klicken. An den Einstellungen musst du nichts ändern.
3. Danach bekommst du eine Adresse wie `maschinenplaner.vercel.app`. Eine eigene Domain kannst du später unter *Settings → Domains* hinzufügen.
4. Diese Adresse in Supabase eintragen: **Authentication → URL Configuration**
   - Bei **Site URL** die Adresse deiner Seite eintragen.
   - Bei **Redirect URLs** dieselbe Adresse noch einmal hinzufügen.

Von jetzt an gilt: Jede Änderung auf GitHub wird von Vercel automatisch online gestellt.

### 4. Dich selbst zum Administrator machen
1. Auf deiner Seite **registrieren** und den Link in der Bestätigungs-Mail anklicken.
2. In Supabase im **SQL Editor** diesen Befehl ausführen, mit deiner E-Mail-Adresse:
   ```sql
   update public.profiles set role = 'admin' where email = 'deine@email.at';
   ```
3. Die Seite neu laden. Jetzt siehst du den Reiter **Verwaltung**.

### 5. Maschinen und Mitglieder
- Unter **Verwaltung → Maschinen** die Traktoren anlegen.
- Den Landwirten die Adresse der Seite schicken. Sie registrieren sich, und du schaltest sie unter **Verwaltung** frei.
- Bei jeder Maschine den **Verantwortlichen** auswählen. Er muss dafür schon freigeschaltet sein.

### 6. E-Mail-Benachrichtigungen (Resend)
1. Auf **resend.com** ein kostenloses Konto anlegen.
2. Unter **Domains** eure Domain hinzufügen und bestätigen. Dafür musst du ein paar Einträge beim Domain-Anbieter eintragen; Resend zeigt dir genau, welche.
   *Ohne eigene Domain verschickt Resend Mails nur an deine eigene Adresse. Zum Testen reicht das, für den echten Betrieb braucht es eine Domain.*
3. Unter **API Keys** einen Schlüssel erstellen. Er beginnt mit `re_`.
4. In Supabase im **SQL Editor** diese zwei Zeilen ausführen und dabei deine eigenen Werte eintragen:
   ```sql
   select vault.create_secret('re_DEIN_SCHLUESSEL', 'resend_api_key');
   select vault.create_secret('Maschinenplaner <planer@deine-domain.at>', 'mail_absender');
   ```
5. Danach den gesamten Inhalt von `supabase/02_email_benachrichtigung.sql` ausführen.
6. Empfohlen: Supabase so einstellen, dass auch die Registrierungs-Mails über Resend verschickt werden. Das geht unter **Authentication → Emails → SMTP Settings**, die Zugangsdaten findest du bei Resend unter „SMTP“. Ohne diese Einstellung darf Supabase nur sehr wenige Mails pro Stunde verschicken.

### 7. Impressum & Datenschutz
In `impressum.html` und `datenschutz.html` die Platzhalter in [eckigen Klammern] ausfüllen. Die Datenschutzerklärung ist nur eine Vorlage. Lass sie im Zweifel von jemandem prüfen, der sich damit auskennt, zum Beispiel über die Landwirtschaftskammer.

---

## Gut zu wissen
- **Kosten:** Supabase, Vercel, GitHub und Resend sind in den Gratis-Tarifen für eine kleine Gemeinschaft normalerweise ausreichend. Die genauen Grenzen ändern sich gelegentlich, deshalb im Zweifel auf den Seiten der Anbieter nachsehen. Eine eigene Domain kostet etwa 10 bis 20 € pro Jahr.
- **Pausiertes Projekt:** Supabase pausiert Gratis-Projekte, wenn sie längere Zeit nicht genutzt werden. Dann im Supabase-Dashboard auf **Restore** klicken.
- **Neues Passwort:** Über „Passwort vergessen?“ auf der Anmeldeseite kann jeder sein Passwort selbst zurücksetzen.

---

## Für die Weiterentwicklung (Technik)

Live-Adresse: https://jr-maschinenplaner.vercel.app (Vercel-Projekt `jr-maschinenplaner`), Supabase-Projekt `zsylqbrfimuzovmpznjw`.

**JR Maschinenplaner – Unterschied zur Vorlage (17.12.2026):** Die Reiter „Leistungen“ und „Auswertung“, die Felder „Leistungen erfassen“/„Zählerstand“ bei den Maschinen und die Bestätigungs-Abfrage sind in `app.js` ausgeblendet (Tabs entfernt, `checkPending()` kehrt sofort zurück). Datenbank und Code dafür sind noch vorhanden, lassen sich also wieder einschalten. Außerdem darf jedes freigeschaltete Mitglied alle Maschinen buchen: `supabase/12_alle_duerfen_buchen.sql` setzt `private.can_use()` auf `is_member()`, das Feld „Darf buchen“ in der Verwaltung ist ausgeblendet.

Dieser Abschnitt hilft Claude oder einem anderen Entwickler, sich schnell wieder einzulesen.

| Datei | Inhalt |
|---|---|
| `index.html` | Grundgerüst, lädt `config.js` und `app.js` |
| `config.js` | Supabase-URL, öffentlicher Schlüssel und Name der Gemeinschaft |
| `app.js` | gesamte Logik (Vanilla JS, `supabase-js` v2 über das CDN, kein Build-Schritt) |
| `style.css` | Aussehen, funktioniert auch am Handy |
| `supabase/01_datenbank.sql` | Tabellen, Rechte (RLS) und Doppelbuchungs-Sperre |
| `supabase/02_email_benachrichtigung.sql` | Trigger, der über `pg_net` und Resend eine Mail an den Verantwortlichen schickt |

**Datenmodell**
- `profiles`: id (= auth.users.id), full_name, email, phone, role (`pending` / `user` / `admin` / `blocked`)
- `machines`: id, name, description, active, usage_unit (`stunden` / `fuhren` / `hektar` oder leer), meter_base (vom Admin gesetzter Zählerstand), meter_reading (aktueller Stand, automatisch per Trigger)
- `bookings`: id, machine_id, user_id (für welches Mitglied, oder leer), guest_name (Person ohne Konto), created_by (wer eingetragen hat), starts_at, ends_at, note. Die Exclusion-Constraint `bookings_no_overlap` verhindert Überschneidungen.
- `usage_entries`: Leistungen (Stunden, Fuhren, Hektar) mit machine_id, user_id bzw. guest_name (für wen), created_by (wer eingetragen hat), work_date (= Tag der Abholung), pickup_at, return_at (Abholung/Rückstellung mit Uhrzeit), created_at, start_reading, end_reading, amount (= Ende − Anfang, per Trigger) und unit. Die Einheit wird per Trigger aus `machines.usage_unit` übernommen (`supabase/05_leistungen.sql`, `06_zaehlerstaende.sql`, `07_abholung_rueckgabe.sql`).
- `machine_managers`: machine_id, user_id – Verantwortliche (mehrere pro Maschine möglich, `supabase/11_mehrere_verantwortliche.sql`). Prüfung in RLS über `private.is_manager()`.
- `machine_access`: machine_id, user_id. Hier steht, wer welche Maschine buchen darf (`supabase/03_maschinen_freigaben.sql`).

**Rechte (RLS)**
- Maschinen und Buchungen sehen: nur wer die Maschine nutzen darf (`private.can_use()`), also Admins, der Verantwortliche oder Mitglieder mit Freigabe.
- Buchen: Mitglieder nur für sich selbst und nur freigegebene, aktive Maschinen. Admins (alle Maschinen) und Verantwortliche (eigene Maschine) dürfen auch für andere Mitglieder oder Personen ohne Konto buchen (`supabase/04_buchen_fuer_andere.sql`).
- Buchungen ändern oder löschen: wer gebucht hat, der Verantwortliche der Maschine oder ein Admin.
- Maschinen verwalten und Rollen ändern: nur Admins. Der Trigger `protect_profile` verhindert, dass jemand seine eigene Rolle hochsetzt.

**Benachrichtigungen & Bestätigung** (`supabase/08_bestaetigung_benachrichtigungen.sql`)
- Trägt jemand für ein Mitglied eine Leistung ein, ist der Eintrag `pending` (Grund ist Pflicht). Nur das Mitglied selbst kann über `respond_usage()` bestätigen oder ablehnen. Summen zählen nur `confirmed`.
- `notifications`: Glocke in der App. Wird per Trigger befüllt (neue Buchung → Admins, Verantwortlicher, gebuchte Person; Leistung für jemand anderen → Bitte bestätigen; Antwort → an den Eintragenden).
- Push: Neue Zeile in `notifications` → `pg_net` ruft die Edge Function `send-push` auf (`supabase/functions/send-push`). VAPID-Schlüssel erzeugt die Funktion selbst (`private.push_keys`), der Aufruf ist mit `private.app_config.hook_secret` abgesichert. Abos pro Gerät in `push_subscriptions`.
- Web-App: `manifest.json`, `sw.js` (Service Worker), Icons. iPhone braucht „Zum Home-Bildschirm“ (iOS 16.4+).

**Anmeldung** (`supabase/10_anmeldung_telefon.sql`)
- Registrierung über `register_member()` (ohne E-Mail-Versand, daher keine Mail-Grenze). Anmeldung mit Telefonnummer + Passwort; intern lautet die Anmeldeadresse `<nummer>@telefon.invalid` (Nummer normalisiert, 0664… → 43664…). E-Mail ist freiwillig und steht nur im Profil.
- Ältere Konten melden sich weiter mit ihrer E-Mail an.
- Passwort vergessen: Admin erzeugt in der Verwaltung ein neues (`admin_reset_password()`), jeder kann es unter „Mein Bereich“ ändern.

**Ideen für später:** Abrechnung pro Stunde oder Hektar, Wartungs- und Schadensmeldungen, Tankprotokoll, Erinnerungs-Mail am Vortag, weitere Geräte wie Anhänger oder Mähwerk.

**Auswertung (nur Admin):** Reiter „Auswertung“ – Zeitraum wählen, Summen pro Maschine und Person (nur bestätigte Einträge). PDF-Export im Browser mit jsPDF + jspdf-autotable (werden erst beim Klick vom CDN geladen): eine PDF pro Maschine oder eine für alle (Übersicht + je Maschine eine Seite mit allen Fahrten).
