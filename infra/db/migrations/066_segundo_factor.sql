-- Segundo factor: códigos de una app (TOTP), códigos de respaldo y equipos de confianza. Ver apps/api/src/auth/segundo-factor.service.ts.
--
-- Es de la persona, no de una empresa. Sin RLS, a propósito, como usuarios y sesiones_refresco: se consulta en el ingreso, antes de
-- saber en qué empresa se trabajará. El código siempre filtra por usuario.

CREATE TABLE segundos_factores (
  usuario_id uuid PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Cifrado con AES-256-GCM y atado a la persona (facturacion/secretos.ts).
  secreto_cifrado text NOT NULL,
  -- Nulo mientras no se confirma con un código: hasta entonces no cuenta.
  activado_en timestamptz,
  -- El último intervalo de 30 segundos cuyo código se aceptó: un código no sirve dos veces.
  ultimo_intervalo bigint NOT NULL DEFAULT 0,
  creado_en timestamptz NOT NULL DEFAULT now()
);

-- De un solo uso. Solo queda su hash, junto con la persona.
CREATE TABLE segundo_factor_respaldos (
  usuario_id uuid NOT NULL REFERENCES segundos_factores(usuario_id) ON DELETE CASCADE,
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  usado_en timestamptz,
  PRIMARY KEY (usuario_id, hash)
);

-- «Confiar en este equipo»: el equipo guarda un valor al azar y aquí queda su hash.
CREATE TABLE equipos_confianza (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  creado_en timestamptz NOT NULL DEFAULT now(),
  vence_en timestamptz NOT NULL
);
CREATE INDEX equipos_confianza_usuario ON equipos_confianza (usuario_id);
CREATE INDEX equipos_confianza_vence ON equipos_confianza (vence_en);

-- Los pases del ingreso que todavía no se usan: el que se canjea por los tokens se borra, así que sirve una sola vez.
CREATE TABLE pases_segundo_factor (
  id uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  vence_en timestamptz NOT NULL
);
CREATE INDEX pases_segundo_factor_usuario ON pases_segundo_factor (usuario_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON segundos_factores, segundo_factor_respaldos, equipos_confianza, pases_segundo_factor TO erpia_app;

/* ----------------------------------------------------------------------------------------------- política por rol */

ALTER TABLE roles ADD COLUMN exige_segundo_factor boolean NOT NULL DEFAULT false;
-- Desde cuándo se le exige a esa persona en esa empresa; nulo si su rol no lo pide. De aquí corre el plazo para activarlo.
ALTER TABLE membresias ADD COLUMN segundo_factor_desde timestamptz;

CREATE FUNCTION exigir_segundo_factor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE exige boolean;
BEGIN
  SELECT exige_segundo_factor INTO exige FROM roles WHERE id = NEW.rol_id AND tenant_id = NEW.tenant_id;
  -- Sin la empresa fijada la RLS oculta el rol: mejor fallar que dejar a alguien sin la exigencia.
  IF exige IS NULL THEN RAISE EXCEPTION 'No se pudo leer el rol de la membresía' USING ERRCODE = '23503'; END IF;
  -- Pasar de un rol que lo exige a otro que también lo exige no regala otro plazo.
  NEW.segundo_factor_desde := CASE WHEN exige THEN COALESCE(CASE WHEN TG_OP = 'UPDATE' THEN OLD.segundo_factor_desde END, now()) END;
  RETURN NEW;
END $$;
CREATE TRIGGER membresias_segundo_factor BEFORE INSERT OR UPDATE OF rol_id ON membresias FOR EACH ROW EXECUTE FUNCTION exigir_segundo_factor();

CREATE FUNCTION exigir_segundo_factor_del_rol() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE membresias SET segundo_factor_desde = CASE WHEN NEW.exige_segundo_factor THEN now() END
   WHERE tenant_id = NEW.tenant_id AND rol_id = NEW.id AND (segundo_factor_desde IS NOT NULL) <> NEW.exige_segundo_factor;
  RETURN NULL;
END $$;
CREATE TRIGGER roles_segundo_factor AFTER UPDATE OF exige_segundo_factor ON roles FOR EACH ROW EXECUTE FUNCTION exigir_segundo_factor_del_rol();
