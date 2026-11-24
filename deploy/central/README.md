# ardai cloud: Zentrale installieren

Die Zentrale sammelt die Meldungen der Worker (Status, Fähigkeiten, Aufgabenliste) und zeigt sie an. Sie führt keine Aufgaben aus
und braucht weder Agent-Logins noch Jira noch Git.

1. `compose.yaml` und `.env.example` (als `.env`) in ein Verzeichnis auf dem Server kopieren und die Werte anpassen.
2. `mkdir -p data secrets`, in `secrets/oidc_client` das Client-Geheimnis des Keycloak-Clients `ardai` ablegen (nur der Wert).
   `data` muss dem Benutzer `ARDAI_UID` gehören.
3. Im Keycloak (Realm `opxon-intern`, Client `ardai`) die Rückkehradresse `<ARDAI_PUBLIC_URL>/oidc/callback` eintragen und eine
   Gruppe `ardai-cloud` anlegen (Mitglieder dürfen die Zentrale bedienen; der Claim `groups` muss im Token stehen).
4. `docker compose up -d`. Davor einen Reverse-Proxy mit TLS auf `127.0.0.1:4711`.
5. Worker verbinden: In der Zentrale unter „Worker“ → „Worker verbinden“ einen Kopplungscode erzeugen (10 Minuten, einmalig).
   Im Worker unter „Cloud“ die Adresse der Zentrale und den Code eingeben.

Der Worker verbindet sich ausgehend (HTTPS); die Zentrale muss ihn nie erreichen. Ohne OIDC startet die Zentrale nur auf
127.0.0.1 (lokaler Test); für Zugriff von außen verweigert sie den Start ohne Anmeldung.

## Projekte

Unter „Projekte“ stehen die Projekte, die Worker an die Zentrale gesendet haben (Name, Revision, Git-Remote, Ticketsystem, wer es
zuletzt geändert hat, und welche Worker welche Revision haben). Git- und Jira-Zugangsdaten liegen hier nur verschlüsselt (AES-256-GCM, Schlüssel aus dem Passwort des Senders); die Zentrale kann sie nicht lesen.
Löschen entfernt das Projekt nur aus der Zentrale, Worker behalten ihre Kopie. Ein Worker sendet und importiert Projekte im Reiter „Cloud“;
eine neue Revision melden die Worker beim nächsten Statusbericht oder sofort nach einem Anstoß der Zentrale. Worker mit älterer Revision
erscheinen als „veraltet“.

## Warteschlange

Unter „Warteschlange“ reihst du Tickets eines angenommenen Projekts ein (Schlüssel eintragen). Ein Worker, bei dem der Schalter
„Tickets aus der Warteschlange der Zentrale ziehen“ (Reiter „Cloud“) an ist, bekommt bei freiem Agenten das erste passende Ticket seines
Projekts reserviert („wer zuerst kommt“); kein Ticket läuft auf zwei Workern. Jede Reservierung hat eine Epoche, ein Worker mit entzogener
Reservierung bricht ab. Fällt ein Worker aus, bleibt die Reservierung bestehen, bis du sie „übergibst“ (keine automatische Neuvergabe).
Worker, deren Projektstand veraltet ist oder im Konflikt steht, bekommen kein Ticket.
