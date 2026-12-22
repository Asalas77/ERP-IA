-- Hito C9.2: consolidación de grupos de empresas. Un grupo pertenece a la empresa matriz (su tenant_id) y reúne a otras
-- empresas de la plataforma como filiales (más del 50 %) o asociadas (del 20 al 50 %). La consolidación no contabiliza
-- nada: es un cálculo de presentación sobre los libros IFRS de cada empresa más las eliminaciones manuales guardadas
-- aquí. Todas las reglas quedan por validar con el contador. Sin grupos, nada cambia.

/* ----------------------------------------------------------------------------------------------- grupos */

-- `moneda`: moneda de presentación del grupo (los libros de cada empresa siempre están en pesos).
CREATE TABLE grupos_consolidacion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 100),
  moneda text NOT NULL DEFAULT 'CLP' CHECK (moneda IN ('CLP', 'USD', 'EUR')),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- miembros */

-- Otra empresa de la plataforma (nunca la matriz). `desde`: fecha de adquisición o de inicio del control.
-- `cuenta_inversion_id`: cuenta de la matriz donde está registrada la inversión en esa empresa (opcional).
-- `tipo_cambio_historico`: para convertir el capital de esa empresa (si falta, el tipo de cambio de `desde`).
CREATE TABLE grupo_miembros (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  grupo_id uuid NOT NULL,
  empresa_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('filial', 'asociada')),
  participacion numeric(7, 4) NOT NULL CHECK (participacion > 0 AND participacion <= 100),
  desde date NOT NULL,
  cuenta_inversion_id uuid,
  tipo_cambio_historico numeric(18, 6) CHECK (tipo_cambio_historico > 0),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grupo_id, empresa_id),
  CHECK (empresa_id <> tenant_id),
  CHECK ((tipo = 'filial' AND participacion > 50) OR (tipo = 'asociada' AND participacion BETWEEN 20 AND 50)),
  FOREIGN KEY (tenant_id, grupo_id) REFERENCES grupos_consolidacion (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cuenta_inversion_id) REFERENCES cuentas (tenant_id, id)
);
CREATE INDEX grupo_miembros_grupo_idx ON grupo_miembros (tenant_id, grupo_id);

/* ----------------------------------------------------------------------------------------------- eliminaciones */

-- Eliminaciones manuales de un año (utilidad no realizada en inventarios, plusvalía, dividendos entre empresas...):
-- `lineas` = [{ linea: código EEFF sf_* o rf_*, debe, haber }] en la moneda del grupo, cuadradas (lo valida el servicio).
CREATE TABLE eliminaciones_manuales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  grupo_id uuid NOT NULL,
  anio smallint NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
  glosa text NOT NULL CHECK (length(glosa) BETWEEN 2 AND 200),
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 5 AND 300),
  lineas jsonb NOT NULL CHECK (jsonb_typeof(lineas) = 'array'),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, grupo_id) REFERENCES grupos_consolidacion (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX eliminaciones_manuales_grupo_idx ON eliminaciones_manuales (tenant_id, grupo_id, anio);

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['grupos_consolidacion', 'grupo_miembros', 'eliminaciones_manuales'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON grupos_consolidacion, grupo_miembros, eliminaciones_manuales TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

-- El rol Contador predeterminado de las empresas existentes recibe los permisos de consolidación (como en
-- ROLES_PREDETERMINADOS). El Dueño los tiene todos.
UPDATE roles SET permisos = permisos || ARRAY['consolidacion.ver', 'consolidacion.gestionar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('consolidacion.ver' = ANY (permisos));
