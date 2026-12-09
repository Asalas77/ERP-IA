-- Hito C3: tesorería y cobranza. Cuentas de tesorería (bancos, caja chica, Transbank, inversiones y créditos),
-- cartolas y conciliación bancaria, ventas a crédito con límite, cobros, cheques, rendiciones y caja chica, créditos
-- bancarios, inversiones, castigos, factoring, intereses por mora (nota de débito) y nóminas de pago.

/* ----------------------------------------------------------------------------------------------- tablas existentes */

ALTER TABLE tenants
  -- Tasa mensual (%) de los intereses por mora de las facturas vencidas.
  ADD COLUMN tasa_interes_mora numeric(5, 2) NOT NULL DEFAULT 1.5 CHECK (tasa_interes_mora BETWEEN 0 AND 100);

ALTER TABLE clientes
  -- 0 = sin crédito.
  ADD COLUMN limite_credito bigint NOT NULL DEFAULT 0 CHECK (limite_credito >= 0),
  ADD COLUMN dias_credito integer NOT NULL DEFAULT 30 CHECK (dias_credito BETWEEN 0 AND 365),
  ADD COLUMN bloqueado boolean NOT NULL DEFAULT false,
  ADD COLUMN motivo_bloqueo text CHECK (length(motivo_bloqueo) <= 200),
  ADD COLUMN activo boolean NOT NULL DEFAULT true;

-- Una nota de débito (intereses por mora) es una venta a crédito sin caja ni turno: nace en cobranza.
ALTER TABLE ventas DROP CONSTRAINT ventas_tipo_documento_check;
ALTER TABLE ventas
  ADD CONSTRAINT ventas_tipo_documento_check CHECK (tipo_documento IN ('boleta', 'factura', 'nota_debito')),
  ALTER COLUMN caja_id DROP NOT NULL,
  ALTER COLUMN turno_id DROP NOT NULL,
  ADD COLUMN condicion text NOT NULL DEFAULT 'contado' CHECK (condicion IN ('contado', 'credito')),
  ADD COLUMN vencimiento date,
  -- Lo que falta cobrar (0 en contado).
  ADD COLUMN saldo bigint NOT NULL DEFAULT 0 CHECK (saldo >= 0),
  ADD COLUMN estado_cobro text CHECK (estado_cobro IN ('pendiente', 'pagada', 'castigada', 'cedida')),
  -- Nota de débito: la factura a la que se refiere.
  ADD COLUMN venta_referencia_id uuid,
  ADD CONSTRAINT ventas_referencia_fk FOREIGN KEY (tenant_id, venta_referencia_id) REFERENCES ventas (tenant_id, id),
  ADD CONSTRAINT ventas_credito_check CHECK ((condicion = 'credito') = (estado_cobro IS NOT NULL)),
  ADD CONSTRAINT ventas_caja_check CHECK (tipo_documento = 'nota_debito' OR (caja_id IS NOT NULL AND turno_id IS NOT NULL));
CREATE INDEX ventas_cobro_idx ON ventas (tenant_id, cliente_id, estado_cobro) WHERE condicion = 'credito';

-- Lo que una devolución de una venta a crédito rebajó del saldo pendiente (no se devuelve en dinero).
ALTER TABLE devoluciones ADD COLUMN aplicado_saldo bigint NOT NULL DEFAULT 0 CHECK (aplicado_saldo >= 0);

-- Datos para la nómina de pagos (banco, tipo y número de cuenta ya existen desde C1).
ALTER TABLE proveedores ADD COLUMN email_pagos text CHECK (length(email_pagos) <= 80);

/* ----------------------------------------------------------------------------------------------- tesorería */

CREATE TABLE cuentas_tesoreria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('banco', 'caja_chica', 'transbank', 'inversion', 'credito')),
  nombre text NOT NULL CHECK (length(nombre) BETWEEN 2 AND 80),
  banco text CHECK (banco IN ('bancoestado', 'chile', 'santander', 'bci', 'scotiabank', 'itau', 'otro')),
  numero text CHECK (length(numero) <= 30),
  -- Cuenta contable de imputación.
  cuenta_id uuid NOT NULL,
  sucursal_id uuid,
  -- Solo caja chica: el fondo fijo.
  monto_fondo bigint NOT NULL DEFAULT 0 CHECK (monto_fondo >= 0),
  activa boolean NOT NULL DEFAULT true,
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, sucursal_id) REFERENCES sucursales (tenant_id, id),
  CHECK (tipo = 'caja_chica' OR monto_fondo = 0)
);

ALTER TABLE pagos_proveedores
  ADD COLUMN cuenta_tesoreria_id uuid,
  ADD CONSTRAINT pagos_proveedores_tesoreria_fk FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id);

CREATE TABLE importaciones_cartola (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_tesoreria_id uuid NOT NULL,
  nombre_archivo text NOT NULL CHECK (length(nombre_archivo) BETWEEN 1 AND 200),
  formato text NOT NULL,
  filas integer NOT NULL,
  nuevas integer NOT NULL,
  repetidas integer NOT NULL,
  importada_por uuid NOT NULL REFERENCES usuarios(id),
  importada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);

CREATE TABLE movimientos_banco (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_tesoreria_id uuid NOT NULL,
  fecha date NOT NULL,
  glosa text NOT NULL CHECK (length(glosa) <= 300),
  documento text CHECK (length(documento) <= 60),
  -- Positivo = abono, negativo = cargo.
  monto bigint NOT NULL CHECK (monto <> 0),
  saldo bigint,
  origen text NOT NULL CHECK (origen IN ('cartola', 'manual')),
  huella text NOT NULL,
  importacion_id uuid,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'propuesto', 'conciliado', 'ignorado')),
  motivo_ignorado text CHECK (length(motivo_ignorado) <= 200),
  -- Orden de llegada (el de las filas de la cartola): da el último saldo de un mismo día.
  orden bigserial NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cuenta_tesoreria_id, huella),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  FOREIGN KEY (tenant_id, importacion_id) REFERENCES importaciones_cartola (tenant_id, id)
);
CREATE INDEX movimientos_banco_calce_idx ON movimientos_banco (tenant_id, cuenta_tesoreria_id, fecha, monto);
CREATE INDEX movimientos_banco_estado_idx ON movimientos_banco (tenant_id, cuenta_tesoreria_id, estado);

CREATE TABLE reglas_conciliacion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Glosa normalizada: minúsculas, sin números de documento ni fechas.
  patron text NOT NULL CHECK (length(patron) BETWEEN 2 AND 200),
  cuenta_id uuid NOT NULL,
  contraparte_tipo text CHECK (contraparte_tipo IN ('cliente', 'proveedor')),
  contraparte_id uuid,
  veces integer NOT NULL DEFAULT 1 CHECK (veces > 0),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, patron),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id)
);

CREATE TABLE conciliaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  movimiento_id uuid NOT NULL,
  regla text NOT NULL CHECK (regla IN ('exacta', 'transbank', 'rut_en_glosa', 'cheque', 'deposito', 'regla', 'manual')),
  referencia_tipo text CHECK (referencia_tipo IN ('pago_proveedor', 'cobro', 'deposito_cheque', 'movimiento_caja', 'transbank', 'asiento', 'regla')),
  referencia_id text CHECK (length(referencia_id) <= 80),
  -- El asiento que genera la conciliación al confirmarse (Transbank, depósito de efectivo, regla o cuenta).
  asiento_id uuid,
  confianza numeric(4, 3) NOT NULL CHECK (confianza BETWEEN 0 AND 1),
  -- Datos para el asiento o el cobro que se crea al confirmar (comisión de Transbank, cuenta y glosa, aplicaciones).
  detalle jsonb NOT NULL DEFAULT '{}',
  cuenta_id uuid,
  estado text NOT NULL DEFAULT 'propuesta' CHECK (estado IN ('propuesta', 'confirmada', 'descartada')),
  propuesta_en timestamptz NOT NULL DEFAULT now(),
  confirmada_por uuid REFERENCES usuarios(id),
  confirmada_en timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, movimiento_id) REFERENCES movimientos_banco (tenant_id, id),
  FOREIGN KEY (tenant_id, asiento_id) REFERENCES asientos (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_id) REFERENCES cuentas (tenant_id, id)
);
-- Un movimiento tiene a lo más una conciliación viva.
CREATE UNIQUE INDEX conciliaciones_movimiento_idx ON conciliaciones (tenant_id, movimiento_id) WHERE estado IN ('propuesta', 'confirmada');
CREATE INDEX conciliaciones_referencia_idx ON conciliaciones (tenant_id, referencia_tipo, referencia_id) WHERE estado IN ('propuesta', 'confirmada');

-- Traspasos entre cuentas de tesorería y fondos: constitución y aumento de caja chica, entrega, devolución y reembolso
-- de fondos por rendir y reposición de caja chica. Cada uno tiene su asiento: Debe cuenta_debe, Haber cuenta_haber.
CREATE TABLE traspasos_tesoreria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('fondo_caja_chica', 'entrega_fondo', 'devolucion_fondo', 'reembolso_fondo', 'reposicion_caja_chica')),
  fecha date NOT NULL,
  cuenta_debe_id uuid NOT NULL,
  cuenta_haber_id uuid NOT NULL,
  -- La cuenta de tesorería (banco o caja) desde o hacia donde se mueve el dinero.
  cuenta_tesoreria_id uuid,
  rendicion_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  glosa text NOT NULL CHECK (length(glosa) BETWEEN 1 AND 300),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_debe_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_haber_id) REFERENCES cuentas (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- cobranza */

CREATE TABLE cobros (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  cliente_id uuid NOT NULL,
  fecha date NOT NULL,
  medio text NOT NULL CHECK (medio IN ('transferencia', 'cheque', 'efectivo', 'tarjeta', 'compensacion')),
  cuenta_tesoreria_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  referencia text CHECK (length(referencia) <= 60),
  nota text CHECK (length(nota) <= 300),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  anulado_por uuid REFERENCES usuarios(id),
  anulado_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);
CREATE INDEX cobros_cliente_idx ON cobros (tenant_id, cliente_id, fecha DESC);

CREATE TABLE cheques (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('recibido', 'girado')),
  banco text CHECK (length(banco) <= 40),
  numero text CHECK (length(numero) <= 30),
  librador_rut text CHECK (length(librador_rut) <= 12),
  librador_nombre text CHECK (length(librador_nombre) <= 100),
  fecha_emision date NOT NULL,
  fecha_cobro date NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  estado text NOT NULL DEFAULT 'en_cartera' CHECK (estado IN ('en_cartera', 'depositado', 'cobrado', 'protestado', 'anulado')),
  cobro_id uuid,
  pago_proveedor_id uuid,
  -- Recibido: el cliente que lo entregó (auxiliar del protesto).
  cliente_id uuid,
  -- Dónde se depositó (recibido) o desde dónde se giró (girado).
  cuenta_tesoreria_id uuid,
  fecha_deposito date,
  fecha_protesto date,
  motivo_protesto text CHECK (length(motivo_protesto) <= 200),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cobro_id) REFERENCES cobros (tenant_id, id),
  FOREIGN KEY (tenant_id, pago_proveedor_id) REFERENCES pagos_proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, cliente_id) REFERENCES clientes (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);
CREATE INDEX cheques_estado_idx ON cheques (tenant_id, tipo, estado);

-- Aplicación de un cobro a una venta a crédito o a un cheque protestado (regularización).
CREATE TABLE cobro_aplicaciones (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cobro_id uuid NOT NULL,
  linea smallint NOT NULL,
  venta_id uuid,
  cheque_id uuid,
  monto bigint NOT NULL CHECK (monto > 0),
  PRIMARY KEY (tenant_id, cobro_id, linea),
  FOREIGN KEY (tenant_id, cobro_id) REFERENCES cobros (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, cheque_id) REFERENCES cheques (tenant_id, id),
  CHECK ((venta_id IS NULL) <> (cheque_id IS NULL))
);
CREATE UNIQUE INDEX cobro_aplicaciones_venta_idx ON cobro_aplicaciones (tenant_id, cobro_id, venta_id) WHERE venta_id IS NOT NULL;
CREATE INDEX cobro_aplicaciones_venta_busqueda_idx ON cobro_aplicaciones (tenant_id, venta_id);

CREATE TABLE castigos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  fecha date NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 3 AND 300),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id)
);

CREATE TABLE cesiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  venta_id uuid NOT NULL,
  factoring_nombre text NOT NULL CHECK (length(factoring_nombre) BETWEEN 2 AND 100),
  factoring_rut text NOT NULL CHECK (length(factoring_rut) <= 12),
  fecha date NOT NULL,
  monto_cedido bigint NOT NULL CHECK (monto_cedido > 0),
  monto_anticipado bigint NOT NULL CHECK (monto_anticipado >= 0),
  costo bigint NOT NULL CHECK (costo >= 0),
  con_responsabilidad boolean NOT NULL,
  archivo_nombre text CHECK (length(archivo_nombre) <= 200),
  -- Banco donde se recibe el anticipo.
  cuenta_tesoreria_id uuid,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'pagada_por_deudor', 'recomprada')),
  fecha_pago_deudor date,
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, venta_id) REFERENCES ventas (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK (monto_anticipado + costo <= monto_cedido)
);

/* ----------------------------------------------------------------------------------------------- rendiciones */

CREATE TABLE rendiciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('fondo_por_rendir', 'caja_chica')),
  responsable_nombre text CHECK (length(responsable_nombre) <= 100),
  responsable_usuario_id uuid REFERENCES usuarios(id),
  cuenta_tesoreria_id uuid NOT NULL,
  -- 0 en caja chica.
  monto_entregado bigint NOT NULL DEFAULT 0 CHECK (monto_entregado >= 0),
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'rendida', 'cerrada')),
  rendida_en date,
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  cerrada_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);

ALTER TABLE traspasos_tesoreria ADD CONSTRAINT traspasos_rendicion_fk FOREIGN KEY (tenant_id, rendicion_id) REFERENCES rendiciones (tenant_id, id);

CREATE TABLE rendicion_gastos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rendicion_id uuid NOT NULL,
  fecha date NOT NULL,
  descripcion text NOT NULL CHECK (length(descripcion) BETWEEN 2 AND 200),
  categoria_gasto_id uuid NOT NULL,
  tipo_documento text NOT NULL CHECK (tipo_documento IN ('boleta', 'factura', 'sin_documento')),
  folio bigint,
  rut_emisor text CHECK (length(rut_emisor) <= 12),
  neto bigint NOT NULL CHECK (neto >= 0),
  iva bigint NOT NULL DEFAULT 0 CHECK (iva >= 0),
  total bigint NOT NULL CHECK (total > 0 AND total = neto + iva),
  centro_costo_id uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, rendicion_id) REFERENCES rendiciones (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, categoria_gasto_id) REFERENCES categorias_gasto (tenant_id, id),
  FOREIGN KEY (tenant_id, centro_costo_id) REFERENCES centros_costo (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- financiamiento */

CREATE TABLE creditos_bancarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_tesoreria_id uuid NOT NULL,
  banco text NOT NULL CHECK (length(banco) BETWEEN 2 AND 60),
  numero text CHECK (length(numero) <= 30),
  capital bigint NOT NULL CHECK (capital > 0),
  -- Porcentaje mensual.
  tasa_mensual numeric(7, 4) NOT NULL CHECK (tasa_mensual >= 0),
  cuotas smallint NOT NULL CHECK (cuotas BETWEEN 1 AND 480),
  fecha_inicio date NOT NULL,
  dia_pago smallint NOT NULL CHECK (dia_pago BETWEEN 1 AND 28),
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'pagado', 'anulado')),
  creado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);

CREATE TABLE credito_cuotas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  credito_id uuid NOT NULL,
  numero smallint NOT NULL CHECK (numero > 0),
  vencimiento date NOT NULL,
  capital bigint NOT NULL CHECK (capital >= 0),
  interes bigint NOT NULL CHECK (interes >= 0),
  cuota bigint NOT NULL CHECK (cuota = capital + interes),
  pagada_en date,
  pago_asiento_id uuid,
  PRIMARY KEY (tenant_id, credito_id, numero),
  FOREIGN KEY (tenant_id, credito_id) REFERENCES creditos_bancarios (tenant_id, id),
  FOREIGN KEY (tenant_id, pago_asiento_id) REFERENCES asientos (tenant_id, id)
);

CREATE TABLE inversiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cuenta_tesoreria_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('deposito_plazo', 'fondo_mutuo')),
  institucion text NOT NULL CHECK (length(institucion) BETWEEN 2 AND 80),
  monto bigint NOT NULL CHECK (monto > 0),
  -- Tasa (%) del período completo.
  tasa_periodo numeric(7, 4) NOT NULL DEFAULT 0 CHECK (tasa_periodo >= 0),
  fecha_inicio date NOT NULL,
  fecha_vencimiento date,
  monto_al_vencer bigint NOT NULL,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'rescatada', 'anulada')),
  fecha_rescate date,
  monto_recibido bigint,
  creada_por uuid REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id),
  CHECK (fecha_vencimiento IS NULL OR fecha_vencimiento >= fecha_inicio)
);

/* ----------------------------------------------------------------------------------------------- nóminas de pago */

CREATE TABLE nominas_pago (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero bigint NOT NULL,
  cuenta_tesoreria_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aprobada', 'anulada')),
  total bigint NOT NULL CHECK (total > 0),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  aprobada_por uuid REFERENCES usuarios(id),
  aprobada_en timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, numero),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);

CREATE TABLE nomina_lineas (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nomina_id uuid NOT NULL,
  compra_id uuid NOT NULL,
  proveedor_id uuid NOT NULL,
  monto bigint NOT NULL CHECK (monto > 0),
  -- Se llena al aprobar.
  pago_proveedor_id uuid,
  PRIMARY KEY (tenant_id, nomina_id, compra_id),
  FOREIGN KEY (tenant_id, nomina_id) REFERENCES nominas_pago (tenant_id, id),
  FOREIGN KEY (tenant_id, compra_id) REFERENCES compras (tenant_id, id),
  FOREIGN KEY (tenant_id, proveedor_id) REFERENCES proveedores (tenant_id, id),
  FOREIGN KEY (tenant_id, pago_proveedor_id) REFERENCES pagos_proveedores (tenant_id, id)
);

/* ----------------------------------------------------------------------------------------------- roles existentes */

-- Los roles predeterminados de las empresas existentes reciben los permisos nuevos.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET permisos = permisos || ARRAY['tesoreria.ver', 'tesoreria.conciliar', 'cobranza.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Contador' AND NOT ('tesoreria.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['cobranza.ver', 'cobros.crear']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Encargado' AND NOT ('cobranza.ver' = ANY (permisos));
UPDATE roles SET permisos = permisos || ARRAY['cobranza.ver']
 WHERE predeterminado AND NOT es_dueno AND nombre = 'Cajero' AND NOT ('cobranza.ver' = ANY (permisos));
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cuentas_tesoreria', 'importaciones_cartola', 'movimientos_banco', 'reglas_conciliacion', 'conciliaciones', 'traspasos_tesoreria',
    'cobros', 'cheques', 'cobro_aplicaciones', 'castigos', 'cesiones', 'rendiciones', 'rendicion_gastos', 'creditos_bancarios',
    'credito_cuotas', 'inversiones', 'nominas_pago', 'nomina_lineas'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY aislamiento_tenant ON %I
      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON cuentas_tesoreria, importaciones_cartola, movimientos_banco, reglas_conciliacion, conciliaciones,
  traspasos_tesoreria, cobros, cheques, castigos, cesiones, rendiciones, creditos_bancarios, credito_cuotas, inversiones, nominas_pago,
  nomina_lineas TO erpia_app;
GRANT SELECT, INSERT ON cobro_aplicaciones TO erpia_app;
GRANT USAGE, SELECT ON SEQUENCE movimientos_banco_orden_seq TO erpia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rendicion_gastos TO erpia_app;
