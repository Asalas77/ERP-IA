-- El impuesto adicional a las bebidas (ILA) de las compras es costo de la mercadería para quien vende al consumidor
-- final. Se guarda cuánto de los otros impuestos del documento es de bebidas, y cuánto le toca a cada línea.

ALTER TABLE compras ADD COLUMN impuesto_bebidas bigint NOT NULL DEFAULT 0 CHECK (impuesto_bebidas >= 0);

ALTER TABLE compra_lineas
  -- Código del impuesto adicional que el proveedor informó en la línea (CodImpAdic).
  ADD COLUMN codigo_impuesto integer,
  ADD COLUMN impuesto bigint NOT NULL DEFAULT 0 CHECK (impuesto >= 0);

-- Parte de costo_unitario que es impuesto a las bebidas: la orden de compra solo lleva el costo neto.
ALTER TABLE recepcion_lineas ADD COLUMN impuesto_unitario numeric(14, 4) NOT NULL DEFAULT 0 CHECK (impuesto_unitario >= 0);
