# syntax=docker/dockerfile:1
# Imagen de la API. Se construye desde la raíz del repositorio:
#   docker build -f apps/api/Dockerfile -t erpia-api .
# La misma imagen corre las migraciones: node apps/api/scripts/migrate.js (con MIGRATION_DATABASE_URL).

ARG NODE_IMAGE=node:24-alpine

# --- Dependencias completas y compilación ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/dominio/package.json packages/dominio/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# --ignore-scripts: el postinstall de la raíz compila @erpia/dominio, que todavía no está copiado (se compila abajo).
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY packages/dominio packages/dominio
COPY apps/api apps/api
RUN npm run build -w @erpia/dominio && npm run build -w @erpia/api

# --- Solo dependencias de producción de la API ------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/dominio/package.json packages/dominio/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @erpia/api --include-workspace-root=false \
  && npm cache clean --force

# --- Imagen final -----------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=3110 \
    LOG_FORMATO=json
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/dominio/package.json ./packages/dominio/package.json
COPY --from=build /app/packages/dominio/dist ./packages/dominio/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY apps/api/scripts/migrate.js apps/api/scripts/verificar-rut.mjs apps/api/scripts/quitar-segundo-factor.js ./apps/api/scripts/
# Migraciones: el job de migración las aplica y /api/salud/lista las compara con la base.
COPY infra/db ./infra/db
# Los archivos quedan de root y solo lectura para la app: el proceso corre como "node", sin permisos de escritura.
USER node
EXPOSE 3110
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/salud" || exit 1
CMD ["node", "apps/api/dist/main.js"]
