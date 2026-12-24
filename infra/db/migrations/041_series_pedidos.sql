-- Números de serie en la venta a empresas: salen con la guía de despacho y quedan entregados, sin poder venderse de nuevo,
-- hasta que la factura de esa guía los da por vendidos.

ALTER TABLE series
  DROP CONSTRAINT series_estado_check,
  ADD COLUMN despacho_id uuid,
  ADD COLUMN despacho_linea smallint,
  ADD CONSTRAINT series_estado_check CHECK (estado IN ('disponible', 'vendida', 'baja', 'en_camino', 'entregada')),
  ADD CONSTRAINT series_despacho_fk FOREIGN KEY (tenant_id, despacho_id, despacho_linea) REFERENCES despacho_lineas (tenant_id, despacho_id, linea),
  -- La guía se guarda solo mientras está por facturar: después manda la venta. La historia conserva las dos.
  ADD CONSTRAINT series_despacho_check CHECK ((estado = 'entregada') = (despacho_id IS NOT NULL) AND (despacho_id IS NULL) = (despacho_linea IS NULL));
CREATE INDEX series_despacho_idx ON series (tenant_id, despacho_id) WHERE despacho_id IS NOT NULL;

-- Los números que van en la guía, aunque después se devuelvan.
ALTER TABLE despacho_lineas ADD COLUMN series text[] NOT NULL DEFAULT '{}';

ALTER TABLE movimientos_serie
  DROP CONSTRAINT movimientos_serie_tipo_check,
  ADD COLUMN despacho_id uuid,
  ADD CONSTRAINT movimientos_serie_tipo_check CHECK (tipo IN ('ingreso', 'venta', 'devolucion', 'baja', 'alta', 'traslado', 'entrega')),
  ADD CONSTRAINT movimientos_serie_despacho_fk FOREIGN KEY (tenant_id, despacho_id) REFERENCES despachos (tenant_id, id);
