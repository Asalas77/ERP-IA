-- PIN del encargado y autorizaciones: quien no tiene un permiso puede hacer UNA operación si alguien que sí lo tiene la
-- autoriza, con su PIN en la misma caja o desde su propia sesión.

CREATE TABLE autorizacion_pines (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  hash text NOT NULL,
  -- Intentos fallidos seguidos. Con cinco, el PIN se bloquea un rato.
  fallos integer NOT NULL DEFAULT 0,
  bloqueado_hasta timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, usuario_id)
);

CREATE TABLE autorizaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  solicitante_id uuid NOT NULL REFERENCES usuarios(id),
  permiso text NOT NULL,
  -- Hasta cuánto se autoriza: pesos, o porcentaje en los descuentos.
  valor numeric NOT NULL CHECK (valor >= 0),
  -- La operación exacta (venta, devolución, turno o pedido). Null si todavía no tiene identificador.
  referencia uuid,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobada', 'rechazada', 'cancelada')),
  decidida_por uuid REFERENCES usuarios(id),
  decidida_en timestamptz,
  con_pin boolean NOT NULL DEFAULT false,
  creada_en timestamptz NOT NULL DEFAULT now(),
  vence_en timestamptz NOT NULL,
  usada_en timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((decidida_por IS NOT NULL) = (estado IN ('aprobada', 'rechazada'))),
  CHECK (decidida_por IS DISTINCT FROM solicitante_id),
  CHECK (usada_en IS NULL OR estado = 'aprobada')
);
CREATE INDEX autorizaciones_recientes_idx ON autorizaciones (tenant_id, creada_en DESC);
CREATE INDEX autorizaciones_pendientes_idx ON autorizaciones (tenant_id, solicitante_id) WHERE estado = 'pendiente';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['autorizacion_pines', 'autorizaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON autorizacion_pines TO erpia_app;
GRANT SELECT, INSERT, UPDATE ON autorizaciones TO erpia_app;
