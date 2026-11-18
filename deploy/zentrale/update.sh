#!/usr/bin/env bash
# Run on the central host from the unpacked update bundle. Replaces only central.
set -Eeuo pipefail
umask 077
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=${ARDAI_DEPLOY_ROOT:-/srv/ardai/central}
test -s "$release_dir/app-source.tar.gz"
cd "$root"
compose=(docker compose --env-file .env -f compose.yaml)
central_id=$("${compose[@]}" ps -a -q central)
test -n "$central_id"
project=$(docker inspect "$central_id" --format '{{index .Config.Labels "com.docker.compose.project"}}')
old_image=$(docker inspect "$central_id" --format '{{.Image}}')
old_ref=$(docker inspect "$central_id" --format '{{.Config.Image}}')
broker_id=$("${compose[@]}" ps -q mosquitto)
test -n "$broker_id"
compose=(docker compose -p "$project" --env-file .env -f compose.yaml)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
rollback_image="ardai:central-rollback-$stamp"
docker image tag "$old_image" "$rollback_image"
next_app=$(mktemp -d "$root/.app-update.XXXXXXXX")
tar --no-same-owner --same-permissions -xzf "$release_dir/app-source.tar.gz" -C "$next_app"
test -f "$next_app/orchestrator.mjs"
test -f "$next_app/Dockerfile"
backup_dir=''
source_switched=false
deployed=false
rollback() {
  code=$?
  trap - ERR
  set +e
  echo 'Update fehlgeschlagen; bisherige Konfiguration und Anwendung werden wiederhergestellt.' >&2
  if [[ -n "$backup_dir" ]]; then
    cp "$backup_dir/.env" "$root/.env"
    cp "$backup_dir/compose.yaml" "$root/compose.yaml"
    if [[ "$old_ref" != sha256:* ]]; then docker image tag "$rollback_image" "$old_ref"; fi
    if $source_switched; then
      if [[ -d "$root/app" ]]; then mv "$root/app" "$backup_dir/app-failed"; fi
      if [[ -d "$backup_dir/app-before" ]]; then mv "$backup_dir/app-before" "$root/app"; fi
    fi
    if $deployed; then "${compose[@]}" up -d --no-deps --no-build central; fi
    echo "Private Sicherung: $backup_dir" >&2
  fi
  if [[ -d "$next_app" ]]; then rmdir "$next_app" 2>/dev/null || true; fi
  exit "$code"
}
trap rollback ERR
backup_dir=$(python3 "$release_dir/update-config.py" --root "$root" --template "$release_dir/defaults" \
  --project "$project" --source "$root/app" --image "ardai:central-$stamp")
printf '%s\n' "$rollback_image" > "$backup_dir/rollback-image"
printf '%s\n' "$old_ref" > "$backup_dir/previous-image-ref"
printf '%s\n' "$project" > "$backup_dir/compose-project"
python3 - "$root/installation.sqlite" "$backup_dir/installation.sqlite" <<'PY'
import os, sqlite3, sys
source = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True)
destination = sqlite3.connect(sys.argv[2])
source.backup(destination)
destination.close()
source.close()
os.chmod(sys.argv[2], 0o600)
PY
source_switched=true
if [[ -d "$root/app" ]]; then mv "$root/app" "$backup_dir/app-before"; fi
mv "$next_app" "$root/app"
"${compose[@]}" config --quiet
"${compose[@]}" build central
"${compose[@]}" run --rm --no-deps central distributed --help
deployed=true
"${compose[@]}" up -d --no-deps --no-build central
published=$("${compose[@]}" port central 4710 | head -n 1)
https_port=${published##*:}
stack_environment=$("${compose[@]}" config --environment)
tls_name=$(sed -n 's/^ARDAI_TLS_SERVERNAME=//p' <<< "$stack_environment")
public_url=$(sed -n 's/^ARDAI_PUBLIC_URL=//p' <<< "$stack_environment")
public_host=${public_url#*://}
public_host=${public_host%%/*}
test -n "$tls_name"
test -n "$public_host"
healthy=false
for attempt in {1..60}; do
  if curl --silent --show-error --fail --connect-timeout 2 --max-time 4 \
    --cacert "$root/tls/ca.crt" --resolve "$tls_name:$https_port:127.0.0.1" \
    -H "Host: $public_host" "https://$tls_name:$https_port/healthz" > "$backup_dir/healthcheck"; then
    healthy=true
    break
  fi
  sleep 1
done
$healthy
test "$broker_id" = "$("${compose[@]}" ps -q mosquitto)"
trap - ERR
echo 'Zentrale aktualisiert; interner TLS-Healthcheck erfolgreich. Broker unverändert.'
echo "Private Sicherung und vorheriger Quellstand: $backup_dir"
echo "Rollback-Image: $rollback_image"
"${compose[@]}" ps
