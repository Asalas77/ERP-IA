-- Servicio técnico: órdenes para recibir, reparar y entregar equipos, con o sin garantía.

CREATE TABLE ordenes_servicio (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'recibida' CHECK (estado IN ('recibida', 'por_aprobar', 'en_reparacion', 'lista', 'entregada', 'anulada')),
  -- Quien deja el equipo no siempre es un cliente registrado: basta su nombre y un teléfono.
  cliente_id uuid,
  contacto text NOT NULL CHECK (length(contacto) BETWEEN 2 AND 120),
  telefono text CHECK (length(telefono) <= 30),
  equipo text NOT NULL CHECK (length(equipo) BETWEEN 2 AND 200),
  numero_serie text CHECK (length(numero_serie) <= 60),
  -- La serie vendida aquí, si se encontró: con ella se sabe hasta cuándo dura la garantía.
  serie_id uuid,
  accesorios text CHECK (length(accesorios) <= 300),
  problema text NOT NULL CHECK (length(problema) BETWEEN 3 AND 1000),
  diagnostico text CHECK (length(diagnostico) <= 2000),
  en_garantia boolean NOT NULL DEFAULT false,
  tecnico_id uuid REFERENCES usuarios(id),
  comprometida_para date,
  -- Lo que paga el cliente se cobra vendiendo esta cotización en la caja.
  cotizacion_id uuid,
  resultado text CHECK (resultado IN ('reparado', 'sin_reparar')),
  entregada_a text CHECK (length(entregada_a) <= 120),
  entregada_en timestamptz,
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, serie_id) REFERENCES series (tenant_id, id),
  FOREIGN KEY (tenant_id, cotizacion_id) REFERENCES cotizaciones (tenant_id, id),
  CHECK ((estado = 'entregada') = (entregada_en IS NOT NULL)),
  CHECK ((estado = 'entregada') = (resultado IS NOT NULL))
);
CREATE INDEX ordenes_servicio_fecha_idx ON ordenes_servicio (tenant_id, creada_en DESC);
CREATE INDEX ordenes_servicio_abiertas_idx ON ordenes_servicio (tenant_id, estado, comprometida_para) WHERE estado NOT IN ('entregada', 'anulada');
CREATE INDEX ordenes_servicio_cliente_idx ON ordenes_servicio (tenant_id, cliente_id) WHERE cliente_id IS NOT NULL;
CREATE INDEX ordenes_servicio_serie_idx ON ordenes_servicio (tenant_id, serie_id) WHERE serie_id IS NOT NULL;
CREATE UNIQUE INDEX ordenes_servicio_cotizacion_idx ON ordenes_servicio (tenant_id, cotizacion_id) WHERE cotizacion_id IS NOT NULL;

-- Repuestos y mano de obra. El precio queda como se le ofreció al cliente; lo cubierto por la garantía va en cero.
CREATE TABLE orden_servicio_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orden_id uuid NOT NULL,
  linea integer NOT NULL,
  producto_id uuid NOT NULL,
  descripcion text NOT NULL,
  cantidad numeric(14,3) NOT NULL CHECK (cantidad > 0),
  cubre text NOT NULL CHECK (cubre IN ('cliente', 'garantia')),
  precio_unitario bigint NOT NULL CHECK (precio_unitario >= 0),
  descuento_porcentaje numeric(6,3) NOT NULL DEFAULT 0 CHECK (descuento_porcentaje BETWEEN 0 AND 100),
  -- Costo de lo que salió del stock por garantía, al entregar.
  costo bigint,
  PRIMARY KEY (tenant_id, orden_id, linea),
  UNIQUE (tenant_id, orden_id, producto_id, cubre),
  FOREIGN KEY (tenant_id, orden_id) REFERENCES ordenes_servicio (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id),
  CHECK (cubre = 'cliente' OR precio_unitario = 0)
);
CREATE INDEX orden_servicio_lineas_producto_idx ON orden_servicio_lineas (tenant_id, producto_id);

CREATE TABLE orden_servicio_eventos (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orden_id uuid NOT NULL,
  estado text NOT NULL,
  nota text CHECK (length(nota) <= 500),
  usuario_id uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, orden_id) REFERENCES ordenes_servicio (tenant_id, id)
);
CREATE INDEX orden_servicio_eventos_orden_idx ON orden_servicio_eventos (tenant_id, orden_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ordenes_servicio', 'orden_servicio_lineas', 'orden_servicio_eventos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ordenes_servicio TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON orden_servicio_lineas TO erpia_app;
GRANT SELECT, INSERT ON orden_servicio_eventos TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE orden_servicio_eventos_id_seq TO erpia_app;

UPDATE roles SET permisos = permisos || ARRAY['servicio.gestionar']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('servicio.gestionar' = ANY (permisos));
