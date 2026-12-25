-- Caja de restaurante que vende sin conexión (docs/diseno-caja-sin-conexion.md, etapa 3). Sin el servidor no se puede seguir
-- la cuenta de pedidos de la sucursal, así que cada caja lleva la suya, con una letra delante: A1, A2...
-- La letra no se quita al desactivarlo: puede haber ventas por subir que ya la usaron.
ALTER TABLE cajas ADD COLUMN serie_pedido text CHECK (serie_pedido ~ '^[A-Z]$');
CREATE UNIQUE INDEX cajas_serie_pedido ON cajas (tenant_id, sucursal_id, serie_pedido);

ALTER TABLE ventas
  ADD COLUMN pedido_serie text CHECK (pedido_serie ~ '^[A-Z]$'),
  ADD CONSTRAINT ventas_pedido_serie_con_numero CHECK (pedido_serie IS NULL OR pedido IS NOT NULL);
