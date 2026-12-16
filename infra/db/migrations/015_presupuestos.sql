-- Hito C8.1: presupuestos con versiones, real contra presupuesto y compromisos de las órdenes de compra con control.
-- Una empresa sin presupuesto vigente sigue igual: las órdenes de compra se crean y aprueban como antes.

/* ----------------------------------------------------------------------------------------------- presupuestos */

-- Una versión del presupuesto de un año. Como máximo una vigente por año (índice único parcial); al aprobar otra, la
-- anterior queda reemplazada. `control` aplica a las órdenes de compra y `tolerancia_pct` es el porcentaje sobre el
-- presupuesto que se permite antes de advertir o bloquear.
CREATE TABLE presupuestos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  version smallint NOT NULL CHECK (version > 0),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'vigente', 'reemplazado')),
  control text NOT NULL DEFAULT 'ninguno' CHECK (control IN ('ninguno', 'advertir', 'bloquear')),
  tolerancia_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (tolerancia_pct BETWEEN 0 AND 100),
  nota text CHECK (length(nota) <= 500),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  aprobado_por uuid REFERENCES usuarios(id),
  aprobado_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, anio, version),
  CHECK (estado = 'borrador' OR (aprobado_por IS NOT NULL AND aprobado_en IS NOT NULL))
);
CREATE UNIQUE INDEX presupuestos_vigente_idx ON presupuestos (tenant_id, anio) WHERE estado = 'vigente';

-- Monto en pesos por cuenta imputable, centro de costo (NULL = toda la empresa) y mes. Las cuentas de pasivo y
-- patrimonio no se presupuestan (lo valida la API).
CREATE TABLE presupuesto_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  presupuesto_id uuid NOT NULL,
  cuenta_id uuid NOT NULL,
  centro_costo_id uuid,
  mes smallint NOT NULL CHECK (mes BETWEEN 1 AND 12),
  monto bigint NOT NULL CHECK (monto >= 0),
  FOREIGN KEY (tenant_id, presupuesto_id) REFERENCES presupuestos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, centro_costo_id) REFERENCES centros_costo (tenant_id, id)
);
-- Único por (presupuesto, cuenta, centro, mes), con el centro NULL como un valor más.
CREATE UNIQUE INDEX presupuesto_lineas_idx
  ON presupuesto_lineas (tenant_id, presupuesto_id, cuenta_id, COALESCE(centro_costo_id, '00000000-0000-0000-0000-000000000000'::uuid), mes);
CREATE INDEX presupuesto_lineas_cuenta_idx ON presupuesto_lineas (tenant_id, cuenta_id);

/* ----------------------------------------------------------------------------------------------- órdenes de compra */

-- Control del presupuesto de la orden: la marca de exceso, el cálculo (jsonb, el último hecho al crearla o aprobarla),
-- el motivo por el que quedó por aprobar («Excede el presupuesto») y quién aprobó el exceso, cuándo y por qué.
ALTER TABLE ordenes_compra
  ADD COLUMN excede_presupuesto boolean NOT NULL DEFAULT false,
  ADD COLUMN presupuesto_control jsonb CHECK (presupuesto_control IS NULL OR jsonb_typeof(presupuesto_control) = 'object'),
  ADD COLUMN motivo_por_aprobar text CHECK (length(motivo_por_aprobar) <= 120),
  ADD COLUMN exceso_aprobado_por uuid REFERENCES usuarios(id),
  ADD COLUMN exceso_aprobado_en timestamptz,
  ADD COLUMN exceso_motivo text CHECK (length(exceso_motivo) <= 300),
  ADD CONSTRAINT ordenes_compra_exceso_check CHECK ((exceso_aprobado_por IS NULL) = (exceso_motivo IS NULL) AND (exceso_motivo IS NULL) = (exceso_aprobado_en IS NULL));
-- Compromisos: las órdenes aprobadas o recibidas en parte.
CREATE INDEX ordenes_compra_abiertas_idx ON ordenes_compra (tenant_id, estado) WHERE estado IN ('aprobada', 'recibida_parcial');

/* ----------------------------------------------------------------------------------------------- RLS */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['presupuestos', 'presupuesto_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON presupuestos, presupuesto_lineas TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

-- Los roles predeterminados de las empresas existentes reciben los permisos de presupuestos (como en ROLES_PREDETERMINADOS).
-- 'presupuestos.aprobar_exceso' es solo del Dueño (que tiene todos los permisos).
UPDATE roles SET permisos = permisos || ARRAY['presupuestos.ver', 'presupuestos.editar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('presupuestos.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['presupuestos.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('presupuestos.ver' = ANY (permisos));
