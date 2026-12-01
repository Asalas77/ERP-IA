-- ERP-IA, hito 1: categorías, productos, códigos de barra, stock por sucursal y kardex.
-- Mismas reglas que 001: RLS forzada por tenant_id y claves foráneas compuestas (tenant_id, id).

CREATE TABLE categorias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  padre_id uuid,
  orden integer NOT NULL DEFAULT 0,
  activa boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, padre_id) REFERENCES categorias (tenant_id, id),
  CHECK (padre_id IS NULL OR padre_id <> id)
);
CREATE UNIQUE INDEX categorias_nombre_idx
  ON categorias (tenant_id, COALESCE(padre_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(nombre));

-- Precio de venta con IVA incluido, en pesos. El costo es el promedio ponderado de la empresa, sin IVA.
-- Un pack (six-pack, caja) no tiene stock propio: se vende y se ingresa en unidades de su producto base.
CREATE TABLE productos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 40),
  nombre text NOT NULL,
  descripcion text,
  categoria_id uuid,
  tipo text NOT NULL DEFAULT 'simple' CHECK (tipo IN ('simple', 'pesable', 'servicio', 'pack')),
  unidad text NOT NULL DEFAULT 'UN' CHECK (unidad IN ('UN', 'KG', 'MT', 'LT')),
  precio bigint NOT NULL CHECK (precio >= 0),
  costo_promedio numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_promedio >= 0),
  exento boolean NOT NULL DEFAULT false,
  codigo_impuesto_adicional integer,
  es_alcohol boolean NOT NULL DEFAULT false,
  envase_id uuid,
  pack_de uuid,
  pack_cantidad numeric(14, 3),
  stock_minimo numeric(14, 3) NOT NULL DEFAULT 0 CHECK (stock_minimo >= 0),
  ubicacion text,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, categoria_id) REFERENCES categorias (tenant_id, id),
  FOREIGN KEY (tenant_id, envase_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, pack_de) REFERENCES productos (tenant_id, id),
  CHECK ((tipo = 'pack') = (pack_de IS NOT NULL)),
  CHECK (pack_de IS NULL OR pack_cantidad > 0),
  CHECK (pack_de IS NULL OR pack_de <> id),
  CHECK (envase_id IS NULL OR envase_id <> id)
);
CREATE INDEX productos_nombre_idx ON productos (tenant_id, lower(nombre));
CREATE INDEX productos_categoria_idx ON productos (tenant_id, categoria_id);

CREATE TABLE codigos_barra (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  codigo text NOT NULL CHECK (codigo ~ '^[0-9A-Za-z.\-]{1,40}$'),
  producto_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, codigo),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX codigos_barra_producto_idx ON codigos_barra (tenant_id, producto_id);

-- Existencia actual por sucursal. Siempre igual a la suma de movimientos_stock (se actualiza en la misma transacción).
CREATE TABLE stock (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  cantidad numeric(14, 3) NOT NULL DEFAULT 0,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, producto_id, sucursal_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

-- Kardex. Solo se agregan filas: erpia_app no tiene UPDATE ni DELETE.
CREATE TABLE movimientos_stock (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('inicial', 'ingreso', 'ajuste', 'merma', 'venta', 'devolucion')),
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad <> 0),
  saldo numeric(14, 3) NOT NULL,
  costo_unitario numeric(16, 4) NOT NULL DEFAULT 0,
  motivo text,
  origen_tipo text,
  origen_id uuid,
  usuario_id uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE INDEX movimientos_stock_producto_idx ON movimientos_stock (tenant_id, producto_id, sucursal_id, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categorias', 'productos', 'codigos_barra', 'stock', 'movimientos_stock'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON categorias, productos, stock TO erpia_app;
GRANT SELECT, INSERT, DELETE ON codigos_barra TO erpia_app;
GRANT SELECT, INSERT ON movimientos_stock TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE movimientos_stock_id_seq TO erpia_app;
