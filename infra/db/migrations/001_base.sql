-- ERP-IA, hito 0: empresas, usuarios, roles, sucursales, cajas, auditoría y cola de trabajos.
--
-- Las tablas pertenecen al dueño del esquema. La API se conecta como erpia_app (sin BYPASSRLS y sin ser dueño),
-- así que la Row Level Security aísla los datos de cada empresa. Cada transacción de la API fija app.tenant_id.
--
-- Tablas sin RLS, a propósito:
--   tenants, usuarios y membresias: se leen en el login, antes de elegir empresa. El código siempre filtra por usuario o empresa.
--   jobs: el worker la recorre para todas las empresas y ejecuta cada trabajo dentro de la transacción de su empresa.
--
-- Las claves foráneas compuestas (tenant_id, id) impiden que una fila apunte a datos de otra empresa.

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rut integer NOT NULL UNIQUE CHECK (rut > 0),
  dv char(1) NOT NULL CHECK (dv ~ '^[0-9K]$'),
  razon_social text NOT NULL,
  nombre_fantasia text,
  giro text,
  rubro text NOT NULL CHECK (rubro IN ('minimarket', 'botilleria', 'ferreteria', 'restaurante')),
  ambiente_sii text NOT NULL DEFAULT 'certificacion' CHECK (ambiente_sii IN ('certificacion', 'produccion')),
  estado text NOT NULL DEFAULT 'puesta_en_marcha' CHECK (estado IN ('puesta_en_marcha', 'activa', 'suspendida')),
  creado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  nombre text NOT NULL,
  version_token integer NOT NULL DEFAULT 0,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now()
);

-- Permisos atómicos: el catálogo está en apps/api/src/permisos/catalogo.ts. El rol dueño tiene todos, aunque su arreglo esté vacío.
CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  es_dueno boolean NOT NULL DEFAULT false,
  predeterminado boolean NOT NULL DEFAULT false,
  permisos text[] NOT NULL DEFAULT '{}',
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, nombre),
  UNIQUE (tenant_id, id)
);

CREATE TABLE membresias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rol_id uuid NOT NULL,
  activa boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (usuario_id, tenant_id),
  FOREIGN KEY (tenant_id, rol_id) REFERENCES roles (tenant_id, id)
);
CREATE INDEX membresias_tenant_idx ON membresias (tenant_id);

CREATE TABLE sucursales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  direccion text,
  comuna text,
  codigo_sii integer CHECK (codigo_sii > 0),
  activa boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, nombre),
  UNIQUE (tenant_id, id)
);

CREATE TABLE cajas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sucursal_id uuid NOT NULL,
  nombre text NOT NULL,
  modo_pos text NOT NULL CHECK (modo_pos IN ('rapido', 'meson', 'restaurante')),
  activa boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sucursal_id, nombre),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);

-- Solo se agregan filas: erpia_app no tiene UPDATE ni DELETE sobre esta tabla.
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES usuarios(id),
  entidad text NOT NULL,
  entidad_id uuid,
  accion text NOT NULL,
  cambios jsonb NOT NULL DEFAULT '{}',
  ip text,
  creado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_idx ON audit_logs (tenant_id, id DESC);
CREATE INDEX audit_logs_entidad_idx ON audit_logs (tenant_id, entidad, entidad_id);

CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'en_curso', 'hecho', 'fallido')),
  intentos integer NOT NULL DEFAULT 0,
  max_intentos integer NOT NULL DEFAULT 5 CHECK (max_intentos > 0),
  clave_unica text,
  ejecutar_en timestamptz NOT NULL DEFAULT now(),
  bloqueado_en timestamptz,
  terminado_en timestamptz,
  ultimo_error text,
  creado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_pendientes_idx ON jobs (ejecutar_en) WHERE estado = 'pendiente';
-- Un trabajo con la misma clave no se encola dos veces mientras esté pendiente o en curso.
CREATE UNIQUE INDEX jobs_clave_unica_idx ON jobs (tenant_id, clave_unica)
  WHERE clave_unica IS NOT NULL AND estado IN ('pendiente', 'en_curso');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'sucursales', 'cajas', 'audit_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Permisos explícitos por tabla: cada migración nueva debe otorgar los suyos.
GRANT SELECT, INSERT, UPDATE ON tenants, usuarios, membresias, sucursales, cajas TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON roles, jobs TO erpia_app;
GRANT SELECT, INSERT ON audit_logs TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE audit_logs_id_seq, jobs_id_seq TO erpia_app;
