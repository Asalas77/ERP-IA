-- Tokens de refresco opacos, de un solo uso y con rotación (ver apps/api/src/auth/tokens.service.ts).
--
-- Cada canje marca el token como usado y emite otro de la misma familia. Si llega uno ya usado (reutilización: alguien
-- lo copió), se revoca toda la familia. En la base queda solo el hash SHA-256 del token.
--
-- Sin RLS, a propósito, como usuarios: el token se busca por su hash antes de saber de qué usuario o empresa es. El
-- código siempre filtra por hash, familia o usuario.

CREATE TABLE sesiones_refresco (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Empresa y versión de token con que se emitió: el canje vuelve a revisar la membresía y la versión del usuario.
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_token integer NOT NULL,
  hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
  familia uuid NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  expira_en timestamptz NOT NULL,
  usado_en timestamptz,
  revocado_en timestamptz
);

CREATE INDEX sesiones_refresco_familia ON sesiones_refresco (familia);
CREATE INDEX sesiones_refresco_usuario ON sesiones_refresco (usuario_id) WHERE revocado_en IS NULL;
CREATE INDEX sesiones_refresco_expira ON sesiones_refresco (expira_en);

GRANT SELECT, INSERT, UPDATE, DELETE ON sesiones_refresco TO erpia_app;
