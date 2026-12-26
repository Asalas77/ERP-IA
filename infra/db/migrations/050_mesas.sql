-- Mesas de restaurante: cuenta abierta, pedidos del mozo y pedidos de los comensales desde el QR de la mesa
-- (ver docs/diseno-mesas.md y apps/api/src/mesas).

-- Cómo trabaja cada restaurante. Sin fila valen los valores por defecto.
CREATE TABLE mesas_configuracion (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- al_final: lo aprobado va a la cocina y se paga al terminar. al_pedir: va a la cocina cuando la caja lo cobra.
  pago text NOT NULL DEFAULT 'al_final' CHECK (pago IN ('al_final', 'al_pedir')),
  -- todas: cualquier mozo atiende cualquier mesa. propias: cada uno las suyas (y las que nadie ha tomado).
  mozos text NOT NULL DEFAULT 'todas' CHECK (mozos IN ('todas', 'propias')),
  -- Los comensales pueden pedir desde el QR. Apagado, el QR muestra solo la carta.
  pedidos_qr boolean NOT NULL DEFAULT true,
  -- El primer pedido desde el QR abre la mesa. Apagado, la abre el mozo.
  qr_abre_mesa boolean NOT NULL DEFAULT false
);

CREATE TABLE mesas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sucursal_id uuid NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 30),
  -- Lo que lleva el QR. Al azar: el de una mesa no permite adivinar el de otra.
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^[A-Z2-9]{12}$'),
  activa boolean NOT NULL DEFAULT true,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
CREATE UNIQUE INDEX mesas_nombre_idx ON mesas (tenant_id, sucursal_id, lower(nombre));

CREATE TABLE mesas_cuentas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mesa_id uuid NOT NULL,
  sucursal_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'cerrada')),
  -- Quién la atiende; vacío si la abrió un comensal y nadie la ha tomado.
  mozo_id uuid REFERENCES usuarios(id),
  comensales integer CHECK (comensales BETWEEN 1 AND 100),
  -- Llamado pendiente desde el QR.
  llamado text CHECK (llamado IN ('mozo', 'cuenta')),
  llamado_en timestamptz,
  abierta_en timestamptz NOT NULL DEFAULT now(),
  cerrada_en timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, mesa_id) REFERENCES mesas (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id)
);
-- Una sola cuenta abierta por mesa.
CREATE UNIQUE INDEX mesas_cuentas_abierta_idx ON mesas_cuentas (tenant_id, mesa_id) WHERE estado = 'abierta';

CREATE TABLE mesas_pedidos (
  -- Lo genera el celular: si un envío se repite, no se duplica.
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_id uuid NOT NULL,
  origen text NOT NULL CHECK (origen IN ('comensal', 'mozo')),
  estado text NOT NULL CHECK (estado IN ('por_aprobar', 'aprobado', 'rechazado', 'anulado')),
  -- El celular desde donde se pidió (al azar, sin datos de la persona): cada uno ve solo lo suyo.
  dispositivo uuid,
  comensal text CHECK (length(comensal) <= 40),
  -- [{productoId, descripcion, cantidad, modificadores: [{id, nombre, precioExtra}], nota, precio}]
  lineas jsonb NOT NULL,
  -- Número con que lo ve la cocina.
  numero integer,
  motivo text CHECK (length(motivo) <= 140),
  resuelto_por uuid REFERENCES usuarios(id),
  resuelto_en timestamptz,
  -- Cuándo se mandó a la cocina o al bar.
  enviado_en timestamptz,
  venta_id uuid,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES mesas_cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id)
);
CREATE INDEX mesas_pedidos_cuenta_idx ON mesas_pedidos (tenant_id, cuenta_id, creado_en);
CREATE INDEX mesas_pedidos_venta_idx ON mesas_pedidos (tenant_id, venta_id) WHERE venta_id IS NOT NULL;

-- Lo que se acabó por hoy: sale de la carta sin desactivar el producto.
CREATE TABLE carta_agotados (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sucursal_id uuid NOT NULL,
  producto_id uuid NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sucursal_id, producto_id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  FOREIGN KEY (tenant_id, producto_id) REFERENCES productos (tenant_id, id) ON DELETE CASCADE
);

-- Una comanda ya no nace siempre de una venta: la de una mesa va a la cocina antes de cobrarse.
ALTER TABLE comandas ALTER COLUMN venta_id DROP NOT NULL;
ALTER TABLE comandas
  ADD COLUMN mesa_pedido_id uuid,
  ADD COLUMN mesa text,
  ADD CONSTRAINT comandas_mesa_pedido_fk FOREIGN KEY (tenant_id, mesa_pedido_id) REFERENCES mesas_pedidos (tenant_id, id),
  ADD CONSTRAINT comandas_origen_check CHECK (venta_id IS NOT NULL OR mesa_pedido_id IS NOT NULL);
ALTER TABLE comandas DROP CONSTRAINT comandas_estado_check;
ALTER TABLE comandas ADD CONSTRAINT comandas_estado_check CHECK (estado IN ('pendiente', 'lista', 'anulada'));
CREATE INDEX comandas_mesa_pedido_idx ON comandas (tenant_id, mesa_pedido_id) WHERE mesa_pedido_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mesas_configuracion', 'mesas', 'mesas_cuentas', 'mesas_pedidos', 'carta_agotados'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- Quien escanea el QR trae el código completo: con él se encuentra la mesa, y nada más, antes de saber de qué empresa es.
CREATE POLICY buscar_por_codigo ON mesas FOR SELECT USING (codigo = NULLIF(current_setting('app.mesa_codigo', true), ''));

GRANT SELECT, INSERT, UPDATE ON mesas_configuracion, mesas, mesas_cuentas, mesas_pedidos TO erpia_app;
GRANT SELECT, INSERT, DELETE ON carta_agotados TO erpia_app;

-- Los restaurantes que ya existen reciben el rol Mozo, y quienes cobran o supervisan pueden atender todas las mesas.
DO $$
DECLARE
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants WHERE rubro = 'restaurante' LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    UPDATE roles SET permisos = permisos || ARRAY['mesas.atender', 'mesas.todas']
     WHERE tenant_id = e AND predeterminado AND nombre IN ('Encargado', 'Cajero') AND NOT permisos @> ARRAY['mesas.atender'];
    INSERT INTO roles (tenant_id, nombre, es_dueno, predeterminado, permisos)
    SELECT e, 'Mozo', false, true, ARRAY['mesas.atender'] WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id = e AND lower(nombre) = 'mozo');
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
