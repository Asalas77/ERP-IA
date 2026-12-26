-- Foto de cada producto: se ve en su ficha, en la caja y en la carta de las mesas.
CREATE TABLE producto_fotos (
  -- Cambia con cada foto nueva: el navegador puede guardar la imagen para siempre, y no se adivina.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  producto_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('image/jpeg', 'image/png', 'image/webp')),
  contenido bytea NOT NULL,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, producto_id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);
-- Copia del id, para listar productos sin leer las imágenes.
ALTER TABLE productos ADD COLUMN foto_id uuid;

ALTER TABLE producto_fotos ENABLE ROW LEVEL SECURITY;
ALTER TABLE producto_fotos FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON producto_fotos
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- Una etiqueta <img> no lleva la sesión, y la carta de una mesa es pública: la foto se pide con su id completo y se lee solo esa.
CREATE POLICY buscar_por_id ON producto_fotos FOR SELECT USING (id = NULLIF(current_setting('app.foto_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON producto_fotos TO erpia_app;
