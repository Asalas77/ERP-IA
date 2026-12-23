-- Caja que vende sin conexión (docs/diseno-caja-sin-conexion.md, etapa 1).
ALTER TABLE cajas ADD COLUMN sin_conexion boolean NOT NULL DEFAULT false;

-- Una fila por cada venta que se hizo sin conexión y subió después. En ventas.creada_en queda la hora real.
CREATE TABLE ventas_sin_conexion (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  -- clock_timestamp: dos ventas que suben a la vez al mismo turno cerrado quedan en el orden en que se registraron.
  recibida_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  subida_por uuid NOT NULL REFERENCES usuarios(id),
  -- Lo que habría cobrado el servidor a esa hora, si es distinto de lo cobrado.
  total_servidor bigint,
  -- Por qué hay que mirarla; vacío si todo calza.
  motivos text[] NOT NULL DEFAULT '{}',
  -- Si llegó con el turno ya cerrado: la diferencia de cada medio de pago (declarado - esperado) antes de sumarla.
  cuadre_antes jsonb,
  -- Fecha de su asiento, en ese caso: la de la venta o, si ese período ya cerró, la del día en que llegó.
  fecha_contable date,
  revisada_por uuid REFERENCES usuarios(id),
  revisada_en timestamptz,
  PRIMARY KEY (tenant_id, venta_id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id) ON DELETE CASCADE,
  CHECK ((cuadre_antes IS NULL) = (fecha_contable IS NULL)),
  CHECK ((revisada_por IS NULL) = (revisada_en IS NULL))
);
CREATE INDEX ventas_sin_conexion_revisar_idx ON ventas_sin_conexion (tenant_id, recibida_en) WHERE motivos <> '{}' AND revisada_en IS NULL;

ALTER TABLE ventas_sin_conexion ENABLE ROW LEVEL SECURITY;
ALTER TABLE ventas_sin_conexion FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON ventas_sin_conexion
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON ventas_sin_conexion TO erpia_app;
