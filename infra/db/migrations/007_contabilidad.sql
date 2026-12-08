-- Hito C2: núcleo contable. Plan de cuentas, determinación de cuentas, centros de costo y dimensiones, períodos,
-- asientos con sus líneas (libro IFRS y tributario) y asientos recurrentes. La base de datos verifica que cada asiento
-- cuadre, que no entre en un período cerrado y que el libro no se edite ni se borre.

CREATE TABLE cuentas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Código jerárquico: 1, 1.1, 1.1.01, 1.1.01.001.
  codigo text NOT NULL CHECK (codigo ~ '^[0-9]+(\.[0-9]+)*$' AND length(codigo) <= 30),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 100),
  tipo text NOT NULL CHECK (tipo IN ('activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto')),
  padre_id uuid,
  nivel smallint NOT NULL CHECK (nivel BETWEEN 1 AND 8),
  -- Solo las cuentas imputables reciben líneas de asiento; las demás agrupan.
  imputable boolean NOT NULL DEFAULT false,
  exige_auxiliar text CHECK (exige_auxiliar IN ('cliente', 'proveedor', 'banco')),
  exige_centro_costo boolean NOT NULL DEFAULT false,
  activa boolean NOT NULL DEFAULT true,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, codigo),
  FOREIGN KEY (tenant_id, padre_id) REFERENCES cuentas (tenant_id, id)
);

-- Qué cuenta usa cada asiento automático. La fila sin referencia es la cuenta por defecto de la clave; las filas con
-- referencia (una categoría de productos o de gasto) la reemplazan para esa categoría.
CREATE TABLE determinacion_cuentas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  clave text NOT NULL CHECK (length(clave) BETWEEN 2 AND 60),
  referencia_id uuid,
  cuenta_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id)
);
CREATE UNIQUE INDEX determinacion_cuentas_clave_idx
  ON determinacion_cuentas (tenant_id, clave, COALESCE(referencia_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE centros_costo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  sucursal_id uuid,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, codigo),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
-- Cada sucursal tiene a lo más un centro de costo propio.
CREATE UNIQUE INDEX centros_costo_sucursal_idx ON centros_costo (tenant_id, sucursal_id) WHERE sucursal_id IS NOT NULL;

-- Dimensiones libres (proyecto, canal, evento...) con sus valores.
CREATE TABLE dimensiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 60),
  activa boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX dimensiones_nombre_idx ON dimensiones (tenant_id, lower(nombre));

CREATE TABLE dimension_valores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  dimension_id uuid NOT NULL,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  activo boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dimension_id, codigo),
  FOREIGN KEY (tenant_id, dimension_id) REFERENCES dimensiones (tenant_id, id)
);

-- Un período que no tiene fila está abierto: la fila se crea con el primer asiento del mes o al cerrarlo.
CREATE TABLE periodos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  mes smallint NOT NULL CHECK (mes BETWEEN 1 AND 12),
  estado text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'cerrado')),
  cerrado_por uuid REFERENCES usuarios(id),
  cerrado_en timestamptz,
  PRIMARY KEY (tenant_id, anio, mes)
);

CREATE TABLE asientos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  anio smallint NOT NULL,
  -- Correlativo por empresa y año.
  numero integer NOT NULL CHECK (numero > 0),
  fecha date NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('apertura', 'automatico', 'manual', 'recurrente', 'reversa', 'ajuste', 'cierre')),
  -- Hecho que lo originó (turno, venta, devolucion, movimiento_caja, movimiento_stock, compra, recepcion, pago_proveedor...).
  origen text CHECK (length(origen) <= 40),
  origen_id text CHECK (length(origen_id) <= 80),
  glosa text NOT NULL CHECK (length(glosa) BETWEEN 1 AND 300),
  -- Suma del debe.
  total bigint NOT NULL CHECK (total >= 0),
  reversa_de uuid,
  reversado_por uuid,
  -- false cuando se reversó.
  vigente boolean NOT NULL DEFAULT true,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, anio, numero),
  CHECK (anio = extract(year FROM fecha)),
  FOREIGN KEY (tenant_id, reversa_de) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, reversado_por) REFERENCES asientos (tenant_id, id)
);
CREATE INDEX asientos_fecha_idx ON asientos (tenant_id, fecha DESC, numero DESC);
-- Un hecho no se contabiliza dos veces (sus reversas no cuentan).
CREATE UNIQUE INDEX asientos_origen_idx ON asientos (tenant_id, origen, origen_id) WHERE vigente AND origen IS NOT NULL AND tipo <> 'reversa';
CREATE INDEX asientos_origen_busqueda_idx ON asientos (tenant_id, origen, origen_id);

CREATE TABLE asiento_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  asiento_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  cuenta_id uuid NOT NULL,
  debe bigint NOT NULL DEFAULT 0,
  haber bigint NOT NULL DEFAULT 0,
  -- ambos: vale para el libro IFRS y el tributario; ifrs o tributario: solo para ese libro.
  libro text NOT NULL DEFAULT 'ambos' CHECK (libro IN ('ambos', 'ifrs', 'tributario')),
  centro_costo_id uuid,
  -- {dimensionId: valorId}
  dimensiones jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(dimensiones) = 'object'),
  auxiliar_tipo text CHECK (auxiliar_tipo IN ('cliente', 'proveedor', 'banco')),
  auxiliar_id uuid,
  glosa text CHECK (length(glosa) <= 300),
  PRIMARY KEY (tenant_id, asiento_id, linea),
  CHECK (debe >= 0 AND haber >= 0 AND (debe > 0) <> (haber > 0)),
  CHECK ((auxiliar_tipo IS NULL) = (auxiliar_id IS NULL)),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, centro_costo_id) REFERENCES centros_costo (tenant_id, id)
);
CREATE INDEX asiento_lineas_cuenta_idx ON asiento_lineas (tenant_id, cuenta_id);
CREATE INDEX asiento_lineas_auxiliar_idx ON asiento_lineas (tenant_id, auxiliar_id) WHERE auxiliar_id IS NOT NULL;

CREATE TABLE asientos_recurrentes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  glosa text NOT NULL CHECK (length(glosa) BETWEEN 1 AND 300),
  dia_mes smallint NOT NULL CHECK (dia_mes BETWEEN 1 AND 28),
  desde date NOT NULL,
  hasta date,
  -- Fecha del próximo asiento que se generará.
  proximo date NOT NULL,
  -- Mismas líneas que un asiento manual: [{cuentaId, debe, haber, libro, centroCostoId, dimensiones, auxiliarTipo, auxiliarId, glosa}]
  lineas jsonb NOT NULL CHECK (jsonb_typeof(lineas) = 'array'),
  activo boolean NOT NULL DEFAULT true,
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (hasta IS NULL OR hasta >= desde)
);

-- Los retiros de caja que genera una devolución en efectivo ya quedan en el asiento de la devolución.
ALTER TABLE movimientos_caja ADD COLUMN devolucion_id uuid;

/* ----------------------------------------------------------------------------------------------- reglas del libro */

-- Cada asiento cuadra en el libro IFRS (líneas ambos + ifrs) y en el tributario (ambos + tributario), y tiene líneas.
-- Se revisa al confirmar la transacción, cuando ya están todas las líneas.
CREATE FUNCTION revisar_cuadre(v_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_lineas integer;
  v_ifrs bigint;
  v_trib bigint;
BEGIN
  SELECT count(*),
         COALESCE(sum(debe - haber) FILTER (WHERE libro IN ('ambos', 'ifrs')), 0),
         COALESCE(sum(debe - haber) FILTER (WHERE libro IN ('ambos', 'tributario')), 0)
    INTO v_lineas, v_ifrs, v_trib
    FROM asiento_lineas WHERE asiento_id = v_id;
  IF v_lineas = 0 THEN
    RAISE EXCEPTION 'El asiento % no tiene líneas', v_id USING ERRCODE = '23514';
  END IF;
  IF v_ifrs <> 0 OR v_trib <> 0 THEN
    RAISE EXCEPTION 'El asiento % no cuadra (diferencia IFRS %, tributaria %)', v_id, v_ifrs, v_trib USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION verificar_asiento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM revisar_cuadre(NEW.id);
  RETURN NULL;
END $$;

CREATE FUNCTION verificar_asiento_de_linea() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM revisar_cuadre(NEW.asiento_id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER asientos_cuadran AFTER INSERT ON asientos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_asiento();
CREATE CONSTRAINT TRIGGER asiento_lineas_cuadran AFTER INSERT ON asiento_lineas
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_asiento_de_linea();

-- Un asiento no entra en un período cerrado. creado_en lo fija la base: así las líneas solo se agregan en la misma
-- transacción que creó el asiento.
CREATE FUNCTION asiento_al_insertar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.creado_en := now();
  IF EXISTS (SELECT 1 FROM periodos p WHERE p.tenant_id = NEW.tenant_id AND p.anio = extract(year FROM NEW.fecha)
               AND p.mes = extract(month FROM NEW.fecha) AND p.estado = 'cerrado') THEN
    RAISE EXCEPTION 'El período %-% está cerrado', extract(year FROM NEW.fecha), lpad(extract(month FROM NEW.fecha)::text, 2, '0')
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asientos_periodo BEFORE INSERT ON asientos FOR EACH ROW EXECUTE FUNCTION asiento_al_insertar();

CREATE FUNCTION linea_al_insertar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM asientos a WHERE a.id = NEW.asiento_id AND a.creado_en = now()) THEN
    RAISE EXCEPTION 'Las líneas de un asiento registrado no se pueden cambiar' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asiento_lineas_mismo_asiento BEFORE INSERT ON asiento_lineas FOR EACH ROW EXECUTE FUNCTION linea_al_insertar();

-- El libro es inmutable: un asiento se corrige con su reversa. Solo cambian vigente y reversado_por (al reversarlo).
-- Borrar se permite únicamente cuando se elimina la empresa completa (cascada desde tenants).
CREATE FUNCTION libro_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Los asientos contables no se borran: se reversan' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'asiento_lineas' THEN
    RAISE EXCEPTION 'Las líneas de un asiento no se modifican: reversa el asiento' USING ERRCODE = '23514';
  END IF;
  IF (to_jsonb(NEW) - 'vigente' - 'reversado_por') IS DISTINCT FROM (to_jsonb(OLD) - 'vigente' - 'reversado_por') THEN
    RAISE EXCEPTION 'Un asiento registrado no se modifica: reversa el asiento' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asientos_inmutables BEFORE UPDATE OR DELETE ON asientos FOR EACH ROW EXECUTE FUNCTION libro_inmutable();
CREATE TRIGGER asiento_lineas_inmutables BEFORE UPDATE OR DELETE ON asiento_lineas FOR EACH ROW EXECUTE FUNCTION libro_inmutable();

/* ----------------------------------------------------------------------------------------------- datos existentes */

-- Retiros de caja de devoluciones en efectivo ya registradas (los registra la devolución con este motivo).
ALTER TABLE movimientos_caja NO FORCE ROW LEVEL SECURITY;
UPDATE movimientos_caja m SET devolucion_id = d.id
  FROM devoluciones d JOIN ventas v ON v.id = d.venta_id
 WHERE m.devolucion_id IS NULL AND m.tipo = 'retiro' AND d.turno_id = m.turno_id AND d.medio = 'efectivo'
   AND m.motivo = 'Devolución venta ' || v.numero;
ALTER TABLE movimientos_caja FORCE ROW LEVEL SECURITY;

-- El rol Contador predeterminado de las empresas existentes recibe los permisos de contabilidad (menos reabrir).
-- El plan de cuentas de esas empresas se crea la primera vez que contabilizan o consultan contabilidad.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET permisos = permisos || ARRAY['contabilidad.ver', 'contabilidad.asientos', 'contabilidad.configurar', 'contabilidad.cerrar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('contabilidad.ver' = ANY (permisos));
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cuentas', 'determinacion_cuentas', 'centros_costo', 'dimensiones', 'dimension_valores', 'periodos', 'asientos', 'asiento_lineas',
    'asientos_recurrentes'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON cuentas, centros_costo, dimensiones, dimension_valores, periodos, asientos, asientos_recurrentes TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON determinacion_cuentas TO erpia_app;
GRANT SELECT, INSERT ON asiento_lineas TO erpia_app;
