-- Números de serie y garantía: cada unidad de un producto con control de series se sigue por su número, desde que entra
-- hasta que se vende, y al venderla empieza a correr su garantía. Un producto sin el control sigue igual.

ALTER TABLE productos
  ADD COLUMN control_series boolean NOT NULL DEFAULT false,
  -- Garantía que da la empresa, desde la fecha de la venta. Nulo: no se indica.
  ADD COLUMN garantia_meses smallint CHECK (garantia_meses BETWEEN 1 AND 240);

-- Los números entregados en la línea, como quedan en el comprobante y en el documento, aunque después se devuelvan.
ALTER TABLE venta_lineas ADD COLUMN series text[] NOT NULL DEFAULT '{}';
-- Se pueden anotar después: la factura de un pedido o una venta subida sin conexión pueden llegar sin sus números.
GRANT UPDATE (series) ON venta_lineas TO erpia_app;

-- La serie no lleva el stock: lo lleva el kardex. Las disponibles de una sucursal deberían ser iguales a su stock; la
-- diferencia se muestra en la ficha del producto (mercadería sin número, o números que hay que dar de baja o mover).
CREATE TABLE series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  numero text NOT NULL CHECK (length(numero) BETWEEN 1 AND 60 AND numero = upper(numero)),
  estado text NOT NULL DEFAULT 'disponible' CHECK (estado IN ('disponible', 'vendida', 'baja')),
  -- Dónde está, o desde dónde se vendió.
  sucursal_id uuid NOT NULL,
  venta_id uuid,
  venta_linea smallint,
  vendida_el date,
  garantia_hasta date,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, producto_id, numero),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  CHECK ((estado = 'vendida') = (venta_id IS NOT NULL)),
  CHECK ((venta_id IS NULL) = (venta_linea IS NULL) AND (venta_id IS NULL) = (vendida_el IS NULL)),
  CHECK (garantia_hasta IS NULL OR venta_id IS NOT NULL)
);
CREATE INDEX series_numero_idx ON series (tenant_id, numero text_pattern_ops);
CREATE INDEX series_venta_idx ON series (tenant_id, venta_id) WHERE venta_id IS NOT NULL;
CREATE INDEX series_disponibles_idx ON series (tenant_id, producto_id, sucursal_id) WHERE estado = 'disponible';

-- La historia de cada número. Es histórica: no se edita ni se borra.
CREATE TABLE movimientos_serie (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  serie_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('ingreso', 'venta', 'devolucion', 'baja', 'alta', 'traslado')),
  sucursal_id uuid NOT NULL,
  venta_id uuid,
  devolucion_id uuid,
  motivo text CHECK (length(motivo) <= 200),
  usuario_id uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, serie_id) REFERENCES series (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, devolucion_id) REFERENCES devoluciones (tenant_id, id)
);
CREATE INDEX movimientos_serie_serie_idx ON movimientos_serie (tenant_id, serie_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['series', 'movimientos_serie'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON series TO erpia_app;
GRANT SELECT, INSERT ON movimientos_serie TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE movimientos_serie_id_seq TO erpia_app;
