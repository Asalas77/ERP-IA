-- Garantías de envases retornables. Por defecto el envase se vende como un producto, con IVA: el artículo 28 del reglamento de
-- la ley del IVA incluye los depósitos en el precio, salvo para los fabricantes de cervezas, jugos, aguas minerales y bebidas,
-- o con autorización del SII. La empresa que puede excluirlos lo activa, y entonces la garantía se cobra fuera del documento.
ALTER TABLE tenants ADD COLUMN garantia_envases boolean NOT NULL DEFAULT false;

ALTER TABLE productos ADD COLUMN es_envase boolean NOT NULL DEFAULT false;
ALTER TABLE productos ADD CONSTRAINT productos_es_envase_check CHECK (NOT es_envase OR (tipo = 'simple' AND unidad = 'UN'));

-- Lo cobrado en garantías con cada venta. Como la propina, está en los pagos y no en el total del documento.
ALTER TABLE ventas ADD COLUMN garantias bigint NOT NULL DEFAULT 0 CHECK (garantias >= 0);

-- Una fila por cobro (con su venta) y por devolución al cliente (con el turno que entregó el efectivo).
CREATE TABLE garantias_envases (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('cobro', 'devolucion')),
  sucursal_id uuid NOT NULL,
  venta_id uuid,
  turno_id uuid NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  usuario_id uuid NOT NULL REFERENCES usuarios (id),
  autorizado_por uuid REFERENCES usuarios (id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, turno_id) REFERENCES turnos_caja (tenant_id, id),
  CHECK ((tipo = 'cobro') = (venta_id IS NOT NULL))
);
CREATE UNIQUE INDEX garantias_envases_venta ON garantias_envases (tenant_id, venta_id) WHERE venta_id IS NOT NULL;
CREATE INDEX garantias_envases_turno ON garantias_envases (tenant_id, turno_id);

CREATE TABLE garantia_envase_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  garantia_id uuid NOT NULL,
  linea int NOT NULL,
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad int NOT NULL CHECK (cantidad > 0),
  precio bigint NOT NULL CHECK (precio >= 0),
  total bigint NOT NULL CHECK (total >= 0),
  PRIMARY KEY (tenant_id, garantia_id, linea),
  FOREIGN KEY (tenant_id, garantia_id) REFERENCES garantias_envases (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);
CREATE INDEX garantia_envase_lineas_producto ON garantia_envase_lineas (tenant_id, producto_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['garantias_envases', 'garantia_envase_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON garantias_envases, garantia_envase_lineas TO erpia_app;

-- El efectivo que sale por una garantía devuelta ya está en su propio asiento, como el de una devolución.
ALTER TABLE movimientos_caja ADD COLUMN garantia_id uuid;
ALTER TABLE movimientos_caja ADD CONSTRAINT movimientos_caja_garantia_fk FOREIGN KEY (tenant_id, garantia_id) REFERENCES garantias_envases (tenant_id, id);

-- Los productos que ya eran el envase de otro quedan marcados, empresa por empresa.
DO $$
DECLARE e uuid; antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE productos p SET es_envase = true
     WHERE p.tenant_id = e AND p.tipo = 'simple' AND p.unidad = 'UN' AND NOT p.control_series AND EXISTS (SELECT 1 FROM productos r WHERE r.tenant_id = e AND r.envase_id = p.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
