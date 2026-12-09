# ERP-IA

ERP con punto de venta para pymes chilenas de cuatro rubros: minimarket, botillería, ferretería y restaurante. Las boletas y facturas electrónicas las emite [API_SII](../API_SII), el proveedor de DTE propio.

El diseño completo del MVP está en [docs/diseno-mvp.md](docs/diseno-mvp.md).

## Estado

- **Hito 0 (base) listo:** monorepo, registro de empresas con RUT validado, login con JWT, cambio de empresa, roles con permisos atómicos, sucursales y cajas, auditoría y cola de trabajos, con aislamiento por empresa en PostgreSQL (RLS).
- **Hito 1 (catálogo e inventario) listo:** productos simples, pesables, packs y servicios; códigos de barra; categorías iniciales por rubro; ILA, alcohol y envases retornables; stock por sucursal con kardex, costo promedio ponderado, ingresos, mermas, ajustes y conteos; alertas de stock mínimo; importación desde Excel o CSV (5.000 productos en unos 4 segundos).
- **Hito 2 (POS y caja) listo:** punto de venta en modo rápido (lector de códigos, `3*código`, etiquetas de balanza, búsqueda sin tildes, atajos F2–F12), aviso de mayoría de edad y envases retornables, descuentos con tope por rol, ventas en espera, cobro con pagos mixtos y redondeo del efectivo (Ley 20.956), comprobante de 80 mm, turnos con ingresos, retiros y cierre ciego. Las ventas descuentan stock en el kardex; los totales usan las mismas reglas de API_SII. Una prueba automática cierra un turno de 200 ventas al peso.
- **Hito 3 (documentos tributarios) listo:** conexión de cada empresa con API_SII (datos del emisor, certificado digital y CAF), boletas, facturas y notas de crédito desde el POS, clientes con RUT validado, devoluciones con reingreso de stock y nota de crédito, PDF térmico de 80 mm, cola de emisión con reintentos (si API_SII no responde, la venta no se pierde), envío al SII y consulta de estados cada 2 minutos, y alertas de documentos sin folio o rechazados. Una prueba de contrato valida los cuerpos contra el esquema real de API_SII.
- **Hito 4 (rubros) listo:** presets por rubro; modo mesón para ferretería con stock y ubicación a la vista, venta por metro y cotizaciones (hoja carta para imprimir o guardar en PDF, vigencia, y venta posterior al precio cotizado aunque el precio haya cambiado); modo restaurante con modificadores (obligatorios, con precio extra), notas por plato, número de pedido diario, propina voluntaria fuera del total del documento, comandas por estación (cocina y bar) impresas o en la **pantalla de cocina** (`/cocina`); botillería con packs, envases y aviso de edad.
- **Hito C1 (compras) listo:** proveedores (se crean solos al llegar su primera factura), bandeja de documentos recibidos que se trae desde API_SII cada 30 minutos o con **Traer del SII**, clasificación de cada línea como mercadería (con unidades por pack y aprendizaje del código del proveedor) o gasto, aceptación y reclamo ante el SII dentro del plazo de 8 días, acuse de recibo, registro manual de boletas, honorarios (con la retención del año), facturas de compra y compras sin documento, órdenes de compra con aprobación y recepción parcial en bodega, cruce de tres vías (orden, recepción y factura, con tolerancia de 2 % en el costo) sin duplicar stock, notas de crédito que rebajan su factura, y cuentas por pagar con antigüedad por tramos, pagos parciales o masivos y anulación. Diseño completo de contabilidad y finanzas en `docs/diseno-contabilidad.md`; integraciones con CRMV, RRHH, INVENTARIO e inicio de sesión único en `docs/diseno-integraciones.md`.
- **Hito C2 (núcleo contable) listo:** plan de cuentas por rubro con determinación de cuentas (por categoría de producto y de gasto), centros de costo por sucursal y dimensiones libres; asientos automáticos en la misma transacción que el hecho (boletas resumidas al cerrar el turno, facturas una por una con su cliente, costo de ventas desde el kardex, diferencias de caja, retiros, devoluciones, mermas y ajustes, recepciones contra orden, compras, honorarios y pagos a proveedores, con reversa al anular); asientos manuales, de ajuste y recurrentes, reversas, saldos de apertura desde Excel y recontabilización de lo registrado antes; libros IFRS y tributario; períodos con cierre y reapertura; libro diario, mayor y balance de 8 columnas con navegación hasta el documento de origen. La base de datos garantiza que cada asiento cuadra, que nadie modifica ni borra el libro y que un mes cerrado no recibe asientos.
- **Hito C3 (tesorería y cobranza) listo:** cuentas de tesorería (bancos, caja chica, Transbank, inversiones y créditos); importación de cartolas en CSV o Excel con los formatos de BancoEstado, Banco de Chile, Santander, BCI, Scotiabank e Itaú reconocidos solos y sin duplicar al reimportar; calce automático (mismo monto con pagos, cobros, depósitos y cheques; abonos de Transbank con su comisión e IVA; RUT en la glosa; reglas aprendidas) con confirmación en bloque, conciliación a mano e informe de conciliación; ventas a crédito con límite y bloqueo desde el POS; cobros con aplicación a las facturas más antiguas; cheques recibidos y girados con depósito y protesto; caja chica y fondos por rendir; nóminas de pago en CSV; créditos bancarios con tabla de amortización e inversiones; intereses por mora con nota de débito electrónica (tipo 56); castigos; factoring con y sin responsabilidad; antigüedad de cuentas por cobrar y flujo de caja proyectado a 30, 60 o 90 días. Todo con sus asientos automáticos.
- **Hito C4 (impuestos mensuales) listo:** libros de compras y ventas desde lo registrado (exportables a CSV y con el libro electrónico vía API_SII); propuesta de F29 calculada sola el día 1 de cada mes, con cada línea abierta hasta sus documentos (débitos y créditos de IVA, remanente reajustado por UTM, PPM, retenciones de honorarios y de facturas de compra); presentación con folio y pago con su asiento, y rectificatorias que contabilizan solo la diferencia; cuadratura documento por documento con el RCV del SII (CSV del sitio) y carga del informe de boletas de honorarios electrónicas recibidas. ERP-IA no guarda la clave tributaria: el F29 se presenta en sii.cl.
- **Hito I1 (contrato común de integración) listo en ERP-IA:** llaves de integración por empresa (solo se guarda su hash, con permisos, lista de IP, límite por minuto y revocación) para las rutas `/api/integracion/v1`, que pasan por la misma RLS; eventos en un outbox entregados como webhooks firmados con HMAC, con reintentos y alerta tras 24 horas; webhooks entrantes con firma, ventana de 5 minutos y protección contra repetición; idempotencia, ids externos, cuadratura nocturna y la pantalla **Configuración › Integraciones**. Falta el lado de CRMV, RRHH e INVENTARIO.
- Siguiente: I1 (contrato de integración) y C3 (tesorería y cobranza); después, hito 5 (reportes e IA). Antes de producción falta la certificación real ante el SII, con el certificado y los CAF de la empresa.

## Estructura

| Ruta | Contenido |
|---|---|
| `apps/api` | API NestJS sobre PostgreSQL (`pg` y SQL), con la seguridad, la auditoría y la cola |
| `apps/web` | React y Vite: backoffice (y, desde el hito 2, el POS) |
| `packages/dominio` | Reglas compartidas por la API y la web: RUT, montos en pesos, redondeo de efectivo y totales de boleta y factura |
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
- API: http://localhost:3110/api (salud en `/api/salud`)
- Sin `DATABASE_URL`, la API usa **PostgreSQL embebido** (PGlite) en `apps/api/.pglite`, con las migraciones aplicadas al iniciar. No hay que instalar nada, pero sirve solo para desarrollo.
- Datos de demostración (con la API en marcha): `npm run seed:demo`. Crea tres empresas (minimarket, ferretería y restaurante) con productos y la facturación conectada a la API_SII simulada; las credenciales de desarrollo están al inicio de `apps/api/scripts/seed-demo.mjs`. La API_SII simulada guarda su estado en `apps/api/.api-sii-simulada.json`, así que sobrevive a un reinicio.

### Facturación en desarrollo

Para emitir documentos sin el SII, hay una API_SII simulada que asigna folios, acepta los envíos y entrega PDF:

```powershell
npm run api-sii:simulada
```

En `apps/api/.env`, define `API_SII_URL=http://127.0.0.1:3210`, `API_SII_PLATAFORMA_KEY=plataforma-de-prueba` y una `FACTURACION_MASTER_KEY` (32 bytes en base64; el comando para generarla está en `.env.example`). Luego, en la web, entra a **Configuración › Facturación electrónica** y conecta la empresa. La simulada también trae facturas de proveedores de ejemplo: aparecen en **Compras › Documentos de proveedores** con **Traer del SII**. Las empresas conectadas antes del hito C1 deben volver a conectarse para que su key incluya los permisos de recepción (`recepcion.leer` y `recepcion.responder`). Para usar la API_SII real, apunta `API_SII_URL` a ella y usa su key de plataforma.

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

Las pruebas de la API levantan la aplicación completa por HTTP sobre PostgreSQL en memoria (PGlite), con las migraciones reales y la RLS activa. No necesitan Docker. La prueba de contrato con API_SII usa la compilación de API_SII (`../API_SII/apps/api/dist`) y se omite si no está compilada. La integración continua (`.github/workflows/ci.yml`) corre lint, tipos, pruebas y build.

## Seguridad

- **Aislamiento por empresa en la base:** las tablas de negocio tienen `tenant_id` y RLS forzada. La API se conecta como `erpia_app`, que no es dueño ni tiene `BYPASSRLS`, y cada transacción fija `app.tenant_id`. Las claves foráneas compuestas impiden apuntar a filas de otra empresa.
- **Cerrado por defecto:** toda ruta declara `@Publico()`, `@SoloSesion()` o `@Requiere(...)`. Si no declara nada, se rechaza siempre.
- **Permisos atómicos:** el código revisa permisos, nunca nombres de roles. El catálogo está en `apps/api/src/permisos/catalogo.ts`.
- **Sin escalada de privilegios:** quien no es dueño solo administra roles y personas con permisos que él mismo tiene.
- **Auditoría que solo crece:** `erpia_app` no puede editar ni borrar `audit_logs`.
- **Keys de API_SII cifradas:** la key de cada empresa se guarda con AES-256-GCM y la clave maestra `FACTURACION_MASTER_KEY`; la key de plataforma solo crea empresas y sus keys.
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
| `GET /api/categorias` · `GET /api/productos` (`buscar`, `categoriaId`, `limite`, `desde`) · `GET /api/productos/:id` | Sesión (el costo solo se ve con permisos de inventario o reportes) |
| `POST/PATCH /api/categorias` · `POST /api/productos` · `PATCH /api/productos/:id` · `POST /api/productos/importar` | `productos.editar` (cambiar un precio exige además `precios.editar`) |
| `POST /api/stock/movimientos` (ingreso, merma, ajuste o conteo) · `GET /api/stock/alertas` · `GET /api/productos/:id/kardex` | `stock.ajustar` |
| `GET /api/cajas/:id/turno` · `POST /api/ventas` · `GET /api/ventas/:id` | `ventas.crear` (descuentos: `descuentos.aplicar` y, sobre el tope, `descuentos.sobre_tope`) |
| `POST /api/cajas/:id/turnos` · `POST /api/turnos/:id/movimientos` | `caja.abrir` (los retiros exigen además `caja.retirar`) |
| `POST /api/turnos/:id/cerrar` | `caja.cerrar` |
| `GET /api/turnos/:id/informe` | `reportes.ver` |
| `GET /api/ventas?numero=` · `POST /api/ventas/:id/devoluciones` | `devoluciones.crear` |
| `GET /api/clientes` (`buscar`) · `GET /api/clientes/rut/:rut` | Sesión |
| `POST /api/clientes` · `PATCH /api/clientes/:id` | `clientes.editar` |
| `GET /api/facturacion` · `PUT /api/facturacion/datos` · `POST /api/facturacion/conectar` · `POST /api/facturacion/certificado` · `POST /api/facturacion/caf` | `configuracion.editar` |
| `GET /api/documentos` · `GET /api/documentos/alertas` · `POST /api/documentos/:id/reintentar` | `documentos.leer` |
| `GET /api/documentos/:id/pdf` | `ventas.crear` o `documentos.leer` |
| `GET /api/proveedores` (`buscar`, `todos`) · `GET /api/proveedores/:id` · `GET /api/categorias-gasto` | `compras.ver` |
| `POST /api/proveedores` · `PATCH /api/proveedores/:id` · `POST /api/categorias-gasto` | `compras.editar` |
| `GET /api/compras` (`estado`, `proveedorId`, `desde`, `hasta`, `buscar`, `conSaldo`) · `GET /api/compras/resumen` · `GET /api/compras/:id` | `compras.ver` |
| `POST /api/compras` (registro manual) · `PATCH /api/compras/:id` (clasificar) · `POST /api/compras/sincronizar` · `POST /api/compras/:id/aceptar` · `POST /api/compras/:id/acuse` · `POST /api/compras/:id/anular` | `compras.editar` (aceptar ante el SII exige además `compras.aprobar`) |
| `POST /api/compras/:id/reclamar` · `POST /api/ordenes-compra/:id/aprobar` | `compras.aprobar` |
| `GET /api/ordenes-compra` (`estado`, `proveedorId`) · `GET /api/ordenes-compra/:id` | `compras.ver` |
| `POST /api/ordenes-compra` (queda aprobada si quien la crea puede aprobar) · `POST /api/ordenes-compra/:id/anular` · `POST /api/ordenes-compra/:id/cerrar` | `compras.editar` |
| `POST /api/ordenes-compra/:id/recepciones` | `stock.ajustar` |
| `GET /api/cuentas-por-pagar` · `GET /api/cuentas-por-pagar/:proveedorId` · `GET /api/pagos-proveedores` · `GET /api/pagos-proveedores/:id` | `compras.ver` |
| `POST /api/pagos-proveedores` · `POST /api/pagos-proveedores/:id/anular` | `pagos.crear` |
| `GET /api/contabilidad/resumen` · `cuentas` · `determinacion` · `centros-costo` · `dimensiones` · `periodos` · `asientos` · `asientos/:id` · `recurrentes` · `diario` · `mayor` · `balance` | `contabilidad.ver` |
| `POST /api/contabilidad/asientos` · `POST /api/contabilidad/asientos/:id/reversar` · `POST /api/contabilidad/recurrentes` · `POST /api/contabilidad/recurrentes/:id/desactivar` · `POST /api/contabilidad/apertura` · `POST /api/contabilidad/recontabilizar` | `contabilidad.asientos` |
| `POST/PATCH /api/contabilidad/cuentas` · `PUT /api/contabilidad/determinacion` · `POST/PATCH /api/contabilidad/centros-costo` · `POST/PATCH /api/contabilidad/dimensiones` · `POST /api/contabilidad/dimensiones/:id/valores` · `PATCH /api/contabilidad/dimension-valores/:id` | `contabilidad.configurar` |
| `POST /api/contabilidad/periodos/:anio/:mes/cerrar` | `contabilidad.cerrar` |
| `POST /api/contabilidad/periodos/:anio/:mes/reabrir` | `contabilidad.reabrir` |
| `GET /api/salud` | Público |

Los errores responden `{ estado, mensaje, errores? }` en español, con los errores por campo en `errores` (por ejemplo, `"empresa.rut"`).
