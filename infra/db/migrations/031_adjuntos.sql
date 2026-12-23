-- Archivos adjuntos: la factura escaneada, el contrato o la guía, junto al registro al que pertenecen.
-- El contenido va en la base: queda aislado por empresa con la misma RLS y entra en el respaldo diario.
CREATE TABLE adjuntos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- El registro. La API revisa que exista y qué permiso pide cada entidad.
  entidad text NOT NULL CHECK (entidad IN ('compra', 'orden_compra', 'proveedor', 'cliente', 'pedido', 'asiento', 'activo')),
  entidad_id uuid NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 160),
  tipo text NOT NULL,
  tamano integer NOT NULL CHECK (tamano > 0),
  sha256 text NOT NULL,
  contenido bytea NOT NULL,
  subido_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- El mismo archivo no se adjunta dos veces al mismo registro.
  UNIQUE (tenant_id, entidad, entidad_id, sha256)
);
-- PDF e imágenes ya vienen comprimidos.
ALTER TABLE adjuntos ALTER COLUMN contenido SET STORAGE EXTERNAL;

ALTER TABLE adjuntos ENABLE ROW LEVEL SECURITY;
ALTER TABLE adjuntos FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON adjuntos
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON adjuntos TO erpia_app;
