-- Hito M2: traslados entre sucursales con mercadería en tránsito, y lotes con vencimiento (sale primero lo que vence
-- primero). Un producto sin control de lotes sigue igual.

/* ----------------------------------------------------------------------------------------------- lotes */

ALTER TABLE productos
  ADD COLUMN control_lotes boolean NOT NULL DEFAULT false,
  -- Con cuántos días de anticipación se avisa que un lote vence.
  ADD COLUMN dias_aviso_vencimiento smallint NOT NULL DEFAULT 30 CHECK (dias_aviso_vencimiento BETWEEN 1 AND 365),
  -- Para lo que se elabora: vencimiento por defecto del lote que sale de una orden de producción.
  ADD COLUMN vida_util_dias smallint CHECK (vida_util_dias BETWEEN 1 AND 3650);

CREATE TABLE lotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 40),
  vencimiento date,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, producto_id, codigo),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);
CREATE INDEX lotes_vencimiento_idx ON lotes (tenant_id, vencimiento) WHERE vencimiento IS NOT NULL;

-- Existencia de cada lote por sucursal. La suma de los lotes de un producto nunca supera su stock; la diferencia es
-- mercadería "sin lote" (la que había antes de activar el control, o la que se vendió sin estar ingresada).
CREATE TABLE stock_lotes (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lote_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  cantidad numeric(14, 3) NOT NULL DEFAULT 0 CHECK (cantidad >= 0),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lote_id, sucursal_id),
  FOREIGN KEY (tenant_id, lote_id) REFERENCES lotes (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE INDEX stock_lotes_producto_idx ON stock_lotes (tenant_id, producto_id, sucursal_id) WHERE cantidad > 0;

-- Libro de los lotes: la existencia de un lote en una sucursal es siempre la suma de sus filas aquí. Cada fila dice qué
-- lote tocó una fila del kardex (una venta puede sacar de varios; el kardex sigue teniendo una sola fila) o, sin fila del
-- kardex, es una asignación a mano: rotular mercadería que estaba sin lote, que no cambia el stock y lleva su motivo.
ALTER TABLE movimientos_stock ADD CONSTRAINT movimientos_stock_tenant_id_id_key UNIQUE (tenant_id, id);
CREATE TABLE movimientos_lote (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lote_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  movimiento_id bigint,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad <> 0),
  motivo text CHECK (length(motivo) BETWEEN 1 AND 200),
  usuario_id uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, movimiento_id) REFERENCES movimientos_stock (tenant_id, id),
  FOREIGN KEY (tenant_id, lote_id) REFERENCES lotes (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  CHECK (movimiento_id IS NOT NULL OR motivo IS NOT NULL)
);
CREATE UNIQUE INDEX movimientos_lote_movimiento_idx ON movimientos_lote (tenant_id, movimiento_id, lote_id) WHERE movimiento_id IS NOT NULL;
CREATE INDEX movimientos_lote_lote_idx ON movimientos_lote (tenant_id, lote_id, id);

-- El documento con que había salido lo que devuelve esta fila: así vuelve a los mismos lotes, sin reponer dos veces lo que
-- ya devolvió otra devolución.
ALTER TABLE movimientos_stock
  ADD COLUMN devuelve_tipo text,
  ADD COLUMN devuelve_id uuid,
  ADD CONSTRAINT movimientos_stock_devuelve_check CHECK ((devuelve_tipo IS NULL) = (devuelve_id IS NULL));
CREATE INDEX movimientos_stock_devuelve_idx ON movimientos_stock (tenant_id, devuelve_id) WHERE devuelve_id IS NOT NULL;
-- La salida diaria de cada producto (compras y traslados sugeridos, sobrante de un lote) lee los últimos 28 días.
CREATE INDEX movimientos_stock_fecha_idx ON movimientos_stock (tenant_id, creado_en);
-- La trazabilidad de un lote muestra la nota de crédito de cada devolución.
CREATE INDEX documentos_devolucion_idx ON documentos (tenant_id, devolucion_id) WHERE devolucion_id IS NOT NULL;

-- Lotes de la mercadería de una línea, [{codigo, vencimiento, cantidad}] en unidades del producto. Se guardan aquí porque
-- el stock entra después: al aceptar la compra o al costear la importación.
ALTER TABLE compra_lineas ADD COLUMN lotes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lotes) = 'array');

/* ----------------------------------------------------------------------------------------------- traslados */

-- borrador -> en_transito (sale del origen) -> recibido (entra al destino) o anulado (vuelve al origen).
-- Lo que falte al recibir entra al destino y sale como merma con su motivo, así el kardex y la contabilidad lo muestran.
CREATE TABLE traslados (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  origen_id uuid NOT NULL,
  destino_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'en_transito', 'recibido', 'anulado')),
  nota text CHECK (length(nota) <= 300),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  enviado_por uuid REFERENCES usuarios(id),
  enviado_en timestamptz,
  recibido_por uuid REFERENCES usuarios(id),
  recibido_en timestamptz,
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, origen_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, destino_id) REFERENCES sucursales (tenant_id, id),
  CHECK (origen_id <> destino_id),
  CHECK (estado NOT IN ('en_transito', 'recibido') OR enviado_en IS NOT NULL),
  CHECK ((estado = 'recibido') = (recibido_en IS NOT NULL)),
  CHECK ((estado = 'anulado') = (anulado_en IS NOT NULL))
);
CREATE INDEX traslados_estado_idx ON traslados (tenant_id, estado, creado_en DESC);

-- `costo_unitario` es el costo promedio al salir: con ese mismo costo entra al destino.
CREATE TABLE traslado_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  traslado_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  recibida numeric(14, 3) CHECK (recibida >= 0),
  costo_unitario numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_unitario >= 0),
  motivo_diferencia text CHECK (length(motivo_diferencia) <= 200),
  PRIMARY KEY (tenant_id, traslado_id, linea),
  UNIQUE (tenant_id, traslado_id, producto_id),
  FOREIGN KEY (tenant_id, traslado_id) REFERENCES traslados (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  CHECK (recibida IS NULL OR recibida <= cantidad)
);
CREATE INDEX traslado_lineas_producto_idx ON traslado_lineas (tenant_id, producto_id);

ALTER TABLE movimientos_stock DROP CONSTRAINT movimientos_stock_tipo_check;
ALTER TABLE movimientos_stock ADD CONSTRAINT movimientos_stock_tipo_check CHECK (tipo IN (
  'inicial', 'ingreso', 'ajuste', 'merma', 'venta', 'devolucion', 'produccion_consumo', 'produccion_ingreso', 'traslado_salida', 'traslado_entrada'
));

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lotes', 'stock_lotes', 'movimientos_lote', 'traslados', 'traslado_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON lotes, stock_lotes, traslados TO erpia_app;
-- El libro de los lotes es histórico, como el kardex: no se edita ni se borra.
GRANT SELECT, INSERT ON movimientos_lote TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE movimientos_lote_id_seq TO erpia_app;
-- Las líneas de un traslado en borrador se reemplazan completas.
GRANT SELECT, INSERT, UPDATE, DELETE ON traslado_lineas TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

UPDATE roles SET permisos = permisos || ARRAY['stock.trasladar']
 WHERE predeterminado AND NOT es_dueno AND nombre IN ('Encargado', 'Bodega') AND NOT ('stock.trasladar' = ANY (permisos));
