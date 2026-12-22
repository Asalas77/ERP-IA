#!/bin/sh
# Producción: crea el rol de la API (erpia_app) con la clave de ERPIA_APP_PASSWORD la primera vez que se inicializa el
# volumen de Postgres. Reemplaza a infra/db/00-roles.sql, cuya clave fija es solo para desarrollo.
# erpia_app no es dueño de las tablas ni tiene BYPASSRLS: queda sujeto a Row Level Security.
# Sin "set -u": si el archivo no es ejecutable, el entrypoint de Postgres lo carga con "source" en su propio shell.
set -e
: "${ERPIA_APP_PASSWORD:?Falta ERPIA_APP_PASSWORD}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v clave="$ERPIA_APP_PASSWORD" <<'SQL'
CREATE ROLE erpia_app LOGIN PASSWORD :'clave';
SQL
