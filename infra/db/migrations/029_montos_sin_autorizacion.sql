-- Reglas por monto: hasta dónde llega quien no tiene el permiso, sin pedir autorización. En cero, siempre la pide.

ALTER TABLE tenants
  -- Lo que una persona puede retirar en un turno de caja.
  ADD COLUMN retiro_sin_autorizacion bigint NOT NULL DEFAULT 0 CHECK (retiro_sin_autorizacion >= 0),
  -- Lo que una persona puede devolver en un día.
  ADD COLUMN devolucion_sin_autorizacion bigint NOT NULL DEFAULT 0 CHECK (devolucion_sin_autorizacion >= 0);

-- Quién autorizó, si no fue con permiso propio. Lo autorizado no descuenta del monto libre.
ALTER TABLE movimientos_caja ADD COLUMN autorizado_por uuid REFERENCES usuarios(id);
ALTER TABLE devoluciones ADD COLUMN autorizado_por uuid REFERENCES usuarios(id);
CREATE INDEX devoluciones_usuario_idx ON devoluciones (tenant_id, usuario_id, creada_en);
