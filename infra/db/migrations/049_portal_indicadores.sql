-- Tipos de cambio y UTM desde un portal de indicadores en internet (ver apps/api/src/monedas/indicadores.ts).

ALTER TABLE tipos_cambio DROP CONSTRAINT tipos_cambio_fuente_check;
ALTER TABLE tipos_cambio ADD CONSTRAINT tipos_cambio_fuente_check CHECK (fuente IN ('manual', 'cmf', 'importado', 'mindicador'));

-- Lo que ya estaba lo escribió una persona: la descarga no lo toca.
ALTER TABLE utm_empresa ADD COLUMN fuente text NOT NULL DEFAULT 'manual' CHECK (fuente IN ('manual', 'mindicador'));

-- Cómo se conecta cada empresa y cómo le fue la última vez. Sin fila valen los valores por defecto.
CREATE TABLE indicadores_empresa (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  automatico boolean NOT NULL DEFAULT true,
  fuente text NOT NULL DEFAULT 'mindicador' CHECK (fuente IN ('mindicador', 'cmf')),
  -- Hora de Chile de la descarga diaria.
  hora smallint NOT NULL DEFAULT 7 CHECK (hora BETWEEN 0 AND 23),
  ultima_en timestamptz,
  ultimo_error text
);

ALTER TABLE indicadores_empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE indicadores_empresa FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON indicadores_empresa
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON indicadores_empresa TO erpia_app;
