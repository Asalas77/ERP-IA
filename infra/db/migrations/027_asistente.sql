-- Hito M5: asistente con IA. Solo lee: consulta los datos con los permisos de quien pregunta y propone reportes que la
-- persona confirma. Está apagado hasta que el dueño lo activa, porque los datos consultados se envían a la API de Claude.

CREATE TABLE asistente_config (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  activo boolean NOT NULL DEFAULT false,
  -- Tope de gasto por mes calendario (hora de Chile). Al llegar, el asistente deja de responder hasta el mes siguiente.
  tope_usd_mes numeric(8, 2) NOT NULL DEFAULT 10 CHECK (tope_usd_mes >= 0),
  activado_por uuid REFERENCES usuarios(id),
  activado_en timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE asistente_conversaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 1 AND 120),
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  -- Mientras responde una pregunta no acepta otra. Vence sola, por si el servidor se cae a mitad de la respuesta.
  ocupada_hasta timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX asistente_conversaciones_usuario_idx ON asistente_conversaciones (tenant_id, usuario_id, actualizada_en DESC);

-- `contenido` son los bloques tal como los entrega y los espera la API de mensajes (incluye los de razonamiento, que se
-- devuelven sin cambios: por eso json y no jsonb, que reordena las claves); `texto` es lo que ve la persona. Los mensajes
-- solo se agregan: no se editan.
CREATE TABLE asistente_mensajes (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversacion_id uuid NOT NULL,
  rol text NOT NULL CHECK (rol IN ('user', 'assistant')),
  contenido json NOT NULL,
  texto text,
  -- Reportes consultados y propuestas para mostrar junto a la respuesta.
  adjuntos jsonb,
  modelo text,
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, conversacion_id) REFERENCES asistente_conversaciones (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX asistente_mensajes_conversacion_idx ON asistente_mensajes (tenant_id, conversacion_id, id);

CREATE TABLE asistente_uso (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mes text NOT NULL CHECK (mes ~ '^\d{4}-\d{2}$'),
  consultas integer NOT NULL DEFAULT 0,
  tokens_entrada bigint NOT NULL DEFAULT 0,
  tokens_salida bigint NOT NULL DEFAULT 0,
  tokens_cache_lectura bigint NOT NULL DEFAULT 0,
  tokens_cache_escritura bigint NOT NULL DEFAULT 0,
  usd numeric(12, 6) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, mes)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['asistente_config', 'asistente_conversaciones', 'asistente_mensajes', 'asistente_uso'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON asistente_config, asistente_uso TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON asistente_conversaciones TO erpia_app;
GRANT SELECT, INSERT, DELETE ON asistente_mensajes TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE asistente_mensajes_id_seq TO erpia_app;

UPDATE roles SET permisos = permisos || ARRAY['asistente.usar']
 WHERE predeterminado AND NOT es_dueno AND nombre IN ('Encargado', 'Contador') AND NOT ('asistente.usar' = ANY (permisos));
