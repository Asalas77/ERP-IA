-- Hito C5.1: cierre mensual y anual, activo fijo, políticas contables y mapeo a los estados financieros IFRS.
-- Ejercicios (cierre anual con sus asientos de cierre y apertura), clases de activo, activos con sus componentes y su
-- depreciación por libro, políticas contables con historial y el mapeo de cada cuenta a las líneas de los estados.

/* ----------------------------------------------------------------------------------------------- cierre anual */

-- Un año sin fila está abierto. Al cerrarlo quedan sus dos asientos: el de cierre (31-12, salda las cuentas de
-- resultado contra el resultado del ejercicio) y el de apertura (01-01 del año siguiente, con los saldos de balance).
CREATE TABLE ejercicios (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  estado text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'cerrado')),
  asiento_cierre_id uuid,
  asiento_apertura_id uuid,
  cerrado_por uuid REFERENCES usuarios(id),
  cerrado_en timestamptz,
  PRIMARY KEY (tenant_id, anio),
  FOREIGN KEY (tenant_id, asiento_cierre_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_apertura_id) REFERENCES asientos (tenant_id, id),
  CHECK ((estado = 'cerrado') = (cerrado_en IS NOT NULL))
);

-- Igual que en la migración 007, con una sola diferencia: el cierre anual (y su reapertura) registra asientos en
-- diciembre, que ya está cerrado. El servicio lo permite fijando erpia.cierre_anual = 'on' solo dentro de esa
-- transacción (set_config(..., true)); cualquier otro asiento en un período cerrado se sigue rechazando.
CREATE OR REPLACE FUNCTION asiento_al_insertar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.creado_en := now();
  IF COALESCE(current_setting('erpia.cierre_anual', true), '') <> 'on'
     AND EXISTS (SELECT 1 FROM periodos p WHERE p.tenant_id = NEW.tenant_id AND p.anio = extract(year FROM NEW.fecha)
                   AND p.mes = extract(month FROM NEW.fecha) AND p.estado = 'cerrado') THEN
    RAISE EXCEPTION 'El período %-% está cerrado', extract(year FROM NEW.fecha), lpad(extract(month FROM NEW.fecha)::text, 2, '0')
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

/* ----------------------------------------------------------------------------------------------- activo fijo */

-- Clases de activo con sus vidas útiles (la tributaria, de la tabla del SII) y el valor residual por defecto.
-- La semilla la crea el plan de cuentas de cada empresa (apps/api/src/contabilidad/plan.ts).
CREATE TABLE clases_activo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  vida_util_financiera_meses integer NOT NULL CHECK (vida_util_financiera_meses BETWEEN 1 AND 1200),
  vida_util_tributaria_meses integer NOT NULL CHECK (vida_util_tributaria_meses BETWEEN 1 AND 1200),
  -- Porcentaje del valor (10 = 10 %).
  valor_residual_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (valor_residual_pct >= 0 AND valor_residual_pct < 100),
  activa boolean NOT NULL DEFAULT true,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, codigo)
);

-- Una línea de compra es mercadería (producto), gasto (categoría) o activo fijo (clase): a lo más una de las tres.
ALTER TABLE compra_lineas
  ADD COLUMN clase_activo_id uuid,
  ADD CONSTRAINT compra_lineas_clase_activo_fk FOREIGN KEY (tenant_id, clase_activo_id) REFERENCES clases_activo (tenant_id, id),
  ADD CONSTRAINT compra_lineas_una_clasificacion CHECK (num_nonnulls(producto_id, categoria_gasto_id, clase_activo_id) <= 1);

CREATE TABLE activos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Correlativo AF-0001.
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20),
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 2 AND 200),
  clase_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  centro_costo_id uuid,
  fecha_alta date NOT NULL,
  -- Neto, en pesos.
  valor_compra bigint NOT NULL CHECK (valor_compra > 0),
  -- Origen: la línea de la compra que lo trajo (su asiento ya cargó el activo), o la cuenta de contrapartida del alta manual.
  compra_id uuid,
  linea smallint,
  contrapartida_cuenta_id uuid,
  metodo_tributario text NOT NULL DEFAULT 'normal' CHECK (metodo_tributario IN ('normal', 'acelerada', 'instantanea')),
  estado text NOT NULL DEFAULT 'en_uso' CHECK (estado IN ('en_uso', 'dado_de_baja')),
  fecha_baja date,
  motivo_baja text CHECK (length(motivo_baja) <= 300),
  asiento_alta_id uuid,
  asiento_baja_id uuid,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, codigo),
  FOREIGN KEY (tenant_id, clase_id) REFERENCES clases_activo (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, centro_costo_id) REFERENCES centros_costo (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id, linea) REFERENCES compra_lineas (tenant_id, compra_id, linea),
  FOREIGN KEY (tenant_id, contrapartida_cuenta_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_alta_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_baja_id) REFERENCES asientos (tenant_id, id),
  CHECK ((compra_id IS NULL) = (linea IS NULL)),
  CHECK (compra_id IS NOT NULL OR contrapartida_cuenta_id IS NOT NULL),
  CHECK ((estado = 'dado_de_baja') = (fecha_baja IS NOT NULL)),
  CHECK (fecha_baja IS NULL OR fecha_baja >= fecha_alta)
);
-- Un activo por línea de compra: la aceptación no lo duplica.
CREATE UNIQUE INDEX activos_compra_idx ON activos (tenant_id, compra_id, linea) WHERE compra_id IS NOT NULL;
CREATE INDEX activos_estado_idx ON activos (tenant_id, estado, clase_id);

-- Componentes del activo (IFRS): cada uno se deprecia con su vida útil y su valor residual. Siempre hay al menos uno, y
-- sus valores suman el valor del activo (lo controla el servicio).
CREATE TABLE activo_componentes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activo_id uuid NOT NULL,
  orden smallint NOT NULL DEFAULT 1,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 100),
  valor bigint NOT NULL CHECK (valor >= 0),
  vida_util_financiera_meses integer NOT NULL CHECK (vida_util_financiera_meses BETWEEN 1 AND 1200),
  valor_residual bigint NOT NULL DEFAULT 0 CHECK (valor_residual >= 0 AND valor_residual <= valor),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, activo_id) REFERENCES activos (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX activo_componentes_activo_idx ON activo_componentes (tenant_id, activo_id);

-- Depreciación de cada mes y libro: IFRS por componente; tributaria por el activo completo (sin componente).
CREATE TABLE depreciaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  activo_id uuid NOT NULL,
  componente_id uuid,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  libro text NOT NULL CHECK (libro IN ('ifrs', 'tributario')),
  monto bigint NOT NULL CHECK (monto >= 0),
  asiento_id uuid,
  creada_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, activo_id) REFERENCES activos (tenant_id, id),
  FOREIGN KEY (tenant_id, componente_id) REFERENCES activo_componentes (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  CHECK (libro = 'tributario' OR componente_id IS NOT NULL)
);
CREATE UNIQUE INDEX depreciaciones_unica_idx
  ON depreciaciones (tenant_id, activo_id, COALESCE(componente_id, '00000000-0000-0000-0000-000000000000'::uuid), periodo, libro);
CREATE INDEX depreciaciones_periodo_idx ON depreciaciones (tenant_id, periodo);

/* ----------------------------------------------------------------------------------------------- IFRS */

-- Políticas contables: cada cambio agrega una fila. La vigente en una fecha es la de mayor vigente_desde que no la
-- supere (y, con la misma fecha, la última registrada). Sin filas rige la política por defecto.
CREATE TABLE politicas_contables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vigente_desde date NOT NULL,
  norma text NOT NULL DEFAULT 'niif_pymes' CHECK (norma IN ('niif_pymes', 'niif_completas')),
  moneda_funcional text NOT NULL DEFAULT 'CLP' CHECK (moneda_funcional ~ '^[A-Z]{3}$'),
  presentacion_gastos text NOT NULL DEFAULT 'funcion' CHECK (presentacion_gastos IN ('funcion', 'naturaleza')),
  metodo_flujo text NOT NULL DEFAULT 'indirecto' CHECK (metodo_flujo IN ('indirecto', 'directo')),
  modelo_ppe text NOT NULL DEFAULT 'costo' CHECK (modelo_ppe IN ('costo', 'revaluacion')),
  formula_inventario text NOT NULL DEFAULT 'promedio_ponderado' CHECK (formula_inventario IN ('promedio_ponderado')),
  -- Porcentaje (25 = 25 %).
  tasa_impuesto_renta numeric(5, 2) NOT NULL CHECK (tasa_impuesto_renta BETWEEN 0 AND 100),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX politicas_contables_vigencia_idx ON politicas_contables (tenant_id, vigente_desde DESC, creado_en DESC);

-- Línea de los estados financieros de cada cuenta, cuando el contador la cambia. NULL: la línea por defecto
-- (mapeoPorDefecto en apps/api/src/contabilidad/eeff-lineas.ts). Las líneas son un catálogo fijo en el código.
CREATE TABLE mapeo_eeff (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_id uuid NOT NULL,
  linea_situacion text CHECK (length(linea_situacion) <= 60),
  linea_funcion text CHECK (length(linea_funcion) <= 60),
  linea_naturaleza text CHECK (length(linea_naturaleza) <= 60),
  actualizado_por uuid REFERENCES usuarios(id),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, cuenta_id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ejercicios', 'clases_activo', 'activos', 'activo_componentes', 'depreciaciones', 'politicas_contables', 'mapeo_eeff'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ejercicios, clases_activo TO erpia_app;
-- Los activos de una compra anulada (sin depreciación) se borran; los componentes se reemplazan al editarlos.
GRANT SELECT, INSERT, UPDATE, DELETE ON activos, activo_componentes, mapeo_eeff TO erpia_app;
-- Las filas de un mes cuyo asiento se reversó se reemplazan al volver a generarlo.
GRANT SELECT, INSERT, UPDATE, DELETE ON depreciaciones TO erpia_app;
GRANT SELECT, INSERT ON politicas_contables TO erpia_app;

/* ----------------------------------------------------------------------------------------------- roles existentes */

-- El rol Contador predeterminado de las empresas existentes recibe los permisos de activo fijo y de políticas.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET permisos = permisos || ARRAY['activos.gestionar', 'contabilidad.politicas']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('activos.gestionar' = ANY (permisos));
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
