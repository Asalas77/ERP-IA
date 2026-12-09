-- Hito I1: contrato común de integración con CRMV, RRHH e INVENTARIO (ver docs/diseno-integraciones.md, sección 2).
-- Llaves de integración (otro sistema llama a ERP-IA), conexiones (ERP-IA llama al otro sistema y firma sus webhooks),
-- outbox de eventos salientes, webhooks recibidos (contra repeticiones), ids cruzados y peticiones idempotentes.

-- Una llave autentica a un sistema, no a una persona. Solo se guarda el hash (sha256 hex) de la llave completa.
CREATE TABLE llaves_integracion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 60),
  sistema text NOT NULL CHECK (sistema IN ('crmv', 'rrhh', 'inventario', 'otro')),
  prefijo text NOT NULL CHECK (length(prefijo) = 8),
  hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
  -- Catálogo en apps/api/src/integracion/permisos.ts.
  permisos text[] NOT NULL DEFAULT '{}',
  -- Vacío: cualquier IP. IP sola o CIDR, IPv4 o IPv6.
  ips_permitidas text[] NOT NULL DEFAULT '{}',
  limite_por_minuto integer NOT NULL DEFAULT 120 CHECK (limite_por_minuto BETWEEN 1 AND 10000),
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  usada_en timestamptz,
  revocada_por uuid REFERENCES usuarios(id),
  revocada_en timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX llaves_integracion_tenant_idx ON llaves_integracion (tenant_id, creada_en DESC);

-- Una conexión por sistema y empresa. Los secretos van cifrados con AES-256-GCM (facturacion/secretos.ts).
CREATE TABLE conexiones_integracion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sistema text NOT NULL CHECK (sistema IN ('crmv', 'rrhh', 'inventario')),
  activa boolean NOT NULL DEFAULT false,
  url_base text NOT NULL CHECK (length(url_base) BETWEEN 8 AND 300),
  -- Firma los webhooks salientes y verifica los entrantes.
  secreto_cifrado text NOT NULL,
  -- Rotación: durante 24 horas el secreto anterior sigue valiendo para verificar los entrantes.
  secreto_anterior_cifrado text,
  secreto_anterior_vence_en timestamptz,
  secreto_rotado_en timestamptz,
  -- La llave que el otro sistema le dio a ERP-IA para llamarlo (cuadratura).
  llave_remota_cifrada text,
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  ultima_cuadratura_en timestamptz,
  ultima_cuadratura jsonb,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sistema)
);

-- Eventos salientes, escritos en la misma transacción que el hecho. "fallido": sin entrega tras 24 horas (sigue
-- reintentando cada hora y aparece como alerta).
CREATE TABLE outbox_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sistema_destino text NOT NULL CHECK (sistema_destino IN ('crmv', 'rrhh', 'inventario')),
  evento text NOT NULL CHECK (length(evento) BETWEEN 1 AND 60),
  recurso_id text,
  cuerpo jsonb NOT NULL DEFAULT '{}',
  idempotencia text NOT NULL,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'entregado', 'fallido', 'descartado')),
  intentos integer NOT NULL DEFAULT 0,
  proximo_intento_en timestamptz NOT NULL DEFAULT now(),
  ultimo_error text CHECK (length(ultimo_error) <= 500),
  ultimo_codigo integer,
  creado_en timestamptz NOT NULL DEFAULT now(),
  entregado_en timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX outbox_eventos_pendientes_idx ON outbox_eventos (estado, proximo_intento_en);
CREATE INDEX outbox_eventos_sistema_idx ON outbox_eventos (tenant_id, sistema_destino, creado_en DESC);

-- Webhooks recibidos: la llave primaria impide aplicar dos veces el mismo evento. Se purgan a los 30 días.
CREATE TABLE webhooks_recibidos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sistema text NOT NULL CHECK (sistema IN ('crmv', 'rrhh', 'inventario')),
  evento_id text NOT NULL CHECK (length(evento_id) BETWEEN 1 AND 100),
  evento text NOT NULL CHECK (length(evento) <= 60),
  recibido_en timestamptz NOT NULL DEFAULT now(),
  resultado text NOT NULL CHECK (resultado IN ('aplicado', 'ignorado', 'error')),
  detalle text CHECK (length(detalle) <= 500),
  PRIMARY KEY (tenant_id, sistema, evento_id)
);
CREATE INDEX webhooks_recibidos_fecha_idx ON webhooks_recibidos (tenant_id, sistema, recibido_en DESC);

-- Id de cada registro en el otro sistema. Nunca se cruza por nombre.
CREATE TABLE ids_externos (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso text NOT NULL CHECK (recurso IN ('cliente', 'producto', 'sucursal', 'proveedor', 'venta', 'trabajador', 'documento')),
  recurso_id text NOT NULL,
  sistema text NOT NULL CHECK (sistema IN ('crmv', 'rrhh', 'inventario', 'otro')),
  externo_id text NOT NULL CHECK (length(externo_id) BETWEEN 1 AND 100),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, recurso, recurso_id, sistema),
  UNIQUE (tenant_id, recurso, sistema, externo_id)
);

-- Respuesta de cada escritura con Idempotency-Key: repetir la petición devuelve lo mismo sin volver a aplicarla.
CREATE TABLE peticiones_integracion (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  llave_id uuid NOT NULL,
  clave text NOT NULL CHECK (length(clave) BETWEEN 1 AND 200),
  ruta text NOT NULL,
  respuesta jsonb NOT NULL,
  creada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, llave_id, clave),
  FOREIGN KEY (tenant_id, llave_id) REFERENCES llaves_integracion (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'llaves_integracion', 'conexiones_integracion', 'outbox_eventos', 'webhooks_recibidos', 'ids_externos', 'peticiones_integracion'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Autenticación con llave: antes de conocer la empresa, la API busca la llave por su hash. Esta política solo deja leer
-- la fila cuyo hash se fijó en la transacción (app.llave_hash), es decir, la de quien ya tiene la llave completa.
-- No depende de que el dueño de las tablas salte la RLS (como haría una función SECURITY DEFINER).
CREATE POLICY buscar_por_hash ON llaves_integracion FOR SELECT
  USING (hash = NULLIF(current_setting('app.llave_hash', true), ''));

GRANT SELECT, INSERT, UPDATE ON llaves_integracion, conexiones_integracion, outbox_eventos, webhooks_recibidos TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ids_externos TO erpia_app;
GRANT SELECT, INSERT, DELETE ON peticiones_integracion TO erpia_app;
GRANT DELETE ON webhooks_recibidos, outbox_eventos TO erpia_app;
