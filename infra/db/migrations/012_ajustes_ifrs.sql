-- Hito C5.2: ajustes IFRS (deterioro de deudores, valor neto realizable, vacaciones, ingresos diferidos e impuestos
-- diferidos), notas a los estados financieros y primera adopción (transición a IFRS).
-- Las cuentas nuevas las crea el plan de cada empresa (apps/api/src/contabilidad/plan.ts, también en asegurarPlan).

/* ----------------------------------------------------------------------------------------------- parámetros */

-- Parámetros de los ajustes de la empresa. Sin fila rigen los valores por defecto.
CREATE TABLE ajustes_parametros (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- Porcentaje del precio de venta que cuesta venderlo (comisiones, fletes): rebaja el valor neto realizable.
  gasto_venta_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (gasto_venta_pct >= 0 AND gasto_venta_pct < 100),
  -- Un producto sin ventas en estos días queda sin rotación (sin ajuste automático del VNR).
  dias_sin_rotacion integer NOT NULL DEFAULT 180 CHECK (dias_sin_rotacion BETWEEN 1 AND 3650),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

/* ----------------------------------------------------------------------------------------------- deterioro */

-- Tasa de pérdida esperada de cada tramo de antigüedad. 'manual': la fijó el contador y el cálculo no la reemplaza;
-- 'historica': la última calculada al registrar el ajuste (una foto). Sin fila: la histórica o la por defecto.
CREATE TABLE matriz_deterioro (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tramo text NOT NULL CHECK (tramo IN ('al_dia', '1_30', '31_60', '61_90', 'mas_90', 'mas_180')),
  tasa_pct numeric(6, 3) NOT NULL CHECK (tasa_pct BETWEEN 0 AND 100),
  origen text NOT NULL CHECK (origen IN ('historica', 'manual')),
  actualizada_por uuid REFERENCES usuarios(id),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, tramo)
);

/* ----------------------------------------------------------------------------------------------- VNR */

-- Ajuste manual al valor neto realizable de un producto (típicamente uno sin rotación): se suma al objetivo.
CREATE TABLE vnr_manual (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 3 AND 300),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, producto_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- vacaciones */

-- Base de la provisión de vacaciones de un mes, ingresada a mano hasta la integración con RRHH (C6): por trabajador
-- (jsonb [{ nombre, diasPendientes, remuneracionDiaria }]) o un monto total.
CREATE TABLE vacaciones_base (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  trabajadores jsonb CHECK (trabajadores IS NULL OR jsonb_typeof(trabajadores) = 'array'),
  monto_total bigint CHECK (monto_total >= 0),
  nota text CHECK (length(nota) <= 300),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, periodo),
  CHECK ((trabajadores IS NULL) <> (monto_total IS NULL))
);

/* ----------------------------------------------------------------------------------------------- ingresos diferidos */

-- Cobros anticipados (anticipos de clientes, tarjetas de regalo): pasivo hasta que se reconocen como ingreso.
-- reconocimiento: { tipo: 'fecha', fecha } o { tipo: 'lineal', desde: 'AAAA-MM', meses }.
-- reconocimientos: lo reconocido por cada ajuste mensual [{ periodo, monto, asientoId }]; vale lo de los asientos
-- vigentes (si se reversa el ajuste, deja de contar). reconocido es la suma vigente al último registro.
CREATE TABLE ingresos_diferidos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 2 AND 200),
  tipo text NOT NULL CHECK (tipo IN ('anticipo_cliente', 'tarjeta_regalo', 'otro')),
  cliente_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  fecha date NOT NULL,
  -- Cuenta que recibe el cobro (banco, caja): el Debe del asiento al registrarlo.
  cuenta_cobro_id uuid NOT NULL,
  cuenta_ingreso_id uuid NOT NULL,
  reconocimiento jsonb NOT NULL CHECK (reconocimiento ->> 'tipo' IN ('fecha', 'lineal')),
  reconocido bigint NOT NULL DEFAULT 0 CHECK (reconocido >= 0),
  reconocimientos jsonb NOT NULL DEFAULT '[]',
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'reconocido', 'anulado')),
  asiento_id uuid,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_cobro_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_ingreso_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK (reconocido <= monto)
);
CREATE INDEX ingresos_diferidos_fecha_idx ON ingresos_diferidos (tenant_id, fecha DESC);

/* ----------------------------------------------------------------------------------------------- impuestos diferidos */

-- Foto de las diferencias temporarias de cada ajuste de impuestos diferidos registrado (o de la transición).
CREATE TABLE diferencias_temporarias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  cuenta_id uuid NOT NULL,
  base_ifrs bigint NOT NULL,
  base_tributaria bigint NOT NULL,
  diferencia bigint NOT NULL,
  -- Porcentaje (25 = 25 %).
  tasa numeric(5, 2) NOT NULL CHECK (tasa BETWEEN 0 AND 100),
  activo_pasivo text NOT NULL CHECK (activo_pasivo IN ('activo', 'pasivo')),
  monto bigint NOT NULL CHECK (monto >= 0),
  asiento_id uuid,
  creada_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id)
);
CREATE INDEX diferencias_temporarias_periodo_idx ON diferencias_temporarias (tenant_id, periodo);

/* ----------------------------------------------------------------------------------------------- notas */

-- Notas a los estados financieros de una fecha de cierre. datos: tablas generadas desde la contabilidad; texto: lo
-- edita el contador. Al emitirlas quedan fijas (datos y texto); para cambiarlas se reabren (auditado).
CREATE TABLE notas_eeff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  fecha_cierre date NOT NULL,
  clave text NOT NULL CHECK (length(clave) BETWEEN 2 AND 40),
  orden smallint NOT NULL,
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 2 AND 120),
  datos jsonb NOT NULL DEFAULT '{}',
  texto text NOT NULL DEFAULT '' CHECK (length(texto) <= 20000),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'emitida')),
  emitida_en timestamptz,
  emitida_por uuid REFERENCES usuarios(id),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, fecha_cierre, clave),
  CHECK ((estado = 'emitida') = (emitida_en IS NOT NULL))
);

/* ----------------------------------------------------------------------------------------------- transición */

-- Primera adopción de las NIIF: una por empresa. Al aplicarla queda el asiento (solo libro IFRS, contra resultados
-- acumulados) y la conciliación del patrimonio tributario con el IFRS.
CREATE TABLE transicion_ifrs (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  fecha_transicion date NOT NULL,
  -- Claves de las exenciones elegidas (catálogo fijo en apps/api/src/contabilidad/transicion.service.ts).
  exenciones jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(exenciones) = 'array'),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aplicada')),
  asiento_id uuid,
  conciliacion jsonb,
  aplicada_en timestamptz,
  aplicada_por uuid REFERENCES usuarios(id),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK ((estado = 'aplicada') = (aplicada_en IS NOT NULL))
);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ajustes_parametros', 'matriz_deterioro', 'vnr_manual', 'vacaciones_base', 'ingresos_diferidos', 'diferencias_temporarias', 'notas_eeff',
    'transicion_ifrs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ajustes_parametros, vacaciones_base, ingresos_diferidos, notas_eeff, transicion_ifrs TO erpia_app;
-- Una tasa manual que vuelve a la histórica y un ajuste manual de VNR en 0 se borran.
GRANT SELECT, INSERT, UPDATE, DELETE ON matriz_deterioro, vnr_manual TO erpia_app;
GRANT SELECT, INSERT ON diferencias_temporarias TO erpia_app;

/* ----------------------------------------------------------------------------------------------- roles existentes */

-- El rol Contador predeterminado de las empresas existentes recibe el permiso de los ajustes IFRS.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET permisos = permisos || ARRAY['contabilidad.ajustes']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('contabilidad.ajustes' = ANY (permisos));
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
