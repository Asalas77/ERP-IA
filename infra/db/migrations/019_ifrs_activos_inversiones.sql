-- Hito C9.3 (parte B; archivo 019_ y no 019b_: los ejecutores de migraciones solo aceptan ^\d+_): IFRS avanzado. Revisiones de activos fijos (deterioro, reversión, revaluación y vida útil),
-- inversiones a valor razonable con sus valorizaciones, y la revisión de hechos posteriores de cada ejercicio con los
-- hechos registrados. Los asientos van solo al libro IFRS. Todas las reglas quedan por validar con el contador. Sin
-- datos nuevos, nada cambia.

/* ----------------------------------------------------------------------------------------------- revisiones de activos */

-- Una revisión del valor IFRS de un activo a un fin de mes. `valor_libros_antes`: valor libros IFRS a esa fecha después
-- de la depreciación del mes; `valor_nuevo`: el valor desde el que se deprecia en adelante (igual al anterior en las de
-- vida útil y en las pruebas de deterioro sin pérdida). `componentes` = [{ id, nombre, librosAntes, valorNuevo,
-- mesesRestantes, valorResidual }]. `a_resultado` y `a_superavit`: reparto del asiento con signo (+ ganancia o aumento
-- del superávit, − pérdida o disminución). La depreciación IFRS de los meses siguientes parte de la última revisión
-- vigente (apps/api/src/activos/depreciacion.ts).
CREATE TABLE activo_revisiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activo_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('deterioro', 'reversion', 'revaluacion', 'vida_util')),
  fecha date NOT NULL,
  valor_libros_antes bigint NOT NULL,
  valor_nuevo bigint NOT NULL CHECK (valor_nuevo >= 0),
  componentes jsonb NOT NULL CHECK (jsonb_typeof(componentes) = 'array'),
  indicios text[] NOT NULL DEFAULT '{}',
  valor_razonable_menos_costos bigint CHECK (valor_razonable_menos_costos >= 0),
  valor_en_uso bigint CHECK (valor_en_uso >= 0),
  flujos jsonb CHECK (flujos IS NULL OR jsonb_typeof(flujos) = 'array'),
  -- Porcentaje anual (10 = 10 %).
  tasa_descuento numeric(6, 3) CHECK (tasa_descuento > -100 AND tasa_descuento < 1000),
  nivel_valor_razonable smallint CHECK (nivel_valor_razonable IN (1, 2, 3)),
  fuente text CHECK (length(fuente) <= 200),
  observacion text CHECK (length(observacion) <= 1000),
  a_resultado bigint NOT NULL DEFAULT 0,
  a_superavit bigint NOT NULL DEFAULT 0,
  asiento_id uuid,
  anulada boolean NOT NULL DEFAULT false,
  anulada_por uuid REFERENCES usuarios(id),
  anulada_en timestamptz,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, activo_id) REFERENCES activos (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK (fecha = (date_trunc('month', fecha::timestamp) + interval '1 month - 1 day')::date),
  CHECK (valor_nuevo - valor_libros_antes = a_resultado + a_superavit)
);
CREATE INDEX activo_revisiones_activo_idx ON activo_revisiones (tenant_id, activo_id, fecha DESC, creado_en DESC);

/* ----------------------------------------------------------------------------------------------- inversiones */

-- Inversión medida a valor razonable (la tabla `inversiones` ya es la de tesorería, migración 009). `cuenta_id`: cuenta
-- de activo donde está registrada al costo. `costo`: obligatorio
-- cuando la cuenta tiene más de una inversión (lo controla el servicio); si no, el costo es el saldo IFRS de la cuenta.
CREATE TABLE inversiones_valor_razonable (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 150),
  tipo text NOT NULL CHECK (tipo IN ('acciones', 'fondo_mutuo', 'deposito', 'bono', 'otro')),
  cuenta_id uuid NOT NULL,
  cambios_en text NOT NULL DEFAULT 'resultado' CHECK (cambios_en IN ('resultado', 'ori')),
  nivel smallint NOT NULL CHECK (nivel IN (1, 2, 3)),
  tecnica text CHECK (length(tecnica) <= 300),
  costo bigint CHECK (costo >= 0),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'vendida')),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id),
  CHECK (cambios_en = 'resultado' OR tipo = 'acciones')
);
CREATE INDEX inversiones_valor_razonable_cuenta_idx ON inversiones_valor_razonable (tenant_id, cuenta_id);

-- Cada valorización registra la diferencia entre el valor razonable y el valor libros (costo + ajustes anteriores).
CREATE TABLE inversion_valorizaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inversion_id uuid NOT NULL,
  fecha date NOT NULL,
  valor_razonable bigint NOT NULL CHECK (valor_razonable >= 0),
  fuente text CHECK (length(fuente) <= 200),
  valor_libros_antes bigint NOT NULL,
  ajuste bigint NOT NULL,
  asiento_id uuid,
  anulada boolean NOT NULL DEFAULT false,
  anulada_por uuid REFERENCES usuarios(id),
  anulada_en timestamptz,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, inversion_id) REFERENCES inversiones_valor_razonable (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK (ajuste = valor_razonable - valor_libros_antes)
);
CREATE INDEX inversion_valorizaciones_inversion_idx ON inversion_valorizaciones (tenant_id, inversion_id, fecha DESC, creado_en DESC);

/* ----------------------------------------------------------------------------------------------- hechos posteriores */

-- Lista de verificación de un ejercicio: `respuestas` = [{ clave, respuesta: si | no | no_aplica, comentario }] (las
-- preguntas están en apps/api/src/ifrs/hechos-posteriores.ts). `fecha_autorizacion`: emisión de los estados.
CREATE TABLE hechos_posteriores_revision (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  respuestas jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(respuestas) = 'array'),
  fecha_autorizacion date,
  completada boolean NOT NULL DEFAULT false,
  revisado_por uuid REFERENCES usuarios(id),
  revisado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, anio),
  CHECK (fecha_autorizacion IS NULL OR fecha_autorizacion >= make_date(anio, 12, 31))
);

-- Hechos ocurridos entre el cierre y la autorización. Los que ajustan pueden enlazar el asiento manual que los registra.
CREATE TABLE hechos_posteriores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  fecha_hecho date NOT NULL,
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 5 AND 1000),
  tipo text NOT NULL CHECK (tipo IN ('ajusta', 'no_ajusta')),
  efecto_estimado bigint,
  asiento_id uuid,
  revelar boolean NOT NULL DEFAULT true,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK (tipo = 'ajusta' OR asiento_id IS NULL)
);
CREATE INDEX hechos_posteriores_anio_idx ON hechos_posteriores (tenant_id, anio, fecha_hecho);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['activo_revisiones', 'inversiones_valor_razonable', 'inversion_valorizaciones', 'hechos_posteriores_revision', 'hechos_posteriores'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Las revisiones y valorizaciones no se borran: se anulan (su asiento se reversa).
GRANT SELECT, INSERT, UPDATE ON activo_revisiones, inversiones_valor_razonable, inversion_valorizaciones, hechos_posteriores_revision TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON hechos_posteriores TO erpia_app;
