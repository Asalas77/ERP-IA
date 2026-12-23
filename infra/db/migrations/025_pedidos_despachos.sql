-- Hito M3: venta a empresas. Pedido de venta -> guía de despacho (DTE 52) -> factura, con entregas parciales, stock
-- comprometido y una factura que puede cobrar varias guías.

/* ----------------------------------------------------------------------------------------------- pedidos */

-- borrador -> confirmado (compromete stock) -> cerrado (todo entregado y facturado, o cerrado a mano) o anulado.
-- Lo entregado y lo facturado se lleva por línea; de ahí sale si el pedido está pendiente, parcial o completo.
CREATE TABLE pedidos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  -- Sucursal desde donde se entrega.
  sucursal_id uuid NOT NULL,
  cliente_id uuid NOT NULL,
  vendedor_id uuid NOT NULL REFERENCES usuarios(id),
  cotizacion_id uuid,
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'confirmado', 'cerrado', 'anulado')),
  condicion text NOT NULL DEFAULT 'credito' CHECK (condicion IN ('contado', 'credito')),
  fecha_entrega date,
  -- Número de la orden de compra del cliente: va como referencia (801) en la guía y en la factura.
  orden_cliente text CHECK (length(orden_cliente) BETWEEN 1 AND 18),
  entrega_direccion text CHECK (length(entrega_direccion) <= 70),
  entrega_comuna text CHECK (length(entrega_comuna) <= 20),
  entrega_ciudad text CHECK (length(entrega_ciudad) <= 20),
  nota text CHECK (length(nota) <= 500),
  descuento bigint NOT NULL DEFAULT 0,
  neto bigint NOT NULL,
  exento bigint NOT NULL,
  iva bigint NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  creado_en timestamptz NOT NULL DEFAULT now(),
  confirmado_por uuid REFERENCES usuarios(id),
  confirmado_en timestamptz,
  cerrado_en timestamptz,
  -- Solo si se cerró a mano con mercadería que ya no se entregará.
  cerrado_por uuid REFERENCES usuarios(id),
  motivo_cierre text CHECK (length(motivo_cierre) <= 300),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones (tenant_id, id),
  CHECK (estado NOT IN ('confirmado', 'cerrado') OR confirmado_en IS NOT NULL),
  CHECK ((estado = 'anulado') = (anulado_en IS NOT NULL))
);
CREATE INDEX pedidos_estado_idx ON pedidos (tenant_id, estado, creado_en DESC);
CREATE INDEX pedidos_cliente_idx ON pedidos (tenant_id, cliente_id, creado_en DESC);
-- Una cotización se toma en un solo pedido vigente. 'pedida': está en un pedido, así que ya no se vende en el POS.
CREATE UNIQUE INDEX pedidos_cotizacion_idx ON pedidos (tenant_id, cotizacion_id) WHERE cotizacion_id IS NOT NULL AND estado <> 'anulado';
ALTER TABLE cotizaciones DROP CONSTRAINT cotizaciones_estado_check;
ALTER TABLE cotizaciones ADD CONSTRAINT cotizaciones_estado_check CHECK (estado IN ('vigente', 'pedida', 'vendida', 'anulada'));

CREATE TABLE pedido_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pedido_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  despachada numeric(14, 3) NOT NULL DEFAULT 0,
  facturada numeric(14, 3) NOT NULL DEFAULT 0,
  precio_base bigint CHECK (precio_base >= 0),
  precio_unitario bigint NOT NULL CHECK (precio_unitario >= 0),
  descuento_porcentaje numeric(5, 2) NOT NULL DEFAULT 0,
  descuento bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL,
  exento boolean NOT NULL DEFAULT false,
  lista_precio_id uuid,
  promocion_id uuid,
  promocion_nombre text CHECK (length(promocion_nombre) <= 80),
  PRIMARY KEY (tenant_id, pedido_id, linea),
  FOREIGN KEY (tenant_id, pedido_id) REFERENCES pedidos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, lista_precio_id) REFERENCES listas_precios (tenant_id, id),
  FOREIGN KEY (tenant_id, promocion_id) REFERENCES promociones (tenant_id, id),
  CHECK (despachada >= 0 AND despachada <= cantidad),
  CHECK (facturada >= 0 AND facturada <= cantidad)
);
CREATE INDEX pedido_lineas_producto_idx ON pedido_lineas (tenant_id, producto_id);
-- Al eliminar una lista de precios o una promoción, Postgres busca aquí si algún pedido la usa.
CREATE INDEX pedido_lineas_lista_idx ON pedido_lineas (tenant_id, lista_precio_id) WHERE lista_precio_id IS NOT NULL;
CREATE INDEX pedido_lineas_promocion_idx ON pedido_lineas (tenant_id, promocion_id) WHERE promocion_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- facturas sin caja */

-- canal 'empresa': factura de un pedido o de sus guías. No pasa por una caja: se cobra en Cobranza.
ALTER TABLE ventas
  ADD COLUMN canal text NOT NULL DEFAULT 'pos' CHECK (canal IN ('pos', 'empresa')),
  ADD COLUMN pedido_id uuid,
  ADD CONSTRAINT ventas_pedido_fk FOREIGN KEY (tenant_id, pedido_id) REFERENCES pedidos (tenant_id, id);
ALTER TABLE ventas DROP CONSTRAINT ventas_caja_check;
ALTER TABLE ventas ADD CONSTRAINT ventas_caja_check CHECK (
  tipo_documento IN ('nota_debito', 'factura_exportacion')
  OR (canal = 'empresa' AND tipo_documento = 'factura' AND cliente_id IS NOT NULL AND caja_id IS NULL AND turno_id IS NULL)
  OR (canal = 'pos' AND caja_id IS NOT NULL AND turno_id IS NOT NULL)
);
CREATE INDEX ventas_pedido_idx ON ventas (tenant_id, pedido_id) WHERE pedido_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- guías de despacho */

-- tipo 'venta': entrega a un cliente que se factura después (IndTraslado 1). tipo 'traslado': entre sucursales propias
-- (IndTraslado 5), con los productos de un traslado del hito M2; no mueve stock porque ya lo movió el traslado.
-- `transporte` guarda lo que pide la Resolución Exenta SII 144 de 2026 (obligatoria desde el 1 de mayo de 2027).
CREATE TABLE despachos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('venta', 'traslado')),
  sucursal_id uuid NOT NULL,
  cliente_id uuid,
  pedido_id uuid,
  traslado_id uuid,
  estado text NOT NULL DEFAULT 'emitido' CHECK (estado IN ('emitido', 'facturado', 'anulado')),
  fecha date NOT NULL,
  destino_direccion text NOT NULL CHECK (length(destino_direccion) BETWEEN 1 AND 70),
  destino_comuna text NOT NULL CHECK (length(destino_comuna) BETWEEN 1 AND 20),
  destino_ciudad text CHECK (length(destino_ciudad) <= 20),
  transporte jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(transporte) = 'object'),
  nota text CHECK (length(nota) <= 300),
  -- La factura que lo cobró.
  venta_id uuid,
  neto bigint NOT NULL DEFAULT 0,
  exento bigint NOT NULL DEFAULT 0,
  iva bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL DEFAULT 0 CHECK (total >= 0),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, pedido_id) REFERENCES pedidos (tenant_id, id),
  FOREIGN KEY (tenant_id, traslado_id) REFERENCES traslados (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  CHECK ((tipo = 'venta') = (cliente_id IS NOT NULL)),
  CHECK ((tipo = 'traslado') = (traslado_id IS NOT NULL)),
  CHECK ((estado = 'facturado') = (venta_id IS NOT NULL)),
  CHECK ((estado = 'anulado') = (anulado_en IS NOT NULL))
);
CREATE INDEX despachos_fecha_idx ON despachos (tenant_id, fecha DESC, numero DESC);
CREATE INDEX despachos_por_facturar_idx ON despachos (tenant_id, fecha) WHERE tipo = 'venta' AND estado = 'emitido';
CREATE INDEX despachos_pedido_idx ON despachos (tenant_id, pedido_id) WHERE pedido_id IS NOT NULL;
CREATE INDEX despachos_venta_idx ON despachos (tenant_id, venta_id) WHERE venta_id IS NOT NULL;
-- Un traslado tiene a lo más una guía vigente.
CREATE UNIQUE INDEX despachos_traslado_idx ON despachos (tenant_id, traslado_id) WHERE traslado_id IS NOT NULL AND estado <> 'anulado';

CREATE TABLE despacho_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  despacho_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  precio_unitario bigint NOT NULL DEFAULT 0 CHECK (precio_unitario >= 0),
  descuento_porcentaje numeric(5, 2) NOT NULL DEFAULT 0,
  descuento bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL DEFAULT 0,
  exento boolean NOT NULL DEFAULT false,
  -- Línea del pedido que se entrega.
  pedido_linea smallint,
  PRIMARY KEY (tenant_id, despacho_id, linea),
  FOREIGN KEY (tenant_id, despacho_id) REFERENCES despachos (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

-- De qué línea de pedido y de qué guía sale cada línea facturada. Con guía, la mercadería ya salió: la factura no
-- vuelve a mover el stock.
ALTER TABLE venta_lineas
  ADD COLUMN pedido_id uuid,
  ADD COLUMN pedido_linea smallint,
  ADD COLUMN despacho_id uuid,
  ADD COLUMN despacho_linea smallint,
  ADD CONSTRAINT venta_lineas_pedido_fk FOREIGN KEY (tenant_id, pedido_id, pedido_linea) REFERENCES pedido_lineas (tenant_id, pedido_id, linea),
  ADD CONSTRAINT venta_lineas_despacho_fk FOREIGN KEY (tenant_id, despacho_id, despacho_linea) REFERENCES despacho_lineas (tenant_id, despacho_id, linea),
  ADD CONSTRAINT venta_lineas_pedido_check CHECK ((pedido_id IS NULL) = (pedido_linea IS NULL)),
  ADD CONSTRAINT venta_lineas_despacho_check CHECK ((despacho_id IS NULL) = (despacho_linea IS NULL));
-- Al reemplazar las líneas de un borrador, Postgres busca aquí si alguna ya se facturó.
CREATE INDEX venta_lineas_pedido_idx ON venta_lineas (tenant_id, pedido_id, pedido_linea) WHERE pedido_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- documentos tributarios */

-- 52: guía de despacho electrónica. Un documento nace de una venta, de una devolución o de un despacho.
ALTER TABLE documentos ADD COLUMN despacho_id uuid;
ALTER TABLE documentos ADD CONSTRAINT documentos_despacho_fk FOREIGN KEY (tenant_id, despacho_id) REFERENCES despachos (tenant_id, id);
ALTER TABLE documentos DROP CONSTRAINT documentos_check;
ALTER TABLE documentos ADD CONSTRAINT documentos_check CHECK (num_nonnulls(venta_id, devolucion_id, despacho_id) = 1);
ALTER TABLE documentos DROP CONSTRAINT documentos_tipo_dte_check;
ALTER TABLE documentos ADD CONSTRAINT documentos_tipo_dte_check CHECK (tipo_dte IN (33, 34, 39, 41, 52, 56, 61, 110, 111, 112));
ALTER TABLE documentos ADD CONSTRAINT documentos_guia_check CHECK ((tipo_dte = 52) = (despacho_id IS NOT NULL));
CREATE UNIQUE INDEX documentos_despacho_idx ON documentos (tenant_id, despacho_id) WHERE despacho_id IS NOT NULL;
-- Una guía que se anula antes de tener folio no se emite: su documento queda anulado y sin folio.
ALTER TABLE documentos DROP CONSTRAINT documentos_check1;
ALTER TABLE documentos ADD CONSTRAINT documentos_folio_check CHECK (
  estado = 'por_emitir' OR folio IS NOT NULL OR (estado = 'anulado' AND despacho_id IS NOT NULL)
);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pedidos', 'pedido_lineas', 'despachos', 'despacho_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON pedidos, despachos TO erpia_app;
-- Las líneas de un pedido en borrador se reemplazan completas; las de una guía no cambian.
GRANT SELECT, INSERT, UPDATE, DELETE ON pedido_lineas TO erpia_app;
GRANT SELECT, INSERT ON despacho_lineas TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

UPDATE roles SET permisos = permisos || ARRAY['pedidos.ver', 'pedidos.crear', 'despachos.emitir', 'pedidos.facturar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('pedidos.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['pedidos.ver', 'despachos.emitir']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Bodega' AND NOT ('pedidos.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['pedidos.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('pedidos.ver' = ANY (permisos));
