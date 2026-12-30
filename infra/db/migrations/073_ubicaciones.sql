-- Ubicaciones dentro de una sucursal. Ver apps/api/src/stock/ubicaciones.ts y apps/api/src/ubicaciones.

ALTER TABLE sucursales ADD COLUMN usa_ubicaciones boolean NOT NULL DEFAULT false;

CREATE TABLE ubicaciones (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sucursal_id uuid NOT NULL,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 20 AND codigo = upper(codigo)),
  zona text CHECK (length(zona) <= 40),
  descripcion text CHECK (length(descripcion) <= 120),
  orden int NOT NULL DEFAULT 0,
  tipo text NOT NULL DEFAULT 'venta' CHECK (tipo IN ('venta', 'reserva', 'recepcion', 'danado')),
  activa boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sucursal_id, codigo),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE stock_ubicaciones (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ubicacion_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  lote_id uuid,
  cantidad numeric(14,3) NOT NULL CHECK (cantidad >= 0),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ubicacion_id) REFERENCES ubicaciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lote_id) REFERENCES lotes (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX stock_ubicaciones_uq ON stock_ubicaciones (tenant_id, ubicacion_id, producto_id, (COALESCE(lote_id, '00000000-0000-0000-0000-000000000000'::uuid)));
CREATE INDEX stock_ubicaciones_producto_idx ON stock_ubicaciones (tenant_id, sucursal_id, producto_id);

CREATE TABLE movimientos_ubicacion (
  id bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ubicacion_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  lote_id uuid,
  cantidad numeric(14,3) NOT NULL CHECK (cantidad <> 0),
  tipo text NOT NULL CHECK (tipo IN ('stock', 'mover', 'conteo')),
  movimiento_id bigint,
  operacion_id uuid,
  motivo text,
  usuario_id uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ubicacion_id) REFERENCES ubicaciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX movimientos_ubicacion_idx ON movimientos_ubicacion (tenant_id, ubicacion_id, id DESC);

-- La ubicación habitual de cada producto en cada sucursal, y cuánto reponer en ella.
CREATE TABLE producto_ubicaciones (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  ubicacion_id uuid NOT NULL,
  minimo numeric(14,3) CHECK (minimo >= 0),
  maximo numeric(14,3) CHECK (maximo >= 0),
  PRIMARY KEY (tenant_id, producto_id, sucursal_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ubicacion_id) REFERENCES ubicaciones (tenant_id, id) ON DELETE CASCADE
);

-- Mover y contar llevan un id de quien los pide: repetirlos no hace nada de nuevo.
CREATE TABLE operaciones_ubicacion (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('mover', 'contar')),
  resultado jsonb NOT NULL DEFAULT '{}',
  usuario_id uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id) ON DELETE CASCADE
);

-- Un número de serie puede estar en una ubicación; al salir de la sucursal o dejar de estar disponible, la pierde.
ALTER TABLE series ADD COLUMN ubicacion_id uuid, ADD FOREIGN KEY (tenant_id, ubicacion_id) REFERENCES ubicaciones (tenant_id, id);
CREATE FUNCTION serie_sin_ubicacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.estado <> 'disponible' OR NEW.sucursal_id IS DISTINCT FROM OLD.sucursal_id THEN NEW.ubicacion_id := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER series_ubicacion BEFORE UPDATE ON series FOR EACH ROW EXECUTE FUNCTION serie_sin_ubicacion();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ubicaciones', 'stock_ubicaciones', 'movimientos_ubicacion', 'producto_ubicaciones', 'operaciones_ubicacion'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    EXECUTE format($p$CREATE POLICY limite_sucursal ON %I AS RESTRICTIVE FOR SELECT
      USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]))$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON ubicaciones, operaciones_ubicacion TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON stock_ubicaciones, producto_ubicaciones TO erpia_app;
GRANT SELECT, INSERT ON movimientos_ubicacion TO erpia_app;
