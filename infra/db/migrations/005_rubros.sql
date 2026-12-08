-- Hito 4: rubros. Modificadores y comandas (restaurante), propina y número de pedido, y cotizaciones (mesón).

-- Estación donde se prepara lo de una categoría: su comanda se imprime allí. NULL: no genera comanda.
ALTER TABLE categorias ADD COLUMN estacion text CHECK (estacion IN ('cocina', 'bar'));

-- Grupos de modificadores ("Punto de la carne", "Agregados") con sus opciones y su precio extra con IVA.
CREATE TABLE grupos_modificadores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 60),
  -- Elegir al menos una opción (por ejemplo, el punto de la carne).
  obligatorio boolean NOT NULL DEFAULT false,
  -- Cuántas opciones se pueden elegir como máximo.
  maximo smallint NOT NULL DEFAULT 1 CHECK (maximo BETWEEN 1 AND 20),
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX grupos_modificadores_nombre_idx ON grupos_modificadores (tenant_id, lower(nombre));

CREATE TABLE modificadores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  grupo_id uuid NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 60),
  precio_extra bigint NOT NULL DEFAULT 0 CHECK (precio_extra >= 0),
  orden smallint NOT NULL DEFAULT 0,
  activo boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, grupo_id) REFERENCES grupos_modificadores (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX modificadores_grupo_idx ON modificadores (tenant_id, grupo_id, orden);

CREATE TABLE producto_grupos_modificadores (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  grupo_id uuid NOT NULL,
  orden smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, producto_id, grupo_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, grupo_id) REFERENCES grupos_modificadores (tenant_id, id) ON DELETE CASCADE
);

-- Cada línea guarda los modificadores elegidos tal como se vendieron ([{id, nombre, precioExtra}]) y una nota
-- para la cocina. precio_unitario ya incluye los extras.
ALTER TABLE venta_lineas
  ADD COLUMN modificadores jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN nota text CHECK (length(nota) <= 140);

-- La propina no va en la boleta: se cobra junto con la venta y se informa aparte en el turno.
-- El pedido es el número que se llama en el mostrador; se reinicia cada día por sucursal.
ALTER TABLE ventas
  ADD COLUMN propina bigint NOT NULL DEFAULT 0 CHECK (propina >= 0),
  ADD COLUMN pedido integer,
  ADD COLUMN cotizacion_id uuid;

CREATE TABLE comandas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  estacion text NOT NULL CHECK (estacion IN ('cocina', 'bar')),
  pedido integer NOT NULL,
  -- [{descripcion, cantidad, modificadores: [nombre], nota}]
  lineas jsonb NOT NULL,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'lista')),
  creada_en timestamptz NOT NULL DEFAULT now(),
  lista_en timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE INDEX comandas_pendientes_idx ON comandas (tenant_id, sucursal_id, estacion, estado, creada_en);

-- Cotizaciones del mesón: guardan los precios ofrecidos, que se respetan al venderla mientras esté vigente.
CREATE TABLE cotizaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  vendedor_id uuid NOT NULL REFERENCES usuarios(id),
  cliente_id uuid,
  tipo_documento text NOT NULL DEFAULT 'boleta' CHECK (tipo_documento IN ('boleta', 'factura')),
  valida_hasta date NOT NULL,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'vendida', 'anulada')),
  descuento bigint NOT NULL DEFAULT 0,
  neto bigint NOT NULL,
  exento bigint NOT NULL,
  iva bigint NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  nota text CHECK (length(nota) <= 500),
  venta_id uuid,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id)
);
CREATE INDEX cotizaciones_fecha_idx ON cotizaciones (tenant_id, creada_en DESC);

CREATE TABLE cotizacion_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cotizacion_id uuid NOT NULL,
  linea smallint NOT NULL,
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  precio_unitario bigint NOT NULL CHECK (precio_unitario >= 0),
  descuento_porcentaje numeric(5, 2) NOT NULL DEFAULT 0,
  descuento bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL,
  exento boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, cotizacion_id, linea),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

ALTER TABLE ventas ADD CONSTRAINT ventas_cotizacion_fk FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones (tenant_id, id);
CREATE UNIQUE INDEX ventas_cotizacion_idx ON ventas (tenant_id, cotizacion_id) WHERE cotizacion_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['grupos_modificadores', 'modificadores', 'producto_grupos_modificadores', 'comandas', 'cotizaciones', 'cotizacion_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON grupos_modificadores, modificadores, comandas, cotizaciones TO erpia_app;
GRANT SELECT, INSERT, DELETE ON producto_grupos_modificadores TO erpia_app;
GRANT SELECT, INSERT ON cotizacion_lineas TO erpia_app;
