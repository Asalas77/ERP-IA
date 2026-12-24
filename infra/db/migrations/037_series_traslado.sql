-- Los números de serie viajan con su traslado: al enviar salen del origen, y al recibir quedan en el destino o, los que no
-- llegaron, de baja. En camino no se pueden vender.

ALTER TABLE series DROP CONSTRAINT series_estado_check;
ALTER TABLE series ADD CONSTRAINT series_estado_check CHECK (estado IN ('disponible', 'vendida', 'baja', 'en_camino'));

CREATE TABLE traslado_series (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  traslado_id uuid NOT NULL,
  serie_id uuid NOT NULL,
  -- Nulo mientras va en camino o si el traslado se anuló.
  llego boolean,
  PRIMARY KEY (traslado_id, serie_id),
  FOREIGN KEY (tenant_id, traslado_id) REFERENCES traslados (tenant_id, id),
  FOREIGN KEY (tenant_id, serie_id) REFERENCES series (tenant_id, id)
);
CREATE INDEX traslado_series_serie_idx ON traslado_series (tenant_id, serie_id);

ALTER TABLE traslado_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE traslado_series FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON traslado_series
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON traslado_series TO erpia_app;
