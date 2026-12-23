-- Reglas por monto en compras: lo que una persona sin permiso para aprobar puede pedir en un día (neto) sin que alguien
-- apruebe sus órdenes. En cero, todas esperan aprobación.
ALTER TABLE tenants
  ADD COLUMN compra_sin_aprobacion bigint NOT NULL DEFAULT 0 CHECK (compra_sin_aprobacion >= 0);

-- La orden quedó aprobada por la regla: no la aprobó una persona, y descuenta del monto del día de quien la creó.
ALTER TABLE ordenes_compra
  ADD COLUMN aprobada_por_regla boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ordenes_compra_regla_check CHECK (NOT (aprobada_por_regla AND aprobada_por IS NOT NULL));
CREATE INDEX ordenes_compra_regla_idx ON ordenes_compra (tenant_id, creada_por, creada_en) WHERE aprobada_por_regla;
