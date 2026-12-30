-- Anticipos: lo que un cliente paga de más queda como saldo a su favor, y a un proveedor se le puede pagar antes de tener
-- su factura. Lo recibido o pagado de más se guarda en el cobro o en el pago; cada uso posterior (aplicarlo a documentos o
-- devolver el dinero) es una operación propia, con su número y su asiento. Ver apps/api/src/cobranza/anticipos.ts y
-- apps/api/src/compras/anticipos.ts.

/* ----------------------------------------------------------------------------------------------- clientes */

-- Siempre: suma de cobro_aplicaciones + anticipo = monto. Lo disponible es el anticipo menos sus usos vigentes.
ALTER TABLE cobros
  ADD COLUMN anticipo bigint NOT NULL DEFAULT 0,
  -- El pedido por el que se recibió el anticipo, si se sabe.
  ADD COLUMN pedido_id uuid,
  ADD CONSTRAINT cobros_anticipo_check CHECK (anticipo >= 0 AND anticipo <= monto AND (anticipo = 0 OR (moneda = 'CLP' AND medio <> 'compensacion'))),
  ADD CONSTRAINT cobros_pedido_check CHECK (pedido_id IS NULL OR anticipo > 0),
  ADD CONSTRAINT cobros_pedido_fk FOREIGN KEY (tenant_id, pedido_id) REFERENCES pedidos (tenant_id, id);
CREATE INDEX cobros_anticipo_idx ON cobros (tenant_id, cliente_id, fecha, numero) WHERE anticipo > 0 AND estado = 'vigente';
CREATE INDEX cobros_pedido_idx ON cobros (tenant_id, pedido_id) WHERE pedido_id IS NOT NULL;

CREATE TABLE usos_anticipo_cliente (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  cliente_id uuid NOT NULL,
  -- aplicacion: rebaja ventas a crédito. devolucion: se le devuelve el dinero.
  tipo text NOT NULL CHECK (tipo IN ('aplicacion', 'devolucion')),
  fecha date NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  medio text CHECK (medio IN ('transferencia', 'efectivo')),
  cuenta_tesoreria_id uuid,
  nota text CHECK (length(nota) <= 300),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK ((tipo = 'devolucion') = (medio IS NOT NULL)),
  CHECK ((medio IS NOT DISTINCT FROM 'transferencia') = (cuenta_tesoreria_id IS NOT NULL)),
  CHECK ((estado = 'anulado') = (anulado_en IS NOT NULL))
);
CREATE INDEX usos_anticipo_cliente_cliente_idx ON usos_anticipo_cliente (tenant_id, cliente_id, fecha DESC);

-- De qué cobro sale y a qué venta va. Sin venta en una devolución del dinero.
CREATE TABLE usos_anticipo_cliente_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  uso_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  cobro_id uuid NOT NULL,
  venta_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  PRIMARY KEY (tenant_id, uso_id, linea),
  FOREIGN KEY (tenant_id, uso_id) REFERENCES usos_anticipo_cliente (tenant_id, id),
  FOREIGN KEY (tenant_id, cobro_id) REFERENCES cobros (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id)
);
CREATE INDEX usos_anticipo_cliente_lineas_cobro_idx ON usos_anticipo_cliente_lineas (tenant_id, cobro_id);
CREATE INDEX usos_anticipo_cliente_lineas_venta_idx ON usos_anticipo_cliente_lineas (tenant_id, venta_id) WHERE venta_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- proveedores */

-- Siempre: suma de pago_aplicaciones + anticipo = monto (en pesos).
ALTER TABLE pagos_proveedores
  ADD COLUMN anticipo bigint NOT NULL DEFAULT 0,
  ADD COLUMN orden_compra_id uuid,
  ADD CONSTRAINT pagos_proveedores_anticipo_check CHECK (anticipo >= 0 AND anticipo <= monto AND (anticipo = 0 OR moneda = 'CLP')),
  ADD CONSTRAINT pagos_proveedores_orden_check CHECK (orden_compra_id IS NULL OR anticipo > 0),
  ADD CONSTRAINT pagos_proveedores_orden_fk FOREIGN KEY (tenant_id, orden_compra_id) REFERENCES ordenes_compra (tenant_id, id);
CREATE INDEX pagos_proveedores_anticipo_idx ON pagos_proveedores (tenant_id, proveedor_id, fecha, numero) WHERE anticipo > 0 AND estado = 'vigente';
CREATE INDEX pagos_proveedores_orden_idx ON pagos_proveedores (tenant_id, orden_compra_id) WHERE orden_compra_id IS NOT NULL;

CREATE TABLE usos_anticipo_proveedor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  proveedor_id uuid NOT NULL,
  -- aplicacion: rebaja documentos por pagar. devolucion: el proveedor devuelve el dinero.
  tipo text NOT NULL CHECK (tipo IN ('aplicacion', 'devolucion')),
  fecha date NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  medio text CHECK (medio IN ('transferencia', 'efectivo')),
  cuenta_tesoreria_id uuid,
  nota text CHECK (length(nota) <= 300),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK ((tipo = 'devolucion') = (medio IS NOT NULL)),
  CHECK ((medio IS NOT DISTINCT FROM 'transferencia') = (cuenta_tesoreria_id IS NOT NULL)),
  CHECK ((estado = 'anulado') = (anulado_en IS NOT NULL))
);
CREATE INDEX usos_anticipo_proveedor_proveedor_idx ON usos_anticipo_proveedor (tenant_id, proveedor_id, fecha DESC);

CREATE TABLE usos_anticipo_proveedor_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  uso_id uuid NOT NULL,
  linea smallint NOT NULL CHECK (linea > 0),
  pago_id uuid NOT NULL,
  compra_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  PRIMARY KEY (tenant_id, uso_id, linea),
  FOREIGN KEY (tenant_id, uso_id) REFERENCES usos_anticipo_proveedor (tenant_id, id),
  FOREIGN KEY (tenant_id, pago_id) REFERENCES pagos_proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id)
);
CREATE INDEX usos_anticipo_proveedor_lineas_pago_idx ON usos_anticipo_proveedor_lineas (tenant_id, pago_id);
CREATE INDEX usos_anticipo_proveedor_lineas_compra_idx ON usos_anticipo_proveedor_lineas (tenant_id, compra_id) WHERE compra_id IS NOT NULL;

/* ----------------------------------------------------------------------------------------------- conciliación */

-- El dinero devuelto por transferencia aparece en la cartola: un cargo si se le devuelve a un cliente, un abono si lo
-- devuelve un proveedor.
ALTER TABLE conciliaciones
  DROP CONSTRAINT conciliaciones_referencia_tipo_check,
  ADD CONSTRAINT conciliaciones_referencia_tipo_check
    CHECK (referencia_tipo IN ('pago_proveedor', 'cobro', 'deposito_cheque', 'movimiento_caja', 'transbank', 'asiento', 'regla', 'reembolso_anticipo', 'propina',
                               'anticipo_cliente_devuelto', 'anticipo_proveedor_devuelto'));

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['usos_anticipo_cliente', 'usos_anticipo_cliente_lineas', 'usos_anticipo_proveedor', 'usos_anticipo_proveedor_lineas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON usos_anticipo_cliente, usos_anticipo_proveedor TO erpia_app;
GRANT SELECT, INSERT ON usos_anticipo_cliente_lineas, usos_anticipo_proveedor_lineas TO erpia_app;
