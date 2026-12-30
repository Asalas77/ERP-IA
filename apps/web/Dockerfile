# syntax=docker/dockerfile:1
# Imagen de la web: build de Vite servido por nginx, con proxy de /api hacia la API. Desde la raíz del repositorio:
#   docker build -f apps/web/Dockerfile -t erpia-web .
# Variable al ejecutar: API_UPSTREAM (por defecto http://api:3110).

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/dominio/package.json packages/dominio/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# Solo las dependencias de la web y de @erpia/dominio (más las de la raíz, como TypeScript).
RUN npm ci --no-audit --no-fund --workspace @erpia/web --workspace @erpia/dominio --include-workspace-root --ignore-scripts \
  && npm rebuild esbuild
COPY packages/dominio packages/dominio
COPY apps/web apps/web
# Página de presentación: WhatsApp de contacto (56912345678) y VITE_PRESENTACION=no para partir en el ingreso.
ARG VITE_WHATSAPP=
ARG VITE_PRESENTACION=
# Solo para una demo pública: el botón «Cuenta demo» y su clave, que quedan a la vista en la página.
ARG VITE_DEMO=
ARG VITE_DEMO_CLAVE=
RUN npm run build -w @erpia/dominio && npm run build -w @erpia/web

FROM nginx:1.27-alpine
ENV API_UPSTREAM=http://api:3110
# Solo se reemplaza API_UPSTREAM en la plantilla: las variables de nginx ($host, $uri...) quedan intactas.
ENV NGINX_ENVSUBST_FILTER=^API_UPSTREAM$
RUN rm -f /etc/nginx/conf.d/default.conf
COPY apps/web/nginx/seguridad.conf /etc/nginx/snippets/seguridad.conf
COPY apps/web/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
