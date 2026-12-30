# Guía de integración con ERP-IA: API REST y webhooks

Para los equipos que conectan otro sistema con ERP-IA: CRMV, RRHH, INVENTARIO, o un sistema propio de la empresa (tienda en línea, BI, contabilidad externa).

**Material de referencia:**
- **Especificación OpenAPI:** [`openapi-integracion.json`](openapi-integracion.json). Se genera desde el código; con la API corriendo también está en `/api/integracion/docs` (Swagger UI) y en `/api/integracion/docs-json`.
- **Ejemplos que funcionan:** la carpeta [`ejemplos/`](ejemplos/). Están probados contra la API.
- **Diseño y decisiones:** [`../diseno-integraciones.md`](../diseno-integraciones.md).

## Índice
1. [Cómo funciona](#1-cómo-funciona)
2. [Primeros pasos](#2-primeros-pasos)
3. [Autenticación y permisos](#3-autenticación-y-permisos)
4. [Formatos, errores y límites](#4-formatos-errores-y-límites)
5. [Rutas REST](#5-rutas-rest)
6. [Sincronización incremental](#6-sincronización-incremental)
7. [Escrituras e idempotencia](#7-escrituras-e-idempotencia)
8. [Webhooks: formato y firma](#8-webhooks-formato-y-firma)
9. [Recibir eventos de ERP-IA](#9-recibir-eventos-de-erp-ia)
10. [Enviar eventos a ERP-IA](#10-enviar-eventos-a-erp-ia)
11. [Catálogo de eventos](#11-catálogo-de-eventos)
12. [Cuadratura nocturna](#12-cuadratura-nocturna)
13. [Seguridad](#13-seguridad)
14. [Versiones y cambios](#14-versiones-y-cambios)
15. [Lista de verificación](#15-lista-de-verificación)

## 1. Cómo funciona

La integración usa tres piezas a la vez. La cuadratura es solo para CRMV, RRHH e INVENTARIO; un sistema propio usa las dos primeras.

| Pieza | Para qué | Quién inicia |
|---|---|---|
| **API REST** | Consultar o escribir en el momento: clientes, productos, stock, ventas, pedidos, cobros, compras, contabilidad | Tu sistema llama a ERP-IA |
| **Webhooks** | Avisar que algo pasó: un cliente cambió, una factura se emitió | Quien tiene el hecho avisa al otro |
| **Cuadratura nocturna** | Detectar y recuperar avisos perdidos | Cada lado compara totales del día |

Los webhooks dan rapidez, REST sirve para consultar y recuperar lo que falte, y la cuadratura muestra lo que haya quedado descuadrado. Un aviso puede llegar más de una vez: tu sistema debe reconocer los repetidos por su `id`.

**Reglas comunes:**
- **Una empresa por RUT:** cada llave y cada conexión pertenecen a una sola empresa. Nunca se cruzan datos entre empresas.
- **Un dato tiene un dueño:** ERP-IA es dueño de productos, precios, stock, proveedores y contabilidad; los clientes se sincronizan en ambos sentidos. Ver la sección 4 de `diseno-integraciones.md`.
- **Ids cruzados:** guarda el `id` de ERP-IA en tu registro. Cuando ERP-IA recibe tu id (`externoId`), lo devuelve en `externos`. No busques por nombre.

## 2. Primeros pasos

1. **Crear la llave en ERP-IA:** en **Configuración › Integraciones › Llaves**, la crea alguien con el permiso «Administrar las llaves y las conexiones con otros sistemas».
   - Pon un nombre que identifique a tu sistema.
   - Elige los permisos mínimos.
   - Elige a la **persona responsable**: lo que escriba la llave queda a su nombre y con sus permisos (sección 3). Por defecto, quien la crea.
   - Opcional: las IP de origen permitidas y un límite por minuto.
   - La llave (`erpia_live_…`) se muestra **una sola vez**: guárdala en tu gestor de secretos.
2. **Probar la llave:**
   ```bash
   curl https://erp.ejemplo.cl/api/integracion/v1/ping -H "Authorization: Bearer erpia_live_…"
   ```
   La respuesta trae la empresa y los permisos de la llave.
3. **Configurar los webhooks** (solo si intercambiarás eventos):
   - **CRMV, RRHH o INVENTARIO:** en **Configuración › Integraciones**, en la tarjeta de tu sistema, indica la URL base de tu API y actívala.
   - **Cualquier otro sistema:** en **Configuración › Integraciones › Webhooks**, agrega la dirección exacta donde quieres recibirlos y elige los eventos (sección 9).
   - En los dos casos ERP-IA genera el **secreto de firma** (`whsec_…`), que también se muestra una sola vez, y puede enviarte un evento `ping` de prueba.
4. **Leer los datos iniciales** con la sincronización incremental (sección 6) y, desde ahí, mantenerlos al día con los webhooks.

## 3. Autenticación y permisos

**Cómo se autentica:**
- **Llave en cada petición REST:** `Authorization: Bearer erpia_live_` seguido de 40 caracteres.
- **Solo para sistemas:** las rutas de integración no aceptan sesiones de usuario, y las demás rutas de ERP-IA no aceptan llaves.

**Qué cuida ERP-IA:**
- **Solo guarda el hash** de la llave. La llave se puede revocar en cualquier momento.
- **Auditoría:** cada escritura queda registrada a nombre de la persona responsable, con el nombre de la llave.

**Persona responsable:** cada llave tiene una, y se cambia en la pantalla sin cambiar la llave.
- **Lo que escribe la llave queda a su nombre**, con sus permisos y sus topes, por ejemplo el de descuento.
- **La llave nunca puede más que ella.** Si le cambian el rol, la llave pierde lo mismo, también para leer.
- **Si deja la empresa o la desactivan,** la llave puede seguir leyendo, pero toda escritura responde **403** hasta que se elija a otra persona.

**Orden de los controles, y respuesta si falla:**
1. La llave existe y está vigente: si no, **401**.
2. La IP está permitida: si no, **403**.
3. El límite por minuto no se superó: si se superó, **429**, con `Retry-After`.
4. La llave tiene el permiso de la ruta, y su responsable también en la app: si no, **403**.

| Permiso de la llave | Qué permite | Qué necesita su responsable en la app |
|---|---|---|
| `empresa.leer` | Leer los datos de la empresa y la cuadratura | — |
| `sucursales.leer` | Leer las sucursales | — |
| `clientes.leer` | Leer los clientes | — |
| `clientes.escribir` | Crear y actualizar clientes | `clientes.editar` |
| `productos.leer` | Leer los productos, sus fotos, sus categorías y sus precios | — |
| `productos.escribir` | Crear y editar productos | `productos.editar`; para cambiar un precio, también `precios.editar` |
| `stock.leer` | Leer el stock y el costo | `productos.editar`, `stock.ajustar` o `reportes.ver` |
| `inventario.ajustar` | Enviar ingresos, mermas, ajustes y conteos | `stock.ajustar` |
| `ventas.leer` | Leer las ventas de la caja y a empresas | `documentos.leer` |
| `documentos.leer` | Leer boletas, facturas, guías y notas, y su PDF | `documentos.leer` |
| `pedidos.leer` | Leer los pedidos y las guías de despacho | `pedidos.ver` |
| `pedidos.escribir` | Crear, confirmar y anular pedidos | `pedidos.crear`; para un precio bajo el vigente, `descuentos.aplicar` |
| `cuentas_por_cobrar.leer` | Leer la deuda de los clientes y sus cobros | `cobranza.ver` |
| `cobros.escribir` | Registrar cobros | `cobros.crear` |
| `compras.leer` | Leer proveedores, compras, cuentas por pagar y pagos, con sus costos | `compras.ver` |
| `contabilidad.leer` | Leer el plan de cuentas y los asientos | `contabilidad.ver` |
| `contabilidad.escribir` | Registrar asientos manuales | `contabilidad.asientos` |
| `reportes.leer` | Leer los reportes marcados «Disponible por la API» | `reportes.ver` |

Quien crea o edita la llave también debe tener esos permisos: nadie da por una llave lo que no tiene.

`GET /ping` no exige ningún permiso, solo una llave vigente.

## 4. Formatos, errores y límites

**Formatos:**
- **Codificación:** JSON en UTF-8.
- **Fechas:** `AAAA-MM-DD` para días, en hora de Chile; ISO 8601 en UTC para marcas de tiempo (`2026-12-17T03:28:06.648Z`).
- **Montos:** en pesos enteros. Los precios de venta incluyen IVA; los costos, no.
- **RUT:** con puntos y guion (`12.345.678-5`). Se aceptan también sin puntos.
- **Ids:** UUID.

**Errores:** siempre con esta forma:
```json
{ "estado": 400, "mensaje": "Revisa los datos ingresados", "errores": { "razonSocial": ["Requerido"] } }
```
`errores` solo viene en un 400, con los errores de cada campo; en una lista dicen la posición (`lineas.1.sku`). `mensaje` está en español y se puede mostrar al usuario. Algunos rechazos traen además un `codigo` fijo, para decidir en el código: `sobre_limite`, `sin_permiso`, `cobro_excede_deuda`, `version_distinta`.

| Código | Significado | Qué hacer |
|---|---|---|
| 400 | Datos inválidos | Corregir; no reintentar igual |
| 401 | Llave inválida o revocada; webhook rechazado | Revisar la llave o el secreto |
| 403 | Falta el permiso (de la llave o de su responsable), la persona responsable ya no está activa, o la IP no está permitida | Revisar la llave en ERP-IA |
| 404 | No existe en esa empresa | |
| 409 | El estado actual no lo permite (un pedido sin crédito, un mes cerrado), o una Idempotency-Key usada en otra ruta | Leer `mensaje` y `codigo`; no reintentar igual |
| 412 | Con `If-Match`: el recurso cambió desde que lo leíste | Volver a leerlo y decidir |
| 429 | Límite por minuto | Esperar los segundos de `Retry-After` |
| 5xx | Error de ERP-IA | Reintentar con espera creciente |

**Límites:**
- **Peticiones por minuto:** 120 por llave por defecto, configurable entre 1 y 10.000.
- **Tamaño de página:** hasta 500 (100 por defecto).
- **`/stock`:** devuelve hasta 5.000 filas por consulta.

## 5. Rutas REST

Todas cuelgan de `/api/integracion/v1`. Los ejemplos usan `$ERPIA`, que es la URL de la API (por ejemplo `https://erp.ejemplo.cl/api`), y `$LLAVE`.

**Leer:**

| Ruta | Permiso | Qué entrega |
|---|---|---|
| `GET /ping` | — | La empresa y los permisos de la llave |
| `GET /empresa` | `empresa.leer` | Datos de la empresa |
| `GET /sucursales` | `sucursales.leer` | Sucursales |
| `GET /clientes`, `/clientes/por-rut/{rut}` | `clientes.leer` | Clientes |
| `GET /productos`, `/productos/{id}`, `/productos/por-sku/{sku}` | `productos.leer` | Productos con precio, categoría, códigos de barra, campos propios y foto |
| `GET /productos/{id}/foto` | `productos.leer` | La imagen (JPG, PNG o WEBP) |
| `GET /categorias` | `productos.leer` | Categorías |
| `GET /listas-precios` | `productos.leer` | Listas de precios, con sus precios propios |
| `GET /precios?productoIds&clienteRut&sucursalId` | `productos.leer` | El precio que rige hoy y de dónde sale: `gondola`, `lista`, `cantidad` o `promocion` |
| `GET /stock?sucursalId&productoIds` | `stock.leer` | Stock y costo promedio por producto y sucursal |
| `GET /ventas`, `/ventas/{id}` | `ventas.leer` | Ventas de la caja y a empresas, con líneas, pagos, documento, devoluciones y saldo |
| `GET /documentos`, `/documentos/{id}` | `documentos.leer` | Boletas, facturas, guías y notas, con su folio y su estado en el SII |
| `GET /documentos/{id}/pdf?formato` | `documentos.leer` | El PDF, `carta` o `termica80` |
| `GET /pedidos`, `/pedidos/{id}` | `pedidos.leer` | Pedidos, con lo entregado y lo facturado de cada línea |
| `GET /despachos`, `/despachos/{id}` | `pedidos.leer` | Guías de despacho |
| `GET /cuentas-por-cobrar?clienteId` | `cuentas_por_cobrar.leer` | Lo que se debe hoy de cada venta; con `clienteId`, además su deuda y su crédito disponible |
| `GET /cobros`, `/cobros/{id}` | `cuentas_por_cobrar.leer` | Cobros, con lo que pagó cada uno |
| `GET /proveedores` | `compras.leer` | Proveedores, sin sus datos bancarios |
| `GET /compras`, `/compras/{id}` | `compras.leer` | Documentos de proveedores, con sus líneas, costos y saldo |
| `GET /cuentas-por-pagar?proveedorId` | `compras.leer` | Lo que se debe hoy de cada compra |
| `GET /pagos-proveedores` | `compras.leer` | Pagos a proveedores |
| `GET /plan-cuentas` | `contabilidad.leer` | Cuentas contables |
| `GET /asientos?periodo` | `contabilidad.leer` | Asientos con sus líneas; `periodo` es un mes, `AAAA-MM` |
| `GET /reportes`, `/reportes/{id}/datos?desde&hasta` | `reportes.leer` | Reportes a medida que su autor marcó «Disponible por la API», y sus datos |
| `GET /cuadratura?fecha` | `empresa.leer` | Totales del día para cuadrar |

Todas las listas, salvo las de stock, precios, sucursales y reportes, se recorren igual: `desde`, `cursor` y `limite` (sección 6).

**Escribir** (sección 7):

| Ruta | Permiso | Qué hace |
|---|---|---|
| `PUT /clientes/por-rut/{rut}` | `clientes.escribir` | Crear o actualizar un cliente |
| `PUT /productos/por-sku/{sku}` | `productos.escribir` | Crear o actualizar un producto. No cambia el stock |
| `POST /pedidos` | `pedidos.escribir` | Crear un pedido y, si se pide, confirmarlo |
| `POST /pedidos/simular` | `pedidos.escribir` | Precios, totales, stock y crédito de un pedido, sin guardarlo |
| `POST /pedidos/{id}/confirmar`, `/anular` | `pedidos.escribir` | Confirmarlo o anularlo |
| `POST /cobros` | `cobros.escribir` | Registrar el cobro de un cliente |
| `POST /inventario/ajustes` | `inventario.ajustar` | Hasta 500 ingresos, mermas, ajustes o conteos de una sucursal |
| `POST /asientos` | `contabilidad.escribir` | Registrar un asiento manual |
| `POST /lote` | el de cada operación | Hasta 50 escrituras: todas o ninguna |
| `POST /webhooks` | firma | Recibir un evento de CRMV, RRHH o INVENTARIO (sección 10) |

**Cliente:**
```json
{
  "id": "0b7c9a52-3f5e-4f6a-9d1e-2a7f1c9b8e10",
  "rut": "12.345.678-5",
  "razonSocial": "Comercial Ejemplo SpA",
  "giro": "Venta al por menor",
  "direccion": "Av. Providencia 1234",
  "comuna": "Providencia",
  "ciudad": "Santiago",
  "email": "pagos@ejemplo.cl",
  "telefono": "+56 2 2345 6789",
  "actualizadoEn": "2026-12-17T03:28:06.648Z",
  "externos": [{ "sistema": "crmv", "externoId": "org-1001" }]
}
```
`rut` es `null` en los clientes extranjeros, que se identifican por `id`.

**Producto:**
```json
{
  "id": "51c3dd7b-5d7c-4742-a59c-80aed2cf55bb",
  "sku": "P00025",
  "nombre": "Completo italiano",
  "codigosBarra": ["7801234567890"],
  "precio": 3990,
  "exento": false,
  "activo": true,
  "tipo": "simple",
  "unidad": "UN",
  "categoria": { "id": "7d0f…", "nombre": "Sándwiches" },
  "foto": "/api/integracion/v1/productos/51c3dd7b-5d7c-4742-a59c-80aed2cf55bb/foto?v=8f2c11d0",
  "camposPropios": { "Marca": "Casa" },
  "actualizadoEn": "2026-12-16T05:41:12.003Z"
}
```
`foto` es una ruta de esta misma API y se pide con la llave. Cambia cuando cambia la imagen: puedes guardarla por esa dirección.

**Precio de un cliente:** el `precio` del producto es el de góndola. El que se cobraría hoy, con su lista, sus tramos por cantidad y las promociones, lo da `GET /precios`:
```bash
curl "$ERPIA/integracion/v1/precios?productoIds=51c3dd7b-5d7c-4742-a59c-80aed2cf55bb&clienteRut=12.345.678-5" -H "Authorization: Bearer $LLAVE"
```

**Stock:** `GET /stock?sucursalId=…&productoIds=id1,id2` responde:
```json
{ "datos": [{ "productoId": "…", "sucursalId": "…", "cantidad": 42, "costoPromedio": 1053.25 }] }
```
La cantidad puede ser negativa si se vendió algo que no estaba ingresado.

Las formas completas, con todos los campos opcionales y los errores de cada ruta, están en la especificación OpenAPI.

## 6. Sincronización incremental

Las listas se recorren por fecha de actualización, con un cursor:

1. **Primera vez:** pide sin `desde`. Recorre todas las páginas siguiendo `siguiente` hasta que venga `null`.
2. **Al terminar:** guarda el `actualizadoEn` del último registro procesado.
3. **Las siguientes veces:** pide con `desde=<esa marca, menos cinco minutos>` y recorre igual.

```bash
curl "$ERPIA/integracion/v1/clientes?desde=2026-12-17T00:00:00Z&limite=100" -H "Authorization: Bearer $LLAVE"
# { "datos": [ … ], "siguiente": "MjAyNi0xMi0xN1QwMzoyODowNi42NDhafDA…" }
curl "$ERPIA/integracion/v1/clientes?desde=2026-12-17T00:00:00Z&cursor=MjAyNi0xMi0x…" -H "Authorization: Bearer $LLAVE"
```

**Reglas:**
- **Traslapa unos minutos:** la fecha de un registro es la del inicio de su operación, y una operación larga puede aparecer después que otra más nueva. Con los cinco minutos de traslape no se te escapa ninguna, y algunos registros vuelven a llegar: tu proceso debe ser idempotente. Con buscar por `id` basta.
- **Qué mueve la fecha:** todo lo que se ve en el registro, también lo que cambia en sus líneas o en su saldo (una entrega, un pago, una devolución). El folio y el estado en el SII se siguen en `/documentos`; el stock, en `/stock`.
- **Lo que se debe hoy** (`/cuentas-por-cobrar`, `/cuentas-por-pagar`) trae solo lo pendiente: para saber qué se pagó, sigue `/cobros` y `/pagos-proveedores`.
- El cursor es opaco. No lo armes ni lo guardes entre recorridos: sirve solo para la página siguiente.
- Combina esto con los webhooks: el webhook te avisa al instante, y una sincronización periódica (por ejemplo, cada hora) recoge lo que se haya perdido.

Ejemplo completo: [`ejemplos/sincronizar-clientes.mjs`](ejemplos/sincronizar-clientes.mjs).

## 7. Escrituras e idempotencia

Toda escritura exige el encabezado `Idempotency-Key`, de hasta 200 caracteres. Usa un valor estable para la misma operación, por ejemplo `tienda:orden:1001`. La única excepción es `/pedidos/simular`, que no guarda nada.

```bash
curl -X PUT "$ERPIA/integracion/v1/clientes/por-rut/12.345.678-5" \
  -H "Authorization: Bearer $LLAVE" \
  -H "Idempotency-Key: crmv:76123456:org-1001:v7" \
  -H "Content-Type: application/json" \
  -d '{ "externoId": "org-1001", "razonSocial": "Comercial Ejemplo SpA", "comuna": "Providencia" }'
```

**Cómo se comporta:**
- **Repetir la misma clave** devuelve la misma respuesta sin volver a aplicar, aunque las dos peticiones lleguen a la vez: es seguro reintentar después de un corte de red. Las claves se recuerdan por llave.
- **La misma clave en otra ruta** responde **409**.
- **Si la operación falló,** la clave no se gasta: corrige y reintenta con la misma.
- **Respuesta:** siempre `200` con el recurso como quedó, en la misma forma en que se lee.

**Clientes:** los campos que no vienen no se tocan, y los que vienen con `null` o `""` se borran. `externoId` (obligatorio) es tu id: ERP-IA lo guarda y lo devuelve en `externos`. ERP-IA avisa del cambio a los **otros** sistemas conectados, pero no de vuelta a CRMV, RRHH o INVENTARIO si fueron ellos quienes lo enviaron.

**Productos:** al crear hacen falta `nombre` y `precio`; al editar, solo lo que cambia.
- `codigosBarra` reemplaza a los que tenía.
- `categoria` es un nombre, `{ "id": … }` o `{ "nombre": … }`. Un nombre que no existe crea la categoría, y `null` la quita.
- `camposPropios` va por nombre (`{ "Marca": "Acme" }`); deben existir en ERP-IA.
- El stock no se cambia aquí, sino con `/inventario/ajustes`.

```bash
curl -X PUT "$ERPIA/integracion/v1/productos/por-sku/POL-01" \
  -H "Authorization: Bearer $LLAVE" -H "Idempotency-Key: tienda:POL-01:v3" -H "Content-Type: application/json" \
  -d '{ "nombre": "Polera azul", "precio": 9990, "categoria": "Ropa", "camposPropios": { "Marca": "Acme" } }'
```

**Pedidos:** el cliente va por `id` o por `rut`, y cada producto, por `productoId` o por `sku`.
- **Sin `precio`** se cobra el que rige para ese cliente. Con uno más bajo cuenta como descuento: la persona responsable debe poder hacerlo, y dentro de su tope.
- **`condicion`** es `credito` por defecto. Si al confirmar no le alcanza el crédito al cliente, responde 409 con `codigo: "sobre_limite"`. Una llave no puede autorizarlo: lo hace una persona en la app.
- **Con `confirmar: true`** se crea y se confirma; si no se puede confirmar, tampoco se crea.
- **`/pedidos/simular`** recibe `cliente`, `sucursalId`, `condicion` y `lineas`, y responde los precios, lo disponible de cada producto y en `problemas` lo que impediría confirmarlo.

```bash
curl -X POST "$ERPIA/integracion/v1/pedidos" \
  -H "Authorization: Bearer $LLAVE" -H "Idempotency-Key: tienda:orden:1001" -H "Content-Type: application/json" \
  -d '{ "cliente": { "rut": "12.345.678-5" }, "condicion": "contado", "ordenCliente": "WEB-1001", "lineas": [{ "sku": "POL-01", "cantidad": 2 }], "confirmar": true }'
```
Ejemplo completo: [`ejemplos/pedido-tienda.mjs`](ejemplos/pedido-tienda.mjs).

**Cobros:** `{ clienteId, fecha, medio, monto }`. Sin `aplicaciones` paga lo más antiguo. Lo que supere la deuda se rechaza (`cobro_excede_deuda`), salvo con `saldoAFavor: true`, que lo deja a favor del cliente.

**Ajustes de inventario:** `tipo` es `ingreso`, `merma`, `ajuste` (con su signo) o `conteo` (la cantidad es lo contado, y ERP-IA registra la diferencia). Se aplican todas las líneas o ninguna, y crean su asiento contable.
```bash
curl -X POST "$ERPIA/integracion/v1/inventario/ajustes" \
  -H "Authorization: Bearer $LLAVE" -H "Idempotency-Key: toma:2026-12:bodega-1" -H "Content-Type: application/json" \
  -d '{ "sucursalId": "…", "tipo": "conteo", "motivo": "Toma de diciembre", "lineas": [{ "sku": "POL-01", "cantidad": 37 }] }'
```

**Asientos:** las cuentas van por su código (`GET /plan-cuentas`), y el auxiliar, por RUT. Debe cuadrar, y el mes debe estar abierto.
```json
{ "fecha": "2026-12-31", "glosa": "Aporte", "lineas": [{ "cuenta": "1.1.01.001", "debe": 500000 }, { "cuenta": "3.1.01.001", "haber": 500000 }] }
```

### Varias operaciones a la vez: `/lote`

Hasta 50 operaciones en una sola transacción: **se aplican todas o ninguna**, con una sola `Idempotency-Key`. Van en orden, y cada una ve lo que hicieron las anteriores: se puede crear un cliente y enseguida su pedido.
```json
{
  "operaciones": [
    { "id": "cliente", "ruta": "PUT /clientes/por-rut/12.345.678-5", "cuerpo": { "externoId": "cli-77", "razonSocial": "Comercial Ejemplo SpA" } },
    { "id": "pedido", "ruta": "POST /pedidos", "cuerpo": { "cliente": { "rut": "12.345.678-5" }, "lineas": [{ "sku": "POL-01", "cantidad": 2 }] } }
  ]
}
```
- **Rutas que admite:** `PUT /clientes/por-rut/{rut}`, `PUT /productos/por-sku/{sku}`, `POST /pedidos`, `POST /pedidos/{id}/confirmar`, `POST /pedidos/{id}/anular` y `POST /inventario/ajustes`. Cada una pide su permiso.
- **Si sale bien,** responde `{ "resultados": [{ "id": "cliente", "resultado": { … } }, …] }`, en el mismo orden.
- **Si una falla,** responde con su código y dice cuál fue: `"operacion": { "id": "pedido", "indice": 1, "ruta": "POST /pedidos" }`. No queda nada de ninguna, tampoco avisos.
- **Tamaño:** un lote retiene lo que toca hasta terminar. Para cargas grandes, envía varios de 50, uno después de otro.

### No pisar un cambio ajeno: `ETag` e `If-Match`

Al leer un recurso por su id, RUT o SKU, la respuesta trae un `ETag`. Si lo devuelves en `If-Match` al escribir, y el recurso cambió desde entonces, ERP-IA responde **412** con `codigo: "version_distinta"` y no cambia nada. Es opcional, y vale en los `PUT` y al confirmar o anular un pedido.
```bash
curl -i "$ERPIA/integracion/v1/productos/por-sku/POL-01" -H "Authorization: Bearer $LLAVE"      # ETag: "Zk3…"
curl -X PUT "$ERPIA/integracion/v1/productos/por-sku/POL-01" -H 'If-Match: "Zk3…"' \
  -H "Authorization: Bearer $LLAVE" -H "Idempotency-Key: tienda:POL-01:v4" -H "Content-Type: application/json" -d '{ "precio": 10990 }'
```

## 8. Webhooks: formato y firma

El formato es el mismo en ambos sentidos.

**Cuerpo:** siempre el mismo sobre:
```json
{
  "id": "evt_…",
  "evento": "cliente.guardado",
  "empresa": { "rut": "76.123.456-0" },
  "creadoEn": "2026-12-17T03:28:06.648Z",
  "datos": { }
}
```

**Encabezados:**

| Encabezado | Contenido |
|---|---|
| `Content-Type` | `application/json` |
| `X-Integracion-Sistema` | Quién envía: `erpia`, `crmv`, `rrhh` o `inventario` |
| `X-Integracion-Empresa` | RUT de la empresa (en lo que envía ERP-IA, va solo en el cuerpo) |
| `X-Integracion-Id` | El mismo `id` del cuerpo |
| `X-Integracion-Evento` | El mismo `evento` del cuerpo |
| `X-Integracion-Timestamp` | Segundos Unix del envío |
| `X-Integracion-Firma` | `v1=` + hex de HMAC-SHA256. En un webhook con el secreto recién rotado, dos firmas separadas por coma |
| `Idempotency-Key` | Solo en lo que envía ERP-IA: `erpia:<empresa>:<id>` |

**Cómo se firma:**
```
firma = "v1=" + hex( HMAC_SHA256( secreto, timestamp + "." + cuerpo_crudo ) )
```
- `cuerpo_crudo` son los bytes exactos del cuerpo HTTP. **Verifica antes de parsear el JSON**: si lo parseas y lo vuelves a serializar, cambian los espacios o el orden y la firma no coincide.
- Compara en tiempo constante (`timingSafeEqual`, `hmac.compare_digest`, `hash_equals`).
- Rechaza el aviso si el timestamp difiere más de **5 minutos** del reloj del servidor, que debe estar sincronizado con NTP.
- Guarda los `id` recibidos y descarta los repetidos.
- **Dos firmas:** en las 24 horas siguientes a rotar el secreto de un **webhook** (sección 9), el encabezado trae `v1=<con el nuevo>,v1=<con el anterior>`. Separa por coma y acepta si calza cualquiera, como en [`ejemplos/recibir-webhook.mjs`](ejemplos/recibir-webhook.mjs).

**Vector de prueba**, para comprobar tu implementación:

| Dato | Valor |
|---|---|
| Secreto | `whsec_ejemplo_no_usar` |
| Timestamp | `1765400000` |
| Cuerpo | `{"id":"evt_ejemplo_1","evento":"cliente.guardado","empresa":{"rut":"76.123.456-0"},"creadoEn":"2025-12-10T21:33:20.000Z","datos":{"rut":"12.345.678-5","razonSocial":"Comercial Ejemplo SpA"}}` |
| Firma esperada | `v1=d44e6fcf87b218c511e8138e4b1e21c9df47a1ab4f9dc1d6a678d4b167845733` |

**Verificar en Node.js** ([`ejemplos/verificar-firma.mjs`](ejemplos/verificar-firma.mjs)):
```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verificarWebhook(secreto, encabezados, cuerpoCrudo, ahora = Math.floor(Date.now() / 1000)) {
  const timestamp = encabezados['x-integracion-timestamp'] ?? '';
  const recibida = encabezados['x-integracion-firma'] ?? '';
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(ahora - Number(timestamp)) > 300) return false;
  const esperada = 'v1=' + createHmac('sha256', secreto).update(`${timestamp}.`).update(cuerpoCrudo).digest('hex');
  const a = Buffer.from(esperada);
  const b = Buffer.from(recibida);
  return a.length === b.length && timingSafeEqual(a, b);
}
```
En Express, lee el cuerpo crudo con `express.raw({ type: 'application/json' })`. En NestJS, crea la app con `NestFactory.create(AppModule, { rawBody: true })` y usa `req.rawBody`.

**Verificar en Python** ([`ejemplos/verificar_firma.py`](ejemplos/verificar_firma.py)):
```python
import hashlib, hmac, re, time

def verificar_webhook(secreto: str, encabezados: dict, cuerpo_crudo: bytes, ahora: int | None = None) -> bool:
    ahora = int(time.time()) if ahora is None else ahora
    timestamp = encabezados.get("x-integracion-timestamp", "")
    recibida = encabezados.get("x-integracion-firma", "")
    if not re.fullmatch(r"\d{1,12}", timestamp) or abs(ahora - int(timestamp)) > 300:
        return False
    mac = hmac.new(secreto.encode(), timestamp.encode() + b"." + cuerpo_crudo, hashlib.sha256)
    return hmac.compare_digest("v1=" + mac.hexdigest(), recibida)
```
En Flask, el cuerpo crudo es `request.get_data()`; en Django, `request.body`.

**Verificar en PHP** (fragmento sin probar en este repositorio; compruébalo con el vector):
```php
$timestamp = $_SERVER['HTTP_X_INTEGRACION_TIMESTAMP'] ?? '';
$cuerpo = file_get_contents('php://input'); // crudo, antes de json_decode
$esperada = 'v1=' . hash_hmac('sha256', $timestamp . '.' . $cuerpo, $secreto);
$valida = preg_match('/^\d{1,12}$/', $timestamp) && abs(time() - (int) $timestamp) <= 300
    && hash_equals($esperada, $_SERVER['HTTP_X_INTEGRACION_FIRMA'] ?? '');
```

## 9. Recibir eventos de ERP-IA

**Dónde los envía:**

| | Conexión (CRMV, RRHH, INVENTARIO) | Webhook (cualquier sistema) |
|---|---|---|
| **Se configura en** | Configuración › Integraciones | Configuración › Integraciones › Webhooks |
| **Dirección** | `{URL base}/integracion/webhooks/erpia` | La que indiques, completa; puede llevar parámetros |
| **Eventos** | `cliente.guardado` y `producto.guardado` | Los que elijas del catálogo (sección 11) |
| **Filtros** | — | Por sucursal y por monto mínimo |
| **Cuántos** | Una por sistema | Hasta 20 por empresa |

Los filtros valen para los eventos que tienen ese dato; los demás llegan siempre. Un webhook envía solo lo que puede ver en la app quien lo configura.

**Qué debe hacer tu sistema:**
1. **Verificar** la firma y la marca de tiempo (sección 8). Si fallan, responde 401.
2. **Descartar repetidos** por `X-Integracion-Id`, que es el mismo `id` del cuerpo. A un repetido respóndele 2xx.
3. **Responder 2xx en menos de 10 segundos.** Si el proceso es largo, guarda el evento y procésalo después.
4. **Ignorar con 2xx** los eventos que no conozcas: ERP-IA puede agregar tipos nuevos (sección 14).

**Cómo entrega ERP-IA:**
- **Garantía de envío:** el evento se guarda en la misma transacción que el hecho, así que no se pierde aunque tu sistema esté caído.
- **Reintentos:** reintenta todo lo que no sea 2xx con esperas crecientes (30 s, 1 min, 2 min… hasta 1 hora, con un poco de azar). Tras **24 horas** sin entrega lo deja como fallido y lo muestra en la pantalla de integraciones, donde se puede reenviar a mano.
- **Redirecciones:** no las sigue. Un 3xx cuenta como fallo.
- **Destino público:** la dirección debe ser `https://` y resolver a IP públicas. ERP-IA no envía a direcciones privadas, locales o reservadas (10.x, 172.16–31.x, 192.168.x, 127.x, 169.254.x, 100.64/10, `::1`, `fc00::/7`, `fe80::/10`, etc.): las rechaza al guardar y en cada envío. En desarrollo se permite `http://localhost` y `http://127.0.0.1`.
- **Errores:** la pantalla de integraciones muestra solo el código HTTP o el tipo de error (`HTTP 500`, `tiempo agotado`, `destino no permitido`); el cuerpo de tu respuesta no se guarda. Se leen como máximo 1 MB de respuesta.
- **Orden:** los avisos de un mismo registro (un cliente, un producto, un pedido) salen en el orden en que ocurrieron: el segundo espera a que el primero se entregue o se dé por fallido. Entre registros distintos no hay orden, y un reenvío a mano puede llegar después que otros más nuevos: usa `creadoEn` para quedarte con lo más reciente.
- **`datos` es el registro completo** como quedó al terminar la operación, con la misma forma que al leerlo por la API: no hace falta volver a pedirlo.

**Solo en los webhooks:**
- **Cada uno va por su cuenta:** si uno no responde, los demás no se atrasan.
- **Pausa automática:** después de 50 avisos seguidos sin entregar (se cambia en Configuración › Parámetros), el webhook se pausa y ERP-IA avisa a quienes administran las integraciones. Mientras está pausado no se guardan avisos nuevos.
- **Recuperar:** al reactivarlo, «Reenviar pendientes» vuelve a enviar lo que no se entregó en los últimos 7 días, con el mismo `id`. Lo que ocurrió durante la pausa no se avisó: recupéralo con la sincronización de la sección 6.
- **Historial:** se ve cada aviso, su cuerpo y el resultado, y se puede reenviar uno. Se guardan 30 días.

Ejemplo de receptor, probado: [`ejemplos/recibir-webhook.mjs`](ejemplos/recibir-webhook.mjs).

## 10. Enviar eventos a ERP-IA

Envía a `POST /api/integracion/v1/webhooks`, sin llave, firmado con el secreto de **tu** conexión en ERP-IA. Además de la firma, incluye `X-Integracion-Sistema` y `X-Integracion-Empresa`: ERP-IA busca la empresa por RUT y la conexión de ese sistema.

Ejemplo completo, probado: [`ejemplos/enviar-webhook.mjs`](ejemplos/enviar-webhook.mjs).

| Respuesta | Significado |
|---|---|
| `200 { "ok": true, "resultado": "aplicado" }` | Se aplicó |
| `200 { "ok": true, "resultado": "ignorado" }` | Evento desconocido, o un cambio más antiguo que el de ERP-IA (queda en la auditoría) |
| `200 { "ok": true, "repetido": true }` | Ese `id` ya se había recibido: no se volvió a aplicar |
| `400` | El cuerpo no es JSON o sus datos no son válidos: corrígelo, reintentar igual no sirve |
| `401 Webhook no autorizado` | Firma, marca de tiempo, empresa o conexión inválidas. Por seguridad no se dice cuál; el motivo queda en el log de ERP-IA |

Reintenta los 5xx y los errores de red con espera creciente, **usando el mismo `id`**: si el primer intento sí llegó, ERP-IA responde `repetido`.

## 11. Catálogo de eventos

**Eventos que ERP-IA envía.** `datos` tiene la forma de la ruta indicada. Las conexiones reciben solo los tres primeros; un webhook, los que elijas.

| Evento | Cuándo | `datos` | Filtros |
|---|---|---|---|
| `ping` | «Probar» en Configuración › Integraciones | `{ "mensaje": "…" }` | — |
| `cliente.guardado` | Un cliente se creó o se editó en ERP-IA, o llegó desde otro sistema. A CRMV, RRHH o INVENTARIO no se les avisa lo que ellos mismos enviaron | Cliente | — |
| `producto.guardado` | Un producto se creó o se editó, o cambió su precio o su foto. La importación masiva **no** envía un evento por producto: usa `GET /productos?desde=` | Producto | — |
| `stock.cambiado` | Cambió la existencia de uno o más productos en una sucursal. Una venta de diez productos es un solo aviso | `{ sucursalId, motivo, productos: [{ productoId, cantidad, disponible }] }` | Sucursal |
| `venta.registrada` | Una venta en la caja o una factura a una empresa | Venta | Sucursal, monto |
| `venta.anulada` | Una venta se anuló o se devolvió completa | Venta | Sucursal, monto |
| `documento.emitido` | Una boleta, factura, guía o nota obtuvo su folio | Documento | Sucursal, monto |
| `documento.estado` | Cambió su estado en el SII | Documento | Sucursal, monto |
| `pedido.creado`, `.confirmado`, `.cerrado`, `.anulado` | Cada paso de un pedido de venta | Pedido | Sucursal, monto |
| `despacho.emitido`, `.anulado` | Una guía de despacho | Despacho | Sucursal, monto |
| `cobro.registrado`, `.anulado` | El pago de un cliente | Cobro | Monto |
| `compra.aceptada` | Un documento de proveedor queda por pagar | Compra | Sucursal, monto |
| `pago_proveedor.registrado`, `.anulado` | Un pago a proveedor | Pago a proveedor | Monto |
| `turno.cerrado` | Una caja cerró su turno | `{ id, sucursalId, caja, abiertoEn, cerradoEn, ventas, total, diferencia }` | Sucursal, monto |

En `stock.cambiado`, `cantidad` es la existencia y `disponible`, lo que queda después de lo comprometido en pedidos confirmados. Para una tienda en línea, usa `disponible`.

**Eventos que ERP-IA acepta:**

| Evento | Desde | `datos` |
|---|---|---|
| `ping` | crmv, rrhh, inventario | Cualquiera |
| `cliente.guardado` | crmv | `{ id, rut, razonSocial, giro?, direccion?, comuna?, ciudad?, email?, telefono?, actualizadoEn }` |

**Cómo se resuelve un cliente que llega de CRMV:**
- Se busca por RUT.
- **Si el cliente de ERP-IA cambió después de `actualizadoEn`,** se conserva el de ERP-IA. El cambio recibido queda en la auditoría y la respuesta es `ignorado`.
- **Si no,** se aplica y se avisa a los demás sistemas, pero no de vuelta a CRMV.

**Próximos eventos que ERP-IA aceptará:** llegan con cada integración, y se agregarán a este catálogo y a la especificación cuando existan.

| Evento | Integración |
|---|---|
| `factura.emitida`, `nota_credito.emitida`, `orden_venta.creada` | CRMV |
| `remuneraciones.cerradas` | RRHH |
| `inventario.cerrado` | INVENTARIO |

## 12. Cuadratura nocturna

Un webhook se puede perder, por ejemplo si tu sistema tuvo un error después de responder 2xx. Por eso, cada noche cada lado compara los totales del día:

```bash
curl "$ERPIA/integracion/v1/cuadratura?fecha=2026-12-16" -H "Authorization: Bearer $LLAVE"
# { "fecha": "2026-12-16", "totales": { "clientesActualizados": 3, "productosActualizados": 12, "eventosEmitidos": 15 } }
```
`eventosEmitidos` cuenta los eventos de ese día dirigidos a tu sistema. Si tus totales no coinciden, vuelve a sincronizar con `desde=<inicio del día>`.

## 13. Seguridad

- **Transporte:** solo HTTPS con TLS 1.2 o superior. ERP-IA no envía a URL `http://` en producción, ni a URL con usuario o clave. Los parámetros (`?clave=…`) solo se aceptan en los webhooks, y no quedan en la auditoría.
- **Llaves y secretos:** guárdalos en un gestor de secretos, nunca en el código ni en el navegador. Usa una llave por sistema y por ambiente, con los permisos mínimos y, si puedes, la lista de IP de origen.
- **Rotar el secreto de firma:** en **Configuración › Integraciones › Rotar secreto**. Durante **24 horas** ERP-IA acepta firmas con el secreto anterior y con el nuevo, para que actualices tu sistema sin cortes. En un webhook, durante esas 24 horas cada aviso va firmado con los dos.
- **Rotar una llave:** crea una nueva, despliégala y luego revoca la antigua.
- **Ante una filtración:** revoca la llave o rota el secreto de inmediato. La auditoría de ERP-IA muestra qué hizo cada llave.
- **Datos personales:** los datos de clientes son personales. Usa solo lo necesario y no los registres completos en tus logs.

## 14. Versiones y cambios

- **Versión de la ruta:** va en el camino (`/integracion/v1`) y la firma, en el prefijo (`v1=`).
- **Qué puede cambiar dentro de `v1`:** solo **se agregan** rutas, campos opcionales, valores y tipos de evento. Nunca se quitan ni se renombran. Tu sistema debe ignorar los campos y los eventos que no conozca.
- **Cambios incompatibles:** irían en una `v2`, publicada en paralelo con un plazo de transición.
- **La especificación** [`openapi-integracion.json`](openapi-integracion.json) es la referencia exacta. Una prueba automática de ERP-IA falla si el código y este archivo se desfasan; se regenera con `npm run docs:integracion`.

## 15. Lista de verificación

Antes de pasar a producción, revisa:

- [ ] Uso una llave propia con los permisos mínimos y, si puedo, con la lista de IP, y su responsable es alguien que seguirá en la empresa.
- [ ] Guardo la llave y el secreto en un gestor de secretos.
- [ ] Mi implementación reproduce el vector de prueba de la sección 8.
- [ ] Verifico la firma sobre el cuerpo crudo, antes de parsear, y rechazo marcas de tiempo de más de 5 minutos.
- [ ] Acepto un aviso si calza cualquiera de sus firmas (separadas por coma).
- [ ] Descarto los eventos repetidos por id y respondo 2xx en menos de 10 segundos.
- [ ] Ignoro con 2xx los eventos y campos desconocidos.
- [ ] Reintento con el mismo id o la misma Idempotency-Key, con espera creciente, y respeto `Retry-After`.
- [ ] Guardo el id de ERP-IA y envío mi `externoId`.
- [ ] Tengo una sincronización incremental periódica, con unos minutos de traslape, y la cuadratura diaria si soy CRMV, RRHH o INVENTARIO.
- [ ] El reloj del servidor está sincronizado con NTP.
