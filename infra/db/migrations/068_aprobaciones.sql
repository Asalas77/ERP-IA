-- Aprobaciones por etapas. Ver apps/api/src/aprobaciones.

CREATE TABLE flujos_aprobacion (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  tipo text NOT NULL CHECK (tipo IN ('orden_compra', 'pedido', 'pago_proveedor', 'nomina_pago', 'movimiento_stock')),
  activo boolean NOT NULL DEFAULT true,
  dueno_se_aprueba boolean NOT NULL DEFAULT false,
  condiciones jsonb NOT NULL DEFAULT '{}',
  etapas jsonb NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE aprobaciones (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('orden_compra', 'pedido', 'pago_proveedor', 'nomina_pago', 'movimiento_stock')),
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobada', 'rechazada', 'cancelada', 'con_error')),
  titulo text NOT NULL,
  monto bigint NOT NULL,
  sucursal_id uuid,
  documento_tipo text,
  documento_id uuid,
  solicitante_id uuid NOT NULL REFERENCES usuarios(id),
  -- Lo que hace que dos clics sean la misma solicitud.
  clave text NOT NULL,
  -- Lo pedido, y una copia de las etapas al momento de pedir.
  payload jsonb NOT NULL,
  etapas jsonb NOT NULL,
  dueno_se_aprueba boolean NOT NULL,
  etapa_actual int NOT NULL DEFAULT 1,
  decisiones jsonb NOT NULL DEFAULT '[]',
  detalle jsonb NOT NULL DEFAULT '[]',
  error text,
  avisada_en timestamptz NOT NULL DEFAULT now(),
  creada_en timestamptz NOT NULL DEFAULT now(),
  resuelta_en timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE UNIQUE INDEX aprobaciones_en_curso_idx ON aprobaciones (tenant_id, clave) WHERE estado IN ('pendiente', 'con_error');
CREATE INDEX aprobaciones_documento_idx ON aprobaciones (tenant_id, documento_id);
CREATE INDEX aprobaciones_estado_idx ON aprobaciones (tenant_id, estado, creada_en DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['flujos_aprobacion', 'aprobaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- Como las demás tablas con sucursal (067). Lo que es de toda la empresa (sin sucursal) no lo ve una persona limitada.
CREATE POLICY limite_sucursal ON aprobaciones AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
GRANT SELECT, INSERT, UPDATE, DELETE ON flujos_aprobacion TO erpia_app;
GRANT SELECT, INSERT, UPDATE ON aprobaciones TO erpia_app;
