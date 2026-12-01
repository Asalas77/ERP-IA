-- ERP-IA, hito 3: clientes, documentos tributarios emitidos con API_SII y devoluciones con nota de crédito.

-- Datos del emisor que exige el SII y conexión con API_SII. La API key de la empresa se guarda cifrada (AES-256-GCM).
ALTER TABLE tenants
  ADD COLUMN direccion text,
  ADD COLUMN comuna text,
  ADD COLUMN ciudad text,
  ADD COLUMN actecos integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN correo_intercambio text,
  ADD COLUMN resolucion_numero integer,
  ADD COLUMN resolucion_fecha date,
  ADD COLUMN api_sii_key_cifrada text,
  ADD COLUMN facturacion_activa boolean NOT NULL DEFAULT false;

CREATE TABLE clientes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rut integer NOT NULL CHECK (rut > 0),
  dv char(1) NOT NULL CHECK (dv ~ '^[0-9K]$'),
  razon_social text NOT NULL,
  giro text,
  direccion text,
  comuna text,
  ciudad text,
  email text,
  telefono text,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, rut)
);
CREATE INDEX clientes_nombre_idx ON clientes (tenant_id, lower(razon_social));

ALTER TABLE ventas
  ADD COLUMN cliente_id uuid,
  ADD CONSTRAINT ventas_cliente_fk FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id);

CREATE TABLE devoluciones (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  cliente_id uuid,
  -- Código de referencia del SII: 1 anula el documento (devolución total), 3 corrige montos (parcial).
  codigo_referencia smallint NOT NULL CHECK (codigo_referencia IN (1, 3)),
  motivo text NOT NULL,
  total bigint NOT NULL CHECK (total > 0),
  reingresa_stock boolean NOT NULL,
  medio text NOT NULL CHECK (medio IN ('efectivo', 'debito', 'credito', 'transferencia')),
  turno_id uuid,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, turno_id) REFERENCES turnos_caja (tenant_id, id)
);

CREATE TABLE devolucion_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  devolucion_id uuid NOT NULL,
  linea smallint NOT NULL,
  cantidad numeric(14, 3) NOT NULL CHECK (cantidad > 0),
  total bigint NOT NULL,
  PRIMARY KEY (tenant_id, devolucion_id, linea),
  FOREIGN KEY (tenant_id, devolucion_id) REFERENCES devoluciones (tenant_id, id)
);

-- Espejo local de cada documento emitido en API_SII. API_SII asigna el folio, timbra, firma y envía al SII.
CREATE TABLE documentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid,
  devolucion_id uuid,
  tipo_dte smallint NOT NULL CHECK (tipo_dte IN (33, 34, 39, 41, 56, 61)),
  folio integer,
  fecha_emision date,
  monto_total bigint NOT NULL,
  -- por_emitir es solo de ERP-IA (todavía sin folio); los demás son los estados de API_SII.
  estado text NOT NULL DEFAULT 'por_emitir'
    CHECK (estado IN ('por_emitir', 'emitido', 'encolado', 'enviado', 'aceptado', 'aceptado_con_reparos', 'rechazado', 'anulado')),
  api_sii_id uuid,
  estado_sii text,
  glosa_sii text,
  intentos integer NOT NULL DEFAULT 0,
  ultimo_error text,
  documento_referencia_id uuid,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, devolucion_id) REFERENCES devoluciones (tenant_id, id),
  FOREIGN KEY (tenant_id, documento_referencia_id) REFERENCES documentos (tenant_id, id),
  CHECK ((venta_id IS NULL) <> (devolucion_id IS NULL)),
  CHECK (estado = 'por_emitir' OR folio IS NOT NULL)
);
CREATE INDEX documentos_estado_idx ON documentos (tenant_id, estado, creado_en);
CREATE UNIQUE INDEX documentos_venta_idx ON documentos (tenant_id, venta_id) WHERE venta_id IS NOT NULL;
CREATE UNIQUE INDEX documentos_folio_idx ON documentos (tenant_id, tipo_dte, folio) WHERE folio IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clientes', 'devoluciones', 'devolucion_lineas', 'documentos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON clientes, documentos TO erpia_app;
GRANT SELECT, INSERT ON devoluciones, devolucion_lineas TO erpia_app;
