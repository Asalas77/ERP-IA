# ERP-IA: diseño del MVP

> Estado: propuesta del 2026-11-26. Todavía no hay código.
> Los documentos tributarios los emite **API_SII**, el proyecto propio que está en `C:\app\API_SII`.

## 1. Resumen

- **Qué es:** un ERP con punto de venta (POS), en la nube y para muchas empresas, pensado para pymes chilenas de cuatro rubros: minimarket, botillería, ferretería y restaurante.
- **Quién emite los documentos:** API_SII. ERP-IA es un cliente más de esa API, igual que CRMV y el worker de SAP B1. ERP-IA nunca firma ni timbra: pide emitir y guarda el folio y el estado.
- **Cómo cubre los cuatro rubros:** con un núcleo común (productos, stock, clientes, ventas, caja y documentos) y tres modos de venta en el POS:
  - **Rápido**, para minimarket y botillería: se vende con el lector de códigos de barra.
  - **Mesón**, para ferretería: búsqueda de productos, cliente con RUT y cotizaciones.
  - **Restaurante**: en el MVP solo atención en mostrador (comida rápida, cafetería) con comanda impresa. Las mesas llegan en la fase 2.
- **Qué deja listo el MVP:** una pyme de cualquiera de los cuatro rubros vende con boleta o factura, hace devoluciones con nota de crédito, cuadra su caja y ve las ventas del día desde el celular.

Tres de los cuatro rubros comparten el mismo flujo (carrito, cobro y documento). Por eso el restaurante con mesas queda para la fase 2: su flujo es distinto (mesas, comandas por estación, cuenta dividida) y duplicaría el trabajo del POS.

## 2. Alcance

### 2.1 Qué entra en el MVP

| Área | Incluye |
|---|---|
| Plataforma | Registro de la empresa, usuarios con un rol distinto en cada empresa, permisos, sucursales, cajas y auditoría de cambios |
| Puesta en marcha | Elección del rubro, datos tributarios, alta en API_SII, certificado digital, CAF, modo práctica y paso a producción |
| Catálogo | Productos con varios códigos de barra, categorías, unidades (UN, KG, MT, LT), precio con IVA, costo, productos exentos, alcohol, envases retornables, packs y productos por peso. Importación desde Excel o CSV, asistida por IA |
| Inventario | Stock por sucursal, ingreso simple de mercadería, ajustes con motivo, kardex, costo promedio ponderado y alerta de stock mínimo |
| Clientes | RUT validado, datos de facturación y alta rápida desde el POS |
| POS | Modos rápido, mesón y restaurante en mostrador. Ventas en espera, descuentos con tope según el rol, cotizaciones (ferretería) y comandas a cocina (restaurante) |
| Cobro | Efectivo con vuelto y redondeo legal, débito y crédito (registrados a mano, sin conexión con el terminal), transferencia y pago mixto |
| Caja | Apertura con fondo inicial, ingresos y retiros, arqueo ciego, cierre con las diferencias por medio de pago e informe del turno |
| Documentos | Boleta (39), boleta exenta (41), factura (33), factura exenta (34) y nota de crédito (61) vía API_SII. Impresión térmica de 80 mm y envío por email |
| Seguimiento SII | Envío por lotes, consulta de estados, reintentos y alertas de rechazos, folios por agotarse y certificado por vencer |
| Reportes | Ventas por día, medio de pago, cajero y producto. Informe de cierre, stock valorizado, documentos con su estado en el SII y panel del dueño en el celular |

### 2.2 Qué queda para después

| Fase | Contenido |
|---|---|
| 2 | Restaurante: mesas, comandas por estación, cuenta dividida y recetas. Ferretería: guías de despacho (52), crédito a clientes y precios por volumen. Minimarket: fiado. Para todos: compras con orden de compra y recepción de facturas de proveedores (API_SII ya la tiene), varias bodegas y traslados, POS sin conexión, terminal de pago conectado, balanza conectada, asistente de IA y resumen diario por WhatsApp |
| 3 | Contabilidad automática, F29, bancos y conciliación (adelantados: ver `diseno-contabilidad.md`), tiendas online, fidelización, app del dueño e IA predictiva (demanda, compras sugeridas, anomalías) |
| 4 | Remuneraciones (las hace RRHH; ver `diseno-integraciones.md`), apps de delivery (Uber Eats, PedidosYa, Rappi), producción y API pública |

## 3. Los cuatro rubros

### 3.1 Qué necesita cada uno

| Necesidad | Minimarket | Botillería | Ferretería | Restaurante |
|---|---|---|---|---|
| Modo de POS | Rápido | Rápido | Mesón | Restaurante |
| Documento habitual | Boleta | Boleta | Boleta y factura | Boleta |
| Lector de barras | Siempre | Siempre | A veces | No |
| Venta por peso | Etiqueta de balanza (fiambres, carnes) | No | Clavos, alambre | Insumos (fase 2) |
| Venta por metro | No | No | Cables, cadenas, mangueras | No |
| Packs | Sí | Six-pack, caja | Caja de tornillos | No |
| Envases retornables | Bebidas | Cervezas y bebidas | No | No |
| Aviso de mayoría de edad | Alcohol | Siempre | No | Si vende alcohol |
| ILA en facturas | A veces | Ventas a otros comercios | No | No |
| Cotización | No | No | Sí | Eventos (fase 2) |
| Guía de despacho | No | No | Fase 2 | No |
| Crédito a clientes | Fiado (fase 2) | No | Cuenta corriente (fase 2) | No |
| Comanda a cocina | No | No | No | Sí |
| Modificadores ("sin cebolla") | No | No | No | Sí |
| Propina | No | No | No | Sí, fuera de la boleta |
| Mesas | No | No | No | Fase 2 |

### 3.2 Presets por rubro

Al crear la empresa se elige el rubro. Un preset no es código aparte: es solo un conjunto de datos y de configuración.

- Categorías iniciales (por ejemplo, en botillería: cervezas, vinos, destilados, bebidas, hielo y snacks).
- Modo de POS por defecto de cada caja.
- Documento por defecto y campos visibles en la ficha del producto (por ejemplo, "ubicación en bodega" en ferretería y "modificadores" en restaurante).
- Botones rápidos del POS.

El modo de venta se configura **por caja**, no por empresa. Así, un minimarket con botillería o una ferretería con una caja rápida a la salida funcionan sin configuraciones especiales.

## 4. Arquitectura

```mermaid
flowchart LR
  POS["POS (PWA en el navegador)"] --> API
  WEB["Backoffice web"] --> API
  DUENO["Panel del dueño (celular)"] --> API
  API["ERP-IA API (NestJS)"] --> DB[("PostgreSQL de ERP-IA, con RLS por empresa")]
  API --> COLA["Cola de trabajos (en PostgreSQL)"]
  API -->|"API key de la empresa"| APISII["API_SII (NestJS)"]
  APISII --> DBSII[("PostgreSQL de API_SII")]
  APISII --> SII["SII"]
  API --> IA["API de Claude"]
```

### 4.1 Principios

1. **Dos servicios y dos bases de datos.** ERP-IA no lee la base de API_SII: usa solo su API REST. Así API_SII sigue atendiendo a CRMV y a SAP B1 sin cambios.
2. **Cada empresa de ERP-IA es una empresa de API_SII**, con el mismo RUT.
3. **Credenciales en dos niveles:**
   - Una **key de plataforma**, guardada como secreto del servidor, que se usa solo para la puesta en marcha: crea la empresa en API_SII y una key limitada a ese RUT (`POST /v1/api-keys` con `empresas: [rut]`).
   - Una **key por empresa**, cifrada en la base de ERP-IA, para la operación diaria. Si un error de ERP-IA llegara a mezclar empresas, API_SII respondería 403. Es una segunda barrera, además de la RLS.
   - ERP-IA **nunca guarda el certificado digital (PFX) ni su clave**: los recibe en la puesta en marcha y los reenvía a API_SII, que los cifra con AES-256-GCM.
4. **La emisión es síncrona y el envío al SII es asíncrono.** El POS necesita el folio para imprimir, así que la emisión (folio, timbre y firma en API_SII) ocurre durante el cobro. El envío al SII y la consulta de estados pasan por la cola.
5. **Idempotencia de punta a punta.** El POS genera el UUID de la venta. ERP-IA llama a API_SII con `Idempotency-Key: erpia:{tenantId}:{ventaId}`, el mismo patrón de CRMV. Un reintento nunca consume otro folio.
6. **Los totales se calculan igual que en API_SII.** ERP-IA comparte (o copia) la lógica de `dte-core/documento/totales.ts` (neto desde el bruto, redondeos y descuentos) para que el total del POS y el de la boleta coincidan al peso.

### 4.2 Qué se reutiliza de CRMV

CRMV (`C:\app\CRMV`) ya resolvió varias piezas con el mismo stack:

| Pieza | Qué trae |
|---|---|
| Autenticación | JWT de acceso (15 min) y refresh (7 días), registro de empresa y cambio de empresa |
| Aislamiento | `tenant_id` en todas las tablas, políticas RLS y `app.tenant_id` fijado en cada transacción |
| Auditoría | `audit_logs` con diff por campo, usuario e IP |
| Cola | Tabla `jobs` con `FOR UPDATE SKIP LOCKED` y reintentos |
| Cliente de API_SII | Emisión, envío, consulta periódica de estados y PDF descargado por el backend (la API key nunca llega al navegador) |

### 4.3 Stack

- **API:** NestJS sobre PostgreSQL 16, con `pg` y migraciones en SQL como CRMV. En desarrollo puede usar PostgreSQL embebido (PGlite), sin instalar nada.
- **Web y POS:** React y Vite, como CRMV. El POS es una sección de la misma app, instalable como PWA y con el catálogo guardado en IndexedDB.
- **Cola:** la de CRMV, en PostgreSQL. Redis con BullMQ solo si el volumen lo exige.
- **IA:** API de Claude, siempre llamada desde el backend y nunca desde el navegador.
- **Impresión en el MVP:** navegador en modo kiosco (`--kiosk-printing`) con la impresora térmica como predeterminada. El cajón de dinero se abre desde el driver de la impresora. En la fase 2, una app de escritorio liviana (Tauri) imprimirá directo en ESC/POS y leerá la balanza.

### 4.4 Estructura del repositorio

```
ERP-IA/
  apps/api/          API NestJS
  apps/web/          React: backoffice y POS
  packages/dominio/  RUT, totales, redondeo de efectivo y unidades (lo usan la API y la web)
  infra/db/          esquema y migraciones
  docs/
```

## 5. Modelo de datos

Todas las tablas de negocio llevan `tenant_id` y políticas RLS. Los montos son enteros en pesos (`bigint`) y las cantidades usan `numeric(14,3)`, porque se vende por kilo y por metro.

### 5.1 Plataforma

| Tabla | Campos principales |
|---|---|
| `tenants` | rut, dv, razon_social, giro, actecos, direccion, comuna, ciudad, rubro, ambiente_sii (`certificacion` o `produccion`), estado_puesta_en_marcha, api_sii_key_cifrada, config (jsonb) |
| `usuarios`, `membresias` | Usuario global; la membresía une usuario, empresa y rol, y guarda el hash del PIN de autorización |
| `roles`, `rol_permisos` | Roles por empresa con permisos atómicos |
| `sucursales` | nombre, direccion, comuna, codigo_sucursal_sii |
| `cajas` | sucursal_id, nombre, modo_pos (`rapido`, `meson` o `restaurante`), impresora de comandas |
| `audit_logs` | Como en CRMV |

### 5.2 Catálogo e inventario

| Tabla | Campos principales |
|---|---|
| `categorias` | nombre, padre_id, orden |
| `productos` | sku, nombre, categoria_id, tipo (`simple`, `pesable`, `servicio` o `pack`), unidad (`UN`, `KG`, `MT` o `LT`), precio con IVA, exento, codigo_impuesto_adicional (ILA), es_alcohol, envase_id, pack_de y pack_cantidad, costo_promedio, stock_minimo, ubicacion, imagen, activo |
| `codigos_barra` | producto_id y codigo, único por empresa |
| `modificadores` | grupo, nombre y precio_extra (restaurante) |
| `stock` | producto_id, sucursal_id y cantidad. Se actualiza en la misma transacción que el kardex |
| `movimientos_stock` | producto_id, sucursal_id, tipo (`venta`, `devolucion`, `ingreso`, `ajuste` o `merma`), cantidad con signo, costo_unitario, origen (tipo e id), usuario_id y fecha. Solo se agregan filas: nunca se editan |

### 5.3 Clientes, ventas y caja

| Tabla | Campos principales |
|---|---|
| `clientes` | rut, dv, razon_social, giro, direccion, comuna, ciudad, email, telefono |
| `turnos_caja` | caja_id, abierto_por, abierto_en, fondo_inicial, cerrado_por, cerrado_en, declarado y calculado por medio de pago (jsonb), diferencia, estado |
| `movimientos_caja` | turno_id, tipo (`ingreso` o `retiro`), monto, motivo, usuario_id, autorizado_por |
| `ventas` | id (el UUID que genera el POS), sucursal_id, caja_id, turno_id, vendedor_id, cliente_id, tipo (`boleta`, `boleta_exenta`, `factura`, `factura_exenta` o `cotizacion`), estado (`abierta`, `en_espera`, `por_emitir`, `emitida` o `anulada`), neto, exento, iva, impuestos_adicionales, total, redondeo_efectivo, propina, creada_en |
| `venta_lineas` | producto_id, descripcion, cantidad, precio_unitario, descuento, total, modificadores (jsonb), nota |
| `pagos` | venta_id, medio (`efectivo`, `debito`, `credito` o `transferencia`), monto, recibido, vuelto, referencia |
| `comandas` | venta_id, estacion, numero, impresa_en |

### 5.4 Documentos tributarios

| Tabla | Campos principales |
|---|---|
| `documentos` | venta_id o devolucion_id, tipo_dte, folio, api_sii_id, estado (el de API_SII más `por_emitir`, que es solo de ERP-IA), estado_sii, glosa_sii, track_id, monto_total, fecha_emision, intentos, ultimo_error, documento_referencia_id |
| `devoluciones` | venta_id, documento_original_id, codigo_referencia (1 anula el documento, 3 corrige montos), lineas, reingresa_stock, autorizado_por |

## 6. Flujos principales

### 6.1 Venta con boleta

```mermaid
sequenceDiagram
  participant C as Cajero (POS)
  participant E as ERP-IA API
  participant S as API_SII
  C->>C: escanea productos (catálogo local)
  C->>E: POST /ventas (id = UUID del POS, con los pagos)
  E->>E: guarda venta, líneas, pagos y stock en una transacción (estado por_emitir)
  E->>S: POST /v1/empresas/{rut}/documentos (tipo 39, Idempotency-Key)
  S-->>E: folio y estado emitido
  E-->>C: folio y enlace al PDF térmico
  C->>C: imprime la boleta y abre el cajón
  Note over E,S: cada 5 minutos, por la cola
  E->>S: POST /v1/empresas/{rut}/envios {tipo: 39, pendientes: true}
  E->>S: POST /v1/empresas/{rut}/documentos/consultar-estados
```

Reglas:

- **La venta se guarda antes de emitir.** Si API_SII no responde a tiempo, el POS muestra "boleta en proceso", la cola reintenta con la misma clave y la boleta se imprime cuando llega el folio. La venta nunca se pierde y nunca se numera dos veces.
- **No se puede cerrar un turno con ventas en estado `por_emitir`.**
- **El redondeo aplica solo al efectivo.** Se redondea a múltiplos de $10 al cobrar (de 1 a 5 se baja, de 6 a 9 se sube). La boleta mantiene el total exacto y la diferencia queda en `redondeo_efectivo` para la caja.
- **Las boletas se envían al SII por lotes.** API_SII arma sobres de 50.

### 6.2 Factura desde el POS

- Con F9 o el botón "Factura", el POS pide el RUT, busca al cliente o lo crea. En la factura son obligatorios la razón social, el giro, la dirección y la comuna.
- **Precios:** el catálogo guarda precios con IVA. API_SII calcula el neto desde el bruto solo en boletas, y en facturas espera precios netos (hoy no soporta `IndMntBruto`). Por eso ERP-IA convierte cada línea a neto, y el total de la factura puede diferir en uno o dos pesos del precio de góndola. La solución de fondo está en la sección 7.2, brecha 2.
- La factura se envía al SII de inmediato (`POST /envios` con `documentoIds`), sin esperar el lote de boletas.
- Se entrega en PDF carta o térmico, y también por email al cliente.

### 6.3 Devolución con nota de crédito

1. Se busca la venta por folio, fecha o cliente, y se eligen las líneas y las cantidades.
2. Se indica el motivo y un encargado autoriza con su PIN.
3. ERP-IA emite la nota de crédito (61) con referencia al documento original (tipo, folio y fecha). Usa el código 1 (anula) si la devolución es total y el código 3 (corrige montos) si es parcial.
4. El producto vuelve al stock o se registra como merma, y el dinero sale de la caja del turno.

### 6.4 Turno de caja

1. **Apertura:** el cajero cuenta e ingresa el fondo inicial.
2. **Durante el turno:** ventas, ingresos y retiros con motivo. Los retiros sobre un monto configurable piden PIN.
3. **Cierre ciego:** el cajero declara lo que contó en cada medio de pago, sin ver lo esperado.
4. **Cuadratura:** el sistema calcula lo esperado (fondo + ventas + ingresos − retiros − devoluciones ± redondeo) y registra la diferencia.
5. **Informe:** se imprime y aparece en el panel del dueño. Una diferencia sobre el umbral genera una alerta.

### 6.5 Puesta en marcha de una empresa

1. Registro, RUT de la empresa (con el dígito verificador validado) y elección del rubro.
2. Datos tributarios: razón social, giro, actividades económicas, dirección, comuna, y número y fecha de la resolución del SII.
3. ERP-IA crea la empresa en API_SII y su key limitada.
4. El dueño sube el certificado digital (PFX y clave), que pasa directo a API_SII.
5. El dueño sube los CAF de boleta, factura y nota de crédito descargados del SII, y ERP-IA muestra los folios disponibles.
6. **Modo práctica:** mientras la empresa se certifica, el POS funciona completo contra el ambiente de certificación del SII, con un aviso visible de que los documentos no tienen validez. Sirve para cargar productos y capacitar a los cajeros, nunca para vender a clientes reales.
7. **Paso a producción:** cuando la empresa queda autorizada, se cambia `ambienteSii` en API_SII.
8. Importación del catálogo y del stock inicial, y alta de usuarios, cajas e impresoras.

### 6.6 Alertas

| Alerta | Cómo se detecta |
|---|---|
| Folios por agotarse | La cola consulta `GET /v1/empresas/{rut}/folios` y avisa bajo un umbral por tipo de documento |
| Certificado por vencer | Faltan menos de 30 días para el vencimiento |
| Documento rechazado o con reparos | Consulta de estados |
| Venta sin boleta | Una venta lleva más de 10 minutos en `por_emitir` |
| Caja descuadrada | La diferencia del cierre supera el umbral |

## 7. Integración con API_SII

### 7.1 Endpoints que usa ERP-IA

| Uso | Endpoint de API_SII | Permiso |
|---|---|---|
| Crear la empresa | `POST /v1/empresas` | `empresas.crear` |
| Crear la key de la empresa | `POST /v1/api-keys` | `api_keys.gestionar` |
| Subir el certificado | `POST /v1/empresas/{rut}/certificados` | `certificados.gestionar` |
| Subir un CAF | `POST /v1/empresas/{rut}/cafs` | `cafs.gestionar` |
| Ver folios disponibles | `GET /v1/empresas/{rut}/folios` | `folios.leer` |
| Emitir | `POST /v1/empresas/{rut}/documentos` | `documentos.emitir` |
| Enviar al SII | `POST /v1/empresas/{rut}/envios` | `envios.crear` |
| Consultar estados | `POST /v1/empresas/{rut}/documentos/consultar-estados` | `documentos.leer` |
| Bajar el PDF | `GET /v1/documentos/{id}/pdf?formato=termica80` (o `carta`) | `documentos.leer` |
| Bajar el XML | `GET /v1/documentos/{id}/xml` | `documentos.leer` |
| Recibir facturas de proveedores (fase 2) | `GET /v1/empresas/{rut}/dte-recibidos` y `POST /v1/dte-recibidos/{id}/aceptar` | `recepcion.*` |

La key de plataforma necesita los permisos de provisión. Por la regla anti-escalada de API_SII, solo puede crear keys con permisos que ella misma tiene.

### 7.2 Lo que le falta a API_SII para el POS

Cada brecha es trabajo en el repositorio de API_SII, no en ERP-IA.

| # | Brecha | Por qué importa | Cuándo |
|---|---|---|---|
| 1 | Probar contra la certificación real del SII (su README dice que todavía no se hace) | Sin eso no hay boletas reales: es el camino crítico | Antes de los pilotos |
| 2 | Montos brutos en facturas (`IndMntBruto`) | Los precios del POS incluyen IVA. Sin esto, la factura puede diferir en pesos del precio de góndola | MVP |
| 3 | Medir el rendimiento de la emisión en hora punta | El cajero espera el folio en cada venta. Meta: p95 bajo 500 ms con todas las cajas vendiendo a la vez | MVP |
| 4 | Devolver el timbre (TED) en la respuesta de emisión | Permite imprimir directo en ESC/POS, sin bajar un PDF por cada venta | Fase 2 |
| 5 | Webhooks de cambio de estado | Hoy hay que consultar los estados periódicamente, como hace CRMV | Fase 2 |
| 6 | Impuestos adicionales (ILA) completos | API_SII los suma al total del documento, sin el código en cada línea. ERP-IA los envía desde el 2026-12-24 en las facturas a quien compra para revender | Fase 2 |
| 7 | Reserva de folios por caja y emisión con folio y timbre ya asignados | Es el requisito del POS sin conexión | Fase 2 |

## 8. POS: pantallas e interacción

### 8.1 Reglas generales

- **Todo ocurre en el navegador, sin esperar al servidor, salvo el cobro.** El catálogo, los precios y los clientes frecuentes se guardan en IndexedDB y se sincronizan por cambios.
- **Búsqueda local en menos de 50 ms**, que tolera tildes y errores de tipeo.
- **El lector de barras funciona como un teclado**, así que el campo de búsqueda siempre tiene el foco.
- **Botones de al menos 48 px** para pantallas táctiles.
- **Atajos:** F2 buscar, F4 cantidad, F6 descuento, F8 dejar en espera, F9 factura, F12 cobrar y Supr quitar línea.

### 8.2 Modo rápido (minimarket y botillería)

- El carrito va a la izquierda, los favoritos por categoría a la derecha y el total en grande.
- **Etiquetas de balanza:** un EAN-13 que empieza con 2 trae el código del producto y el peso o el precio. El formato es configurable.
- **Packs:** vender un six-pack descuenta 6 unidades del producto base.
- **Envases:** al vender un retornable, el POS pregunta "¿trae envase?" y agrega o no el cobro del envase. Se vende con IVA o, si la empresa puede, se cobra como garantía fuera de la boleta (desde el 2026-12-24).
- **Alcohol:** aviso de verificar la mayoría de edad la primera vez en cada venta.
- **Cobro:** botones de billetes ($1.000, $2.000, $5.000, $10.000 y $20.000), vuelto con redondeo, y débito o crédito con un toque.

### 8.3 Modo mesón (ferretería)

- Búsqueda por nombre, código interno o código del proveedor, con el stock y la ubicación en bodega a la vista.
- Cantidades con decimales para metros y kilos.
- Primero el cliente, porque se factura seguido. El RUT se autocompleta con los clientes anteriores.
- El carrito se puede guardar como cotización (PDF o email) con vigencia, y convertirse en venta más tarde.

### 8.4 Modo restaurante (mostrador)

- Grilla táctil con fotos, ordenada por categoría.
- Modificadores por producto ("sin cebolla", "extra queso" con precio).
- Número de pedido y comanda impresa en la cocina o en el bar según la categoría.
- Propina sugerida. No va en la boleta: se registra aparte en la caja.

## 9. Roles y permisos

Igual que en API_SII, el código revisa **permisos atómicos**, nunca nombres de roles.

| Rol por defecto | Qué puede hacer |
|---|---|
| Dueño | Todo |
| Encargado | Lo mismo que el cajero, más anular, devolver, aplicar descuentos sobre el tope, hacer retiros, ajustar stock y aprobar cierres |
| Cajero | Vender, cotizar, abrir y cerrar su turno, y aplicar descuentos hasta su tope |
| Bodega | Productos, ingresos y ajustes de stock |
| Contador | Leer documentos y reportes, y exportarlos |

Permisos iniciales: `ventas.crear`, `ventas.anular`, `descuentos.aplicar`, `descuentos.sobre_tope`, `devoluciones.crear`, `caja.abrir`, `caja.cerrar`, `caja.retirar`, `productos.editar`, `precios.editar`, `stock.ajustar`, `clientes.editar`, `documentos.leer`, `reportes.ver`, `configuracion.editar`, `usuarios.gestionar` y `auditoria.ver`.

**PIN de autorización:** un encargado aprueba una acción en el POS del cajero con su PIN, sin cambiar de sesión. La auditoría guarda quién la pidió y quién la autorizó. Hecho en la migración 028 (`autorizacion_pines` y `autorizaciones`); los montos que no piden autorización se configuran en Empresa (migración 029).

## 10. IA en el MVP

El MVP lleva una sola función de IA, la que más tiempo ahorra al empezar: **la importación asistida del catálogo**.

- **Entrada:** un Excel o CSV con las columnas desordenadas, o el PDF o la foto de la lista de precios de un proveedor.
- **Qué hace la IA:** propone a qué campo corresponde cada columna, la categoría, la unidad y si el producto es alcohol o retornable, y detecta duplicados.
- **Control:** el usuario revisa una vista previa y confirma. Nada se guarda sin su confirmación.
- La IA se llama desde el backend, con la key de la plataforma.

En la fase 2 llega el asistente de consultas ("¿cuánto vendí ayer?"). Usará herramientas de solo lectura que respetan los permisos del usuario. También llega el resumen diario por WhatsApp.

## 11. Plan de trabajo

| Hito | Contenido | Está listo cuando |
|---|---|---|
| 0. Base | Monorepo, autenticación, empresas, usuarios, roles, RLS, auditoría y cola (reutilizando CRMV), e integración continua | Una prueba demuestra que una empresa no ve los datos de otra, y el login y el cambio de empresa funcionan |
| 1. Catálogo e inventario | Productos de todos los tipos, categorías, códigos, importación, stock, ajustes y kardex | Se importan 5.000 productos desde un Excel real y el kardex de cualquier producto cuadra con su stock |
| 2. POS y caja | Modo rápido, cobro con todos los medios de pago y redondeo, ventas en espera, turnos y cierre ciego | Un turno de prueba de 200 ventas cuadra al peso |
| 3. Documentos | Puesta en marcha en API_SII, boleta, factura y nota de crédito, impresión térmica, cola de envío y estados, y alertas | En el ambiente de certificación, el SII acepta las boletas de un turno completo y una devolución genera su nota de crédito |
| 4. Rubros | Presets, modo mesón con cotizaciones, modo restaurante en mostrador con comandas y modificadores, envases, aviso de edad y etiquetas de balanza | Cada rubro completa su venta típica de principio a fin |
| 5. Reportes e IA | Reportes, panel del dueño e importación asistida por IA | El dueño ve las ventas del día y los cierres desde el celular |
| 6. Pilotos | Un negocio real por rubro, en producción | Los cuatro negocios venden durante una semana sin volver a su sistema anterior |

En paralelo a los hitos 0 a 2, API_SII debe completar su certificación ante el SII (brecha 1).

**Avance:** hito 0 hecho el 2026-11-26; hitos 1, 2 y 3 hechos el 2026-12-01; hito 4 hecho el 2026-12-07. En el hito 4, las cotizaciones se imprimen o se guardan en PDF desde el navegador (falta enviarlas por correo), el menú de Cotizaciones solo aparece en ferretería y el de Modificadores y la pantalla de cocina solo en restaurante; la propina se suma al cobro y al cierre de caja, pero no al documento tributario. El restaurante es de mostrador: las mesas quedan para la fase 2. El hito 3 se probó contra una API_SII simulada y con una prueba de contrato contra el esquema real de API_SII; falta que el SII acepte en certificación un turno de boletas y una nota de crédito, con el certificado y los CAF reales. Una nota de crédito sobre una boleta exige cliente, porque API_SII no acepta el RUT genérico en una NC, y puede diferir en un peso del total de la boleta porque se calcula con precios netos. En el hito 2, las ventas en espera se guardan en el equipo del POS (no en el servidor) y el PIN de autorización del encargado queda pendiente: por ahora, un descuento sobre el tope lo aplica alguien con ese permiso desde su sesión. En el hito 1, la importación de 5.000 productos toma unos 4 segundos y una prueba automática verifica que el stock de cada producto es la suma de su kardex.

## 12. Riesgos

| Riesgo | Mitigación |
|---|---|
| API_SII todavía no está probada contra el SII real | Certificarla en paralelo a los hitos 0 a 2, con una empresa propia o con la del primer piloto |
| Cada RUT debe certificarse (el riesgo R-09 de API_SII estima de 4 a 8 semanas), lo que choca con "vender desde el primer día" | Modo práctica y acompañamiento en la puesta en marcha. Verificar con el SII si inscribir API_SII como software de mercado simplifica la certificación de cada cliente |
| Sin internet o sin API_SII, el local no puede emitir | Ambos servicios en la misma nube y con monitoreo, más reintentos. El POS ya vende sin conexión en empresas que no emiten boletas; con folio, falta la etapa 2 de [diseno-caja-sin-conexion.md](diseno-caja-sin-conexion.md) |
| Cuatro rubros a la vez | Un solo núcleo, presets y modos de POS. Las mesas del restaurante pasan a la fase 2 |
| Normativa que cambia (ILA, propinas y la Ley 21.719 de datos personales, vigente desde el 1 de diciembre de 2026) | Parámetros en tablas, revisión con un contador y consentimiento para los datos de los clientes |
| Hardware muy variado | Una lista corta de impresoras, lectores y cajones probados para los pilotos |

## 13. Decisiones abiertas

1. ¿ERP-IA y API_SII se venden juntos o por separado? La respuesta cambia el precio y la puesta en marcha.
2. ¿Quién acompaña la certificación de cada cliente? El documento de API_SII lo deja abierto en su fase 0.
3. ¿Ambos servicios van con el mismo proveedor de hosting y en la misma región?
4. ¿React, como CRMV, o Vue para la web y el POS?
