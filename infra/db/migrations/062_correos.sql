-- Documentos por correo: marca de la empresa para sus PDF, correos enviados con su estado, textos propios de cada tipo de correo
-- y envío automático de facturas. Ver apps/api/src/correo.

CREATE TABLE empresa_marca (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  logo bytea CHECK (octet_length(logo) <= 1048576),
  logo_tipo text CHECK (logo_tipo IN ('image/png', 'image/jpeg')),
  -- Cambia con cada logo nuevo y va en su dirección: el navegador puede guardar la imagen para siempre.
  logo_version uuid,
  -- Va al final de cada hoja: datos para transferir, horario o condiciones.
  pie text CHECK (length(pie) <= 500),
  -- Adónde llega lo que contestan los clientes.
  correo_respuesta text CHECK (length(correo_respuesta) <= 200),
  telefono text CHECK (length(telefono) <= 40),
  sitio text CHECK (length(sitio) <= 200),
  CHECK ((logo IS NULL) = (logo_tipo IS NULL) AND (logo IS NULL) = (logo_version IS NULL))
);

CREATE TABLE correos_enviados (
  -- Lo genera la pantalla: si la petición se repite, no se envía dos veces.
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('documento', 'cotizacion', 'orden_compra', 'estado_cuenta', 'aviso_cobranza', 'alerta')),
  -- El documento, la cotización, la orden, el cliente del estado de cuenta, el aviso o la alerta, según el tipo.
  documento_id uuid,
  cliente_id uuid,
  proveedor_id uuid,
  -- El período de un estado de cuenta: al enviarlo o reintentarlo, el PDF es el que se pidió.
  desde date,
  hasta date,
  para text[] NOT NULL,
  cc text[] NOT NULL DEFAULT '{}',
  asunto text NOT NULL CHECK (length(asunto) BETWEEN 1 AND 300),
  mensaje text NOT NULL,
  -- Solo los nombres: los archivos se generan al enviar.
  adjuntos text[] NOT NULL DEFAULT '{}',
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'enviado', 'fallido')),
  intentos smallint NOT NULL DEFAULT 0,
  error text CHECK (length(error) <= 500),
  automatico boolean NOT NULL DEFAULT false,
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  -- Cuándo entró a la cola por última vez: con esto se cuenta el tope diario. Vacío si no entró porque ya se había llegado al tope.
  encolado_en timestamptz,
  -- Se anota antes de entregarlo al servidor de correo. Si el trabajo se corta y se repite, dice que quizás ya salió.
  entregando_en timestamptz,
  enviado_en timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  CHECK (cardinality(para) >= 1 AND cardinality(para) + cardinality(cc) <= 10),
  CHECK ((estado = 'enviado') = (enviado_en IS NOT NULL)),
  CHECK (CASE WHEN tipo = 'estado_cuenta' THEN desde IS NOT NULL AND hasta IS NOT NULL AND desde <= hasta ELSE desde IS NULL AND hasta IS NULL END)
);
CREATE INDEX correos_enviados_fecha_idx ON correos_enviados (tenant_id, creado_en DESC);
CREATE INDEX correos_enviados_documento_idx ON correos_enviados (tenant_id, documento_id);
CREATE INDEX correos_enviados_cliente_idx ON correos_enviados (tenant_id, cliente_id, creado_en DESC);
CREATE INDEX correos_enviados_tope_idx ON correos_enviados (tenant_id, encolado_en);
-- Una factura sale sola una vez, aunque su emisión se repita.
CREATE UNIQUE INDEX correos_enviados_factura_automatica_idx ON correos_enviados (tenant_id, documento_id) WHERE tipo = 'documento' AND automatico;

-- Solo los textos que la empresa cambió; los iniciales están en apps/api/src/correo/plantillas.ts.
CREATE TABLE plantillas_correo (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('documento', 'cotizacion', 'orden_compra', 'estado_cuenta')),
  asunto text NOT NULL CHECK (length(asunto) BETWEEN 1 AND 200),
  mensaje text NOT NULL CHECK (length(mensaje) BETWEEN 1 AND 5000),
  PRIMARY KEY (tenant_id, tipo)
);

CREATE TABLE correos_configuracion (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- Cada factura sale al cliente apenas se emite.
  facturas_automaticas boolean NOT NULL DEFAULT false
);

-- La alerta llega también al correo de quien la creó.
ALTER TABLE alertas_propias ADD COLUMN por_correo boolean NOT NULL DEFAULT false;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['empresa_marca', 'correos_enviados', 'plantillas_correo', 'correos_configuracion'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON empresa_marca, correos_enviados, correos_configuracion TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON plantillas_correo TO erpia_app;
