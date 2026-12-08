-- Hito C1: compras y proveedores. Proveedores, órdenes de compra con aprobación, recepción de mercadería,
-- documentos de proveedores (desde API_SII o ingresados a mano), gastos, honorarios y cuentas por pagar con pagos.

CREATE TABLE proveedores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rut integer NOT NULL CHECK (rut > 0),
  dv text NOT NULL CHECK (dv ~ '^[0-9K]$'),
  razon_social text NOT NULL CHECK (length(razon_social) BETWEEN 2 AND 100),
  giro text CHECK (length(giro) <= 80),
  direccion text CHECK (length(direccion) <= 70),
  comuna text CHECK (length(comuna) <= 40),
  email text CHECK (length(email) <= 80),
  telefono text CHECK (length(telefono) <= 20),
  contacto text CHECK (length(contacto) <= 80),
  -- Plazo de pago habitual: fija el vencimiento de sus facturas si el documento no lo trae.
  dias_credito smallint NOT NULL DEFAULT 30 CHECK (dias_credito BETWEEN 0 AND 365),
  banco text CHECK (length(banco) <= 40),
  tipo_cuenta text CHECK (tipo_cuenta IN ('corriente', 'vista', 'ahorro')),
  numero_cuenta text CHECK (length(numero_cuenta) <= 30),
  -- Categoría de gasto que se propone para sus documentos sin productos.
  categoria_gasto_id uuid,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, rut)
);
CREATE INDEX proveedores_nombre_idx ON proveedores (tenant_id, lower(razon_social));

-- Clasificación de lo que no es mercadería. En el hito C2 cada categoría se asocia a su cuenta contable.
CREATE TABLE categorias_gasto (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 60),
  activa boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX categorias_gasto_nombre_idx ON categorias_gasto (tenant_id, lower(nombre));
ALTER TABLE proveedores ADD CONSTRAINT proveedores_categoria_fk FOREIGN KEY (tenant_id, categoria_gasto_id) REFERENCES categorias_gasto (tenant_id, id);

-- Lo que el sistema aprendió: el código de un ítem en las facturas de un proveedor corresponde a este producto.
CREATE TABLE proveedor_productos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proveedor_id uuid NOT NULL,
  codigo text NOT NULL CHECK (length(codigo) BETWEEN 1 AND 60),
  producto_id uuid NOT NULL,
  -- Unidades del producto por cada unidad facturada (una caja de 12 = 12).
  factor numeric(12, 3) NOT NULL DEFAULT 1 CHECK (factor > 0),
  PRIMARY KEY (tenant_id, proveedor_id, codigo),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE ordenes_compra (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  proveedor_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'por_aprobar'
    CHECK (estado IN ('por_aprobar', 'aprobada', 'recibida_parcial', 'recibida', 'cerrada', 'anulada')),
  fecha_entrega date,
  nota text CHECK (length(nota) <= 500),
  neto bigint NOT NULL CHECK (neto >= 0),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  aprobada_por uuid REFERENCES usuarios(id),
  aprobada_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE INDEX ordenes_compra_fecha_idx ON ordenes_compra (tenant_id, creada_en DESC);

CREATE TABLE orden_compra_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orden_compra_id uuid NOT NULL,
  linea smallint NOT NULL,
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  -- Costo unitario neto (sin IVA) acordado.
  costo_unitario numeric(14, 4) NOT NULL CHECK (costo_unitario >= 0),
  recibida numeric(14, 3) NOT NULL DEFAULT 0 CHECK (recibida >= 0),
  PRIMARY KEY (tenant_id, orden_compra_id, linea),
  FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

-- Documentos de proveedores: facturas, notas, boletas de honorarios y gastos sin documento electrónico.
-- El signo lo da el tipo: una nota de crédito resta del saldo con el proveedor.
CREATE TABLE compras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proveedor_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN (
    'factura', 'factura_exenta', 'factura_compra', 'nota_debito', 'nota_credito', 'boleta_honorarios', 'boleta', 'sin_documento'
  )),
  -- Código SII del documento (33, 34, 46, 56, 61); NULL en los que no son DTE.
  tipo_dte smallint,
  folio bigint,
  fecha_emision date NOT NULL,
  fecha_vencimiento date NOT NULL,
  neto bigint NOT NULL DEFAULT 0 CHECK (neto >= 0),
  exento bigint NOT NULL DEFAULT 0 CHECK (exento >= 0),
  iva bigint NOT NULL DEFAULT 0 CHECK (iva >= 0),
  -- IVA que no da derecho a crédito fiscal (por ejemplo, de gastos rechazados): se suma al costo o al gasto.
  iva_no_recuperable bigint NOT NULL DEFAULT 0 CHECK (iva_no_recuperable >= 0 AND iva_no_recuperable <= iva),
  otros_impuestos bigint NOT NULL DEFAULT 0 CHECK (otros_impuestos >= 0),
  -- Retención de honorarios, o IVA retenido en una factura de compra: se paga al SII, no al proveedor.
  retencion bigint NOT NULL DEFAULT 0 CHECK (retencion >= 0),
  total bigint NOT NULL CHECK (total >= 0),
  origen text NOT NULL CHECK (origen IN ('api_sii', 'manual')),
  api_sii_id uuid,
  estado text NOT NULL DEFAULT 'por_revisar' CHECK (estado IN ('por_revisar', 'aceptada', 'reclamada', 'anulada')),
  -- Estado comercial en el SII (pendiente, aceptado, aceptado_con_reparos, rechazado) y plazo de 8 días para reclamar.
  estado_sii text,
  plazo_reclamo date,
  acuse_recibo boolean NOT NULL DEFAULT false,
  orden_compra_id uuid,
  -- Nota de crédito o débito: documento al que se refiere.
  referencia_id uuid,
  sucursal_id uuid NOT NULL,
  -- La mercadería entra al stock al aceptar el documento, salvo que ya haya entrado con una recepción.
  ingresa_stock boolean NOT NULL DEFAULT true,
  nota text CHECK (length(nota) <= 500),
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  revisada_por uuid REFERENCES usuarios(id),
  revisada_en timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id),
  FOREIGN KEY (tenant_id, referencia_id) REFERENCES compras (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
-- Un documento de proveedor no se registra dos veces.
CREATE UNIQUE INDEX compras_documento_idx ON compras (tenant_id, proveedor_id, tipo, folio) WHERE folio IS NOT NULL AND estado <> 'anulada';
CREATE UNIQUE INDEX compras_api_sii_idx ON compras (tenant_id, api_sii_id) WHERE api_sii_id IS NOT NULL;
CREATE INDEX compras_fecha_idx ON compras (tenant_id, fecha_emision DESC);
CREATE INDEX compras_vencimiento_idx ON compras (tenant_id, fecha_vencimiento) WHERE estado = 'aceptada';

CREATE TABLE compra_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  compra_id uuid NOT NULL,
  linea smallint NOT NULL,
  descripcion text NOT NULL CHECK (length(descripcion) <= 200),
  -- Código del ítem en el documento del proveedor, para aprender su producto.
  codigo text CHECK (length(codigo) <= 60),
  -- Mercadería: producto que entra al stock. Gasto: su categoría. Una de las dos.
  producto_id uuid,
  categoria_gasto_id uuid,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  -- Unidades del producto por unidad del documento.
  factor numeric(12, 3) NOT NULL DEFAULT 1 CHECK (factor > 0),
  costo_unitario numeric(14, 4) NOT NULL CHECK (costo_unitario >= 0),
  total bigint NOT NULL CHECK (total >= 0),
  exento boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, compra_id, linea),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  FOREIGN KEY (tenant_id, categoria_gasto_id) REFERENCES categorias_gasto (tenant_id, id)
);

-- Recepción de mercadería contra una orden de compra (o sin orden): ingresa el stock.
CREATE TABLE recepciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  orden_compra_id uuid,
  proveedor_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  -- Documento que acompañó a la mercadería (guía o factura), si se conoce.
  documento text CHECK (length(documento) <= 60),
  compra_id uuid,
  nota text CHECK (length(nota) <= 500),
  recibida_por uuid NOT NULL REFERENCES usuarios(id),
  recibida_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id)
);

CREATE TABLE recepcion_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recepcion_id uuid NOT NULL,
  linea smallint NOT NULL,
  producto_id uuid NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  costo_unitario numeric(14, 4) NOT NULL CHECK (costo_unitario >= 0),
  PRIMARY KEY (tenant_id, recepcion_id, linea),
  FOREIGN KEY (tenant_id, recepcion_id) REFERENCES recepciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id)
);

-- Pagos a proveedores. Un pago puede saldar varios documentos y un documento recibir varios pagos.
CREATE TABLE pagos_proveedores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  proveedor_id uuid NOT NULL,
  fecha date NOT NULL,
  medio text NOT NULL CHECK (medio IN ('transferencia', 'cheque', 'efectivo', 'tarjeta', 'compensacion')),
  monto bigint NOT NULL CHECK (monto > 0),
  referencia text CHECK (length(referencia) <= 60),
  nota text CHECK (length(nota) <= 300),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id)
);

CREATE TABLE pago_aplicaciones (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pago_id uuid NOT NULL,
  compra_id uuid NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  PRIMARY KEY (tenant_id, pago_id, compra_id),
  FOREIGN KEY (tenant_id, pago_id) REFERENCES pagos_proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id)
);
CREATE INDEX pago_aplicaciones_compra_idx ON pago_aplicaciones (tenant_id, compra_id);

-- Categorías de gasto iniciales de las empresas existentes (las nuevas las crea el registro).
INSERT INTO categorias_gasto (tenant_id, nombre)
SELECT t.id, n FROM tenants t CROSS JOIN unnest(ARRAY[
  'Arriendo', 'Servicios básicos', 'Mantención y reparaciones', 'Transporte y fletes', 'Publicidad',
  'Honorarios', 'Materiales de oficina', 'Comisiones y gastos bancarios', 'Combustible', 'Otros gastos'
]) AS n;

-- Última sincronización de documentos recibidos desde API_SII.
ALTER TABLE tenants ADD COLUMN recibidos_sincronizados_en timestamptz;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'proveedores', 'categorias_gasto', 'proveedor_productos', 'ordenes_compra', 'orden_compra_lineas', 'compras', 'compra_lineas',
    'recepciones', 'recepcion_lineas', 'pagos_proveedores', 'pago_aplicaciones'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON proveedores, categorias_gasto, ordenes_compra, orden_compra_lineas, compras, recepciones, pagos_proveedores TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON proveedor_productos, compra_lineas TO erpia_app;
GRANT SELECT, INSERT ON recepcion_lineas, pago_aplicaciones TO erpia_app;
