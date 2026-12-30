-- Sueldos del mes y sus pagos, y el pago del F29 reconocido en la cartola del banco. Ver apps/api/src/sueldos.

-- Lo que resulta de las liquidaciones: la app no las calcula, solo las lleva a la contabilidad y a los pagos.
CREATE TABLE sueldos (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo text NOT NULL CHECK (periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Día con que se contabiliza: por defecto, el último del mes.
  fecha date NOT NULL,
  detalle text CHECK (length(detalle) BETWEEN 1 AND 120),
  -- Total de haberes de las liquidaciones, antes de los descuentos.
  haberes bigint NOT NULL CHECK (haberes > 0),
  -- Lo que se deposita al personal.
  liquido bigint NOT NULL CHECK (liquido > 0),
  impuesto_unico bigint NOT NULL DEFAULT 0 CHECK (impuesto_unico >= 0),
  -- Lo que pone la empresa además del sueldo: seguro de cesantía, seguro de invalidez, mutual.
  aportes bigint NOT NULL DEFAULT 0 CHECK (aportes >= 0),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  motivo_anulacion text,
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (liquido + impuesto_unico <= haberes)
);
CREATE INDEX sueldos_periodo_idx ON sueldos (tenant_id, periodo);

CREATE TABLE sueldos_pagos (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sueldo_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('liquido', 'imposiciones')),
  a_quien text CHECK (length(a_quien) BETWEEN 1 AND 80),
  fecha date NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  cuenta_tesoreria_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  motivo_anulacion text,
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sueldo_id) REFERENCES sueldos (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);
CREATE INDEX sueldos_pagos_sueldo_idx ON sueldos_pagos (tenant_id, sueldo_id);

ALTER TABLE conciliaciones
  DROP CONSTRAINT conciliaciones_referencia_tipo_check,
  ADD CONSTRAINT conciliaciones_referencia_tipo_check
    CHECK (referencia_tipo IN ('pago_proveedor', 'cobro', 'deposito_cheque', 'movimiento_caja', 'transbank', 'asiento', 'regla', 'reembolso_anticipo', 'propina',
                               'anticipo_cliente_devuelto', 'anticipo_proveedor_devuelto', 'pago_f29', 'pago_sueldos'));

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['sueldos', 'sueldos_pagos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['sueldos.gestionar']
     WHERE tenant_id = e AND predeterminado AND nombre = 'Contador' AND NOT permisos @> ARRAY['sueldos.gestionar'];
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
GRANT SELECT, INSERT, UPDATE ON sueldos, sueldos_pagos TO erpia_app;
