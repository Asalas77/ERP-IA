-- Reparto de propinas: cuánto le toca a cada persona y qué se le ha entregado. Ver apps/api/src/propinas.

-- Quien atendió la mesa. En una venta de mostrador queda vacío, y la propina es de quien vendió.
ALTER TABLE ventas ADD COLUMN mozo_id uuid REFERENCES usuarios(id);

CREATE TABLE propinas_configuracion (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- por_persona: cada uno recibe las de sus mesas y ventas. en_partes: van a un fondo común.
  reparto text NOT NULL DEFAULT 'por_persona' CHECK (reparto IN ('por_persona', 'en_partes')),
  -- Lo cobrado antes de este día no se cuenta: se repartió sin la app.
  desde date
);

CREATE TABLE propinas_entregas (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sucursal_id uuid NOT NULL,
  medio text NOT NULL CHECK (medio IN ('efectivo', 'transferencia')),
  turno_id uuid,
  cuenta_tesoreria_id uuid,
  total bigint NOT NULL CHECK (total > 0),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulada')),
  motivo_anulacion text,
  entregada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, turno_id) REFERENCES turnos_caja (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK ((medio = 'efectivo') = (turno_id IS NOT NULL)),
  CHECK ((medio = 'transferencia') = (cuenta_tesoreria_id IS NOT NULL))
);
CREATE INDEX propinas_entregas_sucursal_idx ON propinas_entregas (tenant_id, sucursal_id, creada_en);

-- Una transferencia por persona: cada línea se concilia con su movimiento del banco.
CREATE TABLE propinas_entrega_lineas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entrega_id uuid NOT NULL,
  -- Vacío si no usa la app (alguien de la cocina, por ejemplo).
  usuario_id uuid REFERENCES usuarios(id),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  monto bigint NOT NULL CHECK (monto > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entrega_id) REFERENCES propinas_entregas (tenant_id, id)
);
CREATE INDEX propinas_entrega_lineas_entrega_idx ON propinas_entrega_lineas (tenant_id, entrega_id);

-- El efectivo de una entrega ya está en su propio asiento, como el de una garantía devuelta.
ALTER TABLE movimientos_caja ADD COLUMN propina_id uuid;
ALTER TABLE movimientos_caja ADD CONSTRAINT movimientos_caja_propina_fk FOREIGN KEY (tenant_id, propina_id) REFERENCES propinas_entregas (tenant_id, id);

ALTER TABLE conciliaciones
  DROP CONSTRAINT conciliaciones_referencia_tipo_check,
  ADD CONSTRAINT conciliaciones_referencia_tipo_check
    CHECK (referencia_tipo IN ('pago_proveedor', 'cobro', 'deposito_cheque', 'movimiento_caja', 'transbank', 'asiento', 'regla', 'reembolso_anticipo', 'propina'));

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['propinas_configuracion', 'propinas_entregas', 'propinas_entrega_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  -- Quienes ya cobraban propinas las repartían por su cuenta: el saldo parte hoy, en cero.
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    INSERT INTO propinas_configuracion (tenant_id, desde)
    SELECT e, (now() AT TIME ZONE 'America/Santiago')::date WHERE EXISTS (SELECT 1 FROM ventas WHERE tenant_id = e AND propina > 0);
    UPDATE roles SET permisos = permisos || ARRAY['propinas.entregar']
     WHERE tenant_id = e AND predeterminado AND nombre = 'Encargado' AND permisos @> ARRAY['mesas.todas'] AND NOT permisos @> ARRAY['propinas.entregar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
GRANT SELECT, INSERT, UPDATE ON propinas_configuracion, propinas_entregas TO erpia_app;
GRANT SELECT, INSERT ON propinas_entrega_lineas TO erpia_app;
