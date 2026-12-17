# ERP-IA: integración con CRMV, RRHH e INVENTARIO

> Estado: propuesta del 2026-12-07; decisiones del usuario incorporadas el 2026-12-08. Todavía no hay código. Complementa `diseno-contabilidad.md`.

## 1. Resumen

El usuario ya tiene cuatro sistemas propios que cubren partes de la misma empresa. La meta es que funcionen como un solo ERP, sin digitar dos veces y sin que un dato tenga dos dueños.

| Sistema | Qué hace hoy | Rol en el conjunto |
|---|---|---|
| **ERP-IA** (`C:\app\ERP-IA`) | POS, catálogo, stock con kardex, clientes, ventas, caja y documentos tributarios. Contabilidad y finanzas en diseño | Dueño del catálogo, el stock valorizado, los proveedores, la contabilidad, los impuestos y la tesorería |
| **CRMV** (`C:\app\CRMV`, con la facturación en `C:\app\CRMV-facturacion`) | CRM al estilo vtiger: prospectos, organizaciones, contactos, oportunidades, cotizaciones, órdenes de venta, facturas vía API_SII, órdenes de compra, workflows y webhooks | Dueño de la relación comercial: prospectos, oportunidades y la venta consultiva entre empresas |
| **RRHH** (`C:\app\RRHH`, tipo Buk) | Trabajadores, contratos, asistencia, turnos, vacaciones, licencias, motor de remuneraciones, liquidaciones, Previred, finiquitos, honorarios, centros de costo, libro de remuneraciones y declaraciones juradas 1879 y 1887 (como pre-reporte) | Dueño de las personas y las remuneraciones. **Reemplaza el hito C6 de `diseno-contabilidad.md`**: ERP-IA no calcula sueldos, los contabiliza |
| **INVENTARIO** (`C:\app\INVENTARIO`) | Tomas de inventario físico: inventarios por tipo, ubicaciones y posiciones, lotes, captura con lector, reconteos, grupos de trabajo y resultados con diferencias | Dueño del conteo físico. ERP-IA le entrega el stock teórico y recibe las diferencias como ajustes |

Los cuatro usan NestJS, PostgreSQL con RLS por empresa y permisos atómicos. Ninguno ofrece todavía una forma segura de que **otro sistema** lo llame: todos autentican personas con JWT. Eso es lo primero que se construye (sección 2).

## 2. Contrato común de integración

Las mismas reglas en los cuatro sistemas, para que cada conexión nueva sea solo un mapeo de datos.

1. **La empresa se identifica por su RUT.** Los cuatro guardan el RUT de la empresa (`tenants.rut` en ERP-IA, `tenants.tax_id` en RRHH, `empresa.rut_nit` en INVENTARIO y el dato de empresa en CRMV). Una conexión une dos empresas con el mismo RUT y nunca cruza empresas distintas.
2. **Llaves de integración por empresa.** Cada sistema emite llaves para otros sistemas, como hace API_SII:
   - el sistema guarda solo el hash de la llave;
   - cada llave lleva sus permisos atómicos (por ejemplo `liquidaciones.leer`) y se puede revocar;
   - una llave autentica a un sistema, no a una persona, y la auditoría registra su nombre;
   - las peticiones con llave pasan por la misma RLS: fijan el `tenant_id` de la empresa de la llave.
3. **Eventos salientes por outbox.** Cada sistema escribe sus eventos (`venta.emitida`, `liquidaciones.cerradas`, `inventario.cerrado`…) en una tabla de outbox, en la misma transacción que el hecho. Un worker los entrega como webhook:
   - firmados con HMAC, con un id único y reintentos;
   - CRMV ya tiene la cola y los webhooks; su bloqueo de redes privadas se mantiene, porque los sistemas se hablan por internet (punto 9).
4. **Idempotencia.** Cada evento y cada petición de escritura lleva una llave de idempotencia, `{sistema}:{tenant}:{id}`, igual que la emisión en API_SII. Recibir dos veces el mismo evento no duplica nada.
5. **Cuadratura nocturna.** Un webhook se puede perder. Cada noche, cada conexión compara los totales del día en ambos lados y pide de nuevo lo que falte. La pantalla de integraciones muestra la última cuadratura y sus diferencias.
6. **Identificadores cruzados.** Cada registro sincronizado guarda el id del otro sistema (`externo_sistema`, `externo_id`). Nunca se busca solo por nombre.
7. **Un dato tiene un solo dueño** (sección 4), salvo los clientes, que se sincronizan en los dos sentidos. El otro sistema lo lee o lo recibe, y no lo edita. Si lo necesita editable, envía la edición al dueño.
8. **Inicio de sesión único en los cuatro sistemas** (sección 3).
9. **Por internet, no en una red privada.** Los sistemas pueden correr en servidores y proveedores distintos, así que ninguna conexión confía en la red:
   - todo va por HTTPS con TLS 1.2 o superior, a direcciones públicas configuradas por empresa; nada se expone sin autenticación;
   - cada webhook lleva su firma HMAC y una marca de tiempo; el receptor rechaza firmas inválidas y eventos de más de 5 minutos, y guarda los id recibidos para que no se puedan repetir;
   - cada conexión tiene su propio secreto de firma, que se puede rotar con un período en que valen el viejo y el nuevo;
   - límites de peticiones por llave y, si la empresa lo pide, una lista de IP de origen permitidas;
   - los webhooks no siguen redirecciones y tienen tiempo máximo, como ya hace CRMV;
   - si el otro sistema no responde, los eventos esperan en el outbox con reintentos crecientes; tras 24 horas sin entrega, se alerta en la pantalla de integraciones.
10. **Cada sistema funciona solo.** Una empresa puede usar cualquier combinación de los cuatro, o uno solo. Las integraciones se activan por empresa y por par de sistemas (por ejemplo, CRMV con RRHH sin ERP-IA). Ningún sistema exige otro para funcionar, y apagar una conexión no borra datos: cada lado conserva lo que recibió.

## 3. Inicio de sesión único

Decidido el 2026-12-08: los cuatro sistemas comparten el inicio de sesión.

**Un servicio de identidad aparte.** Como cada sistema puede usarse sin ERP-IA, la identidad no vive dentro de ninguno de los cuatro. Vive en un servicio propio, **Identidad**, que habla OpenID Connect (OIDC). Cada sistema es un cliente de ese servicio.

**Qué centraliza Identidad:**
- la cuenta de la persona: correo, contraseña con hash, verificación de correo y recuperación;
- el segundo factor (MFA), que RRHH ya tiene y pasa a servir a los cuatro;
- bloqueo por intentos fallidos;
- la lista de sesiones abiertas, y cerrar sesión en todos los sistemas a la vez (back-channel logout);
- más adelante, entrar con Google o Microsoft, si una empresa lo pide.

**Qué sigue en cada sistema:**
- la **autorización**: roles, permisos atómicos y empresas a las que pertenece cada persona. Cada sistema decide qué puede hacer la persona dentro de él. Ser dueño en ERP-IA no da acceso a los sueldos en RRHH;
- su propia sesión: al volver de Identidad, cada sistema emite sus JWT de 15 minutos y su refresh, como hoy, y la RLS no cambia.

**Cómo funciona:**
1. La persona entra a cualquiera de los cuatro y es enviada a Identidad, que le pide su contraseña y su segundo factor.
2. Identidad la devuelve con un código (flujo authorization code con PKCE), y el sistema obtiene su identificador único (`sub`) y su correo verificado.
3. El sistema busca a su usuario por `sub`. La primera vez, lo enlaza por correo verificado.
4. Si después abre otro sistema, Identidad ya tiene su sesión: entra sin volver a escribir la contraseña.
5. Un menú común de aplicaciones, en la barra superior de cada sistema, muestra solo los sistemas a los que la persona tiene acceso.

**Invitar a alguien** en cualquier sistema crea o reutiliza su cuenta en Identidad. Quitarle el acceso a un sistema no lo quita de los demás. Desactivar su cuenta en Identidad lo saca de todos.

**Modo sin Identidad:** un sistema instalado solo puede seguir con su inicio de sesión local, como hoy. Al conectarlo a Identidad, un asistente enlaza las cuentas existentes por correo, y desde entonces el inicio local queda deshabilitado para no tener dos contraseñas.

**Implementación (decidido el 2026-12-08): app NestJS propia sobre `oidc-provider`.**

- **Proyecto aparte:** `C:\app\IDENTIDAD`. Es un sistema propio, como los otros cuatro, con su base de datos y su despliegue.
- **Stack:** NestJS con `pg` y SQL, igual que ERP-IA, y PostgreSQL. El protocolo lo resuelve [`oidc-provider`](https://github.com/panva/node-oidc-provider), una implementación certificada de OpenID Connect, montada dentro de Nest. Nada del protocolo se escribe a mano.
- **Pantallas en React,** con la misma apariencia que los cuatro sistemas: iniciar sesión, segundo factor, recuperar contraseña, verificar correo, consentimiento y "mis sesiones".
- **Flujos permitidos:**
  - authorization code con PKCE, para todos;
  - refresh token con rotación;
  - client credentials, para que un sistema pida un token de máquina;
  - back-channel logout.
  
  Nada de flujo implícito ni de contraseña directa.
- **Claves de firma:** RS256 o ES256, publicadas en el JWKS, con rotación programada y un período en que conviven la clave vieja y la nueva.
- **Datos que guarda:**
  - **cuentas:** correo, hash Argon2id, verificado, estado;
  - **factores:** TOTP y códigos de respaldo, cifrados;
  - **clientes OIDC:** los cuatro sistemas, cada uno con sus URL de retorno exactas y su URL de cierre de sesión;
  - **sesiones y concesiones:** en PostgreSQL, no en memoria, para poder correr varias instancias;
  - **registro de auditoría:** inicios de sesión, fallos, cambios de contraseña y de factor, y cierres.
- **Protecciones:**
  - bloqueo progresivo por cuenta y por IP;
  - la recuperación de contraseña no revela si el correo existe;
  - las cookies de sesión son `Secure`, `HttpOnly` y `SameSite`;
  - CSRF en los formularios;
  - el segundo factor es obligatorio para quien tenga permisos de administración en cualquiera de los sistemas;
  - aviso por correo al iniciar sesión desde un equipo nuevo.
- **Pruebas:** las pruebas de conformidad de OpenID para los flujos usados, más las propias de bloqueo, rotación de claves y cierre de sesión global.
- **Cliente común:** un paquete compartido, `@identidad/cliente-nest`, que los cuatro sistemas instalan. Hace el inicio y la vuelta del flujo, valida el token contra el JWKS, enlaza por `sub` y recibe el cierre de sesión. Así la integración es igual en todos.


## 4. Quién es dueño de cada dato

La tabla vale **solo cuando la conexión entre esos dos sistemas está activa** para la empresa. Si una empresa usa CRMV sin ERP-IA, CRMV sigue siendo dueño de sus productos, sus clientes y sus facturas, como hoy. Al activar una conexión, un asistente cruza los datos que ya existen en los dos lados (empresas y clientes por RUT, productos por SKU o código de barra) y muestra los conflictos antes de sincronizar.

| Dato | Dueño | Lo reciben |
|---|---|---|
| Empresa y sus datos tributarios | ERP-IA | CRMV, RRHH, INVENTARIO (crear la empresa en ERP-IA la puede crear en los demás) |
| Productos, precios y códigos | ERP-IA | CRMV (para cotizar), INVENTARIO (para cada toma) |
| Stock teórico y costo | ERP-IA | CRMV (disponible al cotizar), INVENTARIO (cantidad del sistema) |
| Sucursales y bodegas | ERP-IA | INVENTARIO (ubicaciones), RRHH (lugares de trabajo) |
| Clientes (empresas con RUT) | **Los dos, en ambos sentidos** (decidido el 2026-12-08). Las reglas están bajo la tabla | Ambos |
| Prospectos, oportunidades, actividades | CRMV | ERP-IA lee el pipeline ponderado para el flujo de caja proyectado |
| Cotizaciones y órdenes de venta entre empresas | CRMV | ERP-IA cuando se facturan |
| Saldo y deuda de cada cliente | ERP-IA (cuentas por cobrar) | CRMV, para que el vendedor vea la deuda y el bloqueo de crédito antes de cotizar |
| Proveedores y órdenes de compra | ERP-IA | CRMV deja de crear órdenes de compra para las empresas que usan ERP-IA |
| Trabajadores, contratos y sueldos | RRHH | ERP-IA (auxiliar contable, rendiciones, cajeros del POS) |
| Centros de costo | ERP-IA (plan contable) | RRHH (los usa para repartir sueldos) |
| Plan de cuentas y asientos | ERP-IA | RRHH recibe el mapeo de conceptos a cuentas |
| Conteo físico | INVENTARIO | ERP-IA, como ajuste de stock |

**Sincronización de clientes en ambos sentidos:**
- **Clave:** el RUT validado. Un prospecto de CRMV sin RUT no se sincroniza; se envía cuando se le registra el RUT o cuando se convierte en organización.
- **Qué viaja:** RUT, razón social, giro, dirección, comuna, ciudad, correo y teléfono de facturación, y contactos. Las condiciones de crédito (límite, días y bloqueo) las define ERP-IA, y CRMV las muestra sin editarlas. El dueño comercial (vendedor) y la etapa los define CRMV, y ERP-IA los muestra.
- **Conflictos:** cada campo guarda la hora de su último cambio. Si los dos sistemas cambian el mismo campo antes de sincronizar, gana el cambio más reciente, y el que perdió queda en el historial del registro con un aviso en la pantalla de integraciones. Cambios a campos distintos se combinan sin conflicto.
- **Altas en paralelo:** si los dos crean el mismo RUT antes de sincronizar, se fusionan en un registro con los dos ids externos, en vez de duplicarse.
- **Bajas:** desactivar un cliente en un lado lo desactiva en el otro. Nunca se borra, porque tiene documentos tributarios asociados.
- **Sin bucles:** un cambio recibido no genera un nuevo evento hacia el sistema que lo envió.

## 5. RRHH

**Qué entrega RRHH:**
- el cierre del proceso de remuneraciones del mes: el resumen por concepto, por centro de costo y por trabajador, con haberes imponibles y no imponibles, descuentos legales (AFP, salud, cesantía e impuesto único), otros descuentos y líquido a pagar;
- los aportes del empleador;
- los finiquitos pagados con sus indemnizaciones;
- las boletas de honorarios que registró;
- los días de vacaciones pendientes por trabajador, para la provisión IFRS;
- el archivo de Previred y el libro de remuneraciones, como hoy.

**Qué hace ERP-IA con eso:**
- **Asiento de remuneraciones** por centro de costo, con el mapeo de cada concepto a una cuenta, que mantiene ERP-IA. RRHH ya tiene `payroll-accounting` (estructuras contables, asientos y centros de costo): ese mapeo pasa a llenarse desde el plan de cuentas de ERP-IA en vez de cargarse a mano.
- **Cuentas por pagar** de líquidos, cotizaciones, impuesto único y finiquitos.
- **Pagos:** la nómina de pago al banco y su conciliación se cierran desde tesorería.
- **F29:** el impuesto único y las retenciones de honorarios entran a la propuesta.
- **IFRS:** con los días de vacaciones pendientes y los sueldos, ERP-IA calcula la provisión de vacaciones. Si la empresa pacta indemnización a todo evento, calcula también esa provisión.
- **Honorarios sin duplicar:** una boleta de honorarios puede llegar desde el SII (vía API_SII) y desde RRHH. Se calzan por RUT del emisor y folio.

**Qué recibe RRHH de ERP-IA:**
- centros de costo y sucursales;
- el mapeo de conceptos a cuentas;
- las horas de los turnos de caja de los cajeros, si la empresa quiere que cuenten como asistencia;
- las propinas del período que corresponden a cada trabajador, para pagarlas en la liquidación.

**Lo que le falta a RRHH:**
- conectarse a Identidad como cliente OIDC, conservando su inicio de sesión local mientras no se conecte (sección 3);
- llaves de integración y outbox de eventos (sección 2);
- el evento de cierre del proceso de remuneraciones y un endpoint de resumen contable por período;
- el archivo oficial del LRE y los archivos oficiales de las DDJJ 1879 y 1887, que su propio código marca como pendientes de especificación oficial.

## 6. INVENTARIO

**Flujo de una toma de inventario:**
1. En ERP-IA, el encargado crea una toma (total o por categorías, en una sucursal).
2. ERP-IA crea el inventario en INVENTARIO y le carga los productos (SKU, EAN, descripción, categoría y unidad), las ubicaciones (bodega y posiciones, desde la ubicación del producto) y el **stock teórico** congelado en ese momento. INVENTARIO ya tiene `importaciones/productos`, `/ubicaciones` y `/stock` para esto.
3. **Ventas durante el conteo:** si el local sigue vendiendo mientras se cuenta, ERP-IA registra las ventas posteriores al congelamiento y las descuenta al comparar. El conteo se compara contra el stock del momento en que se congeló, no contra el de ahora.
4. Los equipos cuentan en INVENTARIO, con sus reconteos.
5. Al cerrarse el inventario, INVENTARIO envía el evento `inventario.cerrado`. ERP-IA lee los resultados (`resultados/exportar`) con la cantidad contada por producto, lote y ubicación.
6. ERP-IA muestra las diferencias valorizadas al costo promedio. El encargado las aprueba, solo con `stock.ajustar`.
7. Al aprobarlas, ERP-IA genera los ajustes en el kardex con el motivo "Toma de inventario N°…" y el asiento de faltantes o sobrantes (sección 5 de `diseno-contabilidad.md`). Las diferencias también alimentan el ajuste de valor neto realizable y los indicadores de merma.

**Lo que le falta a INVENTARIO:**
- conectarse a Identidad como cliente OIDC, conservando su inicio de sesión local mientras no se conecte (sección 3);
- llaves de integración, outbox y el evento de cierre;
- un id externo en `producto`, para devolver el resultado con el id de ERP-IA. Hoy `codigo_otro` puede servir mientras tanto.

## 7. CRMV

**Ventas entre empresas:**
- CRMV sigue siendo donde el vendedor trabaja el prospecto, la oportunidad, la cotización y la orden de venta.
- Al cotizar, CRMV consulta en ERP-IA el precio, el stock disponible por sucursal y la deuda del cliente.
- **Quién factura: se configura por empresa.** En ERP-IA, en **Configuración › Integraciones › CRMV**, la empresa elige el emisor de las facturas de las ventas del CRM:
  - **ERP-IA emite** (`emisor_facturas_crm = erp`): CRMV envía la orden de venta, y ERP-IA emite la factura vía API_SII, descuenta el stock, crea la cuenta por cobrar y genera el asiento. CRMV recibe de vuelta el folio, el PDF y el estado SII.
  - **CRMV emite** (`emisor_facturas_crm = crmv`): CRMV emite como hoy, con su cliente de API_SII, y envía el evento `factura.emitida` con el documento completo. ERP-IA registra la venta, el stock, la cuenta por cobrar y el asiento sin volver a emitir.
- **Reglas comunes a los dos modos:**
  - el resultado contable, de stock y de cobranza es el mismo, sea cual sea el emisor;
  - ERP-IA guarda el ajuste como dueño de los datos de la empresa y lo envía a CRMV, que oculta o muestra su botón de emitir según corresponda; el otro sistema rechaza la emisión con un mensaje claro;
  - las notas de crédito y de débito de una factura las emite **el mismo sistema que emitió la factura**, para que la referencia al documento original quede bien; la otra parte recibe el evento y la refleja;
  - no hay conflicto de folios: los dos piden la emisión a la misma empresa en API_SII, que asigna el folio desde su CAF;
  - la llave de idempotencia de cada factura (`crmv:{tenant}:{id}` o `erpia:{tenant}:{id}`) y el par tipo de documento y folio evitan registrar dos veces una venta;
  - la cuadratura nocturna también compara las facturas emitidas en API_SII para la empresa con las registradas en ERP-IA, y detecta una factura emitida en CRMV cuyo evento no llegó;
  - cambiar de emisor rige desde ese momento; los documentos ya emitidos no cambian de sistema;
  - las boletas y facturas del POS las emite siempre ERP-IA.

**Clientes:**
- las organizaciones de CRMV y los clientes de ERP-IA se sincronizan por RUT, en los dos sentidos, con las reglas de la sección 4;
- un cliente creado en el POS aparece en CRMV como organización, y uno ganado en CRMV llega a ERP-IA listo para facturarle.

**Cobranza visible en el CRM:**
- ERP-IA envía a CRMV el saldo, las facturas vencidas y el bloqueo por mora;
- los workflows de CRMV pueden avisar al vendedor o crear una actividad de cobranza.

**Proyección:** el pipeline de oportunidades de CRMV, ponderado por la probabilidad de cada etapa, entra al flujo de caja proyectado y al presupuesto de ventas.

**Lo que le falta a CRMV:**
- conectarse a Identidad como cliente OIDC, conservando su inicio de sesión local mientras no se conecte (sección 3);
- llaves de integración, con permisos por módulo;
- firma HMAC con marca de tiempo y secreto rotable en sus webhooks (punto 9 de la sección 2);
- el campo RUT obligatorio y validado en organizaciones;
- campos de id externo en productos, organizaciones y documentos;
- recibir de ERP-IA el emisor configurado: con `erp`, enviar la orden de venta a ERP-IA en vez de llamar a API_SII y mostrar el folio y el PDF que vuelven; con `crmv`, emitir el evento `factura.emitida`, también para las notas de crédito y débito.

## 8. Pantalla de integraciones en ERP-IA

En **Configuración › Integraciones**, una tarjeta por sistema muestra:
- el estado de la conexión;
- la llave que usa y sus permisos;
- el último evento recibido y la última cuadratura con sus diferencias;
- un botón para reintentar lo pendiente.

Los errores de integración aparecen en las alertas, como hoy las de documentos sin folio.

## 9. Plan de trabajo

| Hito | Contenido | Está listo cuando |
|---|---|---|
| I1. Contrato común (**listo en ERP-IA**; falta en CRMV, RRHH e INVENTARIO) | Llaves de integración, outbox con webhooks firmados, idempotencia, ids externos y la pantalla de integraciones, en ERP-IA y en los tres sistemas | Cada sistema llama a otro con una llave revocable y la RLS sigue aislando a las empresas |
| I2. INVENTARIO | Creación de la toma desde ERP-IA, carga del stock congelado, evento de cierre y ajustes aprobados con su asiento | Una toma real de una sucursal termina con el kardex y la contabilidad ajustados sin digitar nada |
| I3. RRHH | Centros de costo y mapeo contable hacia RRHH; cierre de remuneraciones hacia ERP-IA con su asiento, cuentas por pagar, nómina de pago, F29 y provisión de vacaciones; propinas y horas de caja hacia RRHH | El asiento de remuneraciones de un mes coincide al peso con el libro de remuneraciones de RRHH |
| I4. CRMV | Clientes por RUT en ambos sentidos, con fusión y conflictos por campo, catálogo, precio, stock y deuda al cotizar, facturación con el emisor configurable (ERP-IA desde la orden de venta, o CRMV con su evento de factura emitida), cobranza hacia el CRM y pipeline al flujo de caja | En los dos modos de emisión, una oportunidad ganada en CRMV termina facturada, cobrada y contabilizada una sola vez, y el vendedor ve el pago en el CRM |
| I5. Inicio de sesión único | Servicio Identidad con OIDC, MFA y cierre de sesión global; los cuatro sistemas como clientes, con asistente de enlace de cuentas por correo y menú común de aplicaciones | Una persona entra una vez y abre los cuatro sistemas, cada uno con sus propios permisos; al desactivarla en Identidad pierde el acceso a todos |

**Encaje con los hitos de contabilidad:**
- I1 va junto con C1, porque las compras y los pagos ya la necesitan;
- I2 justo después de C2, porque el ajuste de la toma necesita el asiento;
- I3 reemplaza a C6 y va con C5, que trae la provisión de vacaciones;
- I4 va con C3, que trae las cuentas por cobrar;
- I5 puede avanzar en paralelo desde el principio, porque no depende de la contabilidad; conviene terminarlo antes de los pilotos, para que los usuarios nuevos nazcan con una sola cuenta.

**Notas del hito I1 en ERP-IA:**
- La llave se busca por su hash con una política de RLS propia (`buscar_por_hash`), sin funciones con privilegios.
- Un cliente recibido de CRMV gana o pierde por registro completo, comparando la hora de su último cambio: hoy no se guarda la hora de cada campo. El cambio que pierde queda en la auditoría.
- La importación masiva de productos no envía un evento por producto: los otros sistemas los leen con `GET /productos?desde=` y la cuadratura nocturna.
- Los secretos de las conexiones se cifran con `FACTURACION_MASTER_KEY`.

**Documentación para otros sistemas:**
- La guía para desarrolladores está en `docs/integraciones/guia-api.md`; ejemplos probados en `docs/integraciones/ejemplos/`.
- La especificación OpenAPI propia de `/api/integracion/v1` está en `docs/integraciones/openapi-integracion.json`, con respuestas, errores, permisos y el catálogo de eventos (`x-webhooks`). Con la API corriendo, también en `/api/integracion/docs`.
- La prueba `documentacion-integracion` falla si la especificación, los permisos o el catálogo de eventos se desfasan del código, y comprueba el vector de firma de la guía. Se regenera con `npm run docs:integracion`.

## 10. Decisiones

Tomadas por el usuario:
- 2026-12-07: el emisor de las facturas de las ventas del CRM se configura por empresa, ERP-IA o CRMV (sección 7).
- 2026-12-08: los clientes se sincronizan en ambos sentidos (sección 4).
- 2026-12-08: los cuatro sistemas tienen inicio de sesión único (sección 3).
- 2026-12-08: los sistemas no necesariamente corren en la misma red; se comunican por internet (punto 9 de la sección 2).
- 2026-12-08: una empresa puede usar los otros sistemas sin ERP-IA; las integraciones son opcionales por empresa y por par de sistemas (punto 10 de la sección 2).
- 2026-12-08: el servicio Identidad es una app NestJS propia sobre `oidc-provider` (sección 3).
- 2026-12-17: las integraciones usan API REST más webhooks firmados, entregados desde el outbox. No se usa un broker de mensajes por ahora.
  - **Por qué:** son pocos sistemas y pocos eventos por empresa, y cada sistema corre por su cuenta en internet. Un broker sería un servicio más que operar y asegurar; los webhooks con outbox ya dan entrega garantizada, reintentos, idempotencia y cuadratura.
  - **Cuándo revisarlo:** si crecen el volumen o la cantidad de consumidores de un mismo evento (por ejemplo BI, e-commerce o varios sistemas propios), o si se necesita repetir eventos antiguos.
  - **Qué se usaría:** RabbitMQ o una cola administrada en la nube; no Kafka, que conviene para flujos de eventos masivos.
  - **Cómo se cambiaría:** el outbox desacopla el hecho de su transporte. Bastaría con agregar un publicador hacia la cola, manteniendo el mismo sobre de evento versionado (`id`, `evento`, `empresa`, `creadoEn`, `datos`).

Abiertas:
1. ¿En qué dominio vive Identidad (por ejemplo `cuenta.<dominio>`)? ¿Los cuatro sistemas comparten dominio raíz? Define cookies y el cierre de sesión global.
