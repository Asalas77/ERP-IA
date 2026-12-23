-- Hito M4: reportes a medida, alertas propias y notificaciones dentro de la app.

/* ----------------------------------------------------------------------------------------------- reportes */

-- `definicion` es un JSON validado por la API (conjunto, medidas, dimensiones, filtros, período, orden y gráfico): nunca
-- SQL. Al ejecutarlo se revisan los permisos de quien lo abre, no los de quien lo creó.
CREATE TABLE reportes_medida (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  descripcion text CHECK (length(descripcion) <= 300),
  definicion jsonb NOT NULL CHECK (jsonb_typeof(definicion) = 'object'),
  -- true: lo ven las demás personas de la empresa con permiso sobre esos datos.
  compartido boolean NOT NULL DEFAULT false,
  origen text NOT NULL DEFAULT 'manual' CHECK (origen IN ('manual', 'asistente')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX reportes_medida_creador_idx ON reportes_medida (tenant_id, creado_por);
-- Los reportes de venta suman las devoluciones por su fecha.
CREATE INDEX devoluciones_fecha_idx ON devoluciones (tenant_id, creada_en);

/* ----------------------------------------------------------------------------------------------- alertas propias */

-- "Avísame cuando...": revisa un reporte cada cierto tiempo y notifica a quien la creó cuando la medida cumple la
-- condición. `en_alerta` evita repetir el aviso mientras la condición siga cumpliéndose.
CREATE TABLE alertas_propias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  reporte_id uuid NOT NULL,
  medida text NOT NULL CHECK (length(medida) BETWEEN 1 AND 60),
  operador text NOT NULL CHECK (operador IN ('mayor', 'mayor_igual', 'menor', 'menor_igual')),
  umbral numeric(20, 4) NOT NULL,
  frecuencia text NOT NULL DEFAULT 'dia' CHECK (frecuencia IN ('hora', 'dia', 'semana')),
  -- Hora de Chile en que se revisa (frecuencia diaria o semanal).
  hora smallint NOT NULL DEFAULT 8 CHECK (hora BETWEEN 0 AND 23),
  activa boolean NOT NULL DEFAULT true,
  en_alerta boolean NOT NULL DEFAULT false,
  proxima_revision timestamptz NOT NULL DEFAULT now(),
  ultima_revision timestamptz,
  ultimo_error text CHECK (length(ultimo_error) <= 300),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, reporte_id) REFERENCES reportes_medida (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX alertas_propias_revision_idx ON alertas_propias (proxima_revision) WHERE activa;

/* ----------------------------------------------------------------------------------------------- notificaciones */

CREATE TABLE notificaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 1 AND 120),
  cuerpo text CHECK (length(cuerpo) <= 500),
  -- Ruta interna de la app ("/reportes/medida/..."), nunca una dirección externa.
  enlace text CHECK (enlace IS NULL OR (enlace LIKE '/%' AND enlace NOT LIKE '//%' AND length(enlace) <= 200)),
  origen_tipo text CHECK (length(origen_tipo) <= 40),
  origen_id uuid,
  creada_en timestamptz NOT NULL DEFAULT now(),
  leida_en timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX notificaciones_usuario_idx ON notificaciones (tenant_id, usuario_id, creada_en DESC);
CREATE INDEX notificaciones_sin_leer_idx ON notificaciones (tenant_id, usuario_id) WHERE leida_en IS NULL;

/* ----------------------------------------------------------------------------------------------- seguridad */

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reportes_medida', 'alertas_propias', 'notificaciones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON reportes_medida, alertas_propias, notificaciones TO erpia_app;

/* ----------------------------------------------------------------------------------------------- permisos */

UPDATE roles SET permisos = permisos || ARRAY['reportes.disenar']
 WHERE predeterminado AND NOT es_dueno AND nombre IN ('Encargado', 'Contador') AND NOT ('reportes.disenar' = ANY (permisos));
