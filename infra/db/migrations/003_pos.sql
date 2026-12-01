-- ERP-IA, hito 2: turnos de caja, ventas, líneas y pagos.
-- Las ventas todavía no emiten documento tributario: eso llega en el hito 3 con API_SII.

-- Configuración del POS por empresa.
ALTER TABLE tenants
  ADD COLUMN tope_descuento numeric(5, 2) NOT NULL DEFAULT 10 CHECK (tope_descuento BETWEEN 0 AND 100),
  ADD COLUMN formato_balanza text NOT NULL DEFAULT 'peso' CHECK (formato_balanza IN ('peso', 'precio'));

-- Necesaria para que turnos y ventas apunten a cajas de su misma empresa.
ALTER TABLE cajas ADD CONSTRAINT cajas_tenant_id_unico UNIQUE (tenant_id, id);

-- Numeración correlativa por empresa (ventas: 1, 2, 3...). La fila se bloquea al tomar el siguiente número.
CREATE TABLE correlativos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  valor bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, nombre)
);

CREATE TABLE turnos_caja (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  caja_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'cerrado')),
  fondo_inicial bigint NOT NULL CHECK (fondo_inicial >= 0),
  abierto_por uuid NOT NULL REFERENCES usuarios(id),
  abierto_en timestamptz NOT NULL DEFAULT now(),
  cerrado_por uuid REFERENCES usuarios(id),
  cerrado_en timestamptz,
  -- Por medio de pago: lo que contó el cajero, lo que esperaba el sistema y la diferencia.
  declarado jsonb,
  esperado jsonb,
  diferencia bigint,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, caja_id) REFERENCES cajas (tenant_id, id),
  CHECK ((estado = 'cerrado') = (cerrado_en IS NOT NULL))
);
-- Una caja tiene a lo más un turno abierto.
CREATE UNIQUE INDEX turnos_caja_abierto_idx ON turnos_caja (tenant_id, caja_id) WHERE estado = 'abierto';

-- Ingresos y retiros de efectivo durante el turno. Solo se agregan filas.
CREATE TABLE movimientos_caja (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  turno_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('ingreso', 'retiro')),
  monto bigint NOT NULL CHECK (monto > 0),
  motivo text NOT NULL,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, turno_id) REFERENCES turnos_caja (tenant_id, id)
);
CREATE INDEX movimientos_caja_turno_idx ON movimientos_caja (tenant_id, turno_id);

-- El id lo genera el POS (UUID): reintentar el envío de una venta nunca la duplica.
CREATE TABLE ventas (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  caja_id uuid NOT NULL,
  turno_id uuid NOT NULL,
  vendedor_id uuid NOT NULL REFERENCES usuarios(id),
  tipo_documento text NOT NULL DEFAULT 'boleta' CHECK (tipo_documento IN ('boleta', 'factura')),
  estado text NOT NULL DEFAULT 'pagada' CHECK (estado IN ('pagada', 'anulada')),
  descuento bigint NOT NULL DEFAULT 0,
  neto bigint NOT NULL,
  exento bigint NOT NULL,
  iva bigint NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  -- Redondeo del efectivo (Ley 20.956): entre -5 y +4. La boleta mantiene el total exacto.
  redondeo integer NOT NULL DEFAULT 0 CHECK (redondeo BETWEEN -5 AND 4),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, caja_id) REFERENCES cajas (tenant_id, id),
  FOREIGN KEY (tenant_id, turno_id) REFERENCES turnos_caja (tenant_id, id)
);
CREATE INDEX ventas_turno_idx ON ventas (tenant_id, turno_id);
CREATE INDEX ventas_fecha_idx ON ventas (tenant_id, creada_en DESC);

CREATE TABLE venta_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  linea smallint NOT NULL,
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  precio_unitario bigint NOT NULL CHECK (precio_unitario >= 0),
  descuento_porcentaje numeric(5, 2) NOT NULL DEFAULT 0,
  descuento bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL,
  exento boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, venta_id, linea),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

CREATE TABLE pagos (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  medio text NOT NULL CHECK (medio IN ('efectivo', 'debito', 'credito', 'transferencia')),
  -- Lo que se cobra con este medio (en efectivo, ya redondeado).
  monto bigint NOT NULL CHECK (monto > 0),
  recibido bigint,
  vuelto bigint,
  referencia text,
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  CHECK (medio = 'efectivo' OR (recibido IS NULL AND vuelto IS NULL)),
  CHECK (recibido IS NULL OR recibido >= monto)
);
CREATE INDEX pagos_venta_idx ON pagos (tenant_id, venta_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['correlativos', 'turnos_caja', 'movimientos_caja', 'ventas', 'venta_lineas', 'pagos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON correlativos, turnos_caja, ventas TO erpia_app;
GRANT SELECT, INSERT ON movimientos_caja, venta_lineas, pagos TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE movimientos_caja_id_seq, pagos_id_seq TO erpia_app;
