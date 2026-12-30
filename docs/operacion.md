# Operación en producción

Guía corta para desplegar y operar ERP-IA. Las variables de la API están explicadas en `apps/api/.env.example`.

## Piezas

| Servicio | Imagen | Qué hace |
|---|---|---|
| `db` | `postgres:16-alpine` | Base de datos. Sin puertos publicados. |
| `migrate` | `erpia-api` | Aplica las migraciones pendientes y termina. |
| `api` | `erpia-api` (`apps/api/Dockerfile`) | API NestJS en el puerto 3110, usuario no root, `HEALTHCHECK` a `/api/salud`. |
| `web` | `erpia-web` (`apps/web/Dockerfile`) | nginx: sirve la SPA, agrega cabeceras de seguridad y CSP, y reenvía `/api` a la API. |

La web y la API comparten dominio: el navegador solo habla con nginx (`/` y `/api`), así que la CSP es `'self'` y no
hace falta CORS entre orígenes distintos. Pon TLS delante de nginx (balanceador o un proxy con certificados).

## Despliegue con Docker Compose

```sh
cp infra/prod.env.example infra/prod.env      # completar; no se versiona
docker compose -f infra/docker-compose.prod.yml --env-file infra/prod.env up -d --build
docker compose -f infra/docker-compose.prod.yml --env-file infra/prod.env ps
curl -fsS http://localhost:8080/api/salud/lista
```

- La primera vez, `infra/db/prod/01-roles.sh` crea el rol `erpia_app` con `ERPIA_APP_PASSWORD`. Ese rol no es dueño de
  las tablas ni tiene `BYPASSRLS`, así que queda sujeto a RLS. Las migraciones corren con `erpia_owner`.
- Orden de arranque: `db` sana, luego `migrate` (debe terminar bien) y después `api`. `web` espera a que la API esté sana.
- Para actualizar: construye o descarga las nuevas imágenes y repite `up -d`. El job de migración corre en cada despliegue.
- Claves de base de datos en hexadecimal (`openssl rand -hex 24`): van dentro de URLs de conexión.

### En el VPS compartido

ERP-IA corre también en el VPS de GUARDIAS, en `/opt/erpia`, con [infra/docker-compose.vps.yml](../infra/docker-compose.vps.yml). Tiene datos de demo, el registro de empresas cerrado y sin facturación ni correo.

```sh
cp infra/vps.env.example infra/vps.env   # la primera vez: dirección, puerto, llave y dominio; no se versiona
bash infra/publicar-vps.sh               # construye aquí, sube, respalda la base y reinicia solo ERP-IA
```

- **HTTPS:** lo pone el Caddy de GUARDIAS, con un bloque para su dominio en `/opt/guardias/deploy/Caddyfile`. Ese bloque también debe quedar en el repositorio de GUARDIAS: si no, su próximo despliegue puede quitarlo.
- **Netlify:** la dirección pública es https://erp-ia.netlify.app, que solo reenvía al VPS; la app no se copia ahí. Su configuración está en `infra/netlify/`, sin versionar, porque lleva la dirección del servidor y la clave con que Caddy reconoce a Netlify.
- **Demo pública:** con `DEMO=si` en `infra/vps.env`, el ingreso trae «Cuenta demo». Es una cuenta compartida, así que Caddy rechaza cambiar claves, segundo factor, usuarios, roles, integraciones y crear empresas. La base recién cargada está en `/opt/erpia/respaldos/demo-inicial.dump`.
- **Claves:** están solo en el servidor, en `/opt/erpia/.env` y `/opt/erpia/api.env`. La de las cuentas de demo, en `/opt/erpia/demo.clave`.
- **Correo, API_SII o asistente:** agrega sus variables a `api.env` y corre `docker compose up -d` en `/opt/erpia`.
- **Respaldos:** solo se hace uno antes de cada publicación, en `/opt/erpia/respaldos`. Antes de usarlo con datos reales, programa uno diario y cópialo fuera del servidor.

### Variables principales

| Variable | Dónde | Nota |
|---|---|---|
| `POSTGRES_PASSWORD` | db, migrate | Clave del dueño del esquema (`erpia_owner`). |
| `ERPIA_APP_PASSWORD` | db, api | Clave del rol de la API (`erpia_app`). |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | api | 32 bytes al azar, distintos. La API no arranca con valores de ejemplo. |
| `FACTURACION_MASTER_KEY` | api | 32 bytes en base64. Cifra las keys de API_SII, los secretos de integraciones y los del segundo factor. |
| `SEGUNDO_FACTOR_DIAS` | api | Días que dura «Confiar en este equipo» (30). En `0`, siempre se pide el código. |
| `ANTHROPIC_API_KEY`, `ASISTENTE_MODELO` | api | Asistente con IA. Opcionales: ver [Asistente con IA](#asistente-con-ia). |
| `CORS_ORIGIN` | api | URL pública de la web. |
| `SMTP_URL`, `CORREO_REMITENTE`, `WEB_URL`, `RECUPERACION_MINUTOS` | api | Correo: contraseña, documentos y avisos de cobranza. Opcionales: ver [Correo](#correo). |
| `TRUST_PROXY` | api | Ver abajo. Compose usa `1` (el nginx de la web). |
| `LIMITES_AUTH` | api | Límites de intentos de login, registro y refresco. Activos por defecto; no los apagues en producción. |
| `WORKER_ENABLED` | api | `false` en réplicas que no deben procesar la cola. Varias réplicas con worker son seguras (SKIP LOCKED). |
| `LOG_FORMATO` | api | `json` por defecto en producción. |
| `ADJUNTOS_MAX_MB` | api | MB de archivos adjuntos por empresa (1024). Van en la base: cuentan en el disco de Postgres y en cada respaldo. |
| `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_TX_TIMEOUT_MS`, `DB_CONNECT_TIMEOUT_MS` | api | Pool de Postgres. Réplicas x `DB_POOL_MAX` debe quedar bajo `max_connections`. |

### TRUST_PROXY

Define cuántos proxies hay delante de la API para que `req.ip` sea la IP real del cliente. De eso dependen los límites
de intentos del login (`LIMITES_AUTH`) y las IP permitidas de las llaves de integración.

- Solo el nginx de la web delante: `TRUST_PROXY=1`.
- Balanceador + nginx: `TRUST_PROXY=2`, o la lista de IP de los proxies.
- Nunca `true` si la API es alcanzable directamente desde Internet: cualquiera podría falsear `X-Forwarded-For`.

### Portal de indicadores

El dólar observado, el euro, la UF y la UTM se descargan solos cada día desde [mindicador.cl](https://mindicador.cl), que es público y no
pide clave. El servidor necesita salida a Internet por HTTPS.

- No se envía ningún dato de las empresas: solo el nombre del indicador y el año. Una respuesta se comparte entre las empresas.
- `CMF_API_KEY` agrega la API oficial de la CMF. Cada empresa elige su portal en Monedas y, si falla, se usa el otro (la UTM solo está en mindicador.cl).
- `INDICADORES_URL=off` desconecta la instalación de mindicador.cl.
- mindicador.cl es un servicio de terceros, sin garantía. Por eso un valor que cambia más que el tope de Parámetros (10 %) no se guarda y se avisa,
  y si el portal falla se reintenta cada 30 minutos.
- La descarga la hace el worker: con `WORKER_ENABLED=false` en todas las réplicas no corre.

### Página de presentación

Quien llega a la dirección de la web sin haber entrado ve la presentación, con botones para crear su empresa o iniciar sesión.

- `WEB_WHATSAPP` (por ejemplo `56912345678`) agrega el botón para escribir por WhatsApp. Sin él, el botón no aparece.
- `WEB_PRESENTACION=no` la quita y la web parte en el ingreso: sirve si la instalación es para una sola empresa.
- Ambas se fijan al construir la imagen de la web: si cambian, repite `up -d --build`.

### Botón «Cuenta demo»

Con `REGISTRO=cerrado` en la API, nadie crea su empresa desde el ingreso: la web quita el enlace «Crea tu empresa» y la API lo rechaza. Quien ya tiene cuenta sigue pudiendo agregar otra empresa. En el VPS va cerrado (`infra/docker-compose.vps.yml`).

La web compilada con `VITE_DEMO=si` muestra «Cuenta demo» en el ingreso, para revisar la app con los datos de `npm run seed:demo`. Sus claves son públicas: no lo uses en una instalación con datos reales. Sin esa variable, la web no trae ni el botón ni las claves.

### QR de las mesas

- Los QR de Configuración › Mesas y QR llevan a `WEB_URL/m/<código>` (o a la primera dirección de `CORS_ORIGIN`). Define la dirección
  pública definitiva **antes de imprimirlos**: si cambia el dominio, los impresos dejan de servir.
- Los celulares de los clientes deben poder abrir esa dirección por https. Diseño: [diseno-mesas.md](diseno-mesas.md).

## Correo

Sirve para que cada persona recupere su contraseña, para enviar documentos y estados de cuenta, y para los avisos de cobranza.
Sin configurarlo, la app no ofrece esos envíos y la contraseña la restablece un administrador de la empresa.

- Funciona con cualquier proveedor que ofrezca SMTP: `SMTP_URL=smtps://usuario:clave@servidor:465` (o `smtp://…:587`) y
  `CORREO_REMITENTE`. Los símbolos de la clave van codificados (`@` es `%40`).
- El enlace usa `WEB_URL` o, si falta, la primera dirección de `CORS_ORIGIN`. En producción la API no arranca si no es https.
- El dominio del remitente necesita SPF y DKIM, que entrega el proveedor; sin ellos los correos llegan como no deseados.
- El enlace sirve una vez, durante `RECUPERACION_MINUTOS` (60). Al usarlo se cierran todas las sesiones y se avisa por correo.
- Si un envío falla queda en el log «No se pudo enviar el correo de recuperación», con el código y sin la dirección.
- Los documentos, estados de cuenta y avisos salen por la cola (trabajo `correos.enviar`), desde la dirección de `CORREO_REMITENTE`
  con el nombre de cada empresa; las respuestas llegan al correo que la empresa puso en Configuración › Empresa. Una falla pasajera
  se reintenta hasta 4 veces más (1, 5, 15 y 60 minutos); un rechazo definitivo queda a la vista en la app, y uno que se cortó a la
  mitad no se repite solo, porque quizás llegó.
- Cada empresa tiene un tope diario (parámetro `correosDia`, 500). Revisa que el plan del proveedor alcance para todas.
- Los avisos de cobranza automáticos vienen apagados. Salen de lunes a viernes, entre las 8 y las 20 horas de Chile; la app no
  conoce los feriados.

### Asistente con IA

Funciona solo si el servidor tiene `ANTHROPIC_API_KEY` y la empresa lo activa en Configuración > Asistente con IA.

- La API llama a `https://api.anthropic.com`: el servidor necesita salida a Internet por HTTPS. Ignora `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN` y `ANTHROPIC_CUSTOM_HEADERS`, que pueden ser de otra herramienta.
- `ASISTENTE_MODELO` acepta `claude-opus-5-6` (por defecto), `claude-opus-5-5`, `claude-sonnet-5-6` y `claude-sonnet-5-5`. Con
  otro valor avisa en el log y usa el modelo por defecto. Los precios están en `apps/api/src/asistente/modelos.ts`: revísalos si
  Anthropic los cambia, porque de ahí salen el gasto y el tope.
- El tope es por empresa y mes (10 dólares si no se cambia). El gasto es una estimación: si alguien detiene una respuesta, el
  razonamiento de ese tramo no se alcanza a medir. Fija además un límite de gasto en la consola de Anthropic.
- Con Claude Opus 5.6, Anthropic exige conservar los datos 30 días
  ([fuente](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)).
- Los logs llevan el tipo de error y el id de la petición, nunca la clave, las preguntas ni los datos.
- La respuesta llega en vivo (`text/event-stream`). Un proxy delante del nginx no debe guardarla en búfer.
- Para rotar la clave: crea otra en la consola, cámbiala, reinicia la API y revoca la anterior.

## Migraciones

- `node apps/api/scripts/migrate.js` (o `npm run migrate`) con `MIGRATION_DATABASE_URL` (dueño del esquema).
- Toma `pg_advisory_lock`: si dos instancias migran a la vez, la segunda espera y luego no encuentra pendientes.
- Cada archivo corre en su propia transacción y se registra en `schema_migrations`. Si uno falla, se revierte solo ese
  archivo, el proceso termina con error y la API no arranca (Compose espera `service_completed_successfully`).
- Orden lexicográfico por nombre: `019_` < `019a_` < `019b_` < `020_`. Usa siempre tres dígitos.
- Solo hacia adelante: no hay "down". Para revertir, una migración nueva o restaurar un respaldo.
- La API con `DATABASE_URL` no migra al arrancar. Sin `DATABASE_URL` (PGlite, solo desarrollo) migra al iniciar con el
  mismo candado.

## Verificar el RUT de una empresa

Al registrarse, cualquiera puede escribir el RUT de otro. Por eso, un RUT sin verificar no es de nadie: puede haber varias empresas con
el mismo (la segunda debe confirmarlo). Cuando se verifica queda para una sola, y las demás con ese RUT dejan de facturar.

- **Automático:** el SII acepta un documento de la empresa. Solo acepta los firmados por alguien autorizado por ella.
- **Manual:** hace falta si la empresa ya existía en API_SII (por ejemplo, porque la usa otro sistema). Podría tener el certificado y
  los folios de su verdadero dueño, así que ERP-IA no entrega una llave sin verificar. También sirve para resolver una disputa.

Con `MIGRATION_DATABASE_URL` (dueño del esquema), después de revisar los antecedentes de quien lo pide:

```
npm run verificar-rut -- 76.086.428-5                  # lista las empresas con ese RUT
npm run verificar-rut -- 76.086.428-5 --empresa <id>   # lo verifica para esa empresa
npm run verificar-rut -- 76.086.428-5 --quitar <id>    # deshace una verificación equivocada
```

En el contenedor: `node apps/api/scripts/verificar-rut.mjs` con los mismos argumentos. Todo queda en la auditoría de cada empresa.

Al desconectar una empresa, ERP-IA borra su copia de la llave, pero la llave sigue vigente en API_SII: revócala ahí. Un caso no
queda cubierto: si alguien crea la empresa en API_SII desde ERP-IA y después su dueño sube ahí su certificado con otro sistema, el
primero podría emitir con él. Si un cliente dice que su empresa «ya existe» en API_SII y no la creó, revísalo antes de subir nada.

## Quitar el segundo factor

Si alguien pierde el celular y sus códigos de respaldo, se lo quita quien administra los usuarios de su empresa, en Configuración › Usuarios. Solo cuando nadie puede hacerlo desde la app (por ejemplo, el único dueño), y después de confirmar quién lo pide:

```
npm run quitar-segundo-factor -- correo@ejemplo.cl
```

En el contenedor, con `MIGRATION_DATABASE_URL`: `node apps/api/scripts/quitar-segundo-factor.js correo@ejemplo.cl`. Cierra las sesiones de la persona y queda en la auditoría de sus empresas.

## Monitoreo

- `GET /api/salud`: vida. Liviano (un `SELECT 1`). Lo usa el `HEALTHCHECK` del contenedor.
- `GET /api/salud/lista`: preparación. 200 si todo está bien, 503 si no. Revisa:
  - `baseDeDatos`: responde.
  - `migraciones`: no hay archivos de `infra/db/migrations` sin aplicar (una imagen nueva sin migrar da 503).
  - `worker`: si `WORKER_ENABLED` no es `false`, que haya completado un ciclo hace menos de `SALUD_WORKER_MINUTOS` (2).
    Y que no haya más de `SALUD_MAX_ATRASADOS` (100) trabajos pendientes vencidos hace más de `SALUD_ATRASO_MINUTOS` (15).
- Úsalo en el balanceador y en un monitor externo (cada 1 min; alerta tras 3 fallos seguidos).
- Logs: JSON de una línea en stdout/stderr con `ts`, `nivel`, `contexto`, `mensaje` e `idPeticion`. El log de acceso
  agrega `metodo`, `ruta` (sin query), `estado`, `ms` y `tenant`. No incluye cuerpos ni cabeceras. Los errores 500
  devuelven `idPeticion` al cliente: búscalo en los logs. nginx reenvía `X-Request-Id` (lo genera si no viene).
- Alertas útiles: 5xx > 1 % en 5 min, `/api/salud/lista` en 503, crecimiento de `jobs` con estado `fallido`.

## Respaldos

Respaldo lógico diario con `pg_dump` en formato custom, conservando 14 diarios y copiando fuera del servidor.

```sh
# /etc/cron.d/erpia-respaldo  (03:15 todos los días)
15 3 * * * root /opt/erpia/respaldo.sh >> /var/log/erpia-respaldo.log 2>&1
```

```sh
#!/bin/sh
# /opt/erpia/respaldo.sh
set -eu
cd /opt/erpia
archivo="erpia-$(date +%Y%m%d-%H%M).dump"
docker compose -f infra/docker-compose.prod.yml --env-file infra/prod.env exec -T db \
  pg_dump -U erpia_owner -d erpia -Fc -f "/respaldos/$archivo"
# Retención local: 14 días.
find infra/respaldos -name 'erpia-*.dump' -mtime +14 -delete
# Copia fuera del servidor (S3, otro host, etc.). Ejemplo:
# aws s3 cp "infra/respaldos/$archivo" s3://mi-bucket/erpia/ --storage-class STANDARD_IA
```

- `BACKUP_DIR` (por defecto `infra/respaldos`) se monta en `/respaldos` del contenedor `db`.
- Retención sugerida fuera del servidor: 14 diarios, 8 semanales y 12 mensuales (regla del bucket).
- Los respaldos contienen datos tributarios y personales: cífralos en reposo y restringe el acceso.
- `FACTURACION_MASTER_KEY` no está en el respaldo y sin ella no se descifran las keys de API_SII. Guárdala aparte, en
  un gestor de secretos.

### Prueba de restauración (mensual)

```sh
docker run -d --name erpia-restauracion -e POSTGRES_PASSWORD=temporal postgres:16-alpine
docker exec erpia-restauracion sh -c 'until pg_isready -U postgres; do sleep 1; done'
docker exec erpia-restauracion psql -U postgres -c "CREATE ROLE erpia_app LOGIN PASSWORD 'temporal'" -c "CREATE ROLE erpia_owner LOGIN" -c "CREATE DATABASE erpia OWNER erpia_owner"
docker cp infra/respaldos/erpia-AAAAMMDD-HHMM.dump erpia-restauracion:/tmp/r.dump
docker exec erpia-restauracion pg_restore -U postgres -d erpia --exit-on-error /tmp/r.dump
docker exec erpia-restauracion psql -U postgres -d erpia -c "SELECT count(*) FROM tenants" -c "SELECT max(nombre) FROM schema_migrations"
docker rm -f erpia-restauracion
```

Anota la fecha, el tamaño del respaldo y el tiempo que tomó. Un respaldo que nunca se restauró no cuenta.

## Rotación de secretos

| Secreto | Cómo rotar | Efecto |
|---|---|---|
| `JWT_ACCESS_SECRET` | Cambiar y reiniciar la API. | Los tokens de acceso vigentes dejan de valer; el front los renueva con el refresh. |
| `JWT_REFRESH_SECRET` | Cambiar y reiniciar. | Todas las sesiones se cierran: hay que volver a iniciar sesión. |
| `ERPIA_APP_PASSWORD` | `ALTER ROLE erpia_app PASSWORD '...'` como `erpia_owner`, actualizar `prod.env` y `up -d api`. | Breve corte de la API mientras reinicia. |
| `POSTGRES_PASSWORD` | `ALTER ROLE erpia_owner PASSWORD '...'` y actualizar `prod.env`. | Solo afecta al job de migración y a los respaldos. |
| `FACTURACION_MASTER_KEY` | No se rota en caliente: hay que reconectar cada empresa con API_SII y reconfigurar sus integraciones. Además, los códigos del segundo factor dejan de servir: cada persona entra con uno de respaldo y lo activa de nuevo, o se le [quita](#quitar-el-segundo-factor). | Planificar una ventana y avisar antes a quienes usan segundo factor. |

Cambiar `POSTGRES_PASSWORD` o `ERPIA_APP_PASSWORD` en `prod.env` no cambia la clave de una base ya inicializada: hay
que hacer el `ALTER ROLE`. Rota los secretos si una persona con acceso deja el equipo o si se filtran.
