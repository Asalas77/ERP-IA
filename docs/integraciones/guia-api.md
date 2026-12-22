# Guía de integración con ERP-IA: API REST y webhooks

Para los equipos que conectan otro sistema con ERP-IA: CRMV, RRHH, INVENTARIO, o un sistema propio de la empresa (e-commerce, BI, contabilidad externa).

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

La integración usa tres piezas a la vez:

| Pieza | Para qué | Quién inicia |
|---|---|---|
| **API REST** | Consultar o escribir en el momento: clientes, productos, stock | Tu sistema llama a ERP-IA |
| **Webhooks** | Avisar que algo pasó: un cliente cambió, una factura se emitió | Quien tiene el hecho avisa al otro |
| **Cuadratura nocturna** | Detectar y recuperar avisos perdidos | Cada lado compara totales del día |

Los webhooks dan rapidez, REST sirve para consultar y recuperar lo que falte, y la cuadratura garantiza que nada quede descuadrado. Tu sistema nunca debe depender de que un webhook llegue una sola vez ni en orden.

**Reglas comunes:**
- **Una empresa por RUT:** cada llave y cada conexión pertenecen a una sola empresa. Nunca se cruzan datos entre empresas.
- **Un dato tiene un dueño:** ERP-IA es dueño de productos, precios, stock, proveedores y contabilidad; los clientes se sincronizan en ambos sentidos. Ver la sección 4 de `diseno-integraciones.md`.
- **Ids cruzados:** guarda el `id` de ERP-IA en tu registro. Cuando ERP-IA recibe tu id (`externoId`), lo devuelve en `externos`. No busques por nombre.

## 2. Primeros pasos

1. **Crear la llave en ERP-IA:** en **Configuración › Integraciones › Llaves**, la crea alguien con el permiso «Administrar las llaves y las conexiones con otros sistemas».
   - Pon un nombre que identifique a tu sistema.
   - Elige los permisos mínimos.
   - Opcional: las IP de origen permitidas y un límite por minuto.
   - La llave (`erpia_live_…`) se muestra **una sola vez**: guárdala en tu gestor de secretos.
2. **Probar la llave:**
   ```bash
   curl https://erp.ejemplo.cl/api/integracion/v1/ping -H "Authorization: Bearer erpia_live_…"
   ```
   La respuesta trae la empresa y los permisos de la llave.
3. **Configurar la conexión de webhooks** (solo si intercambiarás eventos): en **Configuración › Integraciones**, en la tarjeta de tu sistema (CRMV, RRHH o INVENTARIO), indica la URL base de tu API y actívala.
   - ERP-IA genera el **secreto de firma** (`whsec_…`), que también se muestra una sola vez.
   - Con «Probar conexión», ERP-IA te envía un evento `ping`.
4. **Leer los datos iniciales** con la sincronización incremental (sección 6) y, desde ahí, mantenerlos al día con los webhooks.

## 3. Autenticación y permisos

**Cómo se autentica:**
- **Llave en cada petición REST:** `Authorization: Bearer erpia_live_` seguido de 40 caracteres.
- **Solo para sistemas:** las rutas de integración no aceptan sesiones de usuario, y las demás rutas de ERP-IA no aceptan llaves.

**Qué cuida ERP-IA:**
- **Solo guarda el hash** de la llave. La llave se puede revocar en cualquier momento.
- **Auditoría:** cada escritura queda registrada con el nombre de la llave.

**Orden de los controles, y respuesta si falla:**
1. La llave existe y está vigente: si no, **401**.
2. La IP está permitida: si no, **403**.
3. El límite por minuto no se superó: si se superó, **429**, con `Retry-After`.
4. La llave tiene el permiso de la ruta: si no, **403**.

| Permiso | Qué permite |
|---|---|
| `empresa.leer` | Leer los datos de la empresa y la cuadratura |
| `sucursales.leer` | Leer las sucursales |
| `clientes.leer` | Leer los clientes |
| `clientes.escribir` | Crear y actualizar clientes |
| `productos.leer` | Leer los productos y sus precios |
| `stock.leer` | Leer el stock y el costo |
| `cuentas_por_cobrar.leer` | Leer la deuda de los clientes (las rutas llegan con la integración de CRMV) |
| `contabilidad.escribir` | Reservado: enviar asientos contables (llega con RRHH) |
| `inventario.ajustar` | Reservado: enviar ajustes de inventario (llega con INVENTARIO) |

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
`errores` solo viene en un 400, con los errores de cada campo. `mensaje` está en español y se puede mostrar al usuario.

| Código | Significado | Qué hacer |
|---|---|---|
| 400 | Datos inválidos | Corregir; no reintentar igual |
| 401 | Llave inválida o revocada; webhook rechazado | Revisar la llave o el secreto |
| 403 | Falta el permiso o la IP no está permitida | Pedir el permiso en ERP-IA |
| 404 | No existe en esa empresa | |
| 409 | Conflicto (por ejemplo, una Idempotency-Key usada en otra ruta) | |
| 429 | Límite por minuto | Esperar los segundos de `Retry-After` |
| 5xx | Error de ERP-IA | Reintentar con espera creciente |

**Límites:**
- **Peticiones por minuto:** 120 por llave por defecto, configurable entre 1 y 10.000.
- **Tamaño de página:** hasta 500 (100 por defecto).
- **`/stock`:** devuelve hasta 5.000 filas por consulta.

## 5. Rutas REST

Todas cuelgan de `/api/integracion/v1`. Los ejemplos usan `$ERPIA`, que es la URL de la API (por ejemplo `https://erp.ejemplo.cl/api`), y `$LLAVE`.

| Método y ruta | Permiso | Qué hace |
|---|---|---|
| `GET /ping` | — | Probar la llave |
| `GET /empresa` | `empresa.leer` | Datos de la empresa |
| `GET /sucursales` | `sucursales.leer` | Sucursales |
| `GET /clientes?desde&cursor&limite` | `clientes.leer` | Clientes, en orden de actualización |
| `GET /clientes/por-rut/{rut}` | `clientes.leer` | Un cliente por RUT |
| `PUT /clientes/por-rut/{rut}` | `clientes.escribir` | Crear o actualizar un cliente por RUT |
| `GET /productos?desde&cursor&limite` | `productos.leer` | Productos con precio y códigos de barra |
| `GET /stock?sucursalId&productoIds` | `stock.leer` | Stock y costo promedio por producto y sucursal |
| `GET /cuadratura?fecha` | `empresa.leer` | Totales del día para cuadrar |
| `POST /webhooks` | firma | Recibir un evento de tu sistema (sección 10) |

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
  "actualizadoEn": "2026-12-16T05:41:12.003Z"
}
```

**Stock:** `GET /stock?sucursalId=…&productoIds=id1,id2` responde:
```json
{ "datos": [{ "productoId": "…", "sucursalId": "…", "cantidad": 42, "costoPromedio": 1053.25 }] }
```
La cantidad puede ser negativa si se vendió algo que no estaba ingresado.

Las formas completas, con todos los campos opcionales y los errores de cada ruta, están en la especificación OpenAPI.

## 6. Sincronización incremental

`/clientes` y `/productos` se recorren por fecha de actualización, con un cursor:

1. **Primera vez:** pide sin `desde`. Recorre todas las páginas siguiendo `siguiente` hasta que venga `null`.
2. **Al terminar:** guarda el `actualizadoEn` del último registro procesado.
3. **Las siguientes veces:** pide con `desde=<esa marca>` y recorre igual.

```bash
curl "$ERPIA/integracion/v1/clientes?desde=2026-12-17T00:00:00Z&limite=100" -H "Authorization: Bearer $LLAVE"
# { "datos": [ … ], "siguiente": "MjAyNi0xMi0xN1QwMzoyODowNi42NDhafDA…" }
curl "$ERPIA/integracion/v1/clientes?desde=2026-12-17T00:00:00Z&cursor=MjAyNi0xMi0x…" -H "Authorization: Bearer $LLAVE"
```

**Reglas:**
- `desde` incluye la marca: el último registro de la vez anterior vuelve a llegar. Tu proceso debe ser idempotente; con buscar por `id` basta.
- El cursor es opaco. No lo armes ni lo guardes entre recorridos: sirve solo para la página siguiente.
- Combina esto con los webhooks: el webhook te avisa al instante, y una sincronización periódica (por ejemplo, cada hora) recoge lo que se haya perdido.

Ejemplo completo: [`ejemplos/sincronizar-clientes.mjs`](ejemplos/sincronizar-clientes.mjs).

## 7. Escrituras e idempotencia

Toda escritura exige el encabezado `Idempotency-Key`, de hasta 200 caracteres. Usa un valor estable para la misma operación, por ejemplo `crmv:<empresa>:<id de tu registro>:<versión>`.

```bash
curl -X PUT "$ERPIA/integracion/v1/clientes/por-rut/12.345.678-5" \
  -H "Authorization: Bearer $LLAVE" \
  -H "Idempotency-Key: crmv:76123456:org-1001:v7" \
  -H "Content-Type: application/json" \
  -d '{ "externoId": "org-1001", "razonSocial": "Comercial Ejemplo SpA", "comuna": "Providencia" }'
```

**Cómo se comporta:**
- **Repetir la misma llave** devuelve la misma respuesta sin volver a aplicar, así que es seguro reintentar después de un corte de red.
- **La misma llave en otra ruta** responde **409**.
- **Campos:** los que no vienen no se tocan, y los que vienen con `null` o `""` se borran.
- **`externoId`** (obligatorio) es tu id. ERP-IA lo guarda y lo devuelve en `externos`.
- **Sin bucles:** ERP-IA avisa del cambio a los **otros** sistemas conectados, pero no de vuelta al tuyo.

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
| `X-Integracion-Firma` | `v1=` + hex de HMAC-SHA256 |
| `Idempotency-Key` | Solo en lo que envía ERP-IA: `erpia:<empresa>:<id>` |

**Cómo se firma:**
```
firma = "v1=" + hex( HMAC_SHA256( secreto, timestamp + "." + cuerpo_crudo ) )
```
- `cuerpo_crudo` son los bytes exactos del cuerpo HTTP. **Verifica antes de parsear el JSON**: si lo parseas y lo vuelves a serializar, cambian los espacios o el orden y la firma no coincide.
- Compara en tiempo constante (`timingSafeEqual`, `hmac.compare_digest`, `hash_equals`).
- Rechaza el aviso si el timestamp difiere más de **5 minutos** del reloj del servidor, que debe estar sincronizado con NTP.
- Guarda los `id` recibidos y descarta los repetidos.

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

**Dónde los envía:** a `POST {URL base de la conexión}/integracion/webhooks/erpia`. Con la URL base `https://crm.ejemplo.cl/api`, llegan a `https://crm.ejemplo.cl/api/integracion/webhooks/erpia`.

**Qué debe hacer tu sistema:**
1. **Verificar** la firma y la marca de tiempo (sección 8). Si fallan, responde 401.
2. **Descartar repetidos** por `X-Integracion-Id`, que es el mismo `id` del cuerpo. A un repetido respóndele 2xx.
3. **Responder 2xx en menos de 10 segundos.** Si el proceso es largo, guarda el evento y procésalo después.
4. **Ignorar con 2xx** los eventos que no conozcas: ERP-IA puede agregar tipos nuevos (sección 14).

**Cómo entrega ERP-IA:**
- **Garantía de envío:** el evento se guarda en la misma transacción que el hecho, así que no se pierde aunque tu sistema esté caído.
- **Reintentos:** reintenta todo lo que no sea 2xx con esperas crecientes (30 s, 1 min, 2 min… hasta 1 hora, con un poco de azar). Tras **24 horas** sin entrega marca el evento como fallido y lo muestra en la pantalla de integraciones, donde se puede reintentar a mano.
- **Redirecciones:** no las sigue. Un 3xx cuenta como fallo.
- **Destino público:** la URL base debe ser `https://` y resolver a IP públicas. ERP-IA no envía a direcciones privadas, locales o reservadas (10.x, 172.16–31.x, 192.168.x, 127.x, 169.254.x, 100.64/10, `::1`, `fc00::/7`, `fe80::/10`, etc.): las rechaza al guardar la conexión y en cada envío. En desarrollo se permite `http://localhost` y `http://127.0.0.1`.
- **Errores:** la pantalla de integraciones muestra solo el código HTTP o el tipo de error (`HTTP 500`, `tiempo agotado`, `destino no permitido`); el cuerpo de tu respuesta no se guarda. Se leen como máximo 1 MB de respuesta.
- **Orden:** no está garantizado. Usa `creadoEn` o el `actualizadoEn` de los datos para quedarte con lo más reciente.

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

**Eventos que ERP-IA envía:**

| Evento | Cuándo | `datos` |
|---|---|---|
| `ping` | «Probar conexión» en Configuración › Integraciones | `{ "mensaje": "…" }` |
| `cliente.guardado` | Un cliente se creó o se editó en ERP-IA, o llegó desde otro sistema. No vuelve al sistema que originó el cambio | Cliente (sección 5) |
| `producto.guardado` | Un producto o su precio cambió. La importación masiva **no** envía un evento por producto: usa `GET /productos?desde=` | Producto (sección 5) |

**Eventos que ERP-IA acepta:**

| Evento | Desde | `datos` |
|---|---|---|
| `ping` | crmv, rrhh, inventario | Cualquiera |
| `cliente.guardado` | crmv | `{ id, rut, razonSocial, giro?, direccion?, comuna?, ciudad?, email?, telefono?, actualizadoEn }` |

**Cómo se resuelve un cliente que llega de CRMV:**
- Se busca por RUT.
- **Si el cliente de ERP-IA cambió después de `actualizadoEn`,** se conserva el de ERP-IA. El cambio recibido queda en la auditoría y la respuesta es `ignorado`.
- **Si no,** se aplica y se avisa a los demás sistemas, pero no de vuelta a CRMV.

**Próximos eventos:** llegan con cada integración y se agregarán a este catálogo y a la especificación cuando existan.

| Evento | Integración |
|---|---|
| `factura.emitida`, `nota_credito.emitida` | CRMV, cuando CRMV es el emisor |
| `orden_venta.creada`, `cuenta_por_cobrar.actualizada` | CRMV |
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

- **Transporte:** solo HTTPS con TLS 1.2 o superior. ERP-IA no acepta URL `http://` en producción, ni URL con usuario, clave o parámetros.
- **Llaves y secretos:** guárdalos en un gestor de secretos, nunca en el código ni en el navegador. Usa una llave por sistema y por ambiente, con los permisos mínimos y, si puedes, la lista de IP de origen.
- **Rotar el secreto de firma:** en **Configuración › Integraciones › Rotar secreto**. Durante **24 horas** ERP-IA acepta firmas con el secreto anterior y con el nuevo, para que actualices tu sistema sin cortes.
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

- [ ] Uso una llave propia con los permisos mínimos y, si puedo, con la lista de IP.
- [ ] Guardo la llave y el secreto en un gestor de secretos.
- [ ] Mi implementación reproduce el vector de prueba de la sección 8.
- [ ] Verifico la firma sobre el cuerpo crudo, antes de parsear, y rechazo marcas de tiempo de más de 5 minutos.
- [ ] Descarto los eventos repetidos por id y respondo 2xx en menos de 10 segundos.
- [ ] Ignoro con 2xx los eventos y campos desconocidos.
- [ ] Reintento con el mismo id o la misma Idempotency-Key, con espera creciente, y respeto `Retry-After`.
- [ ] Guardo el id de ERP-IA y envío mi `externoId`.
- [ ] Tengo una sincronización incremental periódica y la cuadratura diaria.
- [ ] El reloj del servidor está sincronizado con NTP.
