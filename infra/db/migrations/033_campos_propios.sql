-- Campos propios: los datos que cada empresa agrega a sus fichas (la zona del cliente, el N° de contrato del pedido).
CREATE TABLE campos_propios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entidad text NOT NULL CHECK (entidad IN ('producto', 'cliente', 'proveedor', 'pedido', 'orden_compra', 'activo')),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 40),
  tipo text NOT NULL CHECK (tipo IN ('texto', 'numero', 'fecha', 'si_no', 'lista')),
  ayuda text CHECK (length(ayuda) <= 120),
  -- Lo que se puede elegir, si es una lista.
  opciones text[] NOT NULL DEFAULT '{}',
  -- Archivado: ya no aparece en las fichas, pero conserva lo escrito.
  activo boolean NOT NULL DEFAULT true,
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((tipo = 'lista') = (cardinality(opciones) > 0))
);
CREATE UNIQUE INDEX campos_propios_nombre_idx ON campos_propios (tenant_id, entidad, lower(nombre));

CREATE TABLE campos_valores (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campo_id uuid NOT NULL,
  -- El registro. La API revisa que exista y qué permiso pide cada entidad.
  registro_id uuid NOT NULL,
  -- Siempre como texto: 1234.5, 2026-12-31, true. La API lo valida según el tipo del campo.
  valor text NOT NULL CHECK (length(valor) BETWEEN 1 AND 200),
  PRIMARY KEY (tenant_id, campo_id, registro_id),
  FOREIGN KEY (tenant_id, campo_id) REFERENCES campos_propios (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX campos_valores_registro_idx ON campos_valores (tenant_id, registro_id);

ALTER TABLE campos_propios ENABLE ROW LEVEL SECURITY;
ALTER TABLE campos_propios FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON campos_propios
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE campos_valores ENABLE ROW LEVEL SECURITY;
ALTER TABLE campos_valores FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON campos_valores
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON campos_propios, campos_valores TO erpia_app;
