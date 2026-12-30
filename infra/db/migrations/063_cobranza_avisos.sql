-- Avisos de cobranza por correo: niveles según los días desde el vencimiento, envío automático y qué facturas se avisaron en cada
-- uno. Ver apps/api/src/cobranza/avisos.ts.

ALTER TABLE clientes
  -- Adónde llegan los avisos y el estado de cuenta; vacío: al correo del cliente.
  ADD COLUMN correo_cobranza text CHECK (length(correo_cobranza) <= 80),
  ADD COLUMN sin_avisos boolean NOT NULL DEFAULT false;

CREATE TABLE cobranza_configuracion (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  automatica boolean NOT NULL DEFAULT false,
  -- Hora de Chile, de lunes a viernes.
  hora smallint NOT NULL DEFAULT 10 CHECK (hora BETWEEN 8 AND 19)
);

CREATE TABLE cobranza_niveles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orden smallint NOT NULL,
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 1 AND 60),
  -- Desde el vencimiento; negativo es antes de vencer.
  dias smallint NOT NULL CHECK (dias BETWEEN -30 AND 365),
  asunto text NOT NULL CHECK (length(asunto) BETWEEN 1 AND 200),
  mensaje text NOT NULL CHECK (length(mensaje) BETWEEN 1 AND 5000),
  activo boolean NOT NULL DEFAULT true,
  -- Los avisos ya enviados siguen apuntando a su nivel aunque se quite.
  eliminado boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id)
);
CREATE INDEX cobranza_niveles_vigentes_idx ON cobranza_niveles (tenant_id, dias) WHERE NOT eliminado;

CREATE TABLE cobranza_avisos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cliente_id uuid NOT NULL,
  nivel_id uuid NOT NULL,
  -- El nombre que tenía al avisar.
  nivel_nombre text NOT NULL,
  correo_id uuid NOT NULL,
  total bigint NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, correo_id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, nivel_id) REFERENCES cobranza_niveles (tenant_id, id),
  FOREIGN KEY (tenant_id, correo_id) REFERENCES correos_enviados (tenant_id, id)
);
CREATE INDEX cobranza_avisos_cliente_idx ON cobranza_avisos (tenant_id, cliente_id, creado_en DESC);
CREATE INDEX cobranza_avisos_fecha_idx ON cobranza_avisos (tenant_id, creado_en DESC);

CREATE TABLE cobranza_aviso_facturas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  aviso_id uuid NOT NULL,
  venta_id uuid NOT NULL,
  -- Lo que se debía de ella al avisar.
  saldo bigint NOT NULL,
  -- No se había avisado en ese nivel: es la que hace salir el aviso. Las demás vencidas van para que el cliente vea todo lo que debe.
  nueva boolean NOT NULL,
  PRIMARY KEY (tenant_id, aviso_id, venta_id),
  FOREIGN KEY (tenant_id, aviso_id) REFERENCES cobranza_avisos (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id)
);
CREATE INDEX cobranza_aviso_facturas_venta_idx ON cobranza_aviso_facturas (tenant_id, venta_id);

-- Los niveles con que parte una empresa; después se cambian en Cobranza › Avisos.
CREATE FUNCTION sembrar_cobranza_niveles(empresa uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cobranza_niveles (tenant_id, orden, nombre, dias, asunto, mensaje)
  SELECT empresa, x.orden, x.nombre, x.dias, x.asunto, x.mensaje FROM (VALUES
    (1, 'Por vencer', -3, 'Tus facturas con {empresa} están por vencer',
     E'Hola, {cliente}:\n\nTe recordamos que pronto vence lo siguiente:\n\n{facturas}\n\nAdjuntamos tu estado de cuenta. Si ya pagaste, no hagas caso de este correo.\n\nGracias,\n{empresa}'),
    (2, 'Recordatorio', 5, 'Tienes facturas vencidas con {empresa}',
     E'Hola, {cliente}:\n\nVimos que estas facturas ya vencieron y siguen pendientes:\n\n{facturas}\n\nEl total vencido es {vencido}. Adjuntamos tu estado de cuenta.\n\nSi ya pagaste, envíanos el comprobante respondiendo este correo. Si necesitas ayuda, también puedes responderlo.\n\nGracias,\n{empresa}'),
    (3, 'Segundo aviso', 15, 'Segundo aviso: facturas vencidas con {empresa}',
     E'Hola, {cliente}:\n\nTodavía no recibimos el pago de estas facturas:\n\n{facturas}\n\nEl total vencido es {vencido} y la más antigua lleva {dias} días de atraso. Te pedimos pagarlas a la brevedad o contarnos qué día lo harás.\n\nAdjuntamos tu estado de cuenta. Si ya pagaste, envíanos el comprobante respondiendo este correo.\n\nSaludos,\n{empresa}'),
    (4, 'Último aviso', 30, 'Último aviso: {vencido} vencidos con {empresa}',
     E'Hola, {cliente}:\n\nEstas facturas siguen sin pago:\n\n{facturas}\n\nEl total vencido es {vencido} y la más antigua lleva {dias} días de atraso. Este es nuestro último aviso por correo: necesitamos que pagues o que nos contactes para acordar una fecha.\n\nAdjuntamos tu estado de cuenta. Si ya pagaste, envíanos el comprobante respondiendo este correo.\n\nSaludos,\n{empresa}')
  ) AS x(orden, nombre, dias, asunto, mensaje);
$$;

DO $$
DECLARE
  t text;
  e uuid;
  antes text := COALESCE(current_setting('app.tenant_id', true), '');
BEGIN
  FOREACH t IN ARRAY ARRAY['cobranza_configuracion', 'cobranza_niveles', 'cobranza_avisos', 'cobranza_aviso_facturas'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
  FOR e IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', e::text, true);
    PERFORM sembrar_cobranza_niveles(e);
  END LOOP;
  PERFORM set_config('app.tenant_id', antes, true);
END $$;
GRANT SELECT, INSERT, UPDATE ON cobranza_configuracion, cobranza_niveles, cobranza_avisos TO erpia_app;
-- Al enviar se vuelve a revisar la deuda: lo que se pagó entre medio sale del aviso.
GRANT SELECT, INSERT, UPDATE, DELETE ON cobranza_aviso_facturas TO erpia_app;
