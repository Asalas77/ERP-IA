-- Reposición: proveedores por producto, pronósticos de venta y productos alternativos. Ver apps/api/src/reposicion.

-- Plazo de entrega general de cada proveedor, en días.
ALTER TABLE proveedores ADD COLUMN plazo_dias int CHECK (plazo_dias BETWEEN 0 AND 365);

-- Condiciones de compra de un producto con un proveedor (no confundir con proveedor_productos, que aprende códigos de las facturas).
CREATE TABLE producto_proveedores (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  proveedor_id uuid NOT NULL,
  preferido boolean NOT NULL DEFAULT false,
  plazo_dias int CHECK (plazo_dias BETWEEN 0 AND 365),
  compra_minima numeric(14,3) CHECK (compra_minima > 0),
  multiplo numeric(14,3) CHECK (multiplo > 0),
  costo_pactado numeric(16,4) CHECK (costo_pactado >= 0),
  PRIMARY KEY (tenant_id, producto_id, proveedor_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id)
);
CREATE UNIQUE INDEX producto_proveedores_preferido_idx ON producto_proveedores (tenant_id, producto_id) WHERE preferido;

-- Venta esperada de un producto o una categoría en un período. Sin sucursal, es de todas.
CREATE TABLE pronosticos (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  producto_id uuid,
  categoria_id uuid,
  sucursal_id uuid,
  desde date NOT NULL,
  hasta date NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('porcentaje', 'cantidad')),
  valor numeric(14,3) NOT NULL,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, categoria_id) REFERENCES categorias (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  CHECK (num_nonnulls(producto_id, categoria_id) = 1),
  CHECK (hasta >= desde),
  CHECK (tipo = 'porcentaje' AND valor BETWEEN -100 AND 1000 OR tipo = 'cantidad' AND valor >= 0 AND producto_id IS NOT NULL)
);
CREATE INDEX pronosticos_hasta_idx ON pronosticos (tenant_id, hasta);

-- Lo que se puede ofrecer cuando no alcanza el stock de un producto.
CREATE TABLE producto_alternativos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  alternativo_id uuid NOT NULL,
  orden int NOT NULL DEFAULT 0,
  ambos_sentidos boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, producto_id, alternativo_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, alternativo_id) REFERENCES productos (tenant_id, id),
  CHECK (producto_id <> alternativo_id)
);
CREATE INDEX producto_alternativos_inverso_idx ON producto_alternativos (tenant_id, alternativo_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['producto_proveedores', 'pronosticos', 'producto_alternativos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
CREATE POLICY limite_sucursal ON pronosticos AS RESTRICTIVE FOR SELECT
  USING ((SELECT sucursales_visibles()) IS NULL OR sucursal_id IS NULL OR sucursal_id = ANY ((SELECT sucursales_visibles())::uuid[]));
GRANT SELECT, INSERT, UPDATE, DELETE ON producto_proveedores, pronosticos, producto_alternativos TO erpia_app;
