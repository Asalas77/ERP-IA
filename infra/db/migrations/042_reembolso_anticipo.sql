-- Lo que el SII reembolsa de una devolución de IVA anticipado (código 558 de un F29): entra al banco y baja la cuenta
-- del anticipo. Puede llegar en partes y con reajuste. Se guarda por período: vale también si el F29 se rectifica.
CREATE TABLE reembolsos_anticipo (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  periodo char(7) NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  fecha date NOT NULL,
  -- Lo que entró al banco, y la parte de eso que es reajuste.
  monto bigint NOT NULL CHECK (monto > 0),
  reajuste bigint NOT NULL DEFAULT 0 CHECK (reajuste >= 0),
  cuenta_tesoreria_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'anulado')),
  motivo_anulacion text CHECK (length(motivo_anulacion) <= 300),
  creado_por uuid REFERENCES usuarios (id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (reajuste < monto),
  FOREIGN KEY (tenant_id, cuenta_tesoreria_id) REFERENCES cuentas_tesoreria (tenant_id, id)
);
CREATE INDEX reembolsos_anticipo_periodo_idx ON reembolsos_anticipo (tenant_id, periodo);

ALTER TABLE reembolsos_anticipo ENABLE ROW LEVEL SECURITY;
ALTER TABLE reembolsos_anticipo FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON reembolsos_anticipo
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON reembolsos_anticipo TO erpia_app;

-- El abono del banco se concilia con el reembolso registrado.
ALTER TABLE conciliaciones
  DROP CONSTRAINT conciliaciones_referencia_tipo_check,
  ADD CONSTRAINT conciliaciones_referencia_tipo_check
    CHECK (referencia_tipo IN ('pago_proveedor', 'cobro', 'deposito_cheque', 'movimiento_caja', 'transbank', 'asiento', 'regla', 'reembolso_anticipo'));
