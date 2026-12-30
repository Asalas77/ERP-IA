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
- **Hito C8.2 (recetas y producción) listo:** recetas de venta y de producción con mermas, rendimiento, subrecetas y versiones; descuento de insumos al vender un plato (con modificadores) y costo y margen real por plato; órdenes de producción con consumo real, costo real y variación contra el estándar; compras sugeridas desde el consumo que crean órdenes de compra por proveedor.
- **Hito C9.1 (impuestos anuales) listo:** renta líquida imponible desde el libro tributario con su conciliación contra el resultado IFRS, ajustes del contador, corrección monetaria (semi integrado) con IPC, pérdida de arrastre, impuesto de primera categoría y PPM reajustados, registros RAI, REX, SAC y DDAN, atribución a los socios (transparente), provisión contable, propuesta de F22 y DJ 1879 con su archivo. Todas las reglas quedan por validar con el contador.
- **Hito C9.2 (consolidación) listo:** grupos de empresas del mismo dueño con filiales y asociadas, estados IFRS consolidados con columnas por empresa, eliminación automática de saldos y ventas entre empresas (por RUT), inversión contra patrimonio, participaciones no controladoras, método de la participación, conversión a USD o EUR con diferencia de conversión, eliminaciones manuales y CSV. Reglas por validar con el contador.
- **Hito C9.3 (IFRS avanzado) listo:** arrendamientos con derecho de uso y su tabla en UF, indemnización por años de servicio, deterioro, revaluación y revisión de vidas útiles de activos fijos, inversiones a valor razonable con su jerarquía, hechos posteriores y exportación XBRL de los estados IFRS. Reglas por validar con el contador.
- **Hito C8.1 (presupuestos) listo:** presupuesto anual por cuenta, centro de costo y mes con versiones (vacío, copia, real del año anterior con ajuste o pegado desde Excel), real contra presupuesto con compromisos y semáforo, estado de resultados contra el presupuesto, alerta en el panel y control de órdenes de compra que advierte o bloquea el exceso.
- **Hito C7.2 (importaciones y exportaciones) listo:** importaciones con DIN, mercaderías en tránsito, gastos de internación, pago de derechos e IVA de importación (F29 línea 535) y costeo por producto prorrateado por valor, cantidad o peso; facturas de exportación 110 en dólares o euros con datos de Aduana, clientes extranjeros, cobro con diferencia de cambio y F29 línea 20.
- **Hito C7.1 (monedas y diferencias de cambio) listo:** dólar, euro y UF con tipos de cambio por día (a mano, pegados desde Excel o descargados desde la CMF con `CMF_API_KEY`), proveedores extranjeros con factura en su moneda, pagos con diferencia de cambio realizada, cuentas bancarias en dólares, créditos en UF o USD con su reajuste, y ajuste mensual de las diferencias no realizadas, con el libro mayor en moneda de origen.
- **Hito C5.3 (indicadores y paneles) listo:** panel del dueño en Inicio (caja de hoy, ventas, margen, IVA estimado, resultado, alertas, vencimientos de la semana y caja proyectada a 30 días), indicadores financieros con semáforo, margen por producto que cuadra con el costo de ventas contable (con CSV) y bandeja del contador con los pendientes de todas sus empresas.
- **Hito C5.2 (ajustes IFRS, notas y primera adopción) listo:** ajustes mensuales solo en el libro IFRS, con su asiento: deterioro de deudores por pérdida esperada (tasas por tramo desde la historia de castigos), valor neto realizable de inventarios, provisión de vacaciones (base ingresada a mano hasta C6), ingresos diferidos e impuestos diferidos desde las diferencias entre los dos libros, con la conciliación de la tasa efectiva. Notas a los estados generadas desde los datos, editables y emitibles; asistente de transición a IFRS con la conciliación del patrimonio, y el flujo de efectivo separa las transacciones que no usaron efectivo.
- **Hito C5.1 (cierre, activo fijo y estados IFRS) listo:** cierre de mes con lista de verificación (cajas, compras, bancos, RCV, depreciación y F29) y cierre anual con sus asientos de cierre y apertura en los libros IFRS y tributario; activo fijo por componentes, con alta desde la compra o manual, depreciación mensual financiera y tributaria (normal, acelerada o instantánea Pro Pyme) y baja; políticas contables con historial; mapeo de cada cuenta a los estados, y estados financieros IFRS (situación, resultados por función o naturaleza, cambios en el patrimonio y flujo indirecto) con comparativo y detalle hasta el mayor. Las facturas de activo fijo van a la línea 525 del F29.
- **Hito C4 (impuestos mensuales) listo:** libros de compras y ventas desde lo registrado (exportables a CSV y con el libro electrónico vía API_SII); propuesta de F29 calculada sola el día 1 de cada mes, con cada línea abierta hasta sus documentos (débitos y créditos de IVA, remanente reajustado por UTM, PPM, retenciones de honorarios y de facturas de compra); presentación con folio y pago con su asiento, y rectificatorias que contabilizan solo la diferencia; cuadratura documento por documento con el RCV del SII (CSV del sitio) y carga del informe de boletas de honorarios electrónicas recibidas. ERP-IA no guarda la clave tributaria: el F29 se presenta en sii.cl.
- **Hito I1 (contrato común de integración) listo en ERP-IA:** llaves de integración por empresa (solo se guarda su hash, con permisos, lista de IP, límite por minuto y revocación) para las rutas `/api/integracion/v1`, que pasan por la misma RLS; eventos en un outbox entregados como webhooks firmados con HMAC, con reintentos y alerta tras 24 horas; webhooks entrantes con firma, ventana de 5 minutos y protección contra repetición; idempotencia, ids externos, cuadratura nocturna y la pantalla **Configuración › Integraciones**. Falta el lado de CRMV, RRHH e INVENTARIO.
- **Documentación de integración:** guía para desarrolladores de otros sistemas en `docs/integraciones/guia-api.md`, con ejemplos probados en `docs/integraciones/ejemplos/`. La especificación OpenAPI propia de la API de integración está en `docs/integraciones/openapi-integracion.json` y en http://localhost:3110/api/integracion/docs; se regenera con `npm run docs:integracion`.
- **Etapas S1 a S6 (lo que faltaba frente a SAP Business One) listas:** el detalle está en [docs/comparacion-sap-b1.md](docs/comparacion-sap-b1.md).
  - **S1:** anticipos de clientes y a proveedores, y devolución a proveedor con guía y nota de crédito.
  - **S2:** documentos por correo con el logo de la empresa, estado de cuenta y avisos de cobranza por nivel.
  - **S3:** API abierta con escritura, webhooks a cualquier dirección y aviso cuando dos personas editan lo mismo.
  - **S4:** segundo factor, acceso por sucursal y aprobaciones por etapas.
  - **S5:** contactos y direcciones, contratos marco, ventas y compras recurrentes, solicitudes y cotizaciones de compra.
  - **S6:** ubicaciones en bodega, preparación de pedidos, plazos y múltiplos de compra, pronósticos y productos alternativos.
- Antes de producción falta la certificación real ante el SII, con el certificado y los CAF de la empresa.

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

La misma suite corre también contra un PostgreSQL real (job `postgres` de la integración continua). En local, con Docker:

```powershell
npm run test:postgres
```

Levanta un contenedor desechable `postgres:17-alpine` en el puerto 5444, corre las pruebas de la API y lo borra. Para usar un servidor propio, define `PRUEBAS_DATABASE_URL` con una URL de superusuario (por ejemplo `postgres://postgres:clave@localhost:5432/postgres`): cada archivo de prueba crea su base `erpia_prueba_<azar>`, aplica `infra/db` (rol `erpia_app` y migraciones), conecta la API como `erpia_app` (sujeta a RLS) y borra la base al terminar. Se pueden pasar archivos de vitest: `npm run test:postgres -- test/concurrencia-postgres.test.ts`. Las carreras reales (ventas cruzadas, venta contra cierre de turno, asiento contra cierre de mes, doble canje del token de refresco) están en `test/concurrencia-postgres.test.ts` y solo corren con PostgreSQL; `test/rls-meta.test.ts` revisa en los dos motores que toda tabla con `tenant_id` tenga RLS activa, forzada y con política.

## Seguridad

- **Aislamiento por empresa en la base:** las tablas de negocio tienen `tenant_id` y RLS forzada. La API se conecta como `erpia_app`, que no es dueño ni tiene `BYPASSRLS`, y cada transacción fija `app.tenant_id`. Las claves foráneas compuestas impiden apuntar a filas de otra empresa.
- **Cerrado por defecto:** toda ruta declara `@Publico()`, `@SoloSesion()` o `@Requiere(...)`. Si no declara nada, se rechaza siempre.
- **Permisos atómicos:** el código revisa permisos, nunca nombres de roles. El catálogo está en `apps/api/src/permisos/catalogo.ts`.
- **Sin escalada de privilegios:** quien no es dueño solo administra roles y personas con permisos que él mismo tiene.
- **Segundo factor:** códigos de 6 dígitos, opcionales o exigidos por rol, con el secreto cifrado y códigos de respaldo de un solo uso. Recuperar la contraseña no lo salta.
- **Acceso por sucursal:** a quien está limitado a algunas sucursales, una política RLS le oculta lo de las demás y pierde los permisos que valen para toda la empresa. Una prueba falla si una ruta o una tabla nueva queda sin esa revisión.
- **Auditoría que solo crece:** `erpia_app` no puede editar ni borrar `audit_logs`.
- **Keys de API_SII cifradas:** la key de cada empresa se guarda con AES-256-GCM y la clave maestra `FACTURACION_MASTER_KEY`; la key de plataforma solo crea empresas y sus keys.
- **Sesiones revocables:** "cerrar sesión en todos los dispositivos" invalida todos los tokens del usuario, y un cambio de rol o una desactivación aplica en la siguiente petición.

## API

La documentación de la API se genera sola desde el código con OpenAPI (Swagger):

- **Swagger UI:** http://localhost:3110/api/docs. Para probar rutas protegidas, inicia sesión con `POST /api/auth/login`, copia el `accessToken` y pégalo en **Authorize › sesion**. Las rutas de `/api/integracion/v1` usan **Authorize › llave**, con una llave de Configuración › Integraciones.
- **Documento OpenAPI 3 (JSON):** http://localhost:3110/api/docs-json, para importarlo en Postman o Insomnia, o para generar clientes.

Cada ruta trae el permiso que exige, y su cuerpo y parámetros de consulta salen de los mismos esquemas Zod que la validan. Al agregar una ruta:

- **Permiso:** declara el acceso con `@Requiere`, `@SoloSesion`, `@Publico` o `@Integracion`.
- **Cuerpo:** si recibe uno, decora el método con `@Cuerpo(Esquema)`.
- **Consulta:** si lee `?…`, usa `@Consulta(Esquema)`. Ambos decoradores están en `apps/api/src/comun/documentacion.ts`.

Una prueba (`test/documentacion.test.ts`) falla si una ruta queda sin documentar o sin esquema. En producción la documentación no se publica, salvo con `DOCS_API=true`.
