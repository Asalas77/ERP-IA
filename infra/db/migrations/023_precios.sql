-- Hito M1: listas de precios, precios por cantidad y promociones. Una empresa que no las usa sigue igual: vende al precio
-- de góndola (productos.precio). El cálculo vive en @erpia/dominio (precios.ts) y lo usan la API y el POS.

/* ----------------------------------------------------------------------------------------------- listas de precios */

-- El precio de un producto en una lista es, en este orden: su precio propio en la lista; el de góndola con el ajuste de su
-- categoría; o el de góndola con el ajuste general. `redondeo`: a cuántos pesos se redondea el precio calculado.
CREATE TABLE listas_precios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 60),
  ajuste_porcentaje numeric(6, 2) NOT NULL DEFAULT 0 CHECK (ajuste_porcentaje > -100 AND ajuste_porcentaje <= 500),
  redondeo smallint NOT NULL DEFAULT 1 CHECK (redondeo IN (1, 10, 50, 100)),
  activa boolean NOT NULL DEFAULT true,
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX listas_precios_nombre_idx ON listas_precios (tenant_id, lower(nombre));

CREATE TABLE lista_precio_categorias (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lista_id uuid NOT NULL,
  categoria_id uuid NOT NULL,
  ajuste_porcentaje numeric(6, 2) NOT NULL CHECK (ajuste_porcentaje > -100 AND ajuste_porcentaje <= 500),
  PRIMARY KEY (tenant_id, lista_id, categoria_id),
  FOREIGN KEY (tenant_id, lista_id) REFERENCES listas_precios (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, categoria_id) REFERENCES categorias (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE lista_precio_productos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lista_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  precio bigint NOT NULL CHECK (precio >= 0),
  PRIMARY KEY (tenant_id, lista_id, producto_id),
  FOREIGN KEY (tenant_id, lista_id) REFERENCES listas_precios (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX lista_precio_productos_producto_idx ON lista_precio_productos (tenant_id, producto_id);

-- Precio por cantidad ("desde 10 unidades, a $900"). lista_id nulo: para todos los clientes.
CREATE TABLE precios_cantidad (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  lista_id uuid,
  desde numeric(14, 3) NOT NULL CHECK (desde > 0),
  precio bigint NOT NULL CHECK (precio >= 0),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lista_id) REFERENCES listas_precios (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX precios_cantidad_unico_idx
  ON precios_cantidad (tenant_id, producto_id, COALESCE(lista_id, '00000000-0000-0000-0000-000000000000'::uuid), desde);

-- La lista del cliente manda; si no tiene, la de la sucursal; si tampoco, el precio de góndola.
ALTER TABLE clientes
  ADD COLUMN lista_precio_id uuid,
  ADD CONSTRAINT clientes_lista_precio_fk FOREIGN KEY (tenant_id, lista_precio_id) REFERENCES listas_precios (tenant_id, id);
CREATE INDEX clientes_lista_precio_idx ON clientes (tenant_id, lista_precio_id) WHERE lista_precio_id IS NOT NULL;
ALTER TABLE sucursales
  ADD COLUMN lista_precio_id uuid,
  ADD CONSTRAINT sucursales_lista_precio_fk FOREIGN KEY (tenant_id, lista_precio_id) REFERENCES listas_precios (tenant_id, id);

/* ----------------------------------------------------------------------------------------------- promociones */

-- Tipos: 'porcentaje' (15 % menos), 'precio_fijo' (a $990) y 'lleva_paga' (lleva 3, paga 2). Si varias promociones calzan
-- con una línea se aplica solo la que más conviene al cliente: no se suman entre sí.
-- `dias`: 1 = lunes ... 7 = domingo; vacío = todos. `hora_hasta` menor que `hora_desde` cruza la medianoche.
-- `combinable`: en 'lleva_paga', junta unidades de distintos productos del alcance; en cada grupo de N, gratis las más baratas.
CREATE TABLE promociones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  tipo text NOT NULL CHECK (tipo IN ('porcentaje', 'precio_fijo', 'lleva_paga')),
  porcentaje numeric(5, 2) CHECK (porcentaje > 0 AND porcentaje <= 100),
  precio bigint CHECK (precio >= 0),
  lleva smallint CHECK (lleva BETWEEN 2 AND 100),
  paga smallint CHECK (paga >= 1),
  combinable boolean NOT NULL DEFAULT false,
  alcance text NOT NULL CHECK (alcance IN ('todo', 'categorias', 'productos')),
  desde date NOT NULL,
  hasta date,
  dias smallint[] NOT NULL DEFAULT '{}' CHECK (dias <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  hora_desde time,
  hora_hasta time,
  -- Solo para los clientes (o sucursales) con esta lista; nulo = para todos.
  lista_id uuid,
  activa boolean NOT NULL DEFAULT true,
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, lista_id) REFERENCES listas_precios (tenant_id, id),
  CHECK (hasta IS NULL OR hasta >= desde),
  CHECK ((hora_desde IS NULL) = (hora_hasta IS NULL)),
  CHECK ((tipo = 'porcentaje') = (porcentaje IS NOT NULL)),
  CHECK ((tipo = 'precio_fijo') = (precio IS NOT NULL)),
  CHECK ((tipo = 'lleva_paga') = (lleva IS NOT NULL) AND (lleva IS NULL) = (paga IS NULL)),
  CHECK (paga IS NULL OR paga < lleva)
);
CREATE INDEX promociones_vigencia_idx ON promociones (tenant_id, desde, hasta) WHERE activa;

CREATE TABLE promocion_productos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  promocion_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, promocion_id, producto_id),
  FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE promocion_categorias (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  promocion_id uuid NOT NULL,
  categoria_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, promocion_id, categoria_id),
  FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, categoria_id) REFERENCES categorias (tenant_id, id) ON DELETE CASCADE
);
-- Sin filas: vale en todas las sucursales.
CREATE TABLE promocion_sucursales (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  promocion_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, promocion_id, sucursal_id),
  FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- lo vendido */

-- Cómo se llegó al precio de cada línea. `precio_base` es el de góndola ese día (nulo en las ventas anteriores a M1).
-- `descuento` sigue siendo el descuento total de la línea; `descuento_promocion` es la parte que puso la promoción.
-- El nombre de la promoción queda copiado: así la boleta y los reportes no cambian si después se edita o se borra.
ALTER TABLE venta_lineas
  ADD COLUMN precio_base bigint CHECK (precio_base >= 0),
  ADD COLUMN lista_precio_id uuid,
  ADD COLUMN promocion_id uuid,
  ADD COLUMN promocion_nombre text CHECK (length(promocion_nombre) <= 80),
  ADD COLUMN descuento_promocion bigint NOT NULL DEFAULT 0 CHECK (descuento_promocion >= 0),
  ADD CONSTRAINT venta_lineas_lista_fk FOREIGN KEY (tenant_id, lista_precio_id) REFERENCES listas_precios (tenant_id, id),
  ADD CONSTRAINT venta_lineas_promocion_fk FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id);
CREATE INDEX venta_lineas_promocion_idx ON venta_lineas (tenant_id, promocion_id) WHERE promocion_id IS NOT NULL;
CREATE INDEX venta_lineas_lista_idx ON venta_lineas (tenant_id, lista_precio_id) WHERE lista_precio_id IS NOT NULL;

-- Al devolver parte de una línea con promoción se devuelve lo que de verdad se pagó: aquí queda el descuento de la
-- promoción que corresponde a lo devuelto (así la nota de crédito, el asiento y el margen usan el mismo monto).
ALTER TABLE devolucion_lineas ADD COLUMN descuento_promocion bigint NOT NULL DEFAULT 0 CHECK (descuento_promocion >= 0);

-- Una cotización guarda las promociones por unidad (porcentaje y precio fijo) ya incluidas en su precio o descuento; las
-- de "lleva N, paga M" no se cotizan.
ALTER TABLE cotizacion_lineas
  ADD COLUMN precio_base bigint CHECK (precio_base >= 0),
  ADD COLUMN lista_precio_id uuid,
  ADD COLUMN promocion_id uuid,
  ADD COLUMN promocion_nombre text CHECK (length(promocion_nombre) <= 80),
  ADD CONSTRAINT cotizacion_lineas_lista_fk FOREIGN KEY (tenant_id, lista_precio_id) REFERENCES listas_precios (tenant_id, id),
  ADD CONSTRAINT cotizacion_lineas_promocion_fk FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id);
-- Para saber si una lista o una promoción ya se usó, antes de eliminarla.
CREATE INDEX cotizacion_lineas_lista_idx ON cotizacion_lineas (tenant_id, lista_precio_id) WHERE lista_precio_id IS NOT NULL;
CREATE INDEX cotizacion_lineas_promocion_idx ON cotizacion_lineas (tenant_id, promocion_id) WHERE promocion_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'listas_precios', 'lista_precio_categorias', 'lista_precio_productos', 'precios_cantidad', 'promociones', 'promocion_productos',
    'promocion_categorias', 'promocion_sucursales'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  listas_precios, lista_precio_categorias, lista_precio_productos, precios_cantidad, promociones, promocion_productos, promocion_categorias,
  promocion_sucursales
TO erpia_app;
