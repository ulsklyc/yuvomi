# Datenschutz-Hinweise für Selfhoster (Yuvomi)

> **Stand: 06.08.2026** - Diese Hinweise sind eine technisch orientierte
> Hilfestellung für Betreiber. Prüfe die Aktualität von Angemessenheitsbeschlüssen
> und DPF-Listungen selbst (siehe Abschnitt „Quellen").

> Dieses Dokument richtet sich an **Betreiber, die Yuvomi in einer Umgebung
> einsetzen, die unter die DSGVO fällt** — also typischerweise an einen
> Wohnsitz, ein Unternehmen oder eine Organisation in der EU/EWR. Wenn du Yuvomi
> ausschließlich für dich selbst und deine Familie betreibst, ohne Daten Dritter
> zu verarbeiten, prüfe vorrangig den Abschnitt
> [„Haushaltsausnahme"](#4-haushaltsausnahme-art-2-abs-2-lit-c-dsgvo).
> Sobald du Daten **anderer Personen** (Mitbewohner, Familienmitglieder,
> Freunde, Kunden, Mitarbeitende …) verarbeitest **und/oder** die Instanz über
> rein-private Zwecke hinaus betreibst, gilt für dich die DSGVO in vollem
> Umfang. Du bist dann der **Verantwortliche** im Sinne von Art. 4 Nr. 7 DSGVO.

---

## Inhalt

1. [Wer ist Verantwortlicher?](#1-wer-ist-verantwortlicher)
2. [Externe Dienste, die Yuvomi kontaktiert](#2-externe-dienste-die-yuvomi-kontaktiert)
   - 2.1 [Open-Meteo (Wetter-Standard)](#21-open-meteo-wetter-standard)
   - 2.2 [OpenWeatherMap (Wetter-Optional)](#22-openweathermap-wetter-optional)
   - 2.3 [CalDAV/CardDAV-Sync](#23-caldavcarddav-sync)
   - 2.4 [OIDC-Provider (Single Sign-On)](#24-oidc-provider-single-sign-on)
   - 2.5 [WebDAV-Backup](#25-webdav-backup)
   - 2.6 [WebDAV-Dokumentspeicher](#26-webdav-dokumentspeicher)
   - 2.7 [Google-Drive-Dokumentspeicher](#27-google-drive-dokumentspeicher)
   - 2.8 [Abonnement-Integrationen](#28-abonnement-integrationen)
   - 2.9 [MCP-Endpoint (KI-/Agent-Zugriff)](#29-mcp-endpoint-ki-agent-zugriff)
   - 2.10 [Web Push & Benachrichtigungs-Kanäle](#210-web-push--benachrichtigungs-kanäle)
   - 2.11 [E-Mail-Versand (SMTP)](#211-e-mail-versand-smtp)
   - 2.12 [Versions-/Changelog-Abruf (GitHub)](#212-versions-changelog-abruf-github)
   - 2.13 [Rezept-Provider (Mealie / Tandoor)](#213-rezept-provider-mealie--tandoor)
   - 2.14 [DMS-Anbindung (Paperless-ngx / Papra)](#214-dms-anbindung-paperless-ngx--papra)
   - 2.15 [ICS-Kalender-Abos](#215-ics-kalender-abos)
   - 2.16 [Outlook-Push (Microsoft Graph)](#216-outlook-push-microsoft-graph)
   - 2.17 [Feiertage und Schulferien (OpenHolidays)](#217-feiertage-und-schulferien-openholidays)
   - 2.18 [Immich-Bildschirmschoner](#218-immich-bildschirmschoner)
   - 2.19 [Abfall-Modul: ICS-URL-Quellen](#219-abfall-modul-ics-url-quellen)
   - 2.20 [Gravatar (Profilbild-Import)](#220-gravatar-profilbild-import)
   - 2.21 [Rezept von einer Webseite](#221-rezept-von-einer-webseite)
3. [Logging und Speicherbegrenzung](#3-logging-und-speicherbegrenzung-art-5-abs-1-lit-e-dsgvo)
4. [Haushaltsausnahme](#4-haushaltsausnahme-art-2-abs-2-lit-c-dsgvo)
5. [Verarbeitungsverzeichnis-Vorlage (Art. 30 DSGVO)](#5-verarbeitungsverzeichnis-vorlage-art-30-dsgvo)
6. [Quellen](#6-quellen)

---

## 1. Wer ist Verantwortlicher?

Sobald die Haushaltsausnahme (Abschnitt 4) **nicht** greift, bist **du als
Betreiber** der Yuvomi-Instanz Verantwortlicher i. S. v. Art. 4 Nr. 7 DSGVO. Das
bedeutet u. a.:

- Du brauchst eine **Rechtsgrundlage** für jede Verarbeitung (typischerweise
  Art. 6 Abs. 1 lit. b „Vertrag", lit. f „berechtigtes Interesse" oder
  lit. a „Einwilligung").
- Du musst die Betroffenen nach **Art. 13/14 DSGVO** informieren
  (Datenschutzerklärung).
- Du musst ein **Verarbeitungsverzeichnis** nach Art. 30 DSGVO führen (Vorlage
  siehe Abschnitt 5).
- Bei jedem externen Dienst, der personenbezogene Daten in deinem Auftrag
  verarbeitet, brauchst du einen **Auftragsverarbeitungsvertrag (AVV)** nach
  Art. 28 DSGVO.
- Bei Übermittlung in **Drittländer** (außerhalb EWR) zusätzlich die
  Voraussetzungen nach Art. 44 ff. DSGVO (Angemessenheitsbeschluss, SCCs +
  Transfer Impact Assessment).

> **NIS2 (nur in bestimmten Sektoren):** Das NIS2UmsuCG ist seit 06.12.2025 in
> Kraft (BSI-Registrierungsfrist lief am 06.03.2026 ab). Für den normalen
> Familien-/Privatbetrieb ist es **nicht** einschlägig. Betreibst du die Instanz
> dagegen in einer **Einrichtung eines besonders wichtigen oder wichtigen
> Sektors** oberhalb der Größenschwellen, prüfe die NIS2-Registrierungs- und
> Meldepflichten eigenständig.

---

## 2. Externe Dienste, die Yuvomi kontaktiert

Die folgende Tabelle dokumentiert, **welche Komponenten der App vom Backend aus
welche externen Endpunkte kontaktieren** und welche Pflichten für dich als
Betreiber daraus resultieren.

| Dienst | Code-Stelle | Standard aktiv? | Drittland? | AVV nötig? |
|---|---|---|---|---|
| Open-Meteo | `server/routes/weather.js` | nein; nur wenn ein Standort hinterlegt ist (Einstellungen oder `WEATHER_LAT`/`WEATHER_LON`), dazu die Ortssuche beim Eintippen | CH — Angemessenheitsbeschluss | nein (siehe 2.1) |
| OpenWeatherMap | `server/routes/weather.js` | nur wenn `OPENWEATHER_API_KEY` gesetzt | UK — Angemessenheitsbeschluss | empfohlen (siehe 2.2) |
| CalDAV/CardDAV-Server | `server/services/caldav-sync.js`, `server/services/cardav-sync.js` | nur wenn Nutzer einen Sync konfiguriert | abhängig vom Provider | ja, bei kommerziellen Anbietern (siehe 2.3) |
| Google-Kalender-Sync (REST-API) | `server/services/google-calendar.js` | nur nach OAuth-Verbindung | USA/Google; DPF-Status prüfen | ja (siehe 2.3) |
| OIDC-Provider | `server/auth/routes/oidc.ts`, `server/services/oidc.js` | nur wenn konfiguriert | abhängig vom Provider | meistens ja (siehe 2.4) |
| WebDAV-Backup | `server/services/backup-webdav.js` | nur wenn konfiguriert | abhängig vom Provider | ja, bei kommerziellen Anbietern (siehe 2.5) |
| WebDAV-Dokumentspeicher | `server/services/document-storage.js` | nur wenn konfiguriert | abhängig vom Provider | ja, bei kommerziellen Anbietern (siehe 2.6) |
| Google-Drive-Dokumentspeicher | `server/services/google-drive-storage.js` | nur nach OAuth-Verbindung und expliziter Auswahl | USA/Google; DPF-Status prüfen | ja (siehe 2.7) |
| Abonnement-Integrationen | `server/services/subscription-*` | nur wenn konfiguriert/ausgelöst | abhängig von Fixer, der Website des Dienstes (Logo-Suche) und dem Benachrichtigungsziel | abhängig vom Provider (siehe 2.8) |
| MCP-Endpoint (KI-/Agent-Zugriff) | `server/index.js` (Mounts `/mcp`, `/oauth`), `server/mcp/*`, `server/oauth/*` | nein; nur wenn ein API-Token für einen MCP-Client erstellt wird **oder** ein Admin KI-Apps erlaubt und eine Person eine KI-App verbindet | **lokaler Client: nein** · Cloud-Client: abhängig vom Anbieter | lokaler Client: nein · Cloud-Client: ggf. gegenüber dem Anbieter (siehe 2.9) |
| Web Push | `server/services/push.js` | nur wenn ein Nutzer Push auf einem Gerät aktiviert | Push-Dienst des jeweiligen Browsers (Google/Apple/Mozilla) — USA möglich; Inhalte verschlüsselt | nein (siehe 2.10) |
| Benachrichtigungs-Kanäle (Gotify/ntfy/E-Mail …) | `server/services/notification-channels.js`, `server/services/notification-providers/` | nur wenn ein Admin einen Kanal konfiguriert | abhängig vom Ziel (meist selbst gehostet) | i. d. R. nein (siehe 2.10) |
| E-Mail-Versand (SMTP) | `server/services/email.js` | nur wenn SMTP konfiguriert | abhängig vom Provider | ja, bei kommerziellen Anbietern (siehe 2.11) |
| Versions-/Changelog-Abruf | `server/routes/changelog.js` | ja — beim Öffnen des Änderungsverlaufs bzw. der Versionsprüfung (30-Min-Server-Cache) | USA — GitHub/Microsoft, DPF | nein (siehe 2.12) |
| Rezept-Provider (Mealie/Tandoor) | `server/services/recipe-providers/` | nur wenn ein Recipe-Provider verbunden ist | i. d. R. selbst gehostet | i. d. R. nein (siehe 2.13) |
| DMS-Anbindung (Paperless-ngx/Papra) | `server/services/dms/` | nur wenn ein DMS verbunden ist | i. d. R. selbst gehostet | i. d. R. nein (siehe 2.14) |
| ICS-Kalender-Abos | `server/services/ics-subscription.js` | nur wenn ein Nutzer einen Feed abonniert | abhängig vom Feed-Anbieter | nein (siehe 2.15) |
| Outlook-Push (Microsoft Graph) | `server/services/outlook-calendar.js` | nur wenn alle `MS_*` gesetzt sind **und** ein Konto per OAuth verbunden wurde | USA/Microsoft; DPF-Status prüfen | für private Microsoft-Konten **nicht abschließbar** (siehe 2.16) |
| Feiertage/Schulferien (OpenHolidays) | `server/services/holidays.js` | Feiertage nur, wenn ein Admin ein Land wählt und eine Feiertags-Ebene aktiv ist; die Länderliste schon beim Öffnen der Kalender-Einstellungen | Anbieter-Standort selbst prüfen | nein (siehe 2.17) |
| Immich-Bildschirmschoner | `server/routes/screensaver.js` | nur wenn `IMMICH_URL` und `IMMICH_API_KEY` gesetzt oder unter Einstellungen → Haushalt → Fotos und Wetter → Immich eingetragen sind | i. d. R. selbst gehostet | i. d. R. nein (siehe 2.18) |
| Abfall-Modul: ICS-URL-Quellen | `server/services/waste-url-source.js` | nur wenn im Abfall-Modul eine ICS-URL als Quelle abonniert wird | abhängig vom Feed-Anbieter | nein (siehe 2.19) |
| Gravatar (Profilbild-Import) | `server/services/gravatar.js` | nein; ab Werk aus. Nur wenn `GRAVATAR_BASE_URL` gesetzt ist UND ein Haushaltsmitglied unter Einstellungen → Konto → „Gravatar verwenden" klickt | USA (Automattic) bzw. der gewählte Spiegel; DPF-Status prüfen | nein (siehe 2.20) |
| Rezept von einer Webseite | `server/services/recipe-url-import.js` | nur wenn ein Haushaltsmitglied im Dialog „Neues Rezept" eine Adresse eingibt und „Importieren" drückt | abhängig von der eingegebenen Webseite | nein (siehe 2.21) |
| Erweiterungsmodule aus GitHub | `server/services/module-github.js` | nein; nur wenn `MODULES_ALLOW_WEB_INSTALL=true` gesetzt ist **und** ein Admin ein Modul per GitHub-Adresse installiert | USA - GitHub/Microsoft; DPF-Status prüfen | nein (keine Nutzerdaten; übertragen werden Server-IP, Repository-Adresse und User-Agent mit der installierten Yuvomi-Version) |

### 2.1 Open-Meteo (Wetter-Standard)

- **Betreiber:** Open-Meteo (Bruno Ledergerber), Schweiz.
- **Was wird übertragen:** für die Vorhersage die Geo-Koordinaten des
  hinterlegten Standorts, für die Ortssuche der eingegebene Ortsname, jeweils
  mit der IP-Adresse deines Yuvomi-Servers (nicht die
  IP des Endgeräts — die Anfrage geht vom Backend aus).
- **Endpunkte:** `api.open-meteo.com` für die Vorhersage und
  `geocoding-api.open-meteo.com` für die Ortssuche in den Wetter-Einstellungen
  (`GET /api/v1/weather/geocode`). Die Ortssuche überträgt nur den eingegebenen
  Ortsnamen und die Sprache, keine Koordinaten und keine Kontodaten; Treffer
  bleiben 30 Minuten im Server-Cache.
- **Rechtsgrundlage:** Art. 6 Abs. 1 lit. b DSGVO (Vertragserfüllung — Wetter
  ist eine angeforderte Funktion).
- **Drittland-Bewertung:** Schweiz — **Angemessenheitsbeschluss der
  EU-Kommission vom 26.07.2000** (zuletzt in der konsolidierten Liste der
  Kommission bestätigt). Keine Notwendigkeit für SCCs oder Transfer Impact
  Assessment.
- **AVV:** Open-Meteo nutzt nur die Koordinaten/Ortsnamen zur Antwort und
  speichert nach eigenen Angaben keine Personendaten. Eine AVV-Pflicht nach
  Art. 28 DSGVO ist daher in der Regel nicht gegeben (es ist keine
  „Verarbeitung im Auftrag" im engeren Sinne). **Praxis-Tipp:** in der
  Datenschutzerklärung trotzdem transparent erwähnen (Art. 13 Abs. 1 lit. f).

### 2.2 OpenWeatherMap (Wetter-Optional)

- **Betreiber:** OpenWeather Ltd., London, Vereinigtes Königreich.
- **Aktiv nur, wenn:** der Selfhoster die Umgebungsvariable
  `OPENWEATHER_API_KEY` setzt. Ohne Key wird ausschließlich Open-Meteo genutzt.
- **Was wird übertragen:** Ortsname oder OpenWeather-Orts-ID
  (`OPENWEATHER_CITY`), Sprache, Einheiten, API-Key, Server-IP; keine
  Koordinaten. Die Wetter-Icons holt ebenfalls der Server von
  `openweathermap.org`. Ist ein Standort mit Koordinaten hinterlegt, fragt
  Yuvomi stattdessen Open-Meteo.
- **Drittland-Bewertung:** UK — **Angemessenheitsbeschluss
  2021/1772 vom 28.06.2021**, mit Beschluss
  C(2025) 8771 vom 19.12.2025 verlängert und gültig bis **27.12.2031**. Aktualität der Liste prüfen unter
  `commission.europa.eu` (siehe Abschnitt 6).
- **AVV:** Empfohlen — OpenWeather bietet Standard-DPA-Templates an. Wenn du
  OpenWeatherMap aktivierst, lade das DPA herunter und gegenzeichne es vor
  Produktivnutzung.
- **TIA:** Wegen Angemessenheitsbeschluss derzeit nicht erforderlich; sollte
  der Beschluss auslaufen ohne Ersatz, gilt UK wieder als „klassisches"
  Drittland und SCCs + TIA werden Pflicht.
- **Hinweis in deiner Datenschutzerklärung:** Empfänger
  „OpenWeather Ltd., London, UK", Zweck „Bereitstellung
  Wettervorhersage", Rechtsgrundlage Art. 6 Abs. 1 lit. b, Drittland-Hinweis
  „UK – Angemessenheitsbeschluss".

### 2.3 CalDAV/CardDAV-Sync

- **Code-Stellen:** `server/services/caldav-sync.js`,
  `server/services/caldav-reminders-sync.js`, `server/services/cardav-sync.js`,
  `server/routes/cardav.js`.
- **Wer ist Empfänger?** Der **vom Nutzer konfigurierte** CalDAV-/CardDAV-
  Server (z. B. Nextcloud, Apple iCloud, Mailbox.org, Google, eigener Radicale).
  Yuvomi selbst leitet nichts weiter.
- **Was die ältere Apple-Kalender-Verbindung hochlädt:** nur Termine, die alle
  im Haushalt sehen. Private Termine und solche nur für Zugewiesene bleiben in
  Yuvomi. Ein Termin, der schon in iCloud liegt, bleibt dort, auch wenn du ihn
  später einschränkst; das Terminformular bietet an, ihn dort zu entfernen.
- **Drittland-Bewertung — abhängig vom Anbieter:**
  | Anbieter | Standort | Bewertung |
  |---|---|---|
  | Nextcloud (selbst gehostet/EU) | EU | unkritisch, kein Drittland |
  | Mailbox.org / Posteo / mailcow | DE | unkritisch |
  | Apple iCloud | USA (Apple Inc.) | DPF-zertifiziert; AVV via Apple Business |
  | Google Workspace | USA (Google LLC) | DPF-zertifiziert; AVV + DPF-Status prüfen |
  | Outlook.com / Microsoft 365 | USA (Microsoft Corp.) | **kein CalDAV** — eigener Kanal, siehe Abschnitt 2.16 |
  | Mailbox-Provider Drittland (sonstige) | Einzelfall | individuelle TIA |
- **AVV:** ja, bei kommerziellen Anbietern.
- **Google-Kalender-Sync läuft nicht über CalDAV:** Yuvomi synchronisiert Google
  über die **Google-Calendar-REST-API** mit eigenem OAuth-Flow
  (`server/services/google-calendar.js`, Endpunkt `www.googleapis.com`).
  Übertragen werden Termindaten der freigegebenen Kalender in beide Richtungen
  sowie OAuth-Zugriffs-/Refresh-Token; die Token liegen in der Datenbank und
  sind nur bei aktiviertem `DB_ENCRYPTION_KEY` verschlüsselt. Drittland- und
  AVV-Bewertung wie in der Tabelle oben für Google (USA/DPF-Status prüfen,
  Google-AVV/DPA abschließen) — analog zu Abschnitt 2.7.
- **Outlook.com spricht kein CalDAV:** Microsoft hat den CalDAV-Zugang für
  Outlook.com abgeschaltet; ein CalDAV-Konto lässt sich dort gar nicht erst
  einrichten. Yuvomi schreibt stattdessen über die **Microsoft-Graph-API**
  (`server/services/outlook-calendar.js`) — und zwar nur in eine Richtung,
  Yuvomi → Outlook. Weil dabei Freitext-Inhalte an ein privates
  Microsoft-Konto gehen und ein AVV für solche Konten nicht existiert, hat
  dieser Kanal einen **eigenen Abschnitt 2.16**; die Bewertung in dieser
  Tabelle greift für ihn nicht.
- **Empfehlung:** Trage die konkret eingerichteten Sync-Endpoints in dein
  Verarbeitungsverzeichnis (Abschnitt 5) ein — Yuvomi kennt sie nicht zentral,
  jeder Nutzer kann andere konfigurieren.

### 2.4 OIDC-Provider (Single Sign-On)

- **Code-Stellen:** `server/auth/routes/oidc.ts`, `server/auth/oidc-accounts.ts`,
  `server/services/oidc.js`; Anmeldung mit Home Assistant (v2.97.0)
  `server/services/homeassistant-auth.js`.
- **Aktiv nur, wenn:** du eine OIDC-Discovery-URL und Client-Credentials
  oder für die Anmeldung mit Home Assistant `HOMEASSISTANT_URL` (mit `BASE_URL`
  oder `OIDC_REDIRECT_URI`) konfigurierst. Standard ist lokales Login.
- **Was wird übertragen:** Login-Identifier (E-Mail, Username, Subject-ID),
  ggf. Profilfelder (Name, Avatar), IP des Browsers während des Redirects.

**Empfehlung für DSGVO-Komfortzone:**

- **Bevorzugt EU-Provider:** Keycloak (selbst gehostet),
  Authentik (selbst gehostet), ZITADEL Cloud (EU-Region), Nextcloud-OIDC,
  Kanidm. Bei EU-Hosting entfällt die Drittland-Frage komplett.
- **Bei US-Providern (Google, Microsoft Entra ID, Auth0, Okta, AWS Cognito):**
  1. **DPF-Status verifizieren:** Anbieter auf
     `https://www.dataprivacyframework.gov/list` suchen. Microsoft, Google und
     Okta sind dort gelistet (Stand 2026-06-09 — bitte selbst nachprüfen).
  2. **AVV abschließen** (Art. 28 DSGVO). Microsoft: Product Terms +
     Data Protection Addendum (DPA). Google: Cloud Identity DPA.
  3. **TIA dokumentieren** — auch bei DPF empfiehlt die DSK eine kurze
     Bewertung (Stichworte: FISA 702, Cloud Act, Bulk-Interception).
  4. **In Datenschutzerklärung aufnehmen:** Empfänger, Zweck, Rechtsgrundlage
     Art. 6 Abs. 1 lit. f, Drittland-Hinweis.

**Hinweis Schrems III:** Eine NOYB-Klage gegen den DPF läuft. Sollte der
DPF fallen, brauchst du sofort SCCs + ergänzende Maßnahmen. Halte die
Konfiguration so, dass du auf einen EU-Provider umstellen könntest.

### 2.5 WebDAV-Backup

- **Code-Stelle:** `server/services/backup-webdav.js`, gesteuert via
  `server/routes/backup.js` und `server/services/backup-scheduler.js`.
- **Aktiv nur, wenn:** du WebDAV-Backups in deinen Backup-Einstellungen
  konfigurierst.
- **Was wird übertragen:** Backup-Archive deiner Yuvomi-Instanz mit allen
  SQLite-Nutzdaten — Kontakte, Termine, Notizen sowie Dokument-Metadaten und
  lokal gespeicherte Dokumentdateien. Dateien aus dem separaten
  WebDAV-Dokumentspeicher sind nicht enthalten. Das Backup ist
  datenschutzrechtlich ein besonders sensibler Datenstrom.
- **Drittland-Bewertung — abhängig vom Anbieter:**
  | Anbieter | Standort | Bewertung |
  |---|---|---|
  | Nextcloud-Instanz (selbst, EU-Hetzner, Hetzner Storage Box) | EU | kein Drittland; AVV mit Hoster |
  | Strato HiDrive, IONOS HiDrive Cloud | EU | AVV mit Strato/IONOS |
  | OneDrive (Microsoft) | USA | DPF + AVV (Microsoft DPA) |
  | Apple iCloud Drive (kein natives WebDAV, nicht empfohlen) | USA | nicht empfohlen |
  | pCloud (CH) | CH/USA | Angemessenheit CH; Region wählen, AVV abschließen |
- **AVV:** **immer** erforderlich, sobald Personendaten Dritter im Backup
  enthalten sind (also außerhalb der Haushaltsausnahme).
- **Empfehlung:** Setze `DB_ENCRYPTION_KEY`, bevor du Backups überträgst. Eine eigene
  Backup-Verschlüsselung in den Einstellungen gibt es nicht: Ist die Datenbank
  verschlüsselt, ist es auch die Backup-Datei; ohne den Schlüssel landet sie
  lesbar beim WebDAV-Provider. Bewahre den Schlüssel getrennt vom
  Backup-Speicherort auf.

### 2.6 WebDAV-Dokumentspeicher

- **Code-Stelle:** `server/services/document-storage.js`, gesteuert über
  `server/routes/documents/`.
- **Aktiv nur, wenn:** ein Admin WebDAV als Ziel für neue Dokumentdateien
  aktiviert oder die entsprechenden `DOCUMENT_STORAGE_WEBDAV_*`-Variablen
  setzt.
- **Was wird übertragen:** neu hochgeladene Dokumentdateien einschließlich
  neuer Kalenderanhänge, außerdem Basic-Auth-Zugangsdaten und die IP-Adresse
  des Yuvomi-Servers. Dateinamen werden nicht als Objektpfad übernommen; die
  Dateien können dennoch unmittelbar personenbezogene oder besonders
  schützenswerte Inhalte enthalten.
- **Drittland und AVV:** Es gelten dieselben providerabhängigen Bewertungen
  wie beim WebDAV-Backup in Abschnitt 2.5. Bei einem kommerziellen Hoster ist
  außerhalb der Haushaltsausnahme ein AVV erforderlich; bei Anbietern außerhalb
  des EWR sind zusätzlich Angemessenheitsbeschluss, DPF oder SCCs mit TIA zu
  prüfen.
- **Empfehlung:** Bevorzuge einen selbst gehosteten oder in der EU betriebenen
  WebDAV-Dienst, beschränke den Zugriff auf ein eigenes Verzeichnis und sichere
  dieses Ziel separat. SQLite-Backups enthalten nur Metadaten und
  Speicher-Schlüssel, nicht die dort abgelegten Binärdateien.

### 2.7 Google-Drive-Dokumentspeicher

- **Code-Stelle:** `server/services/google-drive-storage.js`, gesteuert über die
  Dokumentenspeicher-Einstellungen. Aktiv erst nach OAuth-Verbindung **und**
  ausdrücklicher Auswahl als Upload-Ziel.
- **Was wird übertragen:** neue Dokumentdateien und Kalenderanhänge, generierte
  Dateinamen, Server-IP sowie OAuth-Zugriffs-/Refresh-Token. Yuvomi liest zusätzlich
  die Google-Kontoidentität (Permission-ID, E-Mail, Anzeigename) zur sicheren
  Wiederverbindung. Es wird ausschließlich der Scope `drive.file` angefordert.
- **Empfänger und Drittland:** Google LLC/Google Ireland; Verarbeitung kann in den
  USA stattfinden. Prüfe aktuellen DPF-Status, schließe den Google-AVV/DPA ab und
  dokumentiere bei Bedarf SCCs und TIA. Für besonders sensible Dokumente ist ein
  EU-gehosteter WebDAV- oder lokaler Speicher die datensparsamere Alternative.
- **Zugriffsgrenze:** Yuvomis Sichtbarkeitseinstellungen steuern nur den Zugriff
  über Yuvomi. Alle Personen mit Zugriff auf den verbundenen Google-Drive-Ordner
  `Yuvomi/Documents` können sämtliche dort gespeicherten Dateien sehen. Teile diesen Ordner nicht unnötig.
- **Vorschaubilder:** Die Rasteransicht der Dokumente fragt bei jedem Öffnen für die
  sichtbaren Bilder und PDFs in Drive das Vorschaubild bei Google ab. Google sieht
  dabei die Server-IP und die Datei-ID, nicht das abrufende Gerät. Das Bild wird
  weder auf dem Server noch im Browser-Cache gespeichert.
- **Löschung und Aufbewahrung:** Das Löschen eines Drive-Dokuments in Yuvomi löscht
  die zugehörige Drive-Datei; ein bereits fehlendes Objekt gilt als gelöscht.
  Trennen entfernt nur lokale Token und widerruft keine gemeinsam genutzten
  Google-Credentials. Google-Papierkorb-, Audit- und Backup-Fristen sind separat zu
  prüfen.
- **Backup:** SQLite-Backups enthalten Konto-/Datei-Referenzen, aber keine
  Drive-Binärdateien. Exportiere oder sichere den Ordner separat und bewahre ihn
  zusammen mit dem passenden Datenbankstand auf.

### 2.8 Abonnement-Integrationen

- **Standardverhalten:** Abonnementdaten, lokale Erinnerungen und Budgets
  bleiben vollständig in der selbst gehosteten Instanz. Externe Übertragungen
  erfolgen nur nach aktiver Konfiguration oder einem expliziten Logo-Aufruf.
- **Fixer:** Bei gesetztem `FIXER_API_KEY` werden Währungscodes und die
  Server-IP an Fixer übertragen. Namen einzelner Abonnements werden nicht
  gesendet.
- **Logo-Suche:** Ruft die angegebene öffentliche HTTPS-Website ab, dazu die
  Bildadressen, die sie nennt; die Betreiber sehen die Server-IP. Ist nur ein
  Dienstname eingetragen, leitet Yuvomi daraus bis zu acht mögliche Domains ab
  (`.com`, `.io`, `.app`, `.tv`, `.net`, `.org`) und ruft deren Startseiten auf -
  der Name kann so auch bei unbeteiligten Betreibern ankommen. Private, Loopback- und
  Link-Local-Ziele werden blockiert; Skripte der Website werden nicht
  ausgeführt.
- **Benachrichtigungsdienste:** Je nach Kanal werden Name, Betrag, Währung und
  Fälligkeitsdatum eines Abonnements an Gotify, ntfy oder einen Webhook
  übertragen (`server/services/notification-providers/`); Dienste wie Discord
  oder Slack erreicht Yuvomi nur über den generischen Webhook, einen eigenen
  Adapter je Dienst gibt es nicht. Seit #944 kann ein Haushalts-Kanal auch
  selbst per E-Mail zustellen; er nutzt denselben
  SMTP-Zugang wie Passwort-Reset und Einladungen (Abschnitt 2.11). Für private/LAN-Ziele
  ist eine ausdrückliche Deployment-Freigabe erforderlich. Dieselben Kanäle
  transportieren auch andere Erinnerungen der App — einschließlich
  Medikamenten-Erinnerungen, siehe Abschnitt 2.10.

### 2.9 MCP-Endpoint (KI-/Agent-Zugriff)

- **Code-Stellen:** `server/index.js` (Mount `/mcp`, nur mit
  Authentifizierung), `server/mcp/server.js`, `server/mcp/protocol.js`,
  `server/mcp/tools.js`, `server/mcp/everyday-tools.ts`; Token-Verwaltung
  `server/scopes.js`; Verbindungen mit Zustimmung `server/oauth/`,
  `server/authorize/ai-access.ts`.
- **Was ist das?** Yuvomi stellt einen **MCP-Endpoint** bereit, über den ein
  **von dir angebundener** KI-/Agent-Client (MCP-Client) auf
  Instanzdaten zugreifen und Tools ausführen kann. Der Endpoint ist
  **provider-neutral** - er funktioniert mit einem **lokal gehosteten LLM**
  (z. B. Ollama, LM Studio, llama.cpp) genauso wie mit einem Cloud-Client
  (z. B. Claude Desktop). Yuvomi selbst ruft **keinen** KI-Anbieter auf; der
  Client verbindet sich mit dem Endpoint und zieht die Daten.
- **Zwei Wege, beide ab Werk aus:**
  1. **API-Token:** Ein Admin erstellt es in den Einstellungen und hinterlegt es
     in einem MCP-Client.
  2. **Verbindung mit Zustimmung (OAuth):** Ein Admin schaltet „KI-Apps erlauben"
     ein, und eine Person verbindet eine App wie Claude oder ChatGPT selbst auf
     einer Zustimmungsseite von Yuvomi. Einrichtung:
     [installation.md, „Connect AI Apps"](installation.md#connect-ai-apps).

  Ohne angebundenen Client verlässt auf diesem Weg kein Datum die Instanz.
- **Was bei einer Verbindung mit Zustimmung an den Anbieter gehen kann:** nur, was
  die App auf eine Frage hin abruft, und nur aus den Bereichen, die die Person
  freigegeben hat:
  | Bereich | Was die Werkzeuge ausgeben |
  |---|---|
  | Aufgaben | Titel, Status, Priorität, Kategorie, Schlagwörter, Fälligkeit |
  | Einkauf | Artikel, Menge, Kategorie, Name der Liste, abgehakt oder nicht |
  | Kalender | Titel, Beginn, Ende und Ort von Terminen; über die Suche auch Geburtstage |
  | Mahlzeiten | Gericht, Tag, Uhrzeit, Dauer, Name der kochenden Person; über die Suche auch Rezepttitel |

  Darunter sind Einträge **anderer Personen**, soweit die verbindende Person sie
  sehen kann, und freie Texte: Ein Termin „Zahnarzt Mia" ist auch ohne
  Gesundheitsmodul eine Gesundheitsangabe. Beschreibungen, Notizen und Anhänge
  gibt kein Werkzeug aus. Was jemand in der App selbst eintippt, sieht deren
  Anbieter ohnehin.
- **Was eine solche App nie bekommt:** Gesundheit, Budget und geteilte Ausgaben,
  Dokumente, Kontakte, Notizen, Inventar, Vorrat, Belohnungen, Haushaltshilfe
  und jedes andere Modul, das oben nicht steht, dazu Einstellungen und Backups.
  Das ist eine feste Liste im Code (`AI_SCOPE_MODULES`), kein Vorschlag auf der
  Zustimmungsseite. Private Einträge, die die Person selbst nicht sieht, sieht
  auch ihre App nicht. **Ein API-Token hat diese Grenze nicht:** ohne
  Einschränkung auf Module erreicht es fast alles, was das Konto darf.
- **Wer verbinden darf:** Admins immer, andere Mitglieder erst mit dem Recht
  „KI-Apps verbinden" (ab Werk aus). Ein Kind braucht dafür eine eigene
  Erlaubnis, das Rollenprofil genügt nicht. Gäste, Wandtabletts und Konten der
  Haushaltshilfe können keine App verbinden.
- **Mindestalter:** Yuvomi prüft es nicht. Es steht in den Bedingungen des
  Anbieters, zum Beispiel bei
  [Anthropic](https://www.anthropic.com/legal/consumer-terms) (18 Jahre),
  [OpenAI in Europa](https://openai.com/policies/eu-terms-of-use/) (13 Jahre oder
  das höhere Alter, das dein Land verlangt) und
  [Google für eigene Apps in Gemini](https://support.google.com/gemini/answer/17209137?hl=en&co=GENIE.Platform%3DDesktop)
  (18 Jahre). Sieh dort nach, bevor du ein Kind freischaltest.
- **Was der Haushalt sieht:** Jedes Mitglied sieht unter Einstellungen → Konto →
  KI-Apps, wer welche App verbunden hat, aber nicht, was sie darf. Das Blatt ist
  da, solange KI-Apps im Haushalt erlaubt sind.
- **Was Yuvomi selbst abruft:** Verbindet sich eine App, die sich über eine eigene
  Adresse ausweist, lädt der Server deren Beschreibung und Schlüssel von dort.
  Der Betreiber dieser Adresse sieht die IP-Adresse deines Servers, aber keine
  Haushaltsdaten.
- **Was Yuvomi speichert:** Person, Name und Adresse der App, freigegebene
  Bereiche, Beginn, letzte Nutzung und Ende der Verbindung; Zugangsschlüssel nur
  als SHA-256-Hash. Eine Verbindung endet nach einem Jahr, nach 90 Tagen ohne
  Nutzung oder sofort per „Trennen". Das beendet nur den Zugriff: Was der Anbieter
  bis dahin erhalten hat, löschst du bei ihm.
- **Datenschutz — hängt an deiner Client-Wahl:**
  | Client | Datenfluss | Pflichten |
  |---|---|---|
  | **Lokales LLM / EU-gehostet** | Daten bleiben in der Instanz bzw. im EWR | **kein Drittland, kein AVV.** Datensparsamste Option. |
  | **Cloud-Client (z. B. US-Anbieter)** | Die freigegebenen Daten fließen an den Anbieter, sobald der Client sie abruft | Wie bei jedem Auftragsverarbeiter: **AVV (Art. 28)**, bei Drittland zusätzlich **Art. 44 ff.** (DPF/SCCs + TIA), Aufnahme in die **Datenschutzerklärung** (Art. 13). |
- **Empfehlungen:**
  1. **Least Privilege:** Gib auf der Zustimmungsseite nur die Bereiche frei, die
     du brauchst, und „Lesen und ändern" nur, wenn die App ändern soll.
     Erstelle ein Token **nur mit den Modulen und Rechten**,
     die der Client wirklich braucht (die Token-UI bietet Modul- und
     Lese-/Schreib-Scoping). Schließe sensible Module wie `health` oder
     `housekeeping` aus, wenn nicht zwingend nötig.
  2. **Lokal/EU bevorzugen:** Ein lokal laufendes oder in der EU gehostetes Modell
     vermeidet den externen Transfer vollständig - dann entfallen AVV- und
     Drittland-Fragen für diesen Kanal.
  3. **Nur bei Cloud-Client:** Empfänger, Zweck, Rechtsgrundlage (i. d. R.
     Art. 6 Abs. 1 lit. a oder lit. f), Drittland-Hinweis und freigegebene
     Datenkategorien in die Datenschutzerklärung aufnehmen; AVV/DPF-Status prüfen.
     Ob der Anbieter für deinen Tarif einen AVV anbietet, wie lange er Eingaben
     aufbewahrt und ob er sie zum Training nutzt, steht in seinen Bedingungen:
     [Anthropic](https://www.anthropic.com/legal/privacy),
     [OpenAI in Europa](https://openai.com/policies/eu-privacy-policy/),
     [Google Gemini](https://support.google.com/gemini/answer/13594961).
  4. **Token widerrufbar halten:** Tokens einzeln widerrufbar; dokumentiere,
     welcher Client welches Token nutzt.
  5. **Vorher sprechen:** Eine verbundene App liest auch Einträge der anderen.
     Sag deinem Haushalt, dass und womit du eine App verbindest.

### 2.10 Web Push & Benachrichtigungs-Kanäle

- **Code-Stellen:** `server/services/push.js`, `server/services/push-scheduler.js`,
  `server/services/medication-scheduler.js`, `server/services/daily-summary.ts`; Haushalts-Kanäle:
  `server/services/notification-channels.js`, `server/services/notification-providers/`.
- **Web Push — aktiv nur, wenn:** ein Nutzer Push auf einem Gerät einschaltet
  (Opt-in je Gerät unter Einstellungen → Konto → Benachrichtigungen).
  Der **Server** sendet die Nachricht dann an den Push-Dienst des jeweiligen
  Browsers — Google (FCM), Apple oder Mozilla, Verarbeitung in den USA möglich.
- **Was der Push-Dienst sieht:** Die Nachrichten-**Inhalte** (z. B. der
  Medikamentenname einer Erinnerung) sind nach dem Web-Push-Standard
  (RFC 8291) **Ende-zu-Ende zwischen Server und Browser verschlüsselt** — der
  Push-Dienst kann sie nicht lesen. Er sieht aber **Metadaten**: den
  Geräte-Endpoint, Zeitpunkt, Häufigkeit und Größe der Nachrichten, die IP
  deines Yuvomi-Servers und die `VAPID_SUBJECT`-Kontaktangabe.
- **Besonderheit Gesundheitsdaten:** Erinnerungen des Medikamenten-Moduls
  tragen den Medikamentennamen im (verschlüsselten) Inhalt. Aus den Metadaten
  allein ist das nicht erkennbar; wer auch das Metadaten-Muster vermeiden
  will, lässt Push für Gesundheits-Erinnerungen aus und nutzt die In-App-Anzeige.
- **Tagesübersicht:** Schaltet eine Person unter Einstellungen → Konto →
  Benachrichtigungen ihre Tagesübersicht ein (standardmäßig aus), trägt der
  Inhalt einmal am Tag die Titel ihrer heutigen Termine und fälligen Aufgaben,
  nichts aus dem Gesundheits-Modul. Sie geht nur an ihre eigenen Geräte und
  Kanäle, nie an einen Haushalts-Kanal, und kann auf dem Sperrbildschirm stehen.
- **Betreuung:** Hat ein Admin unter Einstellungen → Familie eine Person als
  Betreuer einer anderen eingetragen (`health_care_grants`), erhält der
  Betreuer dieselbe Medikamenten-Erinnerung auf seinen Geräten und Kanälen,
  mit dem Namen der betreuten Person davor. Die Erinnerung folgt damit
  ausschließlich dieser ausdrücklichen Freigabe, nie einer Familienrolle;
  ohne Eintrag bleibt sie bei der betroffenen Person.
- **Haushalts-Kanäle (Gotify, ntfy …):** Diese senden Erinnerungs-Inhalte —
  auch Medikamenten-Erinnerungen — im **Klartext** an den konfigurierten
  Dienst. Bei einem selbst gehosteten Gotify/ntfy im eigenen Netz bleibt alles
  bei dir; bei einem fremdbetriebenen Ziel (z. B. ntfy.sh) ist der Betreiber
  Empfänger von Gesundheitsdaten (Art. 9 DSGVO) — dann nur mit ausdrücklicher
  Einwilligung aller Betroffenen und AVV, besser: selbst hosten.
- **Besonderheit E-Mail-Kanal:** Ein Kanal vom Typ *email* stellt dieselben
  Inhalte per SMTP zu, und der **Betreff trägt sie ebenfalls** („Gesundheit:
  <Medikament>"). Betreffzeilen sind auf dem Transportweg auch dann sichtbar,
  wenn der Körper der Nachricht verschlüsselt wäre, und sie stehen dauerhaft im
  Postfach des Empfängers. Wer einen fremden Mail-Anbieter nutzt, macht ihn
  damit zum Empfänger von Gesundheitsdaten; für Medikamenten-Erinnerungen
  gelten dieselben Anforderungen wie oben (Einwilligung + AVV), und der eigene
  Mailserver ist die datensparsamere Wahl.
- **AVV:** Für die Browser-Push-Dienste nicht abschließbar (Infrastruktur des
  Browser-Herstellers); Transparenzhinweis in der Datenschutzerklärung genügt
  nach h. M., da Inhalte verschlüsselt sind. Für fremdbetriebene
  Gotify-/ntfy-Ziele: ja.

### 2.11 E-Mail-Versand (SMTP)

- **Code-Stelle:** `server/services/email.js`; genutzt vom
  Passwort-Reset-Flow, von Einladungs-Mails, vom SMTP-Verbindungstest, vom
  Verschicken einer Einkaufsliste an Mitglieder und von Benachrichtigungs-Kanälen
  mit Zustellung per E-Mail (alle Erinnerungen, Abschnitte 2.8 und 2.10).
- **Aktiv nur, wenn:** SMTP konfiguriert ist (Env oder
  Einstellungen → Haushalt → E-Mail).
- **Was wird übertragen:** Empfänger-Adresse, Betreff/Inhalt der jeweiligen
  Mail (Reset-Link mit Token, Einladungs-Link, Einkaufsliste, Erinnerungstext), Absenderdaten
  und die IP deines Yuvomi-Servers — an den von dir konfigurierten SMTP-Server.
- **Drittland/AVV:** abhängig vom Mail-Provider — für EU-Provider
  (Mailbox.org, Posteo, eigener mailcow) unkritisch; bei US-Providern gelten
  dieselben DPF-/SCC-Überlegungen wie in Abschnitt 2.4. AVV bei kommerziellen
  Anbietern abschließen; Mail-Metadaten fallen zusätzlich beim Provider an.

### 2.12 Versions-/Changelog-Abruf (GitHub)

- **Code-Stelle:** `server/routes/changelog.js` — ein authentifizierter Proxy,
  der `api.github.com/repos/ulsklyc/yuvomi/releases` abruft.
- **Standard aktiv:** ja. Der Abruf passiert, wenn ein angemeldeter Nutzer den
  Änderungsverlauf öffnet bzw. die App nach einer neueren Version sieht
  (Versions-Hinweis an der Navigation); die Antwort wird serverseitig
  **30 Minuten gecacht**, sodass GitHub nicht bei jedem Klick kontaktiert wird.
  Nach einem fehlgeschlagenen Abruf pausiert der Kanal **5 Minuten**, statt es
  bei jeder Anfrage erneut zu versuchen.
- **Was wird übertragen:** ausschließlich die IP deines Yuvomi-Servers und der
  User-Agent `Yuvomi/1.0` — keine Nutzerdaten, keine Instanz-Kennung, keine
  installierte Version. Anfragen gehen vom Backend aus, nie vom Browser.
- **Drittland:** GitHub Inc./Microsoft, USA — DPF-zertifiziert (Status prüfen).
- **AVV:** nein (keine Verarbeitung personenbezogener Nutzerdaten im Auftrag);
  Transparenzhinweis in der Datenschutzerklärung genügt. Wer den Kanal ganz
  vermeiden will, blockiert ausgehende Verbindungen zu `api.github.com`. Die App
  funktioniert dann vollständig weiter, und der **Änderungsverlauf ebenfalls**:
  Antwortet GitHub nicht, zeigt die Ansicht die mit dem Image ausgelieferte
  `CHANGELOG.md` und sagt das auch. Nur der Hinweis auf eine neuere Version
  bleibt aus — den kann eine Instanz ohne Netz nach draußen nicht kennen.

### 2.13 Rezept-Provider (Mealie / Tandoor)

- **Code-Stellen:** `server/services/recipe-providers/` (`mealie.js`,
  `tandoor.js`), `server/services/recipe-provider-sync.js`,
  `server/routes/recipe-providers.js`.
- **Aktiv nur, wenn:** eine Mealie- oder Tandoor-Instanz als Recipe-Provider
  verbunden ist (Einstellungen → Module → Küche).
- **Was wird übertragen:** API-Token (Bearer) und die Server-IP an die
  konfigurierte Instanz. Die Adapter sind **reine Lese-Clients**: Rezepte
  (Titel, Zutaten, Vorschaubilder) werden abgerufen und gespiegelt, nichts wird
  zurückgeschrieben. Ziele im privaten Netz sind nur mit
  `RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK` erreichbar.
- **Drittland/AVV:** Mealie und Tandoor sind typischerweise selbst gehostet im
  eigenen Netz - dann kein Drittland, kein AVV. Bei einer fremd betriebenen
  Instanz gelten die üblichen Prüfungen (Standort, AVV).

### 2.14 DMS-Anbindung (Paperless-ngx / Papra)

- **Code-Stellen:** `server/services/dms/` (`paperless.js`, `papra.js`),
  `server/routes/dms.js`.
- **Aktiv nur, wenn:** ein Admin ein Dokumenten-Management-System verbindet.
- **Was wird übertragen:** API-Token, Dokument-Metadaten und -Inhalte im
  Rahmen der Anbindung sowie die Server-IP — an das konfigurierte DMS.
  Dokumente können besonders schützenswerte Inhalte tragen.
- **Drittland/AVV:** Paperless-ngx/Papra sind typischerweise selbst gehostet —
  dann kein Drittland, kein AVV. Bei gehosteten Angeboten: Standort und AVV
  prüfen; für sensible Dokumente EU-/Selbsthosting bevorzugen.

### 2.15 ICS-Kalender-Abos

- **Code-Stelle:** `server/services/ics-subscription.js`.
- **Aktiv nur, wenn:** ein Nutzer einen ICS-Feed abonniert.
- **Was wird übertragen:** Der Server **ruft** die konfigurierte Feed-URL
  regelmäßig **ab** (Intervall `SYNC_INTERVAL_MINUTES`). Zum Feed-Betreiber
  fließen dabei nur die IP deines Yuvomi-Servers und die Feed-URL selbst —
  die allerdings bei vielen Anbietern ein **privates Zugriffs-Token im Pfad**
  trägt. Kalenderdaten fließen ausschließlich herein, nie hinaus.
- **Drittland/AVV:** abhängig vom Feed-Anbieter; für reine Abrufe ohne
  Personenbezug genügt der Transparenzhinweis. Feed-URLs mit eingebettetem
  Token wie Zugangsdaten behandeln (sie erlauben jedem den Kalenderabruf).

### 2.16 Outlook-Push (Microsoft Graph)

- **Code-Stellen:** `server/services/outlook-calendar.js`,
  `server/routes/calendar/outlook.js`.
- **Was ist das?** Ein **einseitiger Push Yuvomi → Outlook.com** für private
  Microsoft-Konten (outlook.com, hotmail.com, M365 Family). Outlook.com bietet
  kein CalDAV mehr (siehe Abschnitt 2.3), deshalb läuft dieser Weg über die
  Microsoft-Graph-API. Yuvomi bleibt die führende Quelle: Änderungen in Outlook
  werden beim nächsten Lauf auf den Yuvomi-Stand zurückgesetzt.
- **Aktiv nur, wenn:** alle drei Variablen `MS_CLIENT_ID`, `MS_CLIENT_SECRET`
  und `MS_REDIRECT_URI` gesetzt sind **und** ein Admin ein Microsoft-Konto per
  OAuth verbunden hat. Fehlt eine der Variablen, ist der Kanal vollständig
  inert — es gibt keinen Weg, ein Konto ohne den OAuth-Flow anzulegen.
- **Endpunkte:** `login.microsoftonline.com/consumers/oauth2/v2.0`
  (Authorize/Token) und `graph.microsoft.com/v1.0`. Der `/consumers`-Pfad
  bedeutet: ausschließlich private Microsoft-Konten, keine Arbeits- oder
  Schulkonten.
- **Scopes:** `offline_access Calendars.ReadWrite User.Read` — kein Zugriff auf
  Mail, Kontakte oder Dateien.

**Was je Termin an Microsoft übertragen wird:**

| Feld | Übertragen? |
|---|---|
| Titel — **einschließlich der Anzeigenamen zugewiesener Mitglieder** (`Abendessen (Anna, Ben)`) | ja |
| Beschreibung/Notizen, als Klartext-Body | ja |
| Ort | ja, wenn gesetzt |
| Start/Ende, Ganztags-Kennzeichen, Zeitzone des Haushalts | ja |
| Wiederholungsregel | ja, wenn gesetzt |
| Teilnehmer, Erinnerungen, Anhänge, Farbe, Termin-Icon, Yuvomi-ID | **nein** |

- **Hinweis zu Gesundheitsdaten (Art. 9 DSGVO):** Titel, Beschreibung und Ort
  sind **Freitext**, und im Familienkalender steht dort typischerweise genau
  das — Arzttermine, Therapiestunden, Medikamente. Das medizinische Termin-Icon
  bleibt lokal, der Text nicht. Push-fähig sind auch automatisch erzeugte
  Termine, denn sie sind gewöhnliche lokale Termine: Geburtstage
  (`server/services/birthdays.js`) und Haushaltshilfe-Einsätze **samt Namen der
  Beschäftigten** (`server/routes/housekeeping/`). Wer das nicht möchte, hält
  den Freitext knapp oder stellt den Termin auf `private` — er erreicht dann nur
  noch das Konto der erstellenden Person und nicht das eines anderen
  Familienmitglieds (siehe Sichtbarkeit).
- **Offenlegung gegenüber dem Kontoinhaber:** Der Auto-Sync schiebt Termine in
  das Postfach **einer** Person. Ist ein Termin anderen Familienmitgliedern
  zugewiesen, stehen deren Klarnamen im Titel in einem fremden
  Microsoft-Konto — eine Übermittlung an Microsoft **und** an den Kontoinhaber.
- **Was hereinkommt und gespeichert wird:** einmalig beim Verbinden das
  Graph-Profil (`id`, Anzeigename, `mail`/`userPrincipalName`), die Kalenderliste
  (Id, Name, Farbe, Schreibrecht) und je Zielkalender eine Liste aus Event-Id
  und `changeKey` zur Drift-Erkennung. **Inhalte fremder Outlook-Termine werden
  nie abgerufen**, und es gibt keinen Inbound-Sync: nichts aus Outlook wird zu
  Yuvomi-Termindaten.
- **Sichtbarkeit:** Der **Auto-Sync** respektiert die In-App-Sichtbarkeit —
  private Termine anderer Personen landen nicht im Postfach des Kontoinhabers.
  Ein **ausdrücklich am einzelnen Termin gesetztes** Outlook-Ziel wird dagegen
  nicht gefiltert; das entspricht dem Google-/CalDAV-Outbound und dem
  ICS-Export-Feed, denn die Sichtbarkeit ist eine In-App-Kontrolle und keine
  Ausleitungssperre.
- **Tokens:** Zugriffs- und Refresh-Token liegen pro Konto-Zeile in der Tabelle
  `outlook_accounts` — **im Klartext**, geschützt nur durch die optionale
  Datenbank-Verschlüsselung `DB_ENCRYPTION_KEY` (dieselbe Lage wie bei den
  Google-Tokens, Abschnitt 2.3). Über die API werden sie nie zurückgegeben. Bei
  privaten Microsoft-Konten verfallen Refresh-Token nach rund 90 Tagen ohne
  Nutzung; das Konto verlangt dann einen Reconnect.
- **Drittland:** Microsoft Corp., USA — DPF-zertifiziert, Status selbst prüfen
  (Abschnitt 6).
- **AVV: für private Microsoft-Konten nicht abschließbar.** Für ein
  outlook.com-Konto gilt der Microsoft-Servicevertrag: Microsoft tritt dort
  gegenüber dem **Kontoinhaber** auf, nicht als dein Auftragsverarbeiter — ein
  Vertrag nach Art. 28 DSGVO existiert für diese Konstellation schlicht nicht.
  **Konsequenz:** Außerhalb der Haushaltsausnahme (Abschnitt 4) ist dieser Kanal
  kaum rechtssicher zu betreiben. Im reinen Familienbetrieb greift Abschnitt 4
  und die Frage stellt sich nicht; sobald du Daten Dritter verarbeitest, ist die
  datenschutzkonforme Alternative ein CalDAV-Ziel (Abschnitt 2.3) statt Outlook.
  Ein AVV-fähiger Microsoft-Weg wäre Microsoft 365 Business gegen ein
  Arbeitskonto — den unterstützt Yuvomi wegen des `/consumers`-Endpunkts nicht.
- **Löschung und Aufbewahrung:**
  1. Ein in Yuvomi gelöschter Termin wird erst im **nächsten Sync-Lauf** in
     Outlook gelöscht (bis zu `SYNC_INTERVAL_MINUTES` Verzug, Default 15 Minuten).
     Dasselbe gilt, wenn ein Termin die Sichtbarkeit für den Kontoinhaber
     verliert oder sein Ziel verliert.
  2. **Beim Trennen eines Kontos bleiben bereits gepushte Termine in Outlook
     stehen.** Wer sie loswerden will, löscht sie **vor** dem Trennen in Yuvomi
     (oder anschließend von Hand in Outlook).
  3. Die lokalen Tokens werden beim Trennen gelöscht, **ein Widerruf bei
     Microsoft erfolgt aber nicht**. Entziehe die Freigabe zusätzlich unter
     <https://account.live.com/consent/Manage>, sonst bleibt die erteilte
     Berechtigung dort bestehen.
- **Intervall:** der gemeinsame Sync-Lauf (`SYNC_INTERVAL_MINUTES`, Default
  15 Minuten), zusätzlich einmal beim Serverstart, direkt nach dem
  OAuth-Callback und über einen manuellen Admin-Trigger.
- **Empfehlungen:** einen **dedizierten Kalender** in Outlook als Ziel wählen
  (nicht den Hauptkalender), `DB_ENCRYPTION_KEY` setzen, damit die Tokens nicht
  im Klartext auf der Platte liegen, und bei Gesundheitsbezug den Freitext knapp
  halten. Das Client-Secret der Entra-App gehört wie ein Passwort behandelt und
  läuft nach spätestens 24 Monaten ab.

### 2.17 Feiertage und Schulferien (OpenHolidays)

- **Code-Stellen:** `server/services/holidays.js`, Einstellungs-Routen in
  `server/routes/preferences.js` (`/holidays/...`).
- **Aktiv nur, wenn:** ein Admin ein Feiertagsland wählt **und** mindestens eine
  der beiden Ebenen (Feiertage, Schulferien) eingeschaltet ist. Ohne Land werden
  keine Feiertage abgerufen; nur die Länderliste lädt der Server, sobald die
  Kalender-Einstellungen geöffnet werden. Kein API-Key.
- **Endpunkt:** `openholidaysapi.org`, abgefragt vom Backend im gemeinsamen
  Sync-Lauf und auf manuellen Anstoß eines Admins; die Antworten liegen in der
  Tabelle `holiday_cache`. Beim Einrichten ruft der Server außerdem die Länder-,
  Regionen- und Gruppenlisten ab. Für einige Länder, die OpenHolidays nicht
  führt, berechnet Yuvomi die gesetzlichen Feiertage lokal ohne Abruf.
- **Was wird übertragen:** Ländercode, ggf. Regionscode, der abgefragte
  Zeitraum sowie die IP deines Yuvomi-Servers. Keine Nutzer- oder
  Haushaltsdaten.
- **Drittland/AVV:** kein AVV (keine Verarbeitung personenbezogener Nutzerdaten
  im Auftrag); Betreiber und Standort des Dienstes vor der Aktivierung selbst
  prüfen und in der Datenschutzerklärung transparent nennen.

### 2.18 Immich-Bildschirmschoner

- **Code-Stellen:** `server/routes/screensaver.js`, Einstellungsseite
  Einstellungen → Haushalt → Fotos und Wetter → Immich.
- **Aktiv nur, wenn:** eine Immich-URL und ein API-Schlüssel gesetzt sind -
  per `IMMICH_URL`/`IMMICH_API_KEY` (optional `IMMICH_SCREENSAVER_ALBUM_ID`;
  Env-Werte haben Vorrang) oder in der Einstellungsseite.
- **Was wird übertragen:** Der **Server** fragt bei der konfigurierten
  Immich-Instanz zufällige Fotos ab (`/api/search/random`, optional auf ein
  Album beschränkt) und holt deren Vorschaubilder
  (`/api/assets/<id>/thumbnail`). Dabei gehen API-Schlüssel, ggf. Album-ID und
  die Server-IP an Immich. Der Schlüssel verlässt den Server nie; der Browser
  erhält die Bilder über Yuvomi, dazu Aufnahmezeitpunkt sowie Stadt und Land aus
  den EXIF-Daten.
- **Besonderheit:** Fotos sind oft personenbezogen, und der Bildschirmschoner
  zeigt sie auf einem gemeinsam genutzten Gerät (Wand-Tablet). Ein eigenes Album
  statt der gesamten Bibliothek begrenzt, was dort erscheinen kann.
- **Drittland/AVV:** Immich ist typischerweise selbst gehostet - dann kein
  Drittland, kein AVV. Bei einer fremd betriebenen Instanz: Standort und AVV
  prüfen.

### 2.19 Abfall-Modul: ICS-URL-Quellen

- **Code-Stellen:** `server/services/waste-url-source.js`,
  `server/routes/waste/sources.js`.
- **Aktiv nur, wenn:** im Abfall-Modul eine ICS-URL (etwa der Abfuhrkalender
  der Gemeinde) als Quelle abonniert wird. Ein einmaliger Datei-Import
  kontaktiert niemanden.
- **Was wird übertragen:** Der Server ruft die URL im eingestellten Intervall
  ab (zwischen einer Stunde und 30 Tagen, Voreinstellung täglich; zusätzlich
  „jetzt prüfen" von Hand). Zum Feed-Betreiber fließen die IP deines
  Yuvomi-Servers und die URL selbst; Abfuhrtermine fließen ausschließlich
  herein. Ohne Freigabe nur `https://`-Ziele im öffentlichen Netz; `http://`
  und private Netze nur mit `WASTE_SOURCE_ALLOW_PRIVATE_NETWORK`.
- **Drittland/AVV:** wie bei den ICS-Kalender-Abos (Abschnitt 2.15): abhängig
  vom Feed-Anbieter, für reine Abrufe ohne Personenbezug genügt der
  Transparenzhinweis. Eine URL mit eingebettetem Token wie Zugangsdaten
  behandeln.

### 2.20 Gravatar (Profilbild-Import)

- **Code-Stellen:** `server/services/gravatar.js`, Route
  `POST /api/v1/auth/me/avatar/gravatar` in `server/auth/routes/profile.ts`, Knopf
  „Gravatar verwenden" unter Einstellungen → Konto (Profilbild).
- **Ab Werk aus.** Solange `GRAVATAR_BASE_URL` nicht gesetzt (oder leer) ist,
  geht nichts hinaus, und der Knopf wird gar nicht angezeigt.
- **Aktiv nur, wenn:** der Betreiber `GRAVATAR_BASE_URL` gesetzt hat UND ein
  Haushaltsmitglied den Knopf selbst drückt. Kein Abruf beim Anmelden, kein
  Hintergrundlauf, kein Abruf durch einen Admin für andere. Nur für
  Haushaltsmitglieder: ein Split-Gast bekommt den Knopf nicht, und die Route
  weist ihn ab (403), weil seine Adresse eintippt, wer die Gruppe verwaltet.
  Ohne gespeicherte E-Mail-Adresse ist der Knopf gesperrt. Kein API-Key.
- **Endpunkt:** die vom Betreiber gesetzte Basis-URL plus Hash, z. B.
  `https://gravatar.com/avatar/<hash>` oder ein Libravatar-Spiegel; genau
  ein Abruf vom Backend über den SSRF-geschützten Client: nur HTTPS,
  Weiterleitungen werden neu geprüft, 8 s Zeitlimit, höchstens 512 KiB,
  nur PNG, JPEG oder WebP mit passender Dateisignatur. Das Ergebnis liegt
  danach wie ein hochgeladenes Bild in `users.avatar_data`; der Dienst
  wird nicht erneut kontaktiert, und der Browser lädt nie direkt von dort
  (CSP `img-src 'self' data:`). Der Hinweis unter dem Knopf und die
  Fehlermeldungen nennen den Dienst beim Hostnamen der gesetzten Basis-URL
  (`gravatarHost` aus `GET /api/v1/auth/me`), bei einem Spiegel also den
  Spiegel und nicht gravatar.com.
- **Was wird übertragen:** der SHA-256-Hash der kleingeschriebenen
  E-Mail-Adresse, die IP deines Yuvomi-Servers und der User-Agent. Nie die
  Adresse selbst, nie der Name oder andere Profildaten. Der Hash einer
  bekannten Adresse lässt sich nachrechnen - deshalb ist der Abruf ab Werk
  aus und danach ein bewusster Klick des Mitglieds, nichts Automatisches.
  Kleingeschrieben wird nur A-Z (`emailMatchKey`, derselbe Schlüssel wie beim
  E-Mail-Abgleich); eine Adresse mit einem Großbuchstaben außerhalb von ASCII
  ergibt einen anderen Hash als bei Gravatar und bekommt „kein Bild".
- **Abschalten:** `GRAVATAR_BASE_URL` ungesetzt oder leer lassen (Standard);
  die Route antwortet dann mit 404, und die Kontoseite zeigt keinen Knopf.
- **Drittland/AVV:** bei gravatar.com Automattic Inc. (USA), bei einem
  Spiegel dessen Betreiber; kein AVV (kein Auftrag, nur ein
  einzelner Abruf, den das Mitglied selbst auslöst); DPF-Status prüfen und
  in der Datenschutzerklärung transparent nennen.

---

### 2.21 Rezept von einer Webseite

- **Code-Stellen:** `server/services/recipe-url-import.js`, Route
  `POST /api/v1/recipes/from-url` in `server/routes/recipes.js`, Feld „Von URL
  importieren" im Dialog „Neues Rezept".
- **Aktiv nur, wenn:** ein Haushaltsmitglied mit Schreibrecht im Essensplan eine
  Adresse eingibt und „Importieren" drückt. Kein Hintergrundlauf, kein späterer
  Abgleich.
- **Was wird übertragen:** Der **Server** ruft die eingegebene Adresse ab, dazu
  das Bild, das die Seite für das Rezept nennt; das kann auf einem anderen Server
  liegen. Beide Betreiber sehen dabei die IP-Adresse deines Yuvomi-Servers, die
  abgerufene Adresse und den User-Agent von Yuvomi, aber weder die IP-Adresse
  noch Browserdaten des Mitglieds, keine Cookies und keine Haushaltsdaten.
- **Grenzen:** nur öffentliche Adressen (private Netze sind gesperrt, auch als
  Ziel einer Weiterleitung), höchstens 2 MB Seite und 5 MB Bild, 10 bzw. 8
  Sekunden, 30 Importe in 10 Minuten je Konto.
- **Was bleibt:** der Entwurf im Formular. Gespeichert wird erst mit dem Rezept,
  dann einschließlich Bild und Link zur Seite.
- **Drittland/AVV:** abhängig von der eingegebenen Webseite; kein AVV, weil keine
  Nutzerdaten im Auftrag verarbeitet werden. Der Transparenzhinweis genügt.

## 3. Logging und Speicherbegrenzung (Art. 5 Abs. 1 lit. e DSGVO)

Yuvomi verwendet einen **eigenen, dependency-freien Logger**
(`server/logger.js`): strukturierte JSON-Ausgabe nach `stdout` in der
Produktion, lesbar in der Entwicklung, gesteuert über die Umgebungsvariable
`LOG_LEVEL` (Default `info`). Es kommt **kein** externer Logging-Dienst zum
Einsatz, und es gibt **kein** Access-Logging, das pauschal jede Anfrage mit
IP/User-Agent protokolliert.

**Was die App an personenbeziehbaren Daten loggt:**

- **Fehlgeschlagene/blockierte Login-Versuche** schreiben die **Client-IP**
  (`req.ip`) zusammen mit dem versuchten Benutzernamen und dem Grund
  (`server/auth/routes/login.ts`), ebenso das Erreichen der Grenze je Konto
  (`server/auth/limits.ts`). Fehlgeschlagene zweite Faktoren
  (`server/auth/routes/two-factor.ts`) und Passkey-Anmeldungen
  (`server/auth/routes/passkeys.ts`) schreiben ebenfalls die Client-IP, der
  zweite Faktor dazu die Nutzer-ID. Zweck: Erkennung von Brute-Force-/Missbrauchsversuchen
  (berechtigtes Interesse, Art. 6 Abs. 1 lit. f DSGVO).
- Der **globale Error-Handler** (`server/middleware/error-handler.js`) loggt
  Methode und Routenmuster (nie den Pfad mit Werten oder Token), den Status und
  das Fehler-Objekt (Name, Message, Stacktrace) - **keine** Client-IP und
  **keinen** User-Agent.
- Ein User-Agent-String wird durch die App **nicht** geloggt.

**Rechtslage:** IP-Adressen sind personenbezogene Daten i. S. v. Art. 4 Nr. 1
DSGVO (EuGH C-582/14 „Breyer", 19.10.2016). Art. 5 Abs. 1 lit. e DSGVO verlangt
Speicherbegrenzung — sicherheitsrelevante Login-Logs dürfen also nicht „für
immer" liegenbleiben.

**Konkrete Empfehlungen für Selfhoster:**

1. **Maximale Aufbewahrungsdauer: 30 Tage.** Für reine Betriebs-Logs hält die
   DSK 7–14 Tage für ausreichend; bei Sicherheits-Logs sind bis 90 Tage
   vertretbar, wenn dokumentiert. 30 Tage sind ein guter Default.
2. **Docker-Setup:** in `docker-compose.yml` Log-Rotation aktivieren:

   ```yaml
   services:
     yuvomi:
       logging:
         driver: json-file
         options:
           max-size: "10m"
           max-file: "5"
   ```

   Damit rotiert Docker automatisch und es bleiben max. 50 MB Logs pro
   Container vorhanden.
3. **Systemd-Setup:** in `journald.conf` (`/etc/systemd/journald.conf.d/`):

   ```ini
   [Journal]
   MaxRetentionSec=30day
   SystemMaxUse=500M
   ```

4. **Reverse Proxy:** Wenn du Caddy/Traefik/Nginx vorschaltest, protokolliert
   **dieser** in der Regel jede Anfrage mit Client-IP. Konfiguriere dort
   separat eine Retention (z. B. logrotate `daily`/`rotate 30`) oder schalte
   das Access-Log ab, wenn du es nicht brauchst.
5. **PII-Reduktion:** Setze in der Produktion `LOG_LEVEL=info` (nicht `debug`)
   und vermeide es, eigene Logs mit personenbezogenen Payloads zu erweitern.
6. **Dokumentation:** Trage die gewählte Retention in dein
   Verarbeitungsverzeichnis (Abschnitt 5) ein.

---

## 4. Haushaltsausnahme (Art. 2 Abs. 2 lit. c DSGVO)

> Die DSGVO gilt nicht für die Verarbeitung personenbezogener Daten
> „durch natürliche Personen zur Ausübung **ausschließlich persönlicher oder
> familiärer Tätigkeiten**".

Wenn du Yuvomi **nur für dich selbst** oder **mit Familienmitgliedern unter
einem Dach** betreibst (klassischer „Haushalts-Kalender, Einkaufsliste,
Geburtstage in der Familie") und **keine Daten Dritter** verarbeitest, greift
diese Ausnahme. Dann brauchst du keine Datenschutzerklärung, kein VVT und
keinen AVV.

**Ausnahme von der Ausnahme — DSGVO greift dann doch:**

- Du speicherst Kontakte von Personen **außerhalb** deiner Familie (Freunde,
  Kollegen) und nutzt diese in einer Weise, die über reine private
  Kommunikation hinausgeht.
- Du nutzt Yuvomi für **berufliche/geschäftliche Zwecke** (z. B. Steuerberater,
  Selbstständiger, Verein).
- Du gibst Zugang zur Instanz an Personen **außerhalb deines Haushalts**
  (Babysitter, Pflegekraft, Putzhilfe — sobald deren Daten dort liegen).
- Die Instanz ist **öffentlich aus dem Internet erreichbar** und du erlaubst
  Registrierungen Dritter.

**EuGH zur Reichweite (zur Vorgängernorm RL 95/46):** C-101/01 „Lindqvist"
(06.11.2003) und C-212/13 „Ryneš" (11.12.2014) legen die Ausnahme **eng** aus
— im Zweifel: Vorsicht walten lassen, DSGVO als anwendbar behandeln.

---

## 5. Verarbeitungsverzeichnis-Vorlage (Art. 30 DSGVO)

Diese Tabelle ist ein **Ausgangspunkt**, kein vollständiges VVT. Trage deine
konkrete Konfiguration ein und ergänze um eigene Verarbeitungen.

### 5.1 Stammdaten Verantwortlicher

| Feld | Inhalt |
|---|---|
| Verantwortlicher | <<BITTE ERGÄNZEN: Name, Anschrift, ggf. Vertreter>> |
| Kontakt Datenschutz | <<BITTE ERGÄNZEN: E-Mail, ggf. DSB nach § 38 BDSG ab 20 ständig mit automatisierter Verarbeitung befassten Personen>> |

### 5.2 Verarbeitungstätigkeiten

| # | Bezeichnung | Zweck | Rechtsgrundlage | Kategorien Betroffener | Kategorien Daten | Empfänger | Drittland | Löschfrist | TOMs |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Nutzerkonten / Authentifizierung | Login, Identifizierung | Art. 6 Abs. 1 lit. b | Nutzer der Instanz | E-Mail, Username, Passwort-Hash | <<OIDC-Provider falls aktiv>> | <<EU/Drittland>> | bis Account-Löschung | Argon2id-Hash (m=19456 KiB, t=2, p=1), HTTPS |
| 2 | Kalender / Termine | Haushaltskoordination | Art. 6 Abs. 1 lit. b; bei Gesundheitsangaben im Freitext zusätzlich Art. 9 Abs. 2 lit. a | Nutzer, ggf. Eingeladene | Termintitel, Teilnehmer, Ort, Freitext-Notizen (ggf. Gesundheitsangaben) | CalDAV-Server, Google Calendar und/oder Outlook/Microsoft Graph (falls Sync) | <<je nach Anbieter; Google/Microsoft ggf. USA>> | bis Löschung durch Nutzer; Outlook-Push löscht erst im nächsten Sync-Lauf, beim Trennen gar nicht | TLS, AVV (für private Microsoft-Konten nicht abschließbar, siehe 2.16) |
| 3 | Kontakte / CardDAV | Adressbuch | Art. 6 Abs. 1 lit. b/f | Nutzer, Kontakte | Name, Adresse, Telefon, E-Mail | CardDAV-Server (falls Sync) | <<je nach Anbieter>> | bis Löschung | TLS, AVV |
| 4 | Wetter | Anzeige Vorhersage | Art. 6 Abs. 1 lit. b | Nutzer | Koordinaten/Ortsname | Open-Meteo (CH); ggf. OpenWeather (UK) | CH/UK Angemessenheit | sofort nach Anfrage | TLS |
| 5 | Backups | Datensicherung | Art. 6 Abs. 1 lit. f | Nutzer und alle Datensubjekte der App | Vollbackup der DB | <<WebDAV-Provider>> | <<je nach Anbieter>> | <<Aufbewahrungs-Konzept, z. B. 30 Tage rollierend>> | Datenbank-Verschlüsselung (`DB_ENCRYPTION_KEY`), AVV |
| 6 | Dokumentablage | Gemeinsame Ablage und Kalenderanhänge | Art. 6 Abs. 1 lit. b/f | Nutzer und in Dokumenten genannte Personen | Dokumentdateien, Anhänge, Metadaten | <<lokaler Hoster, WebDAV-Provider oder Google Drive, falls aktiv>> | <<je nach Anbieter; Google ggf. USA>> | bis Löschung durch Nutzer, Provider-Papierkorb prüfen | TLS, eigener Pfad, AVV, Drive-ACL-Grenze, separates Backup |
| 7 | Sicherheits-/Betriebs-Logs | Missbrauchserkennung, Fehlersuche | Art. 6 Abs. 1 lit. f | Nutzer / Login-Versuchende | IP bei fehlgeschlagenen Logins, Fehler-Stacktraces | nur lokal | nein | **max. 30 Tage** | Rotation, Zugangsbeschränkung |
| 8 | MCP-/KI-Anbindung (falls genutzt) | Zugriff eines angebundenen KI-/Agent-Clients auf Instanzdaten | Art. 6 Abs. 1 lit. a/f; bei Art.-9-Daten zusätzlich Art. 9 Abs. 2 lit. a | Nutzer und in den Daten genannte Personen | verbundene KI-App: höchstens Aufgaben, Einkauf, Kalender mit Geburtstagen, Mahlzeiten; API-Token: je nach Scope, ggf. auch health/housekeeping | lokaler Client: keiner · Cloud: <<Anbieter>> | lokaler Client: nein · Cloud: <<je nach Anbieter>> | bis Trennen der App bzw. Token-Widerruf; Verbindung höchstens ein Jahr; beim Anbieter nach dessen Regeln | Freigabe je Person und Bereich, Token-Scoping (Least Privilege), TLS; bei Cloud: AVV, DPF/SCCs+TIA |
| 9 | Benachrichtigungen (Web Push / Kanäle / SMTP, falls genutzt) | Zustellung von Erinnerungen und Hinweisen | Art. 6 Abs. 1 lit. a/b; bei Medikamenten-Erinnerungen Art. 9 Abs. 2 lit. a | Nutzer der Instanz | Erinnerungsinhalte (ggf. Medikamentenname), Geräte-Endpoints, E-Mail-Adressen | Push-Dienst des Browsers (Inhalte verschlüsselt) · <<Gotify/ntfy-Ziel>> · <<SMTP-Provider>> | Push: USA möglich · sonst <<je nach Ziel>> | bis Abbestellung/Geräte-Abmeldung | RFC-8291-Verschlüsselung (Push), TLS, Selbsthosting der Kanäle |
| 10 | Gravatar-Profilbild (nur wenn `GRAVATAR_BASE_URL` gesetzt ist und ein Haushaltsmitglied es nutzt; ab Werk aus) | Einmalige Übernahme des Profilbilds von gravatar.com oder dem gewählten Spiegel | Art. 6 Abs. 1 lit. a | Nutzer der Instanz | SHA-256-Hash der E-Mail-Adresse, Server-IP | Automattic Inc. (gravatar.com) bzw. der vom Betreiber gewählte Spiegel | USA; DPF-Status prüfen | Hash: sofort nach Anfrage; Bild: bis Entfernen oder Ersetzen durch den Nutzer | TLS, SSRF-Schutz, Größen- und Typprüfung, kein Hintergrundabruf, nur Haushaltsmitglieder, `GRAVATAR_BASE_URL` ungesetzt oder leer = aus (Standard) |

### 5.3 Auftragsverarbeiter (Art. 28)

| Auftragsverarbeiter | Leistung | AVV abgeschlossen am | Drittland | Garantien |
|---|---|---|---|---|
| <<z. B. Hetzner Online GmbH>> | Server-Hosting | <<Datum>> | DE | AVV nach Art. 28; ISO 27001 |
| <<OpenWeather Ltd.>> | Wetter-API (falls aktiv) | <<Datum>> | UK | Angemessenheit; DPA |
| <<OIDC-Provider>> | Authentifizierung | <<Datum>> | <<EU/USA>> | <<AVV; ggf. DPF + SCCs>> |
| <<WebDAV-Provider>> | Backup- und/oder Dokument-Storage | <<Datum>> | <<je nach Anbieter>> | <<AVV; Datenbank-Verschlüsselung (`DB_ENCRYPTION_KEY`); Zugriffsbeschränkung>> |
| <<Google Ireland/Google LLC>> | Google-Drive-Dokumentspeicher (falls aktiv) | <<Datum>> | EU/USA | <<Google-DPA; DPF-Status; ggf. SCCs/TIA; drive.file>> |
| <<Microsoft Corp.>> | Outlook-Kalender-Push (falls aktiv) | **entfällt — kein AVV für private Konten** | USA | <<DPF-Status; Microsoft-Servicevertrag statt AVV; außerhalb der Haushaltsausnahme CalDAV-Ziel bevorzugen — siehe 2.16>> |

---

## 6. Quellen

- DSGVO konsolidiert (EUR-Lex CELEX 32016R0679):
  <https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32016R0679>
- BDSG: <https://www.gesetze-im-internet.de/bdsg_2018/>
- Liste der Angemessenheitsbeschlüsse der EU-Kommission:
  <https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en>
- UK-Angemessenheitsbeschluss 2021/1772:
  <https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32021D1772>
- Verlängerung bis 27.12.2031, Durchführungsbeschluss C(2025) 8771 vom 19.12.2025
  (Liste der Angemessenheitsbeschlüsse, siehe oben)
- CH-Angemessenheitsbeschluss 2000/518/EG:
  <https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32000D0518>
- EU-US Data Privacy Framework 2023/1795:
  <https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32023D1795>
- DPF-Liste:
  <https://www.dataprivacyframework.gov/list>
- DSK – Anwendungshinweise zum EU-US-DPF (04.09.2023):
  <https://www.datenschutzkonferenz-online.de/media/ah/230904_DSK_Ah_EU_US.pdf>
- EuGH C-582/14 „Breyer" (IP-Adressen als personenbezogene Daten):
  <https://curia.europa.eu/juris/liste.jsf?num=C-582/14>
- EuGH C-311/18 „Schrems II":
  <https://curia.europa.eu/juris/liste.jsf?num=C-311/18>
- EuGH C-212/13 „Ryneš" (enge Auslegung Haushaltsausnahme):
  <https://curia.europa.eu/juris/liste.jsf?num=C-212/13>
- EuGH C-101/01 „Lindqvist":
  <https://curia.europa.eu/juris/liste.jsf?num=C-101/01>
- BfDI – FAQ Drittland-Transfer:
  <https://www.bfdi.bund.de/DE/Buerger/Inhalte/AllgemeinDSGVO/InternationalerDatenverkehr/DrittstaatenuebermittlungArt44ff.html>
- EDSA Empfehlungen 01/2020 (ergänzende Maßnahmen):
  <https://edpb.europa.eu/our-work-tools/our-documents/recommendations/recommendations-012020-measures-supplement-transfer_de>
- Open-Meteo Datenschutz:
  <https://open-meteo.com/en/terms>
- OpenWeather Datenschutz / DPA:
  <https://openweather.co.uk/privacy-policy>

---

**Hinweis zur Aktualität:** Bitte Stand der Angemessenheitsbeschlüsse, des
DPF und der DPF-Listung deiner Dienstleister mindestens **halbjährlich**
verifizieren. Eine zentrale Quelle ist die o. g. Kommissions-Seite.
