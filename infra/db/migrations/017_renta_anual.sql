-- Hito C9.1: impuestos anuales. IPC por mes, socios (atribución y retiros), tratamiento tributario de cuentas de
-- resultado (agregados y deducciones a la RLI), la determinación de la renta líquida imponible por año (con sus ajustes
-- manuales, la corrección monetaria y la provisión), los registros del régimen (RAI, REX, SAC y DDAN) y las
-- declaraciones anuales (F22 y DJ 1879). Todas las reglas quedan por validar con el contador.
-- Una empresa que no usa la renta anual contabiliza y cierra igual que antes.

/* ----------------------------------------------------------------------------------------------- IPC */

-- Índice de precios al consumidor de cada mes, por empresa (como utm_empresa): lo ingresa quien gestiona los impuestos.
-- Los factores de corrección monetaria se calculan con él (IPC de noviembre ÷ IPC del mes anterior − 1).
CREATE TABLE ipc_empresa (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  indice numeric(10, 4) NOT NULL CHECK (indice > 0),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, periodo)
);

/* ----------------------------------------------------------------------------------------------- socios */

-- Socios o accionistas con su participación: la atribución de rentas en el régimen transparente. La suma de los
-- porcentajes no pasa de 100 (lo valida el servicio). El RUT va normalizado (12345678-9).
CREATE TABLE socios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rut text NOT NULL CHECK (rut ~ '^\d{1,9}-[0-9K]$'),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 100),
  porcentaje numeric(7, 4) NOT NULL CHECK (porcentaje > 0 AND porcentaje <= 100),
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, rut)
);

/* ----------------------------------------------------------------------------------------------- tratamientos */

-- Tratamiento tributario de una cuenta de resultado. Sin fila: normal (entra a la base tal cual).
-- - agregado: gasto rechazado o no deducible: se suma a la RLI su saldo deudor neto del año.
-- - deduccion: ingreso no renta o exento: se resta de la RLI su saldo acreedor neto del año.
CREATE TABLE tratamientos_tributarios (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_id uuid NOT NULL,
  tratamiento text NOT NULL CHECK (tratamiento IN ('agregado', 'deduccion')),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, cuenta_id),
  -- Si la cuenta se borra (solo se puede sin movimientos), su tratamiento se va con ella.
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id) ON DELETE CASCADE
);

/* ----------------------------------------------------------------------------------------------- determinación */

-- Determinación de la renta líquida imponible de un año comercial. En borrador se calcula en vivo; al aprobarla queda
-- congelada en `resultado` (la Determinacion completa) y se escriben los registros del año. Contabilizarla registra
-- la provisión del impuesto (los dos libros) y la corrección monetaria (solo libro tributario) al 31-12.
-- `tasa` NULL: la del régimen. `perdida_arrastre_inicial`: manual, solo si no hay determinación aprobada del año
-- anterior. `ajustes`: arreglo de AjusteRenta (ver apps/api/src/renta/calculo.ts), sobreviven al recalcular.
-- `saldos_iniciales_registros`: { rai, rex, sac, ddan } manuales, solo si no hay registros del año anterior.
CREATE TABLE determinaciones_renta (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  regimen text NOT NULL CHECK (regimen IN ('pro_pyme_general', 'pro_pyme_transparente', 'semi_integrado')),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aprobada', 'contabilizada')),
  tasa numeric(5, 2) CHECK (tasa BETWEEN 0 AND 50),
  perdida_arrastre_inicial bigint NOT NULL DEFAULT 0 CHECK (perdida_arrastre_inicial >= 0),
  ajustes jsonb NOT NULL DEFAULT '[]',
  saldos_iniciales_registros jsonb NOT NULL DEFAULT '{}',
  resultado jsonb,
  asiento_provision_id uuid,
  asiento_cm_id uuid,
  aprobada_por uuid REFERENCES usuarios(id),
  aprobada_en timestamptz,
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, anio),
  FOREIGN KEY (tenant_id, asiento_provision_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_cm_id) REFERENCES asientos (tenant_id, id),
  CHECK (estado = 'borrador' OR (resultado IS NOT NULL AND aprobada_en IS NOT NULL))
);

-- Registros del régimen al cierre de cada año (se escriben al aprobar y se borran al reabrir). Los saldos finales de
-- un año son los iniciales del siguiente.
CREATE TABLE registros_tributarios (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  registro text NOT NULL CHECK (registro IN ('RAI', 'REX', 'SAC', 'DDAN')),
  saldo_inicial bigint NOT NULL,
  reajuste bigint NOT NULL,
  movimientos jsonb NOT NULL DEFAULT '[]',
  saldo_final bigint NOT NULL,
  PRIMARY KEY (tenant_id, anio, registro)
);

/* ----------------------------------------------------------------------------------------------- declaraciones */

-- Declaraciones anuales: el período es AAAA-12 con AAAA = año comercial (el F22 del año tributario 2027 es 2026-12).
ALTER TABLE declaraciones DROP CONSTRAINT declaraciones_formulario_check;
ALTER TABLE declaraciones ADD CONSTRAINT declaraciones_formulario_check CHECK (formulario IN ('F29', 'F22', 'DJ1879'));

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ipc_empresa', 'socios', 'tratamientos_tributarios', 'determinaciones_renta', 'registros_tributarios'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON ipc_empresa, socios, tratamientos_tributarios TO erpia_app;
GRANT SELECT, INSERT, UPDATE ON determinaciones_renta TO erpia_app;
GRANT SELECT, INSERT, DELETE ON registros_tributarios TO erpia_app;
