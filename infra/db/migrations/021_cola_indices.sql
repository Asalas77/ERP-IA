-- Robustez de la cola de trabajos, del outbox de integraciones y del seguimiento de DTE, más índices faltantes.

-- ---------- Cola de trabajos: arrendamiento con latido ----------
-- Un trabajo "en_curso" pertenece a quien lo tomó (bloqueado_por, un token por toma) hasta bloqueado_hasta. Mientras
-- corre, el worker renueva bloqueado_hasta; solo se puede volver a tomar cuando el arrendamiento venció (la instancia
-- se cayó). Quien termina verifica que sigue siendo dueño antes de marcarlo.
ALTER TABLE jobs ADD COLUMN bloqueado_hasta timestamptz;
ALTER TABLE jobs ADD COLUMN bloqueado_por text;
-- Trabajos en curso de antes de esta migración: se les da el mismo plazo que tenían (5 minutos desde que se tomaron).
UPDATE jobs SET bloqueado_hasta = bloqueado_en + interval '5 minutes' WHERE estado = 'en_curso' AND bloqueado_en IS NOT NULL;
UPDATE jobs SET bloqueado_hasta = now() WHERE estado = 'en_curso' AND bloqueado_hasta IS NULL;
CREATE INDEX jobs_arriendo_idx ON jobs (bloqueado_hasta) WHERE estado = 'en_curso';
-- Purga de trabajos terminados.
CREATE INDEX jobs_terminados_idx ON jobs (terminado_en) WHERE estado IN ('hecho', 'fallido');

-- ---------- Outbox: orden por recurso y estado terminal ----------
-- "muerto": sin entrega tras 24 horas fallando; ya no se reintenta solo (se puede reintentar a mano). "fallido" queda
-- solo por compatibilidad con filas antiguas, que pasan a "muerto".
ALTER TABLE outbox_eventos DROP CONSTRAINT outbox_eventos_estado_check;
ALTER TABLE outbox_eventos ADD CONSTRAINT outbox_eventos_estado_check
  CHECK (estado IN ('pendiente', 'entregado', 'fallido', 'muerto', 'descartado'));
UPDATE outbox_eventos SET estado = 'muerto' WHERE estado = 'fallido';
-- Orden de llegada estricto (creado_en se repite dentro de una transacción y el id es aleatorio).
ALTER TABLE outbox_eventos ADD COLUMN secuencia bigint GENERATED ALWAYS AS IDENTITY;
-- Reintento manual de un evento muerto: el plazo de 24 horas se cuenta desde aquí.
ALTER TABLE outbox_eventos ADD COLUMN reactivado_en timestamptz;
-- Un evento no se envía si hay otro anterior sin entregar del mismo recurso al mismo sistema.
CREATE INDEX outbox_eventos_recurso_idx ON outbox_eventos (tenant_id, sistema_destino, recurso_id, secuencia)
  WHERE recurso_id IS NOT NULL AND estado = 'pendiente';

-- ---------- Documentos tributarios: seguimiento rotativo ----------
ALTER TABLE documentos ADD COLUMN consultado_en timestamptz;
CREATE INDEX documentos_api_sii_idx ON documentos (tenant_id, api_sii_id) WHERE api_sii_id IS NOT NULL;
CREATE INDEX documentos_fecha_emision_idx ON documentos (tenant_id, fecha_emision) WHERE fecha_emision IS NOT NULL;

-- ---------- Índices de claves foráneas consultadas por venta ----------
CREATE INDEX devoluciones_venta_idx ON devoluciones (tenant_id, venta_id);
CREATE INDEX comandas_venta_idx ON comandas (tenant_id, venta_id);
