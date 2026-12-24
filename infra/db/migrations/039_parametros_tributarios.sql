-- Las tasas de impuestos dejan de estar en el código: cada empresa las tiene en estas tablas, con la fecha desde la que
-- rigen, y las cambia en Impuestos › Configuración. Un documento usa la tasa vigente en su fecha.

CREATE TABLE tasas_impuestos (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  -- 'iva', 'retencion_honorarios', 'derechos_aduana' o el código de un impuesto adicional ('24').
  impuesto text NOT NULL CHECK (impuesto IN ('iva', 'retencion_honorarios', 'derechos_aduana') OR impuesto ~ '^[0-9]{1,6}$'),
  desde date NOT NULL,
  tasa numeric(6, 3) NOT NULL CHECK (tasa BETWEEN 0 AND 100),
  PRIMARY KEY (tenant_id, impuesto, desde)
);

CREATE TABLE impuestos_adicionales (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  -- Código del SII con que viene en los documentos (CodImpAdic).
  codigo integer NOT NULL CHECK (codigo BETWEEN 1 AND 999999),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  -- costo: es parte del costo de la mercadería; anticipo: se descuenta del IVA a pagar en el F29; no_suma: el documento lo
  -- informa pero no es parte de su total (IVA retenido).
  tratamiento text NOT NULL CHECK (tratamiento IN ('costo', 'anticipo', 'no_suma')),
  activo boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, codigo)
);

/** Valores iniciales de una empresa. Lo que ya existe no se toca. */
CREATE FUNCTION sembrar_parametros_tributarios(empresa uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO impuestos_adicionales (tenant_id, codigo, nombre, tratamiento)
  SELECT empresa, x.codigo, x.nombre, x.tratamiento FROM (VALUES
    (24, 'Licores, pisco y destilados', 'costo'),
    (25, 'Vinos', 'costo'),
    (26, 'Cervezas y bebidas alcohólicas', 'costo'),
    (27, 'Bebidas analcohólicas', 'costo'),
    (271, 'Bebidas analcohólicas con alto contenido de azúcar', 'costo'),
    (17, 'IVA anticipado de faenamiento de carne', 'anticipo'),
    (18, 'IVA anticipado de carne', 'anticipo'),
    (19, 'IVA anticipado de harina', 'anticipo'),
    (15, 'IVA retenido total', 'no_suma')
  ) AS x(codigo, nombre, tratamiento)
  ON CONFLICT DO NOTHING;
  INSERT INTO tasas_impuestos (tenant_id, impuesto, desde, tasa)
  SELECT empresa, x.impuesto, x.desde::date, x.tasa FROM (VALUES
    ('iva', '2003-10-01', 19),
    -- Retención de honorarios: Ley 21.133.
    ('retencion_honorarios', '2024-01-01', 13.75),
    ('retencion_honorarios', '2025-01-01', 14.5),
    ('retencion_honorarios', '2026-01-01', 15.25),
    ('retencion_honorarios', '2027-01-01', 16),
    ('retencion_honorarios', '2028-01-01', 17),
    ('derechos_aduana', '2003-01-01', 6),
    -- Bebidas: Ley 20.780.
    ('24', '2014-10-01', 31.5),
    ('25', '2014-10-01', 20.5),
    ('26', '2014-10-01', 20.5),
    ('27', '2014-10-01', 10),
    ('271', '2014-10-01', 18),
    -- Anticipos de IVA: resoluciones exentas 3722 (carne y faenamiento) y 5282 (harina) del 2000.
    ('17', '2000-08-01', 5),
    ('18', '2000-08-01', 5),
    ('19', '2000-08-01', 12),
    ('15', '2003-10-01', 19)
  ) AS x(impuesto, desde, tasa)
  ON CONFLICT DO NOTHING;
$$;

SELECT sembrar_parametros_tributarios(id) FROM tenants;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tasas_impuestos', 'impuestos_adicionales'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON tasas_impuestos TO erpia_app;
GRANT SELECT, INSERT, UPDATE ON impuestos_adicionales TO erpia_app;

/** Tasa (%) vigente a una fecha en la empresa de la sesión; antes de la primera registrada, la primera. */
CREATE FUNCTION tasa_impuesto(cual text, dia date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT tasa FROM tasas_impuestos WHERE impuesto = cual ORDER BY desde <= dia DESC, CASE WHEN desde <= dia THEN dia - desde ELSE desde - dia END LIMIT 1
$$;

-- El impuesto que se suma al costo ya no es solo el de las bebidas: lo decide el tratamiento de cada código.
ALTER TABLE compras RENAME COLUMN impuesto_bebidas TO impuesto_costo;
ALTER TABLE compras ADD COLUMN iva_anticipado bigint NOT NULL DEFAULT 0 CHECK (iva_anticipado >= 0);
