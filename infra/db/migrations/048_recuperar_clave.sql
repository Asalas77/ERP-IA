-- Recuperación de la contraseña por correo (ver apps/api/src/auth/recuperacion.service.ts).
--
-- El correo lleva un enlace con un valor al azar de un solo uso; en la base queda solo su hash SHA-256. Pedir otro enlace
-- anula el anterior, y deja de servir si la contraseña cambió mientras tanto (version_token).
--
-- Sin RLS, a propósito, como sesiones_refresco: se busca por su hash antes de saber de quién es, y no es de una empresa.

CREATE TABLE recuperaciones_clave (
  -- Un solo enlace vigente por persona.
  usuario_id uuid PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
  version_token integer NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  expira_en timestamptz NOT NULL
);

CREATE INDEX recuperaciones_clave_expira ON recuperaciones_clave (expira_en);

GRANT SELECT, INSERT, UPDATE, DELETE ON recuperaciones_clave TO erpia_app;
