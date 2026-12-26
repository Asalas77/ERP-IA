# Revisión general de ERP-IA — 21-dic-2026

La revisión fue de solo lectura y cubrió tres áreas: la seguridad del backend, la calidad y concurrencia del backend, y el frontend con su UX. Los hallazgos marcados con ✔ los verifiqué directamente en el código.

## Estado medido

| Chequeo | Resultado |
|---|---|
| Lint y tipos | Limpios |
| Pruebas | 29 de dominio y 363 de la API pasan. Una corrida completa desde la raíz falló una vez mientras otras tareas usaban la máquina; corrida sola pasa entera. Puede haber una prueba inestable. |
| Build web | Pasa, pero sale un solo bloque JS de **1,24 MB (320 KB gzip)** ✔ |
| `npm audit` (producción) | 2 altas: `react-router-dom` 6.30.6 (*open redirect*, ReDoS; se arregla en 7.18.8) y `zod` 3.25 (agota memoria con colecciones enormes; se arregla en 4.6.6). Ambas actualizaciones cambian la API. |
| RLS | Todas las tablas con `tenant_id` (migraciones 001–018) tienen ENABLE, FORCE y política. La app se conecta con un rol sin BYPASSRLS. El SQL siempre va parametrizado. |

La base está sana. No hay hallazgos críticos de aislamiento entre empresas.

---

## Fase 1 — Correcciones que conviene hacer ya (pocas líneas cada una)

> **Hecha el 21-dic-2026.** Resumen de lo implementado:
> - **Turnos y períodos:** la venta y la devolución leen el turno con `FOR SHARE`. Cada asiento crea la fila del período y la bloquea con `FOR SHARE`.
> - **Deadlocks:** los productos se bloquean ordenados por id (`bloquearProductos`) y `DbService.tx` reintenta ante 40P01 y 40001.
> - **Cierre del mes:** el mes en curso no se puede cerrar, ni en la API ni en la pantalla de Cierre.
> - **Integraciones:** `fetchSeguro` revisa en cada conexión la IP resuelta, lo que también cubre el *DNS rebinding*. `ultimo_error` guarda solo el código.
> - **Límites de intentos:** en memoria, por IP y por correo, en login, registro y refresco. Se agregaron cabeceras de seguridad y `TRUST_PROXY`. El límite de 15 MB quedó solo en las rutas de importación (1 MB en el resto).
> - **Tokens de refresco:** son opacos y de un solo uso, con rotación por familia y revocación al reutilizarlos (margen de 30 s para reintentos de red). Se agregó `POST /auth/cerrar-sesion` y la migración `020_sesiones.sql`.
> - **Entorno de producción:** rechaza los secretos de ejemplo y exige `FACTURACION_MASTER_KEY`.
> - **POS:** con varias coincidencias no agrega nada y muestra la lista, que funciona como combobox accesible con flechas. Un código escaneado que no existe hace pitar. El modal ya no roba el foco, atrapa el Tab y solo responde el de más arriba.
>
> **Pendientes conocidos:**
> - Al desplegar, cada usuario tendrá que iniciar sesión una vez, porque los tokens JWT antiguos dejan de servir.
> - Los límites se cuentan en cada instancia por separado.
> - No hay migración 019.

### Concurrencia: dinero y contabilidad
1. ✔ **Venta en un turno que se está cerrando.** `caja/ventas.service.ts:67` lee el turno sin bloqueo, y `cerrar` usa `FOR UPDATE`. Si alguien cobra justo mientras se cierra la caja, la boleta queda en un turno cerrado sin contabilizar y la caja descuadra. El mismo problema está en `devoluciones.service.ts:100`. **Arreglo:** `FOR SHARE OF t`.
2. ✔ **Asiento en un mes que se está cerrando.** `contabilidad/motor.ts:48` lee `periodos` sin bloqueo. **Arreglo:** `FOR SHARE` sobre el período.
3. **Bloqueos mutuos (deadlocks) en ventas simultáneas.** Pasa cuando dos ventas comparten productos o insumos de receta en distinto orden (`stock/movimientos.ts:56`, `produccion/consumo-venta.ts`). Hoy termina en un error 500. **Arreglo:** ordenar por `producto_id` y reintentar ante 40P01/40001 en `DbService.tx`.
4. ✔ **Se puede cerrar el mes en curso** (`contabilidad.service.ts:489`). Desde ese momento fallan todas las facturas y los cierres de turno. **Arreglo:** permitir cerrar solo meses ya terminados, o mostrar una advertencia fuerte.

### Seguridad
5. ✔ **SSRF en las integraciones.** `integracion/integraciones.service.ts:13` solo exige `https:`. Como el registro es abierto, cualquiera puede apuntar `url_base` a una IP interna y leer 300 caracteres de la respuesta en `ultimo_error`. **Arreglo:** resolver el DNS, rechazar rangos privados, loopback y link-local en cada envío, y no devolver el cuerpo de la respuesta remota.
6. ✔ **Login y registro sin límite de intentos.** No hay throttler ni helmet. Además, bcryptjs con costo 12 permite un DoS por CPU. **Arreglo:** `@nestjs/throttler` por IP y por correo.
7. ✔ **«Cerrar sesión» no revoca el refresh token** (`web/src/auth.tsx:70`). El token sigue sirviendo 7 días y no rota. **Arreglo:** refresh opaco guardado en la BD con rotación y revocación; idealmente en cookie HttpOnly. Agregar CSP.
8. **Producción acepta los secretos de `.env.example`** (`comun/entorno.ts`). **Arreglo:** rechazarlos cuando `NODE_ENV=production` y exigir `FACTURACION_MASTER_KEY`.

### POS
9. ✔ **Enter en el buscador agrega el primer resultado aunque haya dos coincidencias** (`paginas/pos/Pos.tsx:232`). Si la cajera escribe «coca» y pulsa Enter, se cobra la Coca equivocada. **Arreglo:** agregar directo solo si hay exactamente una coincidencia; si hay más, mostrar la lista. Sumar un pitido cuando no se reconoce un código escaneado.
10. ✔ **El modal roba el foco.** `paginas/pos/Modal.tsx:21` depende de `alCerrar`, que cambia en cada render. Cuando el POS se redibuja con el cobro abierto, el foco salta al primer campo. **Arreglo:** guardar `alCerrar` en una ref y dejar el efecto con dependencias `[]`.

---

## Fase 2 — Robustez y operación

> **Hecha el 21-dic-2026**, salvo la actualización de dependencias. Resumen de lo implementado:
> - **Postgres real:** la suite corre también contra Postgres con `npm run test:postgres` (contenedor desechable) y en un job de CI con Postgres 17.
>   - Pruebas de concurrencia reales: deadlocks, venta contra cierre de turno, asiento contra cierre de mes y canje doble del token de refresco.
>   - Meta-prueba de RLS, que falla si una tabla con `tenant_id` queda sin política.
>   - `pg` devolvía los `bigint` como texto: ahora se convierten a número, como en PGlite.
>   - Las consultas en paralelo sobre un mismo cliente pasaron a ir en serie.
> - **Operación:**
>   - Pool configurable con manejo de errores.
>   - `/api/salud/lista` (readiness) revisa la base, las migraciones y el latido del worker.
>   - Logs JSON con `X-Request-Id`.
>   - Candado de migraciones (`pg_advisory_lock`); los archivos con sufijo de letra ahora se aplican.
>   - Dockerfiles de la API y la web (nginx con CSP), `infra/docker-compose.prod.yml` y `docs/operacion.md`, con respaldos.
> - **Cola:**
>   - Arrendamiento con latido y control de dueño, concurrencia por tipo, apagado ordenado y purga de `jobs`.
>   - Outbox en orden por recurso, en lotes de 10, con estado terminal `muerto`.
>   - El seguimiento de DTE es rotativo y re-encola los `por_emitir` atascados.
>   - Índices nuevos en la migración 021.
> - **Cuentas:**
>   - Cambio de contraseña en «Mi cuenta» (revoca las demás sesiones).
>   - Cambio obligatorio en el primer ingreso.
>   - Restablecimiento por el administrador, con clave temporal que se muestra una sola vez y solo para usuarios de una sola empresa.
>   - Invitaciones que el invitado acepta o rechaza, con respuesta idéntica exista o no la cuenta (migración 022).
>
> **Hecho después (2026-12-22):**
> - `react-router` 7 y `zod` 4: `npm audit --omit=dev` queda en 0. Quedan avisos solo en herramientas de desarrollo, que piden versiones mayores (vitest, vite, @nestjs/cli). Con zod 4, `.partial()` rellena los valores por defecto de los campos ausentes: en las ediciones se usa `parcial()` (`comun/parcial.ts`), y una prueba lo vigila.
> - `dte.seguimiento` ya no se da por perdido: al décimo intento fallido sigue cada hora mientras la empresa facture.
> - Las consultas simultáneas sobre una misma conexión pasaron a ir en orden (`enOrden`).
> - La barra del punto de venta ya cabe en un teléfono.
>
> - Verificación del RUT de la empresa (migración 046, 25-dic): lo prueba el SII al aceptar un documento, o el operador con `npm run verificar-rut`. Ver `operacion.md`.
> - Acceso a la cuenta (migración 048, 25-dic): recuperación de contraseña por correo si se configura SMTP (ver `operacion.md`),
>   10 caracteres también en el registro, y quien no tiene una empresa activa puede entrar a aceptar una invitación o crear la suya.

- **CI con Postgres 16 real**, más pruebas de concurrencia con `Promise.all` sobre dos ventas, o una venta y un cierre. Hoy PGlite pone todo en fila, así que los puntos 1 a 3 son invisibles para la suite.
- **Índices que faltan:** `documentos(tenant_id, api_sii_id)` (el seguimiento de DTE recorre la tabla entera hasta 200 veces por ciclo), `devoluciones(tenant_id, venta_id)` y `comandas(tenant_id, venta_id)`. También conviene reemplazar `to_char(fecha)` y `extract(month)` por rangos de fechas.
- **Cola de trabajos:**
  - Un trabajo que dura más de 5 minutos se puede ejecutar dos veces. **Arreglo:** latido o lotes más chicos.
  - Los eventos `fallido` se reintentan para siempre. **Arreglo:** un estado terminal `muerto`.
  - Los eventos pueden llegar fuera de orden por recurso.
  - Los DTE que agotan sus intentos quedan `por_emitir` para siempre.
  - La tabla `jobs` nunca se purga.
- **Pool de Postgres:** falta `pool.on('error')` (un reinicio de la BD tumba el proceso), además de `max`, `statement_timeout` e `idle_in_transaction_session_timeout`.
- **Despliegue:** faltan Dockerfiles de la API y la web, un *readiness* que revise migraciones y worker, logs JSON con id de petición, un bloqueo para migraciones concurrentes, y backups documentados.
- **Detrás de un proxy:** configurar `trust proxy` con variable de entorno. Sin eso, la lista de IPs de las llaves y la auditoría registran la IP del proxy.
- **Cuentas de usuario:**
  - Agregar cambio y recuperación de contraseña. Hoy el administrador conoce para siempre la clave inicial del invitado.
  - Las invitaciones deberían ser aceptadas por el invitado. Hoy cualquiera puede sumar a cualquier correo a su empresa y confirmar si ese correo existe.
  - El RUT de la empresa no se verifica, así que una empresa puede quedarse con el RUT de otra.
- **Meta-prueba de RLS:** que toda tabla con `tenant_id` falle la suite si no tiene política.
- **Dependencias:** migrar a `react-router` 7 y `zod` 4. La de zod es grande porque toca todos los esquemas.

---

## Fase 3 — Experiencia de uso (alto impacto para la dueña y la cajera)

> **Avance al 22-dic-2026** (con los hitos M1 a M6). Hecho: páginas cargadas por ruta (la primera descarga bajó de 1.244 a 321 kB), menú plegable, búsqueda con Ctrl+K, páginas de error, confirmaciones unificadas, aviso «sin permiso», título de cada pestaña y carrito del POS que sobrevive a una recarga. Las ventas sin conexión se hicieron después (ver `diseno-caja-sin-conexion.md`).
>
> **Avance al 25-dic-2026:**
> - **Lecturas que fallan:** un aviso común con «Reintentar» (`componentes/ErroresCarga.tsx`) aparece en cualquier página cuando algo no se pudo leer. Antes, varias tablas se veían vacías.
> - **Datos al día:** cada cambio aceptado por la API marca como antiguo lo que quedó en memoria de las otras páginas (`alGuardarCambios`, en `main.tsx`). Con eso no se reescribieron los formularios con `useMutation`: no cambiaba nada para quien usa la app.
> - **Tablas:** todos los encabezados con texto dicen si son de columna o de fila, y una regla de lint lo exige.
> - **Código:** `Modal` está en `componentes/`; `Renta`, `Ajustes` e `Importacion` se dividieron por sección; la API usa un solo formato de pesos (`comun/pesos.ts`). `Pos.tsx` sigue grande a propósito: es la pantalla más delicada.

- **División del código por ruta.** `App.tsx` importa unas 100 páginas sin `React.lazy`. La cajera descarga IFRS, Renta y Consolidación antes de ver el POS. **Arreglo:** cargar por módulo con `lazy` y `Suspense`, dejando POS y Login en un bloque liviano.
- **Menú sobrecargado.** Tiene 71 opciones en 15 grupos y jerga como «Mapeo a estados» o «DJ 1879». **Arreglo:** perfiles por rol (Cajera / Dueña / Contador), con lo contable avanzado plegado en «Contador ▸», y una paleta Ctrl+K para buscar pantallas, productos, clientes y folios.
- **No hay ErrorBoundary.** Si una página falla, la app queda en blanco, incluido el POS.
- **POS a prueba de cortes:**
  - El carrito no persiste al recargar.
  - Falta un indicador de «sin conexión».
  - Más adelante: una cola offline de ventas, que ya tiene la base con `ventaId`.
  - El catálogo carga en peticiones secuenciales de 200 productos: con 5.000 productos son 25 viajes.
- **Escrituras con `useMutation`.** Hoy hay 86 `useState(enviando)` y las invalidaciones son desparejas. Por ejemplo, después de vender no se refresca el stock del catálogo, y anular un cobro no invalida la contabilidad. Conviene un hook `useAccion` y una fábrica de claves de consulta: `['sucursales']` está escrita a mano 14 veces.
- **Confirmaciones unificadas.** `window.confirm` aparece en 18 lugares, además de `ConfirmarEnLinea` y unos 55 diálogos hechos a mano. «Desvincular» en Importación no pide confirmación. **Arreglo:** un solo componente `<Confirmar>` accesible.
- **Estados de carga.** La mitad de las páginas no distinguen «cargando» de «no hay datos». **Arreglo:** un componente `<EstadoConsulta>`.
- **Accesibilidad:**
  - Agregar `scope` en los `<th>`: hoy lo tienen 5 de 557.
  - Cambiar `document.title` en cada página.
  - El menú móvil no se cierra con Escape.
  - La lista de resultados del POS no se puede recorrer con las flechas.
- **Ruta sin permiso.** Hoy redirige a Inicio sin explicar nada; debería mostrar «No tienes permiso».

## Ideas de producto
1. **«Hoy» en Inicio:** ventas de hoy contra ayer, plata en caja y banco, lo que vence esta semana, stock crítico y un botón «Abrir caja».
2. **Ayudas en lenguaje llano** en cada término técnico (por ejemplo, «F29 = tu declaración mensual de IVA, vence el 20»), con recordatorios tributarios.
3. **Teclas rápidas de efectivo** en el cobro ($5.000 / $10.000 / $20.000).

## Deuda de código (cuando toque cada módulo)
- **Archivos grandes** (en líneas):
  - Backend: `compras.service.ts` 894, `contabilidad.service.ts` 738, `automaticos.ts` 693, `estados.service.ts` 684.
  - Web: `Renta.tsx` 965, `Ajustes.tsx` 774, `Pos.tsx` 735.
- **Lógica repetida:** `pesos()` está definida 17 veces; además se calcula el IVA con 0.19 a mano en 7 lugares en vez de usar `@erpia/dominio`. Hoy no cambia los montos, pero complica el mantenimiento.
- **Ubicación y datos:** `Modal` vive en `paginas/pos/` pero lo usan unos 45 archivos; moverlo a `componentes/`. `tablas-aduana.ts` son datos y deberían ir en JSON.
- **Consolidación:** lee cada filial en transacciones separadas, así que no es una foto consistente si alguien escribe durante el reporte; conviene documentarlo. `asegurarPlan` puede escribir en una filial con un permiso que es solo de lectura (no confirmado).
