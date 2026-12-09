# AsTeRICS AAC auf dem vServer

Klonen, in den Projektordner wechseln und dort starten. Das vorhandene Traefik-Netz heißt `traefik_traefik-network`. Der Router verwendet `uk.cw-wwrl.de`, den Einstiegspunkt `websecure` und den Zertifikatsresolver `myresolver`.

```bash
git clone https://github.com/brokensmile-de/asterics-aac-docker.git
cd asterics-aac-docker
if ! grep -q '^COUCHDB_PASSWORD=.' .env 2>/dev/null; then
  password=$(openssl rand -hex 32) &&
    (umask 077; printf '\nCOUCHDB_PASSWORD=%s\n' "$password" >> .env)
fi
chmod 600 .env
docker compose up -d --build
```

Bei einer bestehenden Installation die bisherige `.env` übernehmen. Auth und CouchDB lesen dieselben Zugangsdaten daraus. Der Standard-Benutzer für die Datenbank ist `asterics-admin`.

## Dateien neben Compose

- `aac/current/index.html` und `aac/current/app/` enthalten das ausgelieferte Frontend. Bei einem neuen Build schreibt Compose die Dateien in einen neuen Release-Ordner unter `aac/` und aktualisiert den Link `current`.
- `auth.cjs` ist der eingebundene Einstiegspunkt für den Kontodienst. `Caddyfile` und `couchdb.ini` enthalten die Serverkonfiguration.
- `couchdb-data/` enthält Online-Konten und Raster. Die Dateien werden vom CouchDB-Container verwaltet.
- `.env` enthält das Admin-Passwort. `.env`, `aac/` und `couchdb-data/` sind von Git ausgeschlossen.

## Bestehendes Docker-Volume übernehmen

Diesen Abschnitt vor dem ersten Start der neuen Compose-Version ausführen, wenn die bisherige CouchDB bereits Daten in einem Docker-Volume hat. Im bisherigen Projektordner arbeiten, damit Compose den alten Container findet. Bei einem Wechsel des Projektordners das gefundene Volume in den Zielordner der neuen Compose-Datei kopieren.

```bash
(
  set -eu
  container=$(docker compose ps -aq couchdb)
  test -n "$container"
  volume=$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/opt/couchdb/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$container")
  test -n "$volume"
  mkdir -p couchdb-data
  test -z "$(ls -A couchdb-data)"
  docker compose stop
  docker run --rm \
    --mount "type=volume,source=$volume,target=/old,readonly" \
    --mount "type=bind,source=$PWD/couchdb-data,target=/new" \
    alpine:3 sh -ec 'cp -a /old/. /new/'
  docker compose up -d --build
)
```

Das alte Volume bleibt als Rückfallkopie erhalten. Nach dem Start mit einem vorhandenen Konto anmelden und ein bestehendes Raster öffnen.

## Backup

Den Stack für die Dateisicherung stoppen und danach wieder starten. Dieses Beispiel sichert den gesamten Ordner einschließlich Frontend, Backend-Konfiguration, Datenbank und `.env` in ein Archiv im übergeordneten Ordner.

```bash
docker compose stop
backup="../asterics-aac-$(date +%F-%H%M%S).tar.gz"
(umask 077; sudo tar -czf - . > "$backup")
docker compose start
```

Das Archiv enthält Zugangsdaten und Kontodaten. Den Zugriff darauf entsprechend beschränken.
