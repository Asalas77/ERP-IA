import { FormEvent, useState } from 'react';
import { calcularCobro, formatearPesos, MEDIOS_PAGO, MedioPago, parsearMonto } from '@erpia/dominio';
import Modal from './Modal';
import type { PagoCarrito } from './tipos';

const BILLETES = [1000, 2000, 5000, 10000, 20000];
const nombreMedio = (m: MedioPago) => MEDIOS_PAGO.find((x) => x.codigo === m)?.nombre ?? m;

/**
 * Cobro con uno o varios medios. Las tarjetas y transferencias se cobran exactas; lo que falta se paga en efectivo,
 * redondeado a $10. Al confirmar devuelve los pagos tal como los espera la API.
 */
export default function Cobro({
  total,
  enviando,
  error,
  alConfirmar,
  alCerrar,
}: {
  total: number;
  enviando: boolean;
  error: string;
  alConfirmar(pagos: PagoCarrito[]): void;
  alCerrar(): void;
}) {
  const [otros, setOtros] = useState<PagoCarrito[]>([]);
  const [medio, setMedio] = useState<MedioPago>('efectivo');
  const [montoTexto, setMontoTexto] = useState('');
  const [recibidoTexto, setRecibidoTexto] = useState('');

  const sinEfectivo = otros.reduce((t, p) => t + p.monto, 0);
  const cobro = calcularCobro(total, sinEfectivo);
  const recibido = recibidoTexto ? parsearMonto(recibidoTexto) : cobro.efectivoACobrar;
  const vuelto = recibido !== null ? recibido - cobro.efectivoACobrar : null;
  const falta = cobro.efectivoACobrar > 0 && (recibido === null || recibido < cobro.efectivoACobrar);

  const agregarOtro = () => {
    const monto = montoTexto ? parsearMonto(montoTexto) : cobro.efectivoExacto;
    if (!monto || monto <= 0 || monto > cobro.efectivoExacto) return;
    setOtros([...otros, { medio, monto }]);
    setMontoTexto('');
    setMedio('efectivo');
  };

  const confirmar = (e?: FormEvent) => {
    e?.preventDefault();
    if (medio !== 'efectivo' && cobro.efectivoExacto > 0) {
      // Con una tarjeta elegida y sin monto, se cobra todo lo que falta con ella.
      const monto = montoTexto ? parsearMonto(montoTexto) : cobro.efectivoExacto;
      if (!monto || monto > cobro.efectivoExacto) return;
      const nuevos = [...otros, { medio, monto }];
      const resto = calcularCobro(total, nuevos.reduce((t, p) => t + p.monto, 0));
      if (resto.efectivoACobrar > 0) {
        setOtros(nuevos);
        setMontoTexto('');
        setMedio('efectivo');
        return;
      }
      alConfirmar(nuevos);
      return;
    }
    if (falta) return;
    alConfirmar([...otros, ...(cobro.efectivoACobrar > 0 ? [{ medio: 'efectivo' as const, monto: cobro.efectivoACobrar, recibido: recibido ?? cobro.efectivoACobrar }] : [])]);
  };

  return (
    <Modal titulo="Cobrar" alCerrar={alCerrar} ancho>
      <form className="cobro" onSubmit={confirmar}>
        <div className="cobro-total">
          <span>Total</span>
          <strong>{formatearPesos(total)}</strong>
        </div>

        <div className="segmentos" role="radiogroup" aria-label="Medio de pago">
          {MEDIOS_PAGO.map((m) => (
            <button key={m.codigo} type="button" role="radio" aria-checked={medio === m.codigo} className={medio === m.codigo ? 'activo' : ''} onClick={() => setMedio(m.codigo)} disabled={m.codigo !== 'efectivo' && cobro.efectivoExacto === 0}>
              {m.nombre}
            </button>
          ))}
        </div>

        {otros.length > 0 && (
          <ul className="lista-simple">
            {otros.map((p, i) => (
              <li key={i}>
                <span>{nombreMedio(p.medio)}</span>
                <span>
                  {formatearPesos(p.monto)}{' '}
                  <button type="button" className="boton fantasma chico" onClick={() => setOtros(otros.filter((_, j) => j !== i))}>Quitar</button>
                </span>
              </li>
            ))}
          </ul>
        )}

        {medio === 'efectivo' ? (
          cobro.efectivoACobrar > 0 ? (
            <>
              <div className="cobro-linea">
                <span>A cobrar en efectivo{cobro.redondeo !== 0 ? ` (redondeado desde ${formatearPesos(cobro.efectivoExacto)})` : ''}</span>
                <strong>{formatearPesos(cobro.efectivoACobrar)}</strong>
              </div>
              <div className="campo">
                <label htmlFor="recibido">Recibido</label>
                <input id="recibido" inputMode="numeric" className="grande" placeholder={formatearPesos(cobro.efectivoACobrar)} value={recibidoTexto} onChange={(e) => setRecibidoTexto(e.target.value)} autoFocus />
              </div>
              <div className="billetes">
                <button type="button" className="boton secundario" onClick={() => setRecibidoTexto(String(cobro.efectivoACobrar))}>Exacto</button>
                {BILLETES.filter((b) => b >= cobro.efectivoACobrar).slice(0, 4).map((b) => (
                  <button key={b} type="button" className="boton secundario" onClick={() => setRecibidoTexto(String(b))}>{formatearPesos(b)}</button>
                ))}
              </div>
              <div className={`cobro-vuelto${falta ? ' falta' : ''}`}>
                <span>{falta ? 'Falta' : 'Vuelto'}</span>
                <strong>{vuelto === null ? '—' : formatearPesos(Math.abs(vuelto))}</strong>
              </div>
            </>
          ) : (
            <p className="tenue">{cobro.redondeo !== 0 ? `Quedan ${formatearPesos(cobro.efectivoExacto)}, que se redondean a $0.` : 'Pagado completo.'}</p>
          )
        ) : (
          <div className="fila-entrada">
            <div className="campo">
              <label htmlFor="monto-otro">Monto con {nombreMedio(medio).toLowerCase()}</label>
              <input id="monto-otro" inputMode="numeric" className="grande" placeholder={formatearPesos(cobro.efectivoExacto)} value={montoTexto} onChange={(e) => setMontoTexto(e.target.value)} autoFocus />
            </div>
            <button type="button" className="boton secundario" onClick={agregarOtro}>Pago parcial</button>
          </div>
        )}

        {error && <div className="aviso aviso-error" role="alert">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Volver (Esc)</button>
          <button className="boton primario grande" disabled={enviando || (medio === 'efectivo' && falta)}>
            {enviando ? 'Registrando…' : 'Confirmar venta (Enter)'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
