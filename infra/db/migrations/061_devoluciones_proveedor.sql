-- Devolución de mercadería a un proveedor: sale del stock al costo promedio del momento y queda por acreditar hasta que
-- llega su nota de crédito o se cierra sin ella. Puede llevar una guía de despacho electrónica (indicador de traslado 7).
-- Ver apps/api/src/devoluciones-proveedor.

/* ----------------------------------------------------------------------------------------------- kardex */

ALTER TABLE movimientos_stock DROP CONSTRAINT movimientos_stock_tipo_check;
ALTER TABLE movimientos_stock ADD CONSTRAINT movimientos_stock_tipo_check CHECK (tipo IN (
  'inicial', 'ingreso', 'ajuste', 'merma', 'venta', 'devolucion', 'produccion_consumo', 'produccion_ingreso', 'traslado_salida', 'traslado_entrada', 'devolucion_proveedor'
));
ALTER TABLE movimientos_serie DROP CONSTRAINT movimientos_serie_tipo_check;
ALTER TABLE movimientos_serie ADD CONSTRAINT movimientos_serie_tipo_check
  CHECK (tipo IN ('ingreso', 'venta', 'devolucion', 'baja', 'alta', 'traslado', 'entrega', 'devolucion_proveedor'));

/* ----------------------------------------------------------------------------------------------- devoluciones */

-- emitida -> acreditada (las notas de crédito cubrieron todo) o cerrada (el proveedor no la va a emitir) o anulada.
CREATE TABLE devoluciones_proveedor (
  -- Lo genera la pantalla: reenviar no duplica.
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  fecha date NOT NULL,
  proveedor_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  -- La compra de donde viene la mercadería, si se sabe: limita cuánto se puede devolver.
  compra_id uuid,
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 3 AND 300),
  nota text CHECK (length(nota) <= 300),
  estado text NOT NULL DEFAULT 'emitida' CHECK (estado IN ('emitida', 'acreditada', 'cerrada', 'anulada')),
  -- La suma de sus líneas: lo que cargó su asiento.
  costo bigint NOT NULL DEFAULT 0 CHECK (costo >= 0),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  cerrada_por uuid REFERENCES usuarios(id),
  cerrada_en timestamptz,
  motivo_cierre text CHECK (length(motivo_cierre) <= 300),
  anulada_por uuid REFERENCES usuarios(id),
  anulada_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id),
  CHECK ((estado = 'cerrada') = (cerrada_en IS NOT NULL)),
  CHECK ((estado = 'anulada') = (anulada_en IS NOT NULL))
);
CREATE INDEX devoluciones_proveedor_fecha_idx ON devoluciones_proveedor (tenant_id, fecha DESC, numero DESC);
CREATE INDEX devoluciones_proveedor_proveedor_idx ON devoluciones_proveedor (tenant_id, proveedor_id) WHERE estado = 'emitida';
CREATE INDEX devoluciones_proveedor_compra_idx ON devoluciones_proveedor (tenant_id, compra_id) WHERE compra_id IS NOT NULL;

-- Los productos van en su unidad base, una línea por producto. Los lotes con que salió están en el kardex.
CREATE TABLE devolucion_proveedor_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  devolucion_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  -- El costo promedio al salir, y su valor en pesos.
  costo_unitario numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_unitario >= 0),
  costo bigint NOT NULL DEFAULT 0 CHECK (costo >= 0),
  series text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, devolucion_id, linea),
  UNIQUE (tenant_id, devolucion_id, producto_id),
  FOREIGN KEY (tenant_id, devolucion_id) REFERENCES devoluciones_proveedor (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- notas de crédito */

-- La devolución que acredita una nota de crédito.
ALTER TABLE compras
  ADD COLUMN devolucion_proveedor_id uuid,
  ADD CONSTRAINT compras_devolucion_check CHECK (devolucion_proveedor_id IS NULL OR tipo = 'nota_credito'),
  ADD CONSTRAINT compras_devolucion_fk FOREIGN KEY (tenant_id, devolucion_proveedor_id) REFERENCES devoluciones_proveedor (tenant_id, id);
CREATE INDEX compras_devolucion_idx ON compras (tenant_id, devolucion_proveedor_id) WHERE devolucion_proveedor_id IS NOT NULL;

-- Cuánto de cada línea acreditó cada nota. Vale mientras la nota esté aceptada: si se anula, vuelve a estar pendiente.
CREATE TABLE devolucion_proveedor_creditos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  compra_id uuid NOT NULL,
  devolucion_id uuid NOT NULL,
  linea smallint NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  costo bigint NOT NULL CHECK (costo >= 0),
  PRIMARY KEY (tenant_id, compra_id, linea),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id),
  FOREIGN KEY (tenant_id, devolucion_id, linea) REFERENCES devolucion_proveedor_lineas (tenant_id, devolucion_id, linea)
);
CREATE INDEX devolucion_proveedor_creditos_devolucion_idx ON devolucion_proveedor_creditos (tenant_id, devolucion_id);

/* ----------------------------------------------------------------------------------------------- guías de despacho */

-- tipo 'devolucion': la mercadería vuelve a un proveedor (IndTraslado 7). No se factura.
ALTER TABLE despachos
  DROP CONSTRAINT despachos_tipo_check,
  ADD COLUMN devolucion_proveedor_id uuid,
  ADD CONSTRAINT despachos_tipo_check CHECK (tipo IN ('venta', 'traslado', 'devolucion')),
  ADD CONSTRAINT despachos_devolucion_check CHECK ((tipo = 'devolucion') = (devolucion_proveedor_id IS NOT NULL)),
  ADD CONSTRAINT despachos_devolucion_fk FOREIGN KEY (tenant_id, devolucion_proveedor_id) REFERENCES devoluciones_proveedor (tenant_id, id);
CREATE UNIQUE INDEX despachos_devolucion_idx ON despachos (tenant_id, devolucion_proveedor_id) WHERE devolucion_proveedor_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['devoluciones_proveedor', 'devolucion_proveedor_lineas', 'devolucion_proveedor_creditos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON devoluciones_proveedor TO erpia_app;
GRANT SELECT, INSERT ON devolucion_proveedor_lineas, devolucion_proveedor_creditos TO erpia_app;
