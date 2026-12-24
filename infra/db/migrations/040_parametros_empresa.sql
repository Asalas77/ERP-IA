-- Topes, plazos y tolerancias que estaban en el código. Aquí queda solo lo que cada empresa cambió; el catálogo, con el valor
-- con que parte cada parámetro y sus límites, está en packages/dominio/src/parametros.ts.
CREATE TABLE parametros (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  clave text NOT NULL,
  valor numeric(12, 4) NOT NULL,
  PRIMARY KEY (tenant_id, clave)
);
ALTER TABLE parametros ENABLE ROW LEVEL SECURITY;
ALTER TABLE parametros FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON parametros
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON parametros TO erpia_app;

-- El impuesto de primera categoría de cada régimen (el transparente no lo paga) y la restitución del crédito en el semi
-- integrado también cambian por ley, así que se suman a las tasas con fecha.
ALTER TABLE tasas_impuestos DROP CONSTRAINT tasas_impuestos_impuesto_check;
ALTER TABLE tasas_impuestos ADD CONSTRAINT tasas_impuestos_impuesto_check
  CHECK (impuesto IN ('iva', 'retencion_honorarios', 'derechos_aduana', 'renta_pro_pyme_general', 'renta_semi_integrado', 'restitucion_credito') OR impuesto ~ '^[0-9]{1,6}$');

ALTER FUNCTION sembrar_parametros_tributarios(uuid) RENAME TO sembrar_impuestos_documentos;

CREATE FUNCTION sembrar_parametros_tributarios(empresa uuid) RETURNS void LANGUAGE sql AS $$
  SELECT sembrar_impuestos_documentos(empresa);
  INSERT INTO tasas_impuestos (tenant_id, impuesto, desde, tasa)
  SELECT empresa, x.impuesto, x.desde::date, x.tasa FROM (VALUES
    -- Pro Pyme general (14 D N° 3): Ley 21.755 y circular 53 del SII de 2025; desde 2029, Ley 21.850.
    ('renta_pro_pyme_general', '2024-01-01', 25),
    ('renta_pro_pyme_general', '2025-01-01', 12.5),
    ('renta_pro_pyme_general', '2028-01-01', 15),
    ('renta_pro_pyme_general', '2029-01-01', 23),
    -- Semi integrado (14 A): rebaja gradual de la Ley 21.850.
    ('renta_semi_integrado', '2020-01-01', 27),
    ('renta_semi_integrado', '2027-01-01', 25.5),
    ('renta_semi_integrado', '2028-01-01', 24),
    ('renta_semi_integrado', '2029-01-01', 23),
    ('restitucion_credito', '2020-01-01', 35),
    ('restitucion_credito', '2027-01-01', 30),
    ('restitucion_credito', '2028-01-01', 20),
    ('restitucion_credito', '2029-01-01', 0)
  ) AS x(impuesto, desde, tasa)
  ON CONFLICT DO NOTHING;
$$;

-- Las tablas ya aíslan por empresa: se siembra una a la vez, cada una en su contexto.
DO $$
DECLARE e uuid; antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    PERFORM sembrar_parametros_tributarios(e);
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
