-- Documentos relacionados: índices para recorrer la cadena de un documento en ambos sentidos.
CREATE INDEX recepciones_orden_idx ON recepciones (tenant_id, orden_compra_id) WHERE orden_compra_id IS NOT NULL;
CREATE INDEX compras_orden_idx ON compras (tenant_id, orden_compra_id) WHERE orden_compra_id IS NOT NULL;
CREATE INDEX compras_referencia_idx ON compras (tenant_id, referencia_id) WHERE referencia_id IS NOT NULL;
CREATE INDEX ventas_referencia_idx ON ventas (tenant_id, venta_referencia_id) WHERE venta_referencia_id IS NOT NULL;
