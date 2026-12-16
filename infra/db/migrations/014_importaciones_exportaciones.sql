-- Hito C7.2: importaciones con DIN y costeo, y exportaciones. Montos en pesos: bigint; montos en moneda de origen:
-- numeric(18,4); tipos de cambio: numeric(18,6), como en C7.1. Todo lo existente queda igual (CLP, sin importación).

/* ----------------------------------------------------------------------------------------------- importaciones */

-- Una importación agrupa la factura del proveedor extranjero, los gastos de internación chilenos y la DIN. Mientras
-- está abierta, todo se acumula en «Mercaderías en tránsito»; al costearla, el total pasa al inventario y la mercadería
-- entra al stock de la sucursal de destino con su costo unitario final.
CREATE TABLE importaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  proveedor_id uuid NOT NULL,
  moneda text NOT NULL CHECK (moneda IN ('USD', 'EUR', 'CLF')),
  referencia text NOT NULL CHECK (length(referencia) BETWEEN 3 AND 120),
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'costeada', 'anulada')),
  sucursal_id uuid NOT NULL,
  criterio text NOT NULL DEFAULT 'valor' CHECK (criterio IN ('valor', 'cantidad', 'peso')),
  -- DIN: valores en la moneda de la importación y su equivalente en pesos al tipo de cambio de Aduana.
  din_numero text CHECK (length(din_numero) <= 30),
  din_fecha date,
  din_tipo_cambio numeric(18, 6) CHECK (din_tipo_cambio > 0),
  fob numeric(18, 4) NOT NULL DEFAULT 0 CHECK (fob >= 0),
  flete numeric(18, 4) NOT NULL DEFAULT 0 CHECK (flete >= 0),
  seguro numeric(18, 4) NOT NULL DEFAULT 0 CHECK (seguro >= 0),
  cif numeric(18, 4) NOT NULL DEFAULT 0 CHECK (cif >= 0),
  cif_pesos bigint NOT NULL DEFAULT 0 CHECK (cif_pesos >= 0),
  derechos_porcentaje numeric(5, 2) NOT NULL DEFAULT 6 CHECK (derechos_porcentaje BETWEEN 0 AND 100),
  derechos bigint NOT NULL DEFAULT 0 CHECK (derechos >= 0),
  iva bigint NOT NULL DEFAULT 0 CHECK (iva >= 0),
  otros_impuestos bigint NOT NULL DEFAULT 0 CHECK (otros_impuestos >= 0),
  -- Pago de la DIN: con él, el IVA entra al F29 del mes de pago_fecha.
  pago_fecha date,
  pago_cuenta_tesoreria_id uuid,
  -- Costeo: total que pasó al inventario.
  costeada_en date,
  costo_total bigint CHECK (costo_total >= 0),
  anulada_en date,
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 200),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, pago_cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK ((pago_fecha IS NULL) = (pago_cuenta_tesoreria_id IS NULL)),
  CHECK (estado <> 'costeada' OR (pago_fecha IS NOT NULL AND costeada_en IS NOT NULL AND costo_total IS NOT NULL)),
  CHECK (estado <> 'anulada' OR pago_fecha IS NULL)
);
CREATE INDEX importaciones_estado_idx ON importaciones (tenant_id, estado, creada_en DESC);
CREATE INDEX importaciones_pago_idx ON importaciones (tenant_id, pago_fecha) WHERE pago_fecha IS NOT NULL;

-- Una compra pertenece como máximo a una importación: la factura del proveedor extranjero (mercadería) o un gasto de
-- internación chileno (agente de aduanas, flete local, almacenaje...).
ALTER TABLE compras
  ADD COLUMN importacion_id uuid,
  ADD CONSTRAINT compras_importacion_fk FOREIGN KEY (tenant_id, importacion_id) REFERENCES importaciones (tenant_id, id);
CREATE INDEX compras_importacion_idx ON compras (tenant_id, importacion_id) WHERE importacion_id IS NOT NULL;

-- Peso de la línea (kg), para prorratear una importación por peso.
ALTER TABLE compra_lineas ADD COLUMN peso numeric(14, 3) CHECK (peso >= 0);

/* ----------------------------------------------------------------------------------------------- clientes extranjeros */

-- Como los proveedores de C7.1: sin RUT, con su país (código de Aduana, Anexo 51-9, el que pide la factura de
-- exportación) y su identificador fiscal (NumId del DTE 110).
ALTER TABLE clientes
  ALTER COLUMN rut DROP NOT NULL,
  ALTER COLUMN dv DROP NOT NULL,
  ADD COLUMN extranjero boolean NOT NULL DEFAULT false,
  ADD COLUMN pais smallint CHECK (pais BETWEEN 1 AND 999),
  ADD COLUMN identificador_fiscal text CHECK (length(identificador_fiscal) <= 20),
  ADD CONSTRAINT clientes_extranjero_check CHECK (extranjero = (rut IS NULL) AND (rut IS NULL) = (dv IS NULL)),
  ADD CONSTRAINT clientes_extranjero_pais_check CHECK (NOT extranjero OR pais IS NOT NULL);

/* ----------------------------------------------------------------------------------------------- exportaciones */

-- Factura de exportación (DTE 110): una venta sin caja ni turno (como la nota de débito), toda exenta, en moneda
-- extranjera. Los montos de siempre van en pesos al tipo de cambio del documento; total_origen y saldo_origen en la
-- moneda. `aduana` guarda los datos de Aduana del documento (códigos de las tablas del Anexo 51).
ALTER TABLE ventas DROP CONSTRAINT ventas_tipo_documento_check;
ALTER TABLE ventas DROP CONSTRAINT ventas_caja_check;
ALTER TABLE ventas
  ADD CONSTRAINT ventas_tipo_documento_check CHECK (tipo_documento IN ('boleta', 'factura', 'nota_debito', 'factura_exportacion')),
  ADD CONSTRAINT ventas_caja_check CHECK (tipo_documento IN ('nota_debito', 'factura_exportacion') OR (caja_id IS NOT NULL AND turno_id IS NOT NULL)),
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR')),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD COLUMN total_origen numeric(18, 4) CHECK (total_origen >= 0),
  ADD COLUMN saldo_origen numeric(18, 4) CHECK (saldo_origen >= 0),
  ADD COLUMN aduana jsonb CHECK (aduana IS NULL OR jsonb_typeof(aduana) = 'object'),
  ADD COLUMN nota text CHECK (length(nota) <= 300),
  ADD COLUMN motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  ADD COLUMN anulada_en timestamptz,
  ADD CONSTRAINT ventas_moneda_origen_check CHECK (
    (moneda = 'CLP' AND tipo_cambio IS NULL AND total_origen IS NULL AND saldo_origen IS NULL)
    OR (moneda <> 'CLP' AND tipo_cambio IS NOT NULL AND total_origen IS NOT NULL AND saldo_origen IS NOT NULL AND tipo_documento = 'factura_exportacion')
  );

ALTER TABLE venta_lineas
  ADD COLUMN precio_unitario_origen numeric(18, 4) CHECK (precio_unitario_origen >= 0),
  ADD COLUMN total_origen numeric(18, 4) CHECK (total_origen >= 0);

-- Documentos de exportación: 110 factura, 111 nota de débito y 112 nota de crédito (111 y 112 aún no se emiten).
ALTER TABLE documentos DROP CONSTRAINT documentos_tipo_dte_check;
ALTER TABLE documentos ADD CONSTRAINT documentos_tipo_dte_check CHECK (tipo_dte IN (33, 34, 39, 41, 56, 61, 110, 111, 112));

/* ----------------------------------------------------------------------------------------------- cobros en moneda extranjera */

-- Como los pagos a proveedores de C7.1: `monto` son los pesos recibidos; en cada aplicación, `monto` son los pesos
-- rebajados de la venta a su valor registrado y `monto_origen` lo cobrado en la moneda de la venta.
ALTER TABLE cobros
  ADD COLUMN moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR')),
  ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen > 0),
  ADD COLUMN tipo_cambio numeric(18, 6) CHECK (tipo_cambio > 0),
  ADD CONSTRAINT cobros_moneda_origen_check CHECK ((moneda = 'CLP') = (monto_origen IS NULL) AND (monto_origen IS NULL) = (tipo_cambio IS NULL));
ALTER TABLE cobro_aplicaciones ADD COLUMN monto_origen numeric(18, 4) CHECK (monto_origen > 0);

/* ----------------------------------------------------------------------------------------------- RLS */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['importaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON importaciones TO erpia_app;
