# Caja que vende sin conexión: diseño y estado

**Estado:** diseño aprobado el 2026-12-23. **Etapa 1 hecha ese día** (migración 034, solo ERP-IA); cómo quedó, en la sección 10. **Etapa 3 hecha el 2026-12-25** (migración 047, solo ERP-IA); sección 11. La etapa 2 no está programada: necesita autorización para cambiar API_SII y la respuesta del contador de la sección 3.

## 1. Resumen

La caja sigue vendiendo cuando se corta internet y sube las ventas sola cuando vuelve. Se propone en tres etapas:

| Etapa | Qué logra | Qué toca |
|---|---|---|
| 1. Vender y sincronizar | La caja abre, cobra e imprime un comprobante sin internet; al volver, sube las ventas y se emiten las boletas | Solo ERP-IA |
| 2. Boleta con folio en el momento | El cliente se lleva la boleta con su folio aunque no haya internet | ERP-IA y API_SII |
| 3. Restaurante | Comandas impresas y números de pedido sin internet | Solo ERP-IA |

**Una empresa que ya emite boletas no debería usar la etapa 1 sola**, porque el cliente que paga en efectivo se iría sin boleta. La etapa 1 sirve para construir y probar la base; para esas empresas, la función se habilita con la etapa 2.

## 2. Qué dicen las normas

- **Se puede vender sin conexión.** Si no hay cobertura de datos, se autoriza a generar las boletas sin enviarlas en ese momento. Al volver la conexión corre el plazo normal de envío, de 1 hora como máximo ([Resolución 74 de 2020](https://www.sii.cl/normativa_legislacion/resoluciones/2020/reso74.pdf), letra F, número 6).
- **Hay que entregar la boleta igual.** En pagos con efectivo o transferencia se entrega la boleta, impresa o virtual. Con tarjeta se entrega la boleta o el comprobante de pago, según el modelo de emisión del negocio ([Resolución 53 de 2025](https://www.sii.cl/normativa_legislacion/resoluciones/2025/reso53.pdf)).
- **El papel ya no necesita el timbre.** Desde el 1 de enero de 2026, imprimirlo en la boleta es opcional ([Resolución 207 de 2025](https://www.sii.cl/normativa_legislacion/resoluciones/2025/reso207.pdf)).
- **Los folios sin usar se anulan** en el sitio del SII, y el archivo de folios (CAF) debe custodiarse en forma segura ([pregunta frecuente](https://www.sii.cl/preguntas_frecuentes/bol_electr_vtas_serv/001_380_6569.htm)).

La autorización es para cortes. Un local que nunca tiene cobertura debe pedir una excepción al SII.

## 3. Decisión principal: los folios

| Opción | A favor | En contra |
|---|---|---|
| A. Comprobante provisorio; la boleta se emite al volver | Simple; no toca API_SII | El cliente no recibe la boleta al comprar |
| **B. Cada caja tiene folios reservados; API_SII timbra y firma al volver (recomendada)** | El cliente recibe la boleta con folio; las claves nunca salen del servidor | Requiere cambios en API_SII; la firma queda con hora posterior a la venta |
| C. La caja timbra y firma por su cuenta | La boleta queda completa sin internet | Obliga a guardar el certificado y el CAF en cada equipo: si lo roban, otro puede emitir a nombre de la empresa |

La opción B es posible porque el timbre ya no es obligatorio en el papel.

**La caja usa sus folios reservados siempre, también con internet.** Si los usara solo en los cortes, habría un caso sin salida: la venta llega al servidor, la respuesta se pierde, y la misma venta queda con el folio que puso el servidor y otro que imprimió la caja. Si el folio lo pone siempre la caja y viaja con la venta, eso no puede pasar.

Funcionamiento:

- Cada caja reserva un rango, por ejemplo 200 folios, y pide más al llegar a la mitad.
- El folio se asigna y se guarda en el equipo junto con la venta, en un solo paso, antes de imprimir.
- Una caja con folios queda ligada a un solo equipo. Cambiar de equipo exige subir lo pendiente o que un encargado lo dé por perdido.
- Si un equipo se pierde, sus folios quedan listados para revisarlos y anular en el SII los que no se usaron.

**Consulta para el contador:** ¿basta con que la boleta impresa lleve folio y fecha de la venta, aunque la firma electrónica se haga al volver la conexión? La resolución habla de «generar» la boleta sin conexión, y no encontré una respuesta del SII sobre ese detalle. Conviene tenerla antes de programar la etapa 2.

## 4. Qué se puede hacer sin conexión

| Sí | No, hasta que vuelva |
|---|---|
| Vender con boleta, con los precios y promociones guardados | Facturas y ventas a crédito |
| Cobrar en efectivo | Devoluciones y notas de crédito |
| Registrar tarjeta, si el terminal de pago funciona por su cuenta | Cotizaciones, pedidos y despachos |
| Registrar transferencia, con aviso de que no se puede comprobar | Descuentos sobre el tope y otras autorizaciones de un encargado |
| Ventas en espera | Abrir o cerrar turno, retiros e ingresos de caja |

El turno debe estar abierto antes del corte. El stock que se ve es el último conocido. Como hoy, vender de más lo deja negativo y no frena la venta.

## 5. Cómo funciona

**Abrir sin internet.** Hoy la página no carga sin conexión, y al abrir pide los datos de la sesión al servidor. Un *service worker* guardará la app, y el equipo recordará la sesión, la caja, el turno, los productos, los modificadores y los precios. No se guardan costos ni datos de clientes.

**Detectar el corte.** El aviso del navegador no es confiable: puede haber wifi sin internet. Si el cobro no recibe respuesta en 8 segundos, la venta pasa a la cola del equipo y la caja sigue. Una franja fija muestra «Sin conexión · 12 ventas por subir». Los errores que sí responde el servidor, como un producto inactivo, se muestran igual que ahora.

**Guardar.** La cola vive en IndexedDB, y una venta se da por hecha solo después de guardarse. Se le pide al navegador almacenamiento permanente. Dos pestañas de la misma caja comparten la cola con un candado, para no subir dos veces ni repetir un folio.

**Subir.** Las ventas suben en orden, de a una. El identificador que la caja ya genera para cada venta evita duplicados, igual que hoy. Si la sesión venció, se pide entrar de nuevo y la cola se conserva.

**Registrar.** Una venta sin conexión ya ocurrió, así que el servidor no puede rechazarla porque cambió un precio, como hace hoy. Se registra con lo cobrado, la hora real y quien vendió. Si el total no coincide con el del servidor, entra igual y queda en «Ventas por revisar» con la diferencia. Solo se detiene lo que no se puede interpretar, sin perderlo.

## 6. Casos difíciles

| Caso | Qué pasa |
|---|---|
| La venta llegó, pero se perdió la respuesta | Se reenvía con el mismo identificador y el servidor devuelve la ya registrada |
| Cambió un precio durante el corte | Se respeta lo cobrado y queda por revisar |
| Se desactivó un producto o se quitó el acceso a quien vendía | La venta entra y queda por revisar |
| Alguien cierra el turno desde otro equipo | La venta entra en ese turno, se recalcula la diferencia y se agrega un asiento complementario |
| El período contable ya se cerró | La venta conserva su fecha; el asiento va al período abierto y queda por revisar |
| El reloj del equipo está malo | Se corrige con el último desfase conocido, como ya se hace con las promociones |
| Se pierde o se borra el equipo antes de subir | **Esas ventas se pierden.** Solo queda el papel. Por eso la franja muestra siempre cuántas faltan |
| Se acaban los folios reservados | La caja avisa desde los últimos 50 y deja de vender con boleta al llegar a cero |
| El corte dura más de 24 horas | Aviso permanente a la caja; al volver, aviso al encargado |

**Abuso.** Una caja alterada podría subir ventas con precios falsos. Por eso solo suben cajas habilitadas, con sesión y permiso de venta, y toda diferencia queda en la lista por revisar y en la auditoría.

## 7. Cambios por etapa

**Etapa 1, solo ERP-IA**
- Migración 034: hora real y hora de llegada de cada venta, marca «sin conexión», diferencia y revisión; interruptor por caja, apagado al inicio.
- Una ruta aparte para subir estas ventas, sin tocar las reglas del cobro normal.
- *Service worker*, datos y cola en IndexedDB, franja de estado, comprobante con «venta sin conexión» y lista de ventas por revisar.
- Fecha de emisión de la boleta igual a la de la venta. **Hoy ya hay un problema con esto:** una boleta que queda en cola y se emite pasada la medianoche sale con la fecha del día siguiente.

**Etapa 2, con API_SII**
- API_SII: reservar un rango por caja, emitir con un folio reservado, y listar los no usados. Emitir dos veces el mismo folio debe devolver la misma boleta.
- ERP-IA: rangos por caja, boleta impresa por la propia caja (hoy se descarga un PDF) y pantalla de folios.

**Etapa 3, restaurante:** comandas impresas desde la caja, porque la pantalla de cocina depende del servidor, y números de pedido propios de cada caja.

## 8. Cómo se probará

- Cortes en cada punto: antes de enviar, durante el envío y con la respuesta perdida.
- Cerrar el navegador y apagar el equipo con ventas en cola.
- Dos pestañas a la vez, y 500 ventas en cola sin duplicados ni folios repetidos.
- Cuadre de caja, stock y contabilidad iguales a los de las mismas ventas hechas en línea.
- En la etapa 2, además, el ambiente de certificación del SII, que sigue pendiente.

## 9. Decisiones

1. Folios reservados por caja (opción B): aprobada con el diseño; se construye en la etapa 2.
2. Partir por la etapa 1, sin tocar API_SII: sí.
3. Transferencias sin conexión: sí, con aviso.
4. **Pendiente:** autorizar los cambios en API_SII para la etapa 2.

## 10. Cómo quedó la etapa 1

**Activarla.** En Configuración, Sucursales y cajas, con «Permitir vender sin conexión» en cada caja. No se ofrece a una empresa que ya emite boletas, y se apaga sola al conectar la facturación. El equipo se prepara al abrir el punto de venta con esa caja, con conexión y el turno abierto. En producción exige HTTPS: sin él, el navegador no guarda la app.

**En el equipo** (`apps/web/src/sin-conexion/`):
- `almacen.ts`: IndexedDB con las copias y las ventas por subir. Las copias son por empresa y persona, y se borran al cerrar sesión; las ventas no.
- `red.ts`: hay corte si el servidor no contesta en 8 segundos o si contesta el proxy por él. Mientras dura no se vuelve a esperar en cada venta: se prueba la conexión cada 10 segundos.
- `cola.ts`: la subida, en orden y de a una, con una sola pestaña a cargo. Trabaja desde cualquier página de la app.
- `sw.js`: guarda solo los archivos del punto de venta. `vite.config.ts` le pone la lista al compilar, así que **no existe en desarrollo**: para probarlo, `npm run build` y `npm run preview -w @erpia/web`.

**En el servidor.** `POST /ventas/sin-conexion` registra la venta con lo cobrado y su hora real. Solo rechaza lo que no se puede registrar: un producto, turno o vendedor que no existe, o montos que no calzan entre sí. Esa venta queda en el equipo, con su motivo y un botón para reintentar. Las que no calzan con el sistema entran y se ven en Ventas, «Ventas sin conexión», con un aviso a quienes tienen los permisos `reportes.ver` y `ventas.anular`.

**Turno ya cerrado.** El cuadre se corrige y la venta tiene su propio asiento, de origen `venta_tardia`. La plata ya se había contado al cerrar, donde quedó como sobrante; el asiento lo descuenta. Al recontabilizar da lo mismo.

**Comprobante.** Lleva un código como `SC-1A2B3C4D` en lugar del número. Sirve para buscar la venta en una devolución.

**Diferencias con lo propuesto:**
- El turno no se cierra desde un equipo que aún tiene ventas por subir.
- En modo mesón se puede terminar una venta con el cliente que ya estaba elegido. Se guarda su identificador, no sus datos.
- La factura también se emite con la fecha de la venta, no solo la boleta.
- No hay forma de descartar una venta detenida: queda en el equipo hasta que se pueda registrar.

**Límites.** Una persona que cierra su sesión durante el corte no puede volver a entrar hasta que termine. El almacenamiento permanente lo decide el navegador, y puede negarlo. No se ha probado con la impresora, un lector de códigos ni un corte real en un local.

## 11. Cómo quedó la etapa 3 (restaurante)

**Qué se puede hacer en un corte.** Tomar pedidos con sus opciones, extras y notas, cobrar la propina, dar un número de pedido e imprimir las comandas de cocina y bar.

**Números.** El servidor lleva la cuenta de pedidos de la sucursal y sin él no se puede seguir. Cada caja usa entonces su propia cuenta, que parte de 1 cada día, con una letra delante: A1, A2. La letra se asigna sola al activar la venta sin conexión, es única en la sucursal y no cambia. El comprobante, la comanda y la pantalla de cocina muestran lo mismo.

**Comandas.** La pantalla de cocina no recibe pedidos durante el corte: hace falta una impresora en la caja. La venta guarda si sus comandas se imprimieron:

| Al subir la venta | En la pantalla de cocina |
|---|---|
| Se imprimieron | Quedan despachadas: la cocina ya las tuvo en papel |
| No se imprimieron | Aparecen pendientes, para que ningún pedido se pierda |

La franja avisa cuántos pedidos no se han impreso y permite imprimirlos o reimprimirlos desde «Ver».

**Si el pedido alcanzó a entrar en línea** y solo se perdió la respuesta, ya tenía otro número. Al subir toma el que se llevó el cliente, y sus comandas se dan por despachadas si se imprimieron.

**Opciones que cambiaron.** Vale lo que se cobró. Si una opción ya no se ofrece, o faltaba una obligatoria, la venta queda por revisar.

**Límites.**
- El navegador no dice si el papel salió de verdad: imprimir se da por hecho al cerrar su ventana.
- Si la pantalla de cocina sigue conectada por otra red mientras la caja está cortada, puede mostrar un pedido que también se imprimió, hasta que la caja lo suba.
- La cuenta diaria vive en el equipo. Si la misma caja se usa en dos equipos, o se borran los datos del navegador, un número puede repetirse en el día.
