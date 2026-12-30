-- API abierta: avisos (webhooks) a cualquier dirección, una persona responsable por cada llave y la marca de actualización que
-- falta para leer por partes ventas, pedidos, compras y contabilidad. Ver apps/api/src/integracion.

/* ----------------------------------------------------------------------------------------------- suscripciones */

CREATE TABLE suscripciones_webhook (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 80),
  url text NOT NULL CHECK (length(url) BETWEEN 8 AND 1000),
  -- Catálogo en apps/api/src/integracion/eventos.ts.
  eventos text[] NOT NULL CHECK (cardinality(eventos) BETWEEN 1 AND 100),
  -- { sucursalIds?, montoMinimo? }
  filtros jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filtros) = 'object'),
  activa boolean NOT NULL DEFAULT true,
  pausada_en timestamptz,
  motivo_pausa text CHECK (length(motivo_pausa) <= 300),
  -- Avisos que quedaron sin entregar uno tras otro: al llegar al tope de la empresa se pausa sola.
  muertos_seguidos integer NOT NULL DEFAULT 0,
  -- Cifrados con AES-256-GCM (facturacion/secretos.ts). Durante 24 horas se firma con los dos.
  secreto_cifrado text NOT NULL,
  secreto_anterior_cifrado text,
  secreto_anterior_vence_en timestamptz,
  secreto_rotado_en timestamptz,
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (activa = (pausada_en IS NULL)),
  CHECK (motivo_pausa IS NULL OR pausada_en IS NOT NULL)
);
CREATE INDEX suscripciones_webhook_tenant_idx ON suscripciones_webhook (tenant_id, creada_en);

-- Un evento va a un sistema conectado o a una suscripción.
ALTER TABLE outbox_eventos
  ALTER COLUMN sistema_destino DROP NOT NULL,
  ADD COLUMN suscripcion_id uuid,
  ADD CONSTRAINT outbox_eventos_destino_check CHECK ((sistema_destino IS NULL) <> (suscripcion_id IS NULL)),
  ADD CONSTRAINT outbox_eventos_suscripcion_fk FOREIGN KEY (tenant_id, suscripcion_id) REFERENCES suscripciones_webhook (tenant_id, id) ON DELETE CASCADE;
CREATE INDEX outbox_eventos_suscripcion_idx ON outbox_eventos (tenant_id, suscripcion_id, secuencia DESC) WHERE suscripcion_id IS NOT NULL;
CREATE INDEX outbox_eventos_suscripcion_pendientes_idx ON outbox_eventos (tenant_id, suscripcion_id, recurso_id, secuencia) WHERE suscripcion_id IS NOT NULL AND estado = 'pendiente';

-- Los eventos que a alguien le interesan. La API los lee junto con la empresa al empezar cada transacción: si nadie espera un
-- evento, avisar no cuesta ninguna consulta.
ALTER TABLE tenants ADD COLUMN eventos_avisar text[] NOT NULL DEFAULT '{}';

CREATE FUNCTION anotar_eventos_avisar() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE empresa uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN empresa := OLD.tenant_id; ELSE empresa := NEW.tenant_id; END IF;
  -- Primero el bloqueo y después el cálculo: así dos cambios a la vez no se pisan.
  PERFORM 1 FROM tenants WHERE id = empresa FOR NO KEY UPDATE;
  UPDATE tenants t SET eventos_avisar = x.eventos
    FROM (SELECT COALESCE(array_agg(DISTINCT e ORDER BY e), '{}') AS eventos
            FROM (SELECT unnest(s.eventos) AS e FROM suscripciones_webhook s WHERE s.tenant_id = empresa AND s.activa
                  UNION ALL
                  -- Lo que se avisa a CRMV, RRHH e INVENTARIO.
                  SELECT unnest(ARRAY['cliente.guardado', 'producto.guardado'])
                   WHERE EXISTS (SELECT 1 FROM conexiones_integracion c WHERE c.tenant_id = empresa AND c.activa)) y) x
   WHERE t.id = empresa AND t.eventos_avisar IS DISTINCT FROM x.eventos;
  RETURN NULL;
END $$;
CREATE TRIGGER suscripciones_webhook_avisar AFTER INSERT OR DELETE OR UPDATE OF activa, eventos ON suscripciones_webhook
  FOR EACH ROW EXECUTE FUNCTION anotar_eventos_avisar();
CREATE TRIGGER conexiones_integracion_avisar AFTER INSERT OR DELETE OR UPDATE OF activa ON conexiones_integracion
  FOR EACH ROW EXECUTE FUNCTION anotar_eventos_avisar();

-- Alguien volvió a pedir el trabajo mientras corría: al terminar no se da por hecho, corre otra vez.
ALTER TABLE jobs ADD COLUMN pedido_de_nuevo boolean NOT NULL DEFAULT false;

/* ----------------------------------------------------------------------------------------------- llaves y reportes */

-- Lo que escribe una llave queda a nombre de esta persona, y nunca puede más que ella.
ALTER TABLE llaves_integracion ADD COLUMN responsable_id uuid REFERENCES usuarios(id);

-- Quien creó el reporte deja que se lea por la API, con los permisos que tenga al leerlo.
ALTER TABLE reportes_medida ADD COLUMN disponible_api boolean NOT NULL DEFAULT false;
CREATE INDEX reportes_medida_api_idx ON reportes_medida (tenant_id, id) WHERE disponible_api;

/* ----------------------------------------------------------------------------------------------- marca de actualización */

CREATE FUNCTION marcar_actualizado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.actualizado_en := clock_timestamp();
  RETURN NEW;
END $$;

-- El libro sigue siendo inmutable: solo cambian vigente y reversado_por, y con ellos la marca.
CREATE OR REPLACE FUNCTION libro_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Los asientos contables no se borran: se reversan' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'asiento_lineas' THEN
    RAISE EXCEPTION 'Las líneas de un asiento no se modifican: reversa el asiento' USING ERRCODE = '23514';
  END IF;
  IF (to_jsonb(NEW) - 'vigente' - 'reversado_por' - 'actualizado_en') IS DISTINCT FROM (to_jsonb(OLD) - 'vigente' - 'reversado_por' - 'actualizado_en') THEN
    RAISE EXCEPTION 'Un asiento registrado no se modifica: reversa el asiento' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('ventas', 'creada_en'), ('pedidos', 'creado_en'), ('despachos', 'creado_en'), ('cobros', 'creado_en'), ('compras', 'creada_en'),
    ('pagos_proveedores', 'creado_en'), ('categorias', 'creado_en'), ('asientos', 'creado_en'), ('cuentas', 'creada_en')) AS v(tabla, creacion)
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN actualizado_en timestamptz', x.tabla);
    -- Lo de antes toma su fecha de creación. Reescribir la columna no pasa por la RLS ni por los disparadores de la tabla.
    EXECUTE format('ALTER TABLE %I ALTER COLUMN actualizado_en TYPE timestamptz USING %I', x.tabla, x.creacion);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN actualizado_en SET DEFAULT clock_timestamp(), ALTER COLUMN actualizado_en SET NOT NULL', x.tabla);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION marcar_actualizado()', x.tabla || '_actualizado', x.tabla);
    EXECUTE format('CREATE INDEX %I ON %I (tenant_id, actualizado_en, id)', x.tabla || '_actualizado_idx', x.tabla);
  END LOOP;
END $$;
CREATE INDEX clientes_actualizado_idx ON clientes (tenant_id, actualizado_en, id);
CREATE INDEX productos_actualizado_idx ON productos (tenant_id, actualizado_en, id);
-- Otros sistemas buscan los productos por su SKU, sin importar mayúsculas.
CREATE INDEX productos_sku_minusculas_idx ON productos (tenant_id, lower(sku));
CREATE INDEX proveedores_actualizado_idx ON proveedores (tenant_id, actualizado_en, id);
CREATE INDEX documentos_actualizado_idx ON documentos (tenant_id, actualizado_en, id);
CREATE INDEX listas_precios_actualizada_idx ON listas_precios (tenant_id, actualizada_en, id);

-- Lo que cambia en las líneas o en el saldo también mueve la marca del encabezado. Cada función toca filas que la operación ya
-- bloqueó, o las bloquea en el orden de siempre: cobros o pagos primero (por fecha y número) y después las compras (por id).
CREATE FUNCTION tocar_compras(ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM compras WHERE id = ANY (ids) ORDER BY id FOR NO KEY UPDATE;
  UPDATE compras SET actualizado_en = clock_timestamp() WHERE id = ANY (ids);
END $$;

-- Lo entregado y lo facturado de un pedido.
CREATE FUNCTION tocar_pedido() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pedidos SET actualizado_en = clock_timestamp() WHERE id IN (SELECT pedido_id FROM cambiadas);
  RETURN NULL;
END $$;
CREATE TRIGGER pedido_lineas_tocar AFTER UPDATE ON pedido_lineas REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_pedido();

-- Lo devuelto de una venta, y los números de serie que se anotan después.
CREATE FUNCTION tocar_venta() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ventas SET actualizado_en = clock_timestamp() WHERE id IN (SELECT venta_id FROM cambiadas);
  RETURN NULL;
END $$;
CREATE TRIGGER devoluciones_tocar AFTER INSERT ON devoluciones REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_venta();
CREATE TRIGGER venta_lineas_tocar AFTER UPDATE ON venta_lineas REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_venta();

-- Lo que queda del saldo a favor que dejó un cobro.
CREATE FUNCTION tocar_cobros_de_uso() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ids uuid[];
BEGIN
  IF TG_TABLE_NAME = 'usos_anticipo_cliente' THEN
    SELECT array_agg(cobro_id) INTO ids FROM usos_anticipo_cliente_lineas WHERE uso_id IN (SELECT id FROM cambiadas);
  ELSE
    SELECT array_agg(cobro_id) INTO ids FROM cambiadas;
  END IF;
  PERFORM 1 FROM cobros WHERE id = ANY (ids) ORDER BY fecha, numero FOR NO KEY UPDATE;
  UPDATE cobros SET actualizado_en = clock_timestamp() WHERE id = ANY (ids);
  RETURN NULL;
END $$;
CREATE TRIGGER usos_anticipo_cliente_lineas_tocar AFTER INSERT ON usos_anticipo_cliente_lineas REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_cobros_de_uso();
CREATE TRIGGER usos_anticipo_cliente_tocar AFTER UPDATE ON usos_anticipo_cliente REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_cobros_de_uso();

-- Lo mismo con los anticipos a proveedores, que además rebajan lo que se debe de sus documentos.
CREATE FUNCTION tocar_pagos_de_uso() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pagos uuid[]; documentos uuid[];
BEGIN
  IF TG_TABLE_NAME = 'usos_anticipo_proveedor' THEN
    SELECT array_agg(pago_id), array_agg(compra_id) INTO pagos, documentos FROM usos_anticipo_proveedor_lineas WHERE uso_id IN (SELECT id FROM cambiadas);
  ELSE
    SELECT array_agg(pago_id), array_agg(compra_id) INTO pagos, documentos FROM cambiadas;
  END IF;
  PERFORM 1 FROM pagos_proveedores WHERE id = ANY (pagos) ORDER BY fecha, numero FOR NO KEY UPDATE;
  UPDATE pagos_proveedores SET actualizado_en = clock_timestamp() WHERE id = ANY (pagos);
  PERFORM tocar_compras(documentos);
  RETURN NULL;
END $$;
CREATE TRIGGER usos_anticipo_proveedor_lineas_tocar AFTER INSERT ON usos_anticipo_proveedor_lineas REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_pagos_de_uso();
CREATE TRIGGER usos_anticipo_proveedor_tocar AFTER UPDATE ON usos_anticipo_proveedor REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_pagos_de_uso();

-- El saldo de una compra: sus pagos, al registrarlos y al anularlos, y sus notas de crédito.
CREATE FUNCTION tocar_compras_de_aplicaciones() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tocar_compras(ARRAY(SELECT compra_id FROM cambiadas));
  RETURN NULL;
END $$;
CREATE TRIGGER pago_aplicaciones_tocar AFTER INSERT ON pago_aplicaciones REFERENCING NEW TABLE AS cambiadas FOR EACH STATEMENT EXECUTE FUNCTION tocar_compras_de_aplicaciones();
CREATE FUNCTION tocar_compras_de_pago() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tocar_compras(ARRAY(SELECT compra_id FROM pago_aplicaciones WHERE pago_id = NEW.id));
  RETURN NULL;
END $$;
CREATE TRIGGER pagos_proveedores_tocar AFTER UPDATE OF estado ON pagos_proveedores FOR EACH ROW WHEN (OLD.estado IS DISTINCT FROM NEW.estado) EXECUTE FUNCTION tocar_compras_de_pago();
CREATE FUNCTION tocar_compra_de_nota() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tocar_compras(ARRAY[NEW.referencia_id]);
  RETURN NULL;
END $$;
CREATE TRIGGER compras_nota_tocar AFTER UPDATE OF estado ON compras FOR EACH ROW WHEN (NEW.referencia_id IS NOT NULL AND OLD.estado IS DISTINCT FROM NEW.estado) EXECUTE FUNCTION tocar_compra_de_nota();

/* ----------------------------------------------------------------------------------------------- seguridad y datos */

ALTER TABLE suscripciones_webhook ENABLE ROW LEVEL SECURITY;
ALTER TABLE suscripciones_webhook FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON suscripciones_webhook
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON suscripciones_webhook TO erpia_app;
-- La petición se anota antes de aplicarla (así una repetida a la vez espera) y al final guarda su respuesta.
GRANT UPDATE ON peticiones_integracion TO erpia_app;

DO $$
DECLARE
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    -- Responsable de las llaves que ya existen: quien la creó, si sigue en la empresa y puede lo que la llave hace; si no, el dueño
    -- más antiguo. Así ninguna deja de funcionar.
    UPDATE llaves_integracion l SET responsable_id = COALESCE(
      (SELECT m.usuario_id FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
        WHERE m.tenant_id = l.tenant_id AND m.usuario_id = l.creada_por AND m.activa AND u.activo
          AND (r.es_dueno OR (
            r.permisos @> array_remove(ARRAY[
              CASE WHEN 'clientes.escribir' = ANY (l.permisos) THEN 'clientes.editar' END,
              CASE WHEN 'cuentas_por_cobrar.leer' = ANY (l.permisos) THEN 'cobranza.ver' END,
              CASE WHEN 'contabilidad.escribir' = ANY (l.permisos) THEN 'contabilidad.asientos' END,
              CASE WHEN 'inventario.ajustar' = ANY (l.permisos) THEN 'stock.ajustar' END], NULL)
            AND ('stock.leer' <> ALL (l.permisos) OR r.permisos && ARRAY['productos.editar', 'stock.ajustar', 'reportes.ver'])))),
      (SELECT m.usuario_id FROM membresias m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
        WHERE m.tenant_id = l.tenant_id AND m.activa AND u.activo AND r.es_dueno ORDER BY m.creado_en, m.id LIMIT 1),
      l.creada_por)
     WHERE l.tenant_id = e;
    UPDATE tenants SET eventos_avisar = ARRAY['cliente.guardado', 'producto.guardado']
     WHERE id = e AND EXISTS (SELECT 1 FROM conexiones_integracion c WHERE c.tenant_id = e AND c.activa);
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
