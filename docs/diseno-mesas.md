# Mesas y pedidos desde el QR

Un restaurante atiende mesas con cuenta abierta. El comensal escanea el QR de su mesa, arma su pedido y un mozo lo aprueba.

## Reglas

- **Nada llega a la cocina sin aprobación** de alguien del local. Corregir es aprobar con otras líneas.
- **Una cuenta abierta por mesa** (índice único). Los pedidos cuelgan de la cuenta, no de la mesa: se puede cambiar de mesa.
- **La venta sigue siendo una sola**, en la caja, con sus precios, promociones, boleta e inventario de siempre. `POST /ventas` recibe `mesa: {cuentaId, pedidoIds}`: si llegó otro pedido o hay uno por aprobar, responde 409 `mesa_cambio`.
- **La cocina recibe cada plato una vez.** Al cobrar se compara lo vendido con lo ya enviado: solo se manda lo que falta. Quitar algo pedido queda en la auditoría.

## Configuración (por empresa, en Configuración › Mesas y QR)

| Opción | Valores |
|---|---|
| Pago | `al_final` (por defecto): lo aprobado va a la cocina y se paga al terminar. `al_pedir`: va a la cocina al cobrarse y la mesa sigue abierta |
| Mozos | `todas` (por defecto) o `propias`. Con `propias`, `mesas.todas` permite atender las de otros |
| Pedidos desde el QR | Encendido, o solo la carta |
| Abrir desde el QR | Apagado por defecto: la abre el mozo |

En Parámetros: cuántos pedidos por aprobar admite una mesa. Permisos: `mesas.atender` y `mesas.todas`; rol Mozo en los restaurantes.

## Lo público

- `/m/<código>` en la web y `/api/qr/<código>` en la API, sin sesión. El código tiene 60 bits al azar y se puede renovar.
- Deja leer la carta, dejar pedidos por aprobar, ver los del propio celular y llamar al mozo. No muestra la cuenta de la mesa ni los pedidos de otros.
- La mesa se busca con una política RLS que solo deja leer la fila de ese código; desde ahí todo corre con la empresa fijada.
- Límites en memoria, por instancia: 20 envíos cada 10 minutos por mesa, 120 por IP, y 600 lecturas por minuto por IP (un local comparte la IP de su wifi).

## Fotos de productos

Una por producto, en `producto_fotos` (hasta 600 KB; la web la achica a 800 px y quita los datos ocultos). `GET /api/fotos/<id>` es pública porque una etiqueta `<img>` no lleva sesión; el id es al azar y cambia con cada foto, así que se guarda en caché para siempre.

## Propinas

- La propina de una venta es del mozo de la mesa (`ventas.mozo_id`) o, sin mesa, de quien vendió.
- Reparto por empresa: `por_persona` (por defecto) o `en_partes` (fondo común, con personas que no usan la app).
- Una entrega no puede superar lo pendiente de la sucursal ni, por persona, lo suyo. En efectivo sale del turno abierto como retiro; por transferencia queda por conciliar, una línea por persona.
- Asiento `propina_entregada`: Debe propinas por pagar / Haber caja o banco. Anularla lo reversa.
- Quienes ya cobraban propinas antes de esta función parten con saldo cero el día de la migración: lo anterior se repartió sin la app.
- Una devolución no toca la propina: si también se devuelve, se anota como retiro de caja.

## Pendiente

- Dividir la cuenta entre comensales, unir mesas y pagar desde el celular.
- Avisos con la app del mozo cerrada (notificaciones push).
