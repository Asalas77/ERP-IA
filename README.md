# ERP-IA

ERP con punto de venta para pymes chilenas de cuatro rubros: minimarket, botillería, ferretería y restaurante. Las boletas y facturas electrónicas las emite [API_SII](../API_SII), el proveedor de DTE propio.

El diseño completo del MVP está en [docs/diseno-mvp.md](docs/diseno-mvp.md).

## Estado

**Hito 0 (base) listo:** monorepo, registro de empresas con RUT validado, login con JWT, cambio de empresa, roles con permisos atómicos, sucursales y cajas, auditoría y cola de trabajos, con aislamiento por empresa en PostgreSQL (RLS). Siguiente: hito 1, catálogo e inventario.

## Estructura

| Ruta | Contenido |
|---|---|
| `apps/api` | API NestJS sobre PostgreSQL (`pg` y SQL), con la seguridad, la auditoría y la cola |
| `apps/web` | React y Vite: backoffice (y, desde el hito 2, el POS) |
| `packages/dominio` | Reglas compartidas por la API y la web: RUT, montos en pesos y redondeo de efectivo |
| `infra/db` | Rol de la base, migraciones SQL y script para PostgreSQL local |
| `docs` | Diseño del MVP |

## Puesta en marcha

Requisitos: Node.js 24 y npm 11.

```powershell
npm install
```

```powershell
Copy-Item apps/api/.env.example apps/api/.env
```

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

- Web: http://localhost:5180
- API: http://localhost:3100/api (salud en `/api/salud`)
- Sin `DATABASE_URL`, la API usa **PostgreSQL embebido** (PGlite) en `apps/api/.pglite`, con las migraciones aplicadas al iniciar. No hay que instalar nada, pero sirve solo para desarrollo.
- Datos de demostración (con la API en marcha): `npm run seed:demo`. Las credenciales de desarrollo están al inicio de `apps/api/scripts/seed-demo.mjs`.

### Con PostgreSQL

Con Docker:

```powershell
npm run db:up
```

O con un PostgreSQL local (pide la clave del superusuario `postgres` una vez):

```powershell
powershell -ExecutionPolicy Bypass -File infra\db\setup-local.ps1
```

Luego define `DATABASE_URL` y `MIGRATION_DATABASE_URL` en `apps/api/.env` (hay ejemplos en `.env.example`) y aplica las migraciones:

```powershell
npm run migrate
```

## Pruebas y calidad

```powershell
npm test
```

```powershell
npm run lint
```

```powershell
npm run typecheck
```

Las pruebas de la API levantan la aplicación completa por HTTP sobre PostgreSQL en memoria (PGlite), con las migraciones reales y la RLS activa. No necesitan Docker. La integración continua (`.github/workflows/ci.yml`) corre lint, tipos, pruebas y build.

## Seguridad

- **Aislamiento por empresa en la base:** las tablas de negocio tienen `tenant_id` y RLS forzada. La API se conecta como `erpia_app`, que no es dueño ni tiene `BYPASSRLS`, y cada transacción fija `app.tenant_id`. Las claves foráneas compuestas impiden apuntar a filas de otra empresa.
- **Cerrado por defecto:** toda ruta declara `@Publico()`, `@SoloSesion()` o `@Requiere(...)`. Si no declara nada, se rechaza siempre.
- **Permisos atómicos:** el código revisa permisos, nunca nombres de roles. El catálogo está en `apps/api/src/permisos/catalogo.ts`.
- **Sin escalada de privilegios:** quien no es dueño solo administra roles y personas con permisos que él mismo tiene.
- **Auditoría que solo crece:** `erpia_app` no puede editar ni borrar `audit_logs`.
- **Sesiones revocables:** "cerrar sesión en todos los dispositivos" invalida todos los tokens del usuario, y un cambio de rol o una desactivación aplica en la siguiente petición.

## API

| Método y ruta | Exige |
|---|---|
| `POST /api/auth/registro` · `POST /api/auth/login` · `POST /api/auth/refrescar` | Público |
| `GET /api/auth/yo` · `POST /api/auth/cambiar-empresa` · `POST /api/auth/cerrar-sesiones` | Sesión |
| `GET /api/empresa` · `POST /api/empresas` (otra empresa del mismo usuario) | Sesión |
| `PATCH /api/empresa` | `configuracion.editar` |
| `GET /api/sucursales` | Sesión |
| `POST /api/sucursales` · `PATCH /api/sucursales/:id` · `POST /api/sucursales/:id/cajas` · `PATCH /api/cajas/:id` | `configuracion.editar` |
| `GET /api/permisos` | Sesión |
| `GET/POST /api/usuarios` · `PATCH /api/usuarios/:id` · `GET/POST /api/roles` · `PATCH/DELETE /api/roles/:id` | `usuarios.gestionar` |
| `GET /api/auditoria` | `auditoria.ver` |
| `GET /api/salud` | Público |

Los errores responden `{ estado, mensaje, errores? }` en español, con los errores por campo en `errores` (por ejemplo, `"empresa.rut"`).
