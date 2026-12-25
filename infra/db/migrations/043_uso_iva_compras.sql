-- Para qué se usa cada compra con IVA: ventas afectas (crédito completo), uso común (crédito proporcional en el F29) o
-- ventas exentas (sin crédito: todo su IVA es no recuperable).
ALTER TABLE compras ADD COLUMN uso_iva text NOT NULL DEFAULT 'afecto' CHECK (uso_iva IN ('afecto', 'comun', 'exento'));
CREATE INDEX compras_uso_comun_idx ON compras (tenant_id, fecha_emision) WHERE uso_iva = 'comun';
