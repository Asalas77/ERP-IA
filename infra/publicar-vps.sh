#!/usr/bin/env bash
# Publica o actualiza ERP-IA en el VPS compartido, detrás del Caddy de GUARDIAS. Desde la raíz del proyecto, en Git Bash:
#
#   bash infra/publicar-vps.sh [version]      # sin versión, usa la fecha y hora
#
# La dirección, el puerto, la llave y el dominio van en infra/vps.env, que no se versiona.
#
# Construye las dos imágenes aquí (el servidor tiene 1 CPU y 2 GB), las sube en trozos verificados porque el servidor corta las
# conexiones largas, respalda la base si ya existe y levanta /opt/erpia. Las claves se generan en el servidor la primera vez y
# nunca salen de ahí. No toca otras aplicaciones, no borra nada y no cambia el Caddyfile: ver docs/operacion.md.
set -euo pipefail

VERSION="${1:-$(date +%Y%m%d-%H%M)}"
cd "$(dirname "$0")/.."
[ -f infra/vps.env ] || { echo "Falta infra/vps.env: copia infra/vps.env.example y complétalo."; exit 1; }
. infra/vps.env
: "${VPS:?Falta VPS en infra/vps.env}" "${PUERTO_SSH:?Falta PUERTO_SSH en infra/vps.env}" "${LLAVE:?Falta LLAVE en infra/vps.env}" "${DOMINIO:?Falta DOMINIO en infra/vps.env}"
DIR=/opt/erpia
WEB="${WEB:-https://$DOMINIO}"
OPTS=(-i "$LLAVE" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10)
remoto() { ssh "${OPTS[@]}" -p "$PUERTO_SSH" "$VPS" "$@"; }
suma() { sha256sum "$1" | cut -d' ' -f1; }

echo "Construyendo la versión $VERSION..."
docker build -q -f apps/api/Dockerfile -t "erpia-api:$VERSION" . >/dev/null
# Con DEMO=si en infra/vps.env, la web trae el botón «Cuenta demo», con la clave que está en el servidor.
demo=()
if [ "${DEMO:-}" = si ]; then demo=(--build-arg VITE_DEMO=si --build-arg "VITE_DEMO_CLAVE=$(remoto "cat $DIR/demo.clave" | tr -d '\r\n')"); fi
docker build -q -f apps/web/Dockerfile "${demo[@]}" --build-arg "VITE_WHATSAPP=${WHATSAPP:-}" -t "erpia-web:$VERSION" . >/dev/null

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
docker save "erpia-api:$VERSION" "erpia-web:$VERSION" | gzip -6 > "$tmp/imagen.tar.gz"
split -b 16M -d "$tmp/imagen.tar.gz" "$tmp/trozo."
echo "Subiendo $(( $(stat -c %s "$tmp/imagen.tar.gz") / 1048576 )) MB en $(ls "$tmp"/trozo.* | wc -l) trozos..."
remoto "umask 077; mkdir -p $DIR/subida $DIR/respaldos"
for f in "$tmp"/trozo.*; do
  n=$(basename "$f"); esperado=$(suma "$f"); intentos=0
  until [ "$(remoto "sha256sum $DIR/subida/$n 2>/dev/null | cut -d' ' -f1" || true)" = "$esperado" ]; do
    intentos=$((intentos + 1)); [ "$intentos" -le 6 ] || { echo "No se pudo subir $n"; exit 1; }
    scp -q "${OPTS[@]}" -P "$PUERTO_SSH" "$f" "$VPS:$DIR/subida/$n" || sleep 3
  done
  echo "  $n ok"
done
remoto "cd $DIR/subida && cat trozo.* > imagen.tar.gz && echo '$(suma "$tmp/imagen.tar.gz")  imagen.tar.gz' | sha256sum -c --quiet - && gunzip -c imagen.tar.gz | docker load && cd .. && rm -r subida"

echo "Configurando $DIR..."
tr -d '\r' < infra/docker-compose.vps.yml | remoto "cat > $DIR/docker-compose.yml"
tr -d '\r' < infra/db/prod/01-roles.sh | remoto "cat > $DIR/01-roles.sh && chmod 644 $DIR/01-roles.sh"
remoto "bash -s" <<FIN
set -e
cd $DIR
umask 077
[ -f .env ] || printf 'POSTGRES_PASSWORD=%s\nERPIA_APP_PASSWORD=%s\nERPIA_VERSION=$VERSION\n' "\$(openssl rand -hex 24)" "\$(openssl rand -hex 24)" > .env
[ -f api.env ] || printf 'JWT_ACCESS_SECRET=%s\nJWT_REFRESH_SECRET=%s\nFACTURACION_MASTER_KEY=%s\nCORS_ORIGIN=$WEB\nWEB_URL=$WEB\n' "\$(openssl rand -base64 32)" "\$(openssl rand -base64 32)" "\$(openssl rand -base64 32)" > api.env
if docker ps --format '{{.Names}}' | grep -qx erpia-db; then
  docker exec erpia-db pg_dump -U erpia_owner -Fc erpia > "respaldos/antes-de-$VERSION.dump"
  echo "Respaldo: respaldos/antes-de-$VERSION.dump"
fi
sed -i 's/^ERPIA_VERSION=.*/ERPIA_VERSION=$VERSION/' .env
docker compose up -d 2>&1 | tail -3
docker exec erpia-web wget -q -O - http://127.0.0.1/api/salud/lista
echo
docker ps --filter name=erpia --format '{{.Names}}: {{.Status}} · {{.Image}}'
FIN
echo "Listo: $VERSION en $DIR."
