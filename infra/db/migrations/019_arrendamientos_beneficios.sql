-- Hito C9.3 (parte A): arrendamientos con derecho de uso (NIIF 16; NIIF para las pymes sección 20) e indemnización por
-- años de servicio (NIC 19; sección 28). Sus asientos los arma el ajuste IFRS del mes (tipos 'arrendamientos' e
-- 'indemnizacion'), solo en el libro IFRS: el tributario sigue igual. Todas las reglas quedan por validar con el
-- contador. Sin datos nuevos, nada cambia.

/* ----------------------------------------------------------------------------------------------- arrendamientos */

-- `plazo_meses` incluye las renovaciones razonablemente ciertas. `cuota` es mensual, en la moneda del contrato.
-- `tasa_anual`: tasa incremental de endeudamiento (%). `costos_directos` (pesos) suman al derecho de uso.
-- `fecha_reconocimiento`: por defecto `fecha_inicio`; en contratos que venían de antes, el día desde el que se reconoce
-- (con las cuotas que quedan). `tratamiento = 'gasto'`: solo queda registrado para la nota, sin asientos.
-- `cuenta_gasto_id`: la cuenta donde se registra hoy la cuota de arriendo en los dos libros.
CREATE TABLE arrendamientos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Correlativo AR-0001.
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20),
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 2 AND 200),
  tipo text NOT NULL CHECK (tipo IN ('local', 'bodega', 'vehiculo', 'equipo', 'otro')),
  proveedor_id uuid,
  sucursal_id uuid,
  centro_costo_id uuid,
  fecha_inicio date NOT NULL,
  plazo_meses smallint NOT NULL CHECK (plazo_meses BETWEEN 1 AND 600),
  moneda text NOT NULL CHECK (moneda IN ('CLP', 'UF', 'USD')),
  cuota numeric(18, 4) NOT NULL CHECK (cuota > 0),
  pago_al_inicio boolean NOT NULL DEFAULT false,
  tasa_anual numeric(8, 4) NOT NULL CHECK (tasa_anual > 0 AND tasa_anual < 100),
  costos_directos bigint NOT NULL DEFAULT 0 CHECK (costos_directos >= 0),
  fecha_reconocimiento date NOT NULL,
  tratamiento text NOT NULL CHECK (tratamiento IN ('derecho_uso', 'gasto')),
  cuenta_gasto_id uuid NOT NULL,
  opciones text CHECK (length(opciones) <= 500),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'terminado')),
  fecha_termino date,
  motivo_termino text CHECK (length(motivo_termino) <= 300),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, codigo),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, centro_costo_id) REFERENCES centros_costo (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_gasto_id) REFERENCES cuentas (tenant_id, id),
  CHECK (fecha_reconocimiento >= fecha_inicio),
  CHECK ((estado = 'terminado') = (fecha_termino IS NOT NULL)),
  CHECK (fecha_termino IS NULL OR fecha_termino >= fecha_reconocimiento)
);

-- Lo que registró cada asiento del ajuste mensual por contrato (pesos, movimientos del asiento). Lo ya registrado es la
-- suma de las filas cuyo asiento sigue vigente: si se reversa el ajuste de un mes, deja de contar.
CREATE TABLE arrendamiento_ajustes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  arrendamiento_id uuid NOT NULL,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  asiento_id uuid NOT NULL,
  derecho_uso bigint NOT NULL DEFAULT 0,
  pasivo_inicial bigint NOT NULL DEFAULT 0,
  depreciacion bigint NOT NULL DEFAULT 0,
  interes bigint NOT NULL DEFAULT 0,
  reajuste bigint NOT NULL DEFAULT 0,
  cuota bigint NOT NULL DEFAULT 0,
  baja_derecho_uso bigint NOT NULL DEFAULT 0,
  baja_depreciacion bigint NOT NULL DEFAULT 0,
  baja_pasivo bigint NOT NULL DEFAULT 0,
  termino bigint NOT NULL DEFAULT 0,
  reclasificacion bigint NOT NULL DEFAULT 0,
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, arrendamiento_id) REFERENCES arrendamientos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id)
);
CREATE INDEX arrendamiento_ajustes_contrato_idx ON arrendamiento_ajustes (tenant_id, arrendamiento_id, periodo);

/* ----------------------------------------------------------------------------------------------- indemnización */

-- Historial de supuestos actuariales (porcentajes anuales). Sin filas: 5 % de tasa, 10 % de rotación, 2 % de
-- crecimiento salarial y retiro a los 65 años.
CREATE TABLE indemnizacion_supuestos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vigente_desde date NOT NULL,
  tasa_descuento numeric(7, 4) NOT NULL CHECK (tasa_descuento >= 0 AND tasa_descuento < 100),
  rotacion numeric(7, 4) NOT NULL CHECK (rotacion > 0 AND rotacion <= 100),
  crecimiento_salarial numeric(7, 4) NOT NULL CHECK (crecimiento_salarial >= 0 AND crecimiento_salarial < 100),
  edad_retiro smallint NOT NULL DEFAULT 65 CHECK (edad_retiro BETWEEN 40 AND 90),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX indemnizacion_supuestos_vigencia_idx ON indemnizacion_supuestos (tenant_id, vigente_desde);

-- Trabajadores con indemnización (se ingresan a mano hasta que RRHH se integre). `tipo`: pactada a todo evento, o la
-- legal por desvinculación con su `probabilidad` (%). `tope_anios` null: sin tope; `tope_uf`: tope de la remuneración
-- en UF. Desde el mes de `fecha_retiro` sale del cálculo.
CREATE TABLE indemnizacion_trabajadores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 100),
  rut text CHECK (length(rut) <= 12),
  fecha_ingreso date NOT NULL,
  fecha_nacimiento date,
  remuneracion bigint NOT NULL CHECK (remuneracion > 0),
  tipo text NOT NULL CHECK (tipo IN ('todo_evento', 'legal')),
  probabilidad numeric(7, 4) NOT NULL CHECK (probabilidad BETWEEN 0 AND 100),
  tope_anios numeric(6, 2) CHECK (tope_anios > 0),
  tope_uf numeric(10, 4) CHECK (tope_uf > 0),
  fecha_retiro date,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (tipo = 'legal' OR probabilidad = 100),
  CHECK (fecha_nacimiento IS NULL OR fecha_nacimiento < fecha_ingreso),
  CHECK (fecha_retiro IS NULL OR fecha_retiro >= fecha_ingreso)
);

-- Foto de cada ajuste de indemnización registrado (qué trabajadores entraron y con qué obligación).
CREATE TABLE indemnizacion_ajustes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  asiento_id uuid NOT NULL,
  trabajadores uuid[] NOT NULL DEFAULT '{}',
  detalle jsonb NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['arrendamientos', 'arrendamiento_ajustes', 'indemnizacion_supuestos', 'indemnizacion_trabajadores', 'indemnizacion_ajustes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON arrendamientos, arrendamiento_ajustes, indemnizacion_supuestos, indemnizacion_trabajadores, indemnizacion_ajustes TO erpia_app;
