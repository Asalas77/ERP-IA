# Plan: mejor que SAP Business One

> 22-dic-2026. Estado: hitos M1 a M6 hechos. Este documento dice con qué me comparé, qué faltaba, qué se construyó y qué queda por comprobar.

## 1. Qué significa «mejor» aquí

Mejor **para una pyme chilena** de comercio o gastronomía (restaurante, minimarket, botillería, ferretería), no para cualquier empresa del mundo. SAP Business One (B1) seguirá ganando en cosas que esta app no busca: presencia en muchos países, red de socios y años de complementos de terceros.

Tres criterios:
1. **No falta nada que una pyme de estos rubros use en B1.** Donde faltaba, se agrega.
2. **Lo que en B1 pide un consultor, un complemento o SQL, aquí lo hace la persona sola.**
3. **La app conoce el negocio y la ley chilena**, así que avisa a tiempo en vez de solo guardar datos.

## 2. Comparación

| Área | SAP Business One | ERP-IA antes de este plan | Con este plan |
|---|---|---|---|
| Contabilidad, impuestos y cierre | Contabilidad completa; lo chileno va por complementos o socios | F29, RCV, renta, IFRS, consolidación, activos y presupuestos incluidos | Igual |
| Punto de venta | No confirmado si es propio o de un socio | Cuatro modos de caja, comandas, balanza, turnos | Precios y promociones en vivo |
| Listas de precios y descuentos | Listas, descuentos por período y por volumen | Un solo precio | **M1**: listas por cliente y sucursal, por cantidad y promociones «3x2», por día y por hora, con resultado medido |
| Lotes, vencimientos y traslados | Lotes, series y traslados | No había | **M2**: lotes que se manejan solos, sobrante estimado antes de vencer, traslados sugeridos. Series con garantía, desde el 2026-12-23 |
| Pedido, guía y factura | Ciclo completo | Solo venta por caja y cotización | **M3**: pedido, guía electrónica, una factura para varias guías y plazos del SII vigilados |
| Reportes propios y alertas | Consultas SQL guardadas, alertas basadas en ellas | Reportes fijos | **M4**: armador sin SQL, con los permisos de cada persona, y «avísame cuando…» |
| Inteligencia artificial | «Ask AI» y consultas con IA desde agosto de 2026, solo lectura; agentes anunciados para la versión 11 | No había | **M5**: asistente que consulta los datos permitidos a cada persona y deja propuestas para confirmar |
| Uso diario | Los reclamos frecuentes son costo, curva de aprendizaje y lentitud | Web en español, menú largo | **M6**: búsqueda con Ctrl+K, menú plegable y confirmaciones claras |
| Remuneraciones | Sin módulo propio | Se conectará con RRHH | Sin cambio: necesita tu autorización para tocar RRHH |
| CRM y conteo físico | CRM y conteo incluidos | Se conectarán con CRMV e INVENTARIO | Sin cambio: cada dato tiene un solo dueño |

## 3. Hitos

| Hito | Qué entrega | Estado |
|---|---|---|
| Base común | Migraciones 023 a 027, permisos, rutas y menú, carga diferida de páginas, reglas de precio compartidas entre la API y la caja | Hecha |
| M1 Precios | Listas, precios por cantidad, promociones, cambio masivo con vista previa, resultados de cada promoción | Hecho |
| M2 Bodega | Traslados con guía, lotes y vencimientos, trazabilidad, mercadería en tránsito en todos los cálculos | Hecho |
| M3 Venta a empresas | Pedidos, entregas parciales, guía de despacho electrónica, factura de varias guías, límite de crédito por exposición | Hecho |
| M4 Reportes a medida | Armador, plantillas, alertas propias, notificaciones, exportación | Hecho |
| M5 Asistente | Preguntas en lenguaje natural sobre M4, propuestas que la persona confirma, tope de gasto mensual | Hecho, sin probar con la API real de Claude |
| M6 Navegación | Búsqueda global, menú plegable, confirmaciones y páginas de error | Hecho |

### Decisiones que conviene conocer

- **Precios:** una cotización no aplica promociones «3x2», porque depende de lo que se lleve al final. Una promoción no puede empezar antes de hoy. El cambio masivo modifica el precio base, no las listas ni los precios por cantidad.
- **Bodega:** lo que falta al recibir un traslado queda como merma de la sucursal que recibe. El mismo lote con otra fecha de vencimiento se rechaza. Las sugerencias de traslado usan la venta de 28 días.
- **Venta a empresas:** las guías se agrupan por cliente, sucursal y mes. Lo entregado y no facturado queda en la cuenta 1.1.04.005. Sin facturación electrónica, el despacho es un documento interno.
- **Reportes a medida:** un reporte se corta a los 30 segundos y se calculan hasta 4 a la vez. Con 60.000 ventas, el margen por producto de un año completo demoró entre 7 y 14 segundos; el resto, menos de 2.
- **Asistente:** usa la API de mensajes con el bucle en este servidor, para que cada consulta pase por los permisos y el aislamiento de la empresa. Solo lee: lo que propone se guarda si la persona pulsa el botón. Viene apagado.
- **Bloqueo de productos:** los movimientos de stock usan `FOR NO KEY UPDATE`. Con `FOR UPDATE`, dos traslados cruzados se bloqueaban entre sí en PostgreSQL.

### Sin comprobar

- El asistente con la API real de Claude: se probó con una simulada.
- La emisión real ante el SII, la impresión y un lector de códigos físico.
- Guías anuladas: API_SII no ofrece cómo informarle la anulación, así que su libro de guías no la refleja. El de esta app sí.

## 4. Reglas chilenas que el sistema cuida

- **Facturar guías:** la factura puede emitirse hasta el día 10 del mes siguiente a la entrega, fechada en el mes de la entrega ([SII](https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_6609.htm)). La app agrupa las guías, avisa el plazo y no deja fechar en un mes con el F29 ya presentado.
- **Registro del comprador:** para que el comprador registre la factura en el mes de la entrega, además debe ir a crédito y referir la guía ([SII](https://www.sii.cl/servicios_online/guia_aceptacion_reclamo_dte_2.pdf)). La app lo hace sola.
- **Anular una guía:** no se informa al SII; se anota en el libro de guías ([SII](https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_2167.htm)).
- **Datos del transporte:** la Resolución Exenta 144 de 2026 los hace obligatorios desde el 1 de mayo de 2027 y voluntarios desde el 1 de noviembre de 2026 ([SII](https://www.sii.cl/noticias/2026/241126noti02aav.htm)). API_SII ya los exige; la app los pide desde el comienzo.

## 5. Después de estos hitos

- **PIN del encargado: hecho el 2026-12-22** (migración 028). Quien no tiene un permiso puede hacer una operación si alguien que sí lo tiene la autoriza, con su PIN en la misma caja o desde su sesión, en «Autorizaciones». Vale para descuentos sobre el tope, devoluciones, retiros de caja y crédito sobre el límite. Cada autorización sirve una sola vez, solo para esa operación y hasta ese monto, y dura 5 minutos. La auditoría guarda quién pidió y quién autorizó. Qué necesita autorización se decide con los permisos de cada rol y las reglas de abajo.
- **Reglas por monto: hecho el 2026-12-23** (migración 029), en Configuración, Empresa: descuento máximo, retiros sin autorización por persona y turno, y devoluciones sin autorización por persona y día. Cuenta la suma, para que no se esquive partiendo la operación. En cero, siempre se pide.
- **Aprobación de compras por monto: hecho el 2026-12-23** (migración 030): lo que cada persona sin `compras.aprobar` puede pedir por día, en neto, sin que alguien apruebe la orden. El bloqueo por presupuesto manda sobre esta regla.
- **Archivos adjuntos: hecho el 2026-12-23** (migración 031), en compras, órdenes de compra, proveedores, clientes, pedidos, asientos y activos fijos. PDF, imágenes, Excel, Word, XML, CSV y TXT de hasta 10 MB; se ven y se cambian con los mismos permisos del registro. Van en la base de datos, así que entran en el respaldo.
- **Mapa de documentos relacionados: hecho el 2026-12-23** (migración 032, solo índices). `GET /relacionados/:id?tipo=` devuelve la cadena completa desde cualquier documento: cotización → pedido → guía → factura → notas → cobro, y orden de compra o importación → recepción → factura → notas → pago. Se ve en las páginas de detalle y, con el botón «Relacionados», en documentos tributarios, cobros y pagos. Cada persona ve solo los tipos que su rol permite. Un cobro o un pago no arrastra las otras facturas que cubrió, salvo que se parta de él. Máximo 100 documentos.
- **Campos propios: hecho el 2026-12-23** (migración 033), en Configuración, Campos propios. Cada empresa agrega datos a productos, clientes, proveedores, pedidos, órdenes de compra y activos fijos: texto, número, fecha, sí o no, o una lista de opciones. Se llenan en la ficha, con sus mismos permisos, y quedan en la auditoría. En los reportes a medida se filtra por los de productos, clientes, proveedores y pedidos, y se agrupa por ellos salvo los números; el asistente también los conoce. Uno ya usado no se borra: se archiva. Hasta 30 por ficha. No salen en los documentos impresos ni en la API de integración, y no se pueden hacer obligatorios.
- **Caja que sigue vendiendo sin conexión: etapa 1 hecha el 2026-12-23** (migración 034), en empresas que todavía no emiten boletas. Se activa por caja; el equipo abre, cobra e imprime sin internet y sube las ventas solo al volver. Lo que no calza queda en «Ventas sin conexión». Detalle en [diseno-caja-sin-conexion.md](diseno-caja-sin-conexion.md). La etapa 3 (restaurante, con pedidos numerados por caja y comandas impresas) se hizo el 2026-12-25 (migración 047). Falta la etapa 2 (boleta con folio en el momento, que requiere cambiar API_SII).
- **Carga del catálogo desde cualquier planilla: hecho el 2026-12-23**, en Importar productos. Lee Excel de varias hojas y CSV con tildes de Excel antiguo; encuentra sola la fila de encabezados, reconoce el nombre, el código de barras y la unidad por su contenido, toma como categoría los subtítulos, suma el IVA a precios netos, salta totales y encabezados repetidos, y pregunta por las unidades que no conoce. Un precio nunca se adivina por su contenido. Si no basta, un botón le envía las primeras 40 filas a la IA, que propone cómo leerla: no escribe productos y la persona revisa antes de guardar. Pide los permisos `asistente.usar` y `productos.editar`, y cuenta en el tope de gasto del asistente. Probado con una API de Claude simulada, no con la real.
- **Números de serie y garantía: hecho el 2026-12-23** (migración 035). Se activan por producto, con sus meses de garantía.
  - **Al vender:** la caja pide un número por unidad y no deja vender dos veces el mismo. Un número que no estaba ingresado se crea al venderlo. Va en el comprobante y en la descripción de la boleta o factura.
  - **Al devolver:** se indica cuál vuelve. Si la mercadería no reingresa, el número queda de baja.
  - **Sin conexión:** la venta entra igual; si un número no calza, queda por revisar y se anota el correcto.
  - **«Series y garantías»** (Inventario): a quién se le vendió cada número, si su garantía sigue vigente y toda su historia.
  - **Traslados y mermas** (desde el 2026-12-23, migración 037): al enviar un traslado se indica qué números viajan. En camino no se venden; al recibir pasan a la otra sucursal, y los que no llegaron quedan de baja. Una merma o un ajuste que resta también pide sus números y los da de baja. Si hay mercadería sin número, solo se exigen los que ella no explica.
  - **Conteo** (desde el 2026-12-24): se escanean los números encontrados y la cantidad se suma sola. Antes de guardar se confirma cuáles quedarán de baja por no aparecer y cuáles figuraban en otra sucursal; los nuevos se agregan y los dados de baja se recuperan. Un número vendido o en camino detiene el conteo. Si no se escanea ninguno, solo se ajusta la cantidad.
  - La guía de despacho electrónica de un traslado lleva los números que viajan (desde el 2026-12-24).
  - **Venta a empresas** (desde el 2026-12-24, migración 041): al despachar o facturar un pedido se pide un número por unidad.
    - Los que salen con una guía quedan «entregados»: no se venden de nuevo, y la factura de la guía los da por vendidos. Su garantía corre desde la fecha de la guía. Anular la guía los devuelve.
    - Se puede elegir anotarlos después, con «Anotar en una venta» cuando ya esté la factura. En ese caso los documentos salen sin ellos y la garantía corre desde la factura.
  - **Exportación** (desde el 2026-12-24): la factura de exportación también los pide y los lleva, con las mismas reglas.
- **Servicio técnico: hecho el 2026-12-23** (migración 036, permiso nuevo `servicio.gestionar`). Órdenes para recibir, reparar y entregar equipos.
  - **Al recibir:** el número de serie trae el producto, el cliente y su garantía, si se vendió aquí. También se reciben equipos de otra parte.
  - **Repuestos y mano de obra:** cada línea la paga el cliente o la cubre la garantía. Los repuestos usan su precio de venta; la mano de obra (un producto de tipo servicio) lleva el que se escriba.
  - **Cobro:** «Enviar a la caja» deja una cotización con los precios ofrecidos, que se vende con su boleta o factura. No se entrega un equipo con algo por cobrar.
  - **Garantía:** lo cubierto sale del stock al entregar, como merma con el número de la orden, y con su asiento.
  - Hoja para imprimir al recibir y al entregar, fotos adjuntas, responsable, fecha comprometida y aviso de atrasadas en la lista.
  - **Límites:** el costo de las garantías va a la cuenta de mermas, no a una propia. Un equipo con número de serie no se cambia por otro dentro de la orden: se hace con una devolución y una venta. No hay contratos de mantención.
  - **Aviso al cliente:** cuando la orden está lista y el teléfono es un celular, «Avisar por WhatsApp» abre WhatsApp con el mensaje escrito. Lo envía la persona; la app no manda nada sola.
- **Impuesto a las bebidas (ILA) en las compras: hecho el 2026-12-23** (migración 038).
  - **Error corregido:** una factura electrónica con ILA detenía la sincronización de compras. API_SII informa los otros impuestos como una lista, y se leían como un número.
  - El impuesto se reparte entre las bebidas según su tasa y entra a su costo, igual en el kardex y en la contabilidad. En una factura a mano se propone y se puede ajustar.
  - La recepción de una orden de compra lo incluye desde que llega la mercadería; la orden y las compras sugeridas siguen en valores netos.
  - El F29 ya no advierte del ILA a toda botillería: solo si hubo facturas de venta con bebidas.
  - **ILA de las ventas a otros comerciantes: hecho el 2026-12-24** (migración 044). En la ficha del cliente se marca «Compra para revender», y sus facturas, guías, pedidos y cotizaciones suman el impuesto de cada bebida.
    - El F29 lo declara por tipo de bebida y descuenta el ILA de las compras en proporción a esas ventas. El porcentaje y el remanente se pueden ingresar a mano, y los códigos del formulario se cambian en Impuestos › Configuración.
    - **Límites:** el documento electrónico lleva el impuesto en el total, no en cada línea, porque API_SII no lo admite. El ILA de las importaciones no entra al crédito. Lo debe validar el contador.
- **Garantías de envases retornables: hecho el 2026-12-24** (migración 045). En Configuración › Empresa se elige si la caja vende el envase con IVA (como antes, y por defecto) o cobra una garantía fuera de la boleta.
  - Con garantía, el botón «Recibir envases» de la caja devuelve el dinero sin buscar la venta, con el mismo límite sin autorización que las devoluciones. Se ve cuántos envases tienen los clientes y cuánto se les debe.
  - **Límites:** el reglamento del IVA solo deja excluir la garantía a los fabricantes o con autorización del SII, así que debe confirmarlo el contador. No se cobra en pedidos, cotizaciones ni ventas a crédito, y el documento electrónico no la informa.
- **Tasas e impuestos configurables, e IVA anticipado: hecho el 2026-12-24** (migración 039).
  - El IVA, la retención de honorarios, los derechos de aduana y los impuestos adicionales se cambian en Impuestos › Configuración, con la fecha desde la que rigen. Cada documento usa la tasa de su fecha.
  - En cada impuesto adicional se elige si va al costo, si se descuenta del IVA o si solo se informa, y se pueden agregar otros.
  - El IVA anticipado de harina, carne y faenamiento se separa en la compra, tiene su cuenta contable y se descuenta en el F29 (códigos 556, 557, 558, 543, 598 y 573).
  - **Límites:** API_SII emite con el IVA fijo en 19 %. Lo debe validar el contador.
  - **Reembolso del SII** (desde el 2026-12-24, migración 042): cuando deposita la devolución de anticipo pedida en un F29, se registra en ese F29, completa o en partes y con su reajuste. Hace el asiento y calza con la cartola del banco.
- **IVA de uso común: hecho el 2026-12-24** (migración 043). En cada compra con IVA se indica si se usa para ventas con IVA, para ventas exentas o para ambas. La siguiente compra al mismo proveedor toma el mismo uso.
  - **Uso común:** da crédito en la proporción de las ventas afectas, acumuladas en el año desde el primer mes con compras de uso común ([oficio 704 de 2008 del SII](https://www.sii.cl/pagina/jurisprudencia/adminis/2008/ventas/ja704.doc)). El porcentaje se puede ingresar a mano en el F29.
  - **Ventas exentas:** el IVA de esa compra no se recupera y va a gasto con su asiento.
  - Al presentar el F29, la parte sin crédito pasa a la cuenta de IVA no recuperable. El libro electrónico de compras lleva el IVA de uso común y su factor.
  - **Límites:** el IVA de las importaciones se toma completo, y el que no se recupera de un activo fijo va a gasto, no a su costo. Las exportaciones cuentan como afectas y el porcentaje se redondea a un decimal: no encontré esas dos reglas en los documentos del SII revisados. Lo debe validar el contador.
- **Parámetros de la empresa y tasa de renta por año: hecho el 2026-12-24** (migración 040). Los plazos, topes y tolerancias se cambian en Configuración › Parámetros.
- **Sucursales:** no se puede desactivar una sucursal con mercadería en camino hacia ella; antes hay que recibir o anular el traslado (2026-12-23).
- Con tu autorización: RRHH (remuneraciones), CRMV, INVENTARIO e Identidad.

## 6. Fuentes y límites de la comparación

No tuve acceso a una instalación de B1: me basé en documentación y artículos, y varios son de socios o competidores.

- Módulos: [Tipalti](https://tipalti.com/blog/sap-business-one-modules/) (competidor). Remuneraciones: [TechTarget](https://www.techtarget.com/enterprise-software/feature/SAP-Business-One-overview-Features-benefits-and-more?amp=1).
- Precios: [curso de SAP](https://learning.sap.com/courses/managing-logistics-in-sap-business-one/exploring-the-pricing-concepts). La lección no menciona promociones «3x2», por día ni por hora; eso no prueba que no existan.
- Aprobaciones y alertas: [curso de SAP](https://learning.sap.com/courses/implementing-sap-business-one/implementing-the-approval-processes-in-sap-business-one) y [Vision33](https://blog.vision33.com/sap-business-one-tips-and-tricks-setting-up-alerts-and-approvals) (socio).
- IA: [SAP Brasil, noviembre de 2026](https://news.sap.com/brazil/2026/11/sap-business-one-completa-30-anos-e-avanca-em-inteligencia-artificial-para-pmes/) y [hoja de ruta](https://sap-b1-blog.com/en/sap-business-one-road-map-2026/) (socio).
- Reclamos de usuarios: [Capterra](https://www.capterra.com/p/214667/SAP-Business-One/reviews/) y [G2](https://www.g2.com/products/sap-business-one).
- Facturación electrónica chilena: [Simplo](https://simplo.cl/herramientas/facturacion-electronica/emitir-desde/sap-business-one/) (proveedor).
