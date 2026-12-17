-- Hito C8.2: recetas con mermas y rendimiento, descuento de insumos al vender un plato, órdenes de producción con costo
-- real, costo estándar contra real y compras sugeridas. Una empresa sin recetas sigue igual: vende, cuesta y contabiliza
-- como antes.

/* ----------------------------------------------------------------------------------------------- recetas */

-- Una receta vigente por producto, más su historial: un cambio crea una versión nueva y desactiva la anterior, así los
-- costos pasados se pueden explicar.
-- - modo 'venta': plato o trago; se arma al venderlo y no tiene stock propio (se descuentan sus insumos).
-- - modo 'produccion': elaborado (salsa, masa, pan); se fabrica con una orden de producción y tiene stock.
-- `rendimiento` son las unidades del producto que da la receta, en la unidad del producto (1 plato, 5 KG de salsa).
-- `costo_estandar` es por unidad del producto, congelado al guardar la versión o al recalcular (en `costo_calculado_en`).
-- La API impide recetas de packs y servicios, los ciclos y más de 5 niveles de subrecetas.
CREATE TABLE recetas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  modo text NOT NULL CHECK (modo IN ('venta', 'produccion')),
  rendimiento numeric(14, 3) NOT NULL CHECK (rendimiento > 0),
  costo_estandar numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_estandar >= 0),
  costo_calculado_en timestamptz NOT NULL DEFAULT now(),
  vigente boolean NOT NULL DEFAULT true,
  nota text CHECK (length(nota) <= 500),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  desactivada_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, producto_id, version),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  CHECK (vigente = (desactivada_en IS NULL))
);
CREATE UNIQUE INDEX recetas_vigente_idx ON recetas (tenant_id, producto_id) WHERE vigente;

-- Insumos de una versión: cantidad bruta por rendimiento (en la unidad del insumo) y merma (0 a 99 %). El consumo real
-- por unidad del producto es cantidad ÷ (1 − merma) ÷ rendimiento. `costo_unitario` es el costo del insumo con que se
-- congeló el estándar (se actualiza al recalcular), para mostrar el estándar contra el real por insumo.
CREATE TABLE receta_insumos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  receta_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  cantidad numeric(14, 4) NOT NULL CHECK (cantidad > 0),
  merma_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (merma_pct >= 0 AND merma_pct <= 99),
  costo_unitario numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_unitario >= 0),
  PRIMARY KEY (tenant_id, receta_id, linea),
  UNIQUE (tenant_id, receta_id, producto_id),
  FOREIGN KEY (tenant_id, receta_id) REFERENCES recetas (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);
-- «Dónde se usa» y la validación de ciclos.
CREATE INDEX receta_insumos_producto_idx ON receta_insumos (tenant_id, producto_id);

-- Un modificador puede sumar (cantidad > 0, «Palta» suma 50 g de palta) o restar (cantidad < 0, «Sin tomate») consumo
-- de un insumo por unidad vendida. Solo aplica a platos con receta de venta vigente.
CREATE TABLE modificador_insumos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  modificador_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  cantidad numeric(14, 4) NOT NULL CHECK (cantidad <> 0),
  PRIMARY KEY (tenant_id, modificador_id, producto_id),
  FOREIGN KEY (tenant_id, modificador_id) REFERENCES modificadores (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- órdenes de producción */

-- Orden de producción de un elaborado con la versión de su receta. Planificar calcula los consumos teóricos y el costo
-- estándar (congelado: `costo_estandar_unitario` es el de la receta en ese momento); terminar consume los insumos
-- reales al costo del kardex, ingresa el producto al costo real y registra la variación (de gestión: el inventario
-- queda al costo real). Las variaciones van en pesos y suman `variacion`: consumo + precio + rendimiento.
CREATE TABLE ordenes_produccion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  receta_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'planificada' CHECK (estado IN ('planificada', 'en_proceso', 'terminada', 'anulada')),
  fecha date NOT NULL,
  cantidad_planificada numeric(14, 3) NOT NULL CHECK (cantidad_planificada > 0),
  cantidad_producida numeric(14, 3) CHECK (cantidad_producida > 0),
  costo_estandar_unitario numeric(16, 4) NOT NULL CHECK (costo_estandar_unitario >= 0),
  costo_estandar bigint NOT NULL CHECK (costo_estandar >= 0),
  costo_real bigint CHECK (costo_real >= 0),
  variacion bigint,
  variacion_consumo bigint,
  variacion_precio bigint,
  variacion_rendimiento bigint,
  nota text CHECK (length(nota) <= 500),
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  iniciada_en timestamptz,
  terminada_por uuid REFERENCES usuarios(id),
  terminada_en timestamptz,
  anulada_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, receta_id) REFERENCES recetas (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  CHECK ((estado = 'terminada') = (terminada_en IS NOT NULL AND cantidad_producida IS NOT NULL AND costo_real IS NOT NULL AND variacion IS NOT NULL)),
  CHECK ((estado = 'anulada') = (anulada_en IS NOT NULL))
);
CREATE INDEX ordenes_produccion_estado_idx ON ordenes_produccion (tenant_id, estado, fecha DESC);
CREATE INDEX ordenes_produccion_producto_idx ON ordenes_produccion (tenant_id, producto_id, terminada_en);

-- Por insumo: la cantidad teórica (planificada × consumo por unidad) con su costo estándar, y al terminar la cantidad real
-- consumida con el costo unitario del kardex.
CREATE TABLE orden_produccion_consumos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orden_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  cantidad_teorica numeric(14, 3) NOT NULL CHECK (cantidad_teorica >= 0),
  costo_estandar_unitario numeric(16, 4) NOT NULL DEFAULT 0 CHECK (costo_estandar_unitario >= 0),
  cantidad_real numeric(14, 3) CHECK (cantidad_real >= 0),
  costo_unitario numeric(16, 4) CHECK (costo_unitario >= 0),
  PRIMARY KEY (tenant_id, orden_id, linea),
  UNIQUE (tenant_id, orden_id, producto_id),
  FOREIGN KEY (tenant_id, orden_id) REFERENCES ordenes_produccion (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);
-- Lo comprometido en producción para las compras sugeridas.
CREATE INDEX orden_produccion_consumos_producto_idx ON orden_produccion_consumos (tenant_id, producto_id);

/* ----------------------------------------------------------------------------------------------- kardex */

-- Movimientos de las órdenes de producción: la salida de cada insumo y el ingreso del terminado.
ALTER TABLE movimientos_stock DROP CONSTRAINT movimientos_stock_tipo_check;
ALTER TABLE movimientos_stock
  ADD CONSTRAINT movimientos_stock_tipo_check
    CHECK (tipo IN ('inicial', 'ingreso', 'ajuste', 'merma', 'venta', 'devolucion', 'produccion_consumo', 'produccion_ingreso')),
  -- El plato vendido que originó el consumo de un insumo (venta o devolución de un producto con receta de venta), y la
  -- línea de la venta, para devolver exactamente lo que se descontó. El costo de ventas y el margen van al plato.
  ADD COLUMN producto_venta_id uuid,
  ADD COLUMN venta_linea smallint CHECK (venta_linea > 0),
  ADD CONSTRAINT movimientos_stock_producto_venta_fk FOREIGN KEY (tenant_id, producto_venta_id) REFERENCES productos (tenant_id, id),
  ADD CONSTRAINT movimientos_stock_producto_venta_check CHECK (venta_linea IS NULL OR producto_venta_id IS NOT NULL);
-- El costo de ventas, el margen y las devoluciones buscan los movimientos de un documento.
CREATE INDEX movimientos_stock_origen_idx ON movimientos_stock (tenant_id, origen_tipo, origen_id);

/* ----------------------------------------------------------------------------------------------- RLS */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recetas', 'receta_insumos', 'modificador_insumos', 'ordenes_produccion', 'orden_produccion_consumos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON recetas, ordenes_produccion, orden_produccion_consumos TO erpia_app;
GRANT SELECT, INSERT ON receta_insumos TO erpia_app;
GRANT SELECT, INSERT, DELETE ON modificador_insumos TO erpia_app;
-- Recalcular costos actualiza el costo de cada insumo con que se congeló el estándar.
GRANT UPDATE (costo_unitario) ON receta_insumos TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

-- Los roles predeterminados de las empresas existentes reciben los permisos de recetas y producción (como en
-- ROLES_PREDETERMINADOS). El Dueño los tiene todos.
UPDATE roles SET permisos = permisos || ARRAY['recetas.ver', 'recetas.editar', 'produccion.operar', 'produccion.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('recetas.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['recetas.ver', 'produccion.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('recetas.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['produccion.operar', 'produccion.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Bodega' AND NOT ('produccion.ver' = ANY (permisos));
