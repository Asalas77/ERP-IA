# Comparación con SAP Business One y Service Layer

> 26-dic-2026. Qué ofrece SAP Business One (B1) según su documentación, qué tiene ERP-IA según su código y qué falta. Complementa [plan-mejor-que-sap-b1.md](plan-mejor-que-sap-b1.md), que se hizo sin leer estas guías.

## Estado al 30-dic-2026

Las seis etapas de la sección 6 están construidas en la rama `etapas-sap-b1`. Las secciones 1 a 5 describen cómo estaba ERP-IA **antes** de ellas y se conservan como punto de partida.

| Etapa | Migraciones | Qué quedó fuera |
|---|---|---|
| S1 | 060 y 061 | El IVA de anticipos por servicios se avisa, no se controla: por validar con el contador |
| S2 | 062 y 063 | — |
| S3 | 064 | Simular un documento sin guardarlo |
| S4 | 066 a 068 | Inicio de sesión único: sigue en diseño |
| S5 | 069 a 072 | Contratos de servicio y mantención: se cubren en parte con las recurrencias |
| S6 | 073 a 075 | Elegir la serie según su ubicación al vender |

**Siguen faltando, sin etapa asignada:** pedido que el proveedor despacha directo al cliente, proyectos con etapas y avance, reparto de un gasto por porcentaje entre centros de costo, y herramientas de datos personales (Ley 21.719).

## 1. Resumen

- **En lo chileno y en el local, ERP-IA cubre más:** F29, RCV, renta, IFRS, boletas, caja sin conexión, restaurante. No encontré esas funciones en los documentos de SAP revisados.
- **La brecha más grande es la API.** Service Layer expone casi todos los objetos de B1. La API de integración de ERP-IA tiene 10 rutas, una sola escribe (clientes), y avisa de dos eventos de negocio.
- **En los procesos de negocio faltan piezas concretas:** anticipos, devolución a proveedores, envío de documentos por correo y cobranza a clientes.
- **En control interno faltan** el segundo factor, el acceso por sucursal y el aviso cuando dos personas editan lo mismo.

## 2. Service Layer frente a la API de integración

| Capacidad | Service Layer | ERP-IA | Brecha |
|---|---|---|---|
| Objetos disponibles | Los mismos que su API de escritorio: ventas, compras, pagos, asientos, inventario | Empresa, sucursales, clientes, productos, stock y cuadratura | **Alta** |
| Escritura | Crear, editar, borrar y acciones como cancelar o cerrar | Solo clientes. `contabilidad.escribir` e `inventario.ajustar` están reservados, sin ruta | **Alta** |
| Eventos (webhooks) | Catálogo por objeto: creado, editado, borrado, cerrado, cancelado, reabierto | `cliente.guardado` y `producto.guardado` | **Alta** |
| Destinos de webhooks | Cualquier URL, varias suscripciones | Solo CRMV, RRHH e INVENTARIO, fijos en la base (`008_integraciones.sql`) | **Alta** |
| Filtro de eventos y campos extra | Fórmula de filtro y propiedades adicionales (guía 1.29) | No | Media |
| Edición simultánea | ETag con `If-Match` rechaza el cambio sobre una versión vieja | Gana el último que guarda | Media |
| Varias operaciones en una | Lote con grupos de cambios que se deshacen juntos | No | Media |
| Consultas | Filtros, orden, agrupación, cruces y consultas SQL guardadas con lista de tablas permitidas | Cursor y fecha de actualización. Los reportes a medida no salen por la API | Media |
| Simular un documento | `OrdersService_Preview` calcula sin guardar | No | Baja |
| Campos propios | Se leen y escriben | Existen en la app, no en la API | Media |
| Adjuntos y fotos | Subir, bajar y cambiar | Solo dentro de la app | Baja |
| Idempotencia al escribir | No la encontré en la guía | `Idempotency-Key` obligatoria | **ERP-IA mejor** |
| Reintentos de webhooks | 5 intentos con esperas de 2 a 32 segundos; después, repetición a mano | 24 horas de reintentos, con orden por registro y reintento a mano | **ERP-IA mejor** |
| Llaves por sistema | Sesión de usuario, 30 minutos por defecto | Llave con permisos, lista de IP, límite por minuto y revocación | **ERP-IA mejor** |

No conviene copiar OData, las tablas y objetos definidos por el usuario ni las extensiones en JavaScript: son para consultores, y aquí REST con OpenAPI y los campos propios cumplen el mismo fin.

## 3. Procesos de negocio

### Falta y un cliente lo va a notar

| Función en B1 | En ERP-IA | Evidencia |
|---|---|---|
| **Anticipos** de clientes y a proveedores | Un cobro mayor que la deuda se rechaza, y a un proveedor solo se le pagan documentos ya aceptados. El anticipo de cliente existe solo como ajuste contable | `cobros.service.ts:280`, `pagos.service.ts:162` |
| **Devolución a proveedor** con salida de stock | La nota de crédito de compra no mueve stock: su monto va a diferencia de precio. Si la mercadería vuelve, hay que registrar aparte una merma, y el costo queda como pérdida por un lado y como diferencia por el otro | `compras.service.ts:931`, `automaticos.ts:588` |
| **Enviar documentos por correo** | El correo se usa solo para recuperar la contraseña. Facturas, cotizaciones y órdenes de compra se imprimen o se guardan en PDF | `correo.service.ts` y sus usos |
| **Cobranza por niveles** (cartas con intereses y cargos) | Hay antigüedad de deuda, intereses por mora y bloqueo. No hay estado de cuenta ni recordatorios al cliente | Sin resultados en el código |
| **Solicitud de compra y cotización a varios proveedores** | El ciclo parte en la orden de compra o en las compras sugeridas | Sin resultados en el código |

### Falta y depende del cliente

| Función en B1 | En ERP-IA | A quién le sirve |
|---|---|---|
| Contratos marco: precio y cantidad pactados por un período | Listas de precios por cliente, sin compromiso de cantidad | Ferretería que vende a constructoras |
| Ventas y compras recurrentes | Solo asientos recurrentes | Arriendos, mantenciones, abonos |
| Contratos de servicio y mantención | Órdenes de servicio y garantía por número de serie, sin contratos | Servicio técnico |
| Ubicaciones dentro de la bodega (pasillo, estante, nivel) | Un texto por producto, el mismo en todas las sucursales | Ferretería con bodega grande |
| Lista de preparación de pedidos | Se despacha desde el pedido | Venta a empresas con volumen |
| Varios contactos y direcciones por cliente | Una dirección y un correo; el pedido admite otra dirección de entrega | Venta a empresas |
| Planificación con pronóstico, plazo de entrega y múltiplos de compra | Compras sugeridas con consumo pasado, comprometido, en camino y stock mínimo | Compras con plazos largos |
| Pedido que se despacha directo del proveedor al cliente | No | Ferretería, venta a pedido |
| Productos alternativos | No | Ferretería, botillería |
| Proyectos con etapas, costos y avance | Dimensiones contables libres («proyecto»), sin gestión | Instaladores |
| Repartir un gasto entre centros de costo por porcentaje | Un centro de costo por línea | Empresas con varias sucursales |
| Oportunidades y actividades de venta | Previsto en CRMV | Venta a empresas |
| Horas trabajadas y ficha de empleados | Previsto en RRHH | Todas, vía integración |

### No hace falta

- **Costeo FIFO, estándar o por lote:** ERP-IA usa costo promedio en ventas y costo estándar en producción. Basta para estos rubros.
- **Letras de cambio, Intrastat, multipaís y varias localizaciones:** fuera del mercado objetivo.
- **Diseñador de informes tipo Crystal Reports:** el armador sin SQL lo reemplaza. Sí falta que cada empresa ponga su logo y su pie de página en cotizaciones y órdenes.

## 4. Control interno y seguridad

| Función en B1 | En ERP-IA | Prioridad |
|---|---|---|
| Proveedores de identidad externos y segundo factor | Usuario y contraseña. El inicio de sesión único está diseñado (Identidad), no construido | **Alta** para dueños y contadores |
| Acceso a datos según el dueño del registro o la sucursal | El rol vale para toda la empresa: quien ve ventas ve las de todas las sucursales | **Alta** con más de una sucursal |
| Aprobaciones por etapas, con varios aprobadores y condiciones, en ventas, compras, inventario y pagos | Una sola persona aprueba, en órdenes de compra, nóminas, descuentos, devoluciones, retiros y crédito | Media |
| Alertas y mensajes | Alertas propias dentro de la app, sin correo | Media |
| Tareas programadas (planificación, cobranza, cotizaciones) desde agosto de 2026 | Hay cola de trabajos interna; la persona no programa informes ni envíos | Media |
| Herramientas de datos personales: buscar, borrar y registrar accesos | No hay | Media, con fecha |

**Datos personales:** la Ley 21.719 debía regir desde el 1 de diciembre de 2026. El Congreso aprobó en noviembre postergarla al [15 de octubre de 2027](https://www.bezal.cl/blog/congreso-despacha-postergacion-ley-21719). No pude confirmar que esa postergación esté publicada en el Diario Oficial: hay que verificarlo.

## 5. En qué ERP-IA va adelante

- **Impuestos chilenos:** F29, RCV, honorarios, ILA, IVA anticipado y proporcional, renta, F22 y DJ 1879. De Chile, los documentos de SAP revisados solo nombran folios, RUT y retenciones en compras.
- **Caja:** cuatro modos, venta sin conexión, balanza, envases, comandas, mesas con pedido por QR y propinas.
- **Precios:** promociones por día y hora, con el resultado medido. B1 agregó «lleve X, pague Y» a su cliente web en agosto de 2026.
- **IFRS y consolidación** incluidos, con XBRL.
- **Uso:** web en español, armador de reportes sin SQL y asistente con IA. B1 sumó «Ask AI» en agosto de 2026.

## 6. Orden sugerido

| Etapa | Contenido | Por qué primero |
|---|---|---|
| **S1. Ciclo de dinero y mercadería** | Anticipos de clientes y a proveedores, devolución a proveedor con guía y stock | Hoy obligan a rodeos que dejan mal clasificada la contabilidad |
| **S2. Comunicación con el cliente** | Documentos por correo con logo propio, estado de cuenta y recordatorios de cobranza configurables | Uso diario y poco riesgo: ya existen el correo, la cola y el PDF |
| **S3. API abierta** | Webhooks a cualquier URL, eventos de ventas, documentos, pagos y stock; lectura de documentos y cuentas por cobrar; creación de pedidos; `If-Match` | Permite conectar tiendas en línea y otros sistemas |
| **S4. Control** | Segundo factor, acceso por sucursal, aprobación por etapas, alertas por correo | Necesario para empresas con varias sucursales |
| **S5. Venta a empresas** | Contactos y direcciones, contratos marco, ventas recurrentes, solicitud y cotización de compra | Según lo que pidan los clientes |
| **S6. Bodega** | Ubicaciones por sucursal, preparación de pedidos, plazo y múltiplo de compra | Solo con bodegas grandes |

Plazos, topes, niveles de cobranza y etapas de aprobación deben quedar configurables desde la app, como el resto.

## 7. Fuentes y límites

**Leído directamente (documentos oficiales de SAP):**
- [Working with SAP Business One Service Layer](https://help.sap.com/doc/fc2f5477516c404c8bf9ad1315a17238/10.0/en-US/Working_with_SAP_Business_One_Service_Layer.pdf), versión 1.29 del 27-jul-2026: índice y capítulos de acciones, lotes, SQL, ETag, configuración, webhooks y límites.
- [What's New in Previous Versions of SAP Business One 10.0](https://help.sap.com/doc/1e4d3a635ae2433597e22263e3b2c8f4/10.0/en-US/Whats_New_EN.pdf), hasta FP 2208: índice, FP 2208 en parte y búsquedas por función.
- [Administrator's Guide](https://help.sap.com/doc/f971ebb2d51940f597f9e746d5aa019b/10.0_SP_2611/en-US/9a2e1e4e14b3486099852acf7a8bcd84.pdf), SP 2611: índice, historial de cambios y búsquedas.

**Leído a través de resúmenes:**
- [Referencia de la API de Service Layer](https://help.sap.com/doc/056f69366b5345a386bb8149f1700c19/10.0/en-US/Service%20Layer%20API%20Reference.html): incompleta; el último tramo no se pudo leer.
- Cursos de SAP: [planificación de materiales](https://learning.sap.com/courses/managing-logistics-in-sap-business-one/exploring-the-materials-requirements-planning-mrp-process), [bodegas](https://learning.sap.com/courses/managing-logistics-in-sap-business-one/managing-warehouses-in-sap-business-one) y [aprobaciones](https://learning.sap.com/courses/implementing-sap-business-one/implementing-the-approval-processes-in-sap-business-one).
- FP 2608: [blog de un socio](https://sap-b1-blog.com/en/sap-business-one-10-0-feature-package-2608-new-features-functions-part-2/) y [Tekroi](https://tekroi.com/blog/sap-business-one-fp-2608-whats-new-complete-guide/). No son documentos de SAP.

**Límites:**
- No probé una instalación de B1. La ayuda completa por módulo no se leyó entera, así que B1 puede tener más funciones que las listadas.
- Entre FP 2208 y FP 2605 no revisé las novedades de cada versión.
- «Sin resultados en el código» significa que busqué los términos en la API, la base y la web y no aparecieron. No ejecuté la app.
