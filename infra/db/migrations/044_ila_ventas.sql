-- El impuesto adicional de las bebidas (ILA) en las ventas a otros comerciantes: se suma a la factura y se declara en el F29.

-- Clientes que compran para revender: su factura lleva el impuesto. El consumidor final no lo paga aparte.
ALTER TABLE clientes ADD COLUMN revende boolean NOT NULL DEFAULT false;

-- Códigos del F29 de cada impuesto que se cobra al vender: el débito, lo recargado en las facturas de compra y el crédito.
-- Sin ellos, el impuesto no se cobra en las ventas.
ALTER TABLE impuestos_adicionales
  ADD COLUMN f29_debito integer CHECK (f29_debito BETWEEN 1 AND 9999),
  ADD COLUMN f29_compras integer CHECK (f29_compras BETWEEN 1 AND 9999),
  ADD COLUMN f29_credito integer CHECK (f29_credito BETWEEN 1 AND 9999),
  ADD CONSTRAINT impuestos_adicionales_f29 CHECK (num_nonnulls(f29_debito, f29_compras, f29_credito) IN (0, 3));

/** Códigos iniciales según el formulario 29 vigente (líneas del impuesto adicional a las bebidas). Lo que ya existe no se toca. */
CREATE FUNCTION sembrar_codigos_ila(empresa uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE impuestos_adicionales i SET f29_debito = x.debito, f29_compras = x.compras, f29_credito = x.credito
    FROM (VALUES (24, 577, 575, 576), (25, 32, 574, 33), (26, 150, 580, 149), (27, 146, 582, 85), (271, 752, 753, 754)) AS x(codigo, debito, compras, credito)
   WHERE i.tenant_id = empresa AND i.codigo = x.codigo AND i.f29_debito IS NULL;
$$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    PERFORM sembrar_codigos_ila(t.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE ventas
  ADD COLUMN impuesto_adicional bigint NOT NULL DEFAULT 0 CHECK (impuesto_adicional >= 0),
  -- [{codigo, tasa, base, monto}]: lo que va en el documento.
  ADD COLUMN detalle_adicional jsonb NOT NULL DEFAULT '[]';
ALTER TABLE devoluciones
  ADD COLUMN impuesto_adicional bigint NOT NULL DEFAULT 0 CHECK (impuesto_adicional >= 0),
  ADD COLUMN detalle_adicional jsonb NOT NULL DEFAULT '[]';
ALTER TABLE despachos
  ADD COLUMN impuesto_adicional bigint NOT NULL DEFAULT 0 CHECK (impuesto_adicional >= 0),
  ADD COLUMN detalle_adicional jsonb NOT NULL DEFAULT '[]';
ALTER TABLE cotizaciones ADD COLUMN impuesto_adicional bigint NOT NULL DEFAULT 0 CHECK (impuesto_adicional >= 0);
ALTER TABLE pedidos ADD COLUMN impuesto_adicional bigint NOT NULL DEFAULT 0 CHECK (impuesto_adicional >= 0);

-- El impuesto con que se vendió cada línea, para que la nota de crédito lo revierta igual aunque después cambie la tasa.
ALTER TABLE venta_lineas
  ADD COLUMN codigo_impuesto integer,
  ADD COLUMN tasa_impuesto numeric(6, 3),
  ADD CONSTRAINT venta_lineas_impuesto CHECK ((codigo_impuesto IS NULL) = (tasa_impuesto IS NULL));

CREATE UNIQUE INDEX impuestos_adicionales_f29_debito ON impuestos_adicionales (tenant_id, f29_debito);
CREATE UNIQUE INDEX impuestos_adicionales_f29_compras ON impuestos_adicionales (tenant_id, f29_compras);
CREATE UNIQUE INDEX impuestos_adicionales_f29_credito ON impuestos_adicionales (tenant_id, f29_credito);
