import { FormEvent, useState } from 'react';
import { calcularCobro, formatearPesos, MEDIOS_PAGO, MedioPago, parsearMonto } from '@erpia/dominio';
import { fechaDia } from '../../formato';
import { useParametros } from '../../parametros';
import Modal from '../../componentes/Modal';
import type { PagoCarrito } from './tipos';

/** Condiciones de crédito del cliente de la factura, para ofrecer la venta a crédito. */
export interface CreditoCliente {
  /** AAAA-MM-DD */
  vence: string;
  limite: number;
  /** Límite menos deuda, más el saldo a favor. */
  disponible: number;
  saldoAFavor: number;
  bloqueado: boolean;
}

const BILLETES = [1000, 2000, 5000, 10000, 20000];
const nombreMedio = (m: MedioPago) => MEDIOS_PAGO.find((x) => x.codigo === m)?.nombre ?? m;

/**
 * Cobro con uno o varios medios. Las tarjetas y transferencias se cobran exactas; lo que falta se paga en efectivo,
 * redondeado a $10. Al confirmar devuelve los pagos tal como los espera la API.
 * En restaurante (con propinaSugerida) ofrece la propina, que se cobra junto con la venta pero no va en la boleta.
 */
export default function Cobro({
  total: totalVenta,
  propinaSugerida,
  enviando,
  error,
  credito,
  sinConexion,
  alAutorizar,
  textoAutorizar,
  alConfirmar,
  alCerrar,
}: {
  total: number;
  propinaSugerida?: number;
  enviando: boolean;
  error: string;
  /** Si viene, se ofrece vender a crédito (factura a un cliente con límite de crédito). */
  credito?: CreditoCliente;
  /** Hay un corte: lo pagado con tarjeta o transferencia no se puede comprobar desde aquí. */
  sinConexion?: boolean;
  /** Si viene, la API rechazó el crédito por límite o bloqueo y se puede autorizar igual, o pedírselo a un encargado. */
  alAutorizar?(): void;
  textoAutorizar: string;
  alConfirmar(pagos: PagoCarrito[], propina: number, aCredito?: boolean): void;
  alCerrar(): void;
}) {
  const [aCredito, setACredito] = useState(false);
  const [medioAbono, setMedioAbono] = useState<MedioPago>('efectivo');
  const [abonoTexto, setAbonoTexto] = useState('');
  // Si el total cambia, la propina sugerida lo sigue y «Sin propina» se mantiene.
  const { propinaPorcentaje } = useParametros();
  const [modoPropina, setModoPropina] = useState<'sugerida' | 'sin' | 'otra'>('sugerida');
  const [propinaTexto, setPropinaTexto] = useState('');
  const propina = modoPropina === 'sugerida' ? (propinaSugerida ?? 0) : modoPropina === 'sin' ? 0 : Math.min(Math.max(parsearMonto(propinaTexto) ?? 0, 0), totalVenta);
  const total = totalVenta + propina;
  const [otros, setOtros] = useState<PagoCarrito[]>([]);
  const [medio, setMedio] = useState<MedioPago>('efectivo');
  const [montoTexto, setMontoTexto] = useState('');
  const [recibidoTexto, setRecibidoTexto] = useState('');

  const sinEfectivo = otros.reduce((t, p) => t + p.monto, 0);
  // Puede pasar si el total bajó después de ingresar los pagos.
  const pagosDeMas = sinEfectivo > total;
  const cobro = calcularCobro(total, Math.min(sinEfectivo, total));
  const recibido = recibidoTexto ? parsearMonto(recibidoTexto) : cobro.efectivoACobrar;
  const vuelto = recibido !== null ? recibido - cobro.efectivoACobrar : null;
  const falta = cobro.efectivoACobrar > 0 && (recibido === null || recibido < cobro.efectivoACobrar);

  const montoOtro = montoTexto ? parsearMonto(montoTexto) : cobro.efectivoExacto;
  const montoDeMas = !aCredito && medio !== 'efectivo' && montoOtro !== null && montoOtro > cobro.efectivoExacto;

  const agregarOtro = () => {
    const monto = montoOtro;
    if (!monto || monto <= 0 || monto > cobro.efectivoExacto) return;
    setOtros([...otros, { medio, monto }]);
    setMontoTexto('');
    setMedio('efectivo');
  };

  const abono = Math.min(Math.max(parsearMonto(abonoTexto) ?? 0, 0), total);
  const saldoCredito = total - abono;
  const excede = credito ? saldoCredito > credito.disponible : false;

  const confirmar = (e?: FormEvent) => {
    e?.preventDefault();
    if (aCredito) {
      alConfirmar(abono > 0 ? [{ medio: medioAbono, monto: abono, ...(medioAbono === 'efectivo' ? { recibido: abono } : {}) }] : [], propina, true);
      return;
    }
    if (pagosDeMas) return;
    if (medio !== 'efectivo' && cobro.efectivoExacto > 0) {
      // Con una tarjeta elegida y sin monto, se cobra todo lo que falta con ella.
      const monto = montoOtro;
      if (!monto || monto > cobro.efectivoExacto) return;
      const nuevos = [...otros, { medio, monto }];
      const resto = calcularCobro(total, nuevos.reduce((t, p) => t + p.monto, 0));
      if (resto.efectivoACobrar > 0) {
        setOtros(nuevos);
        setMontoTexto('');
        setMedio('efectivo');
        return;
      }
      alConfirmar(nuevos, propina);
      return;
    }
    if (falta) return;
    alConfirmar([...otros, ...(cobro.efectivoACobrar > 0 ? [{ medio: 'efectivo' as const, monto: cobro.efectivoACobrar, recibido: recibido ?? cobro.efectivoACobrar }] : [])], propina);
  };

  return (
    <Modal titulo="Cobrar" alCerrar={alCerrar} ancho>
      <form className="cobro" onSubmit={confirmar}>
        {propinaSugerida !== undefined && (
          <div className="cobro-propina">
            <div className="cobro-linea"><span>Consumo</span><strong>{formatearPesos(totalVenta)}</strong></div>
            <div className="segmentos" role="radiogroup" aria-label="Propina">
              <button type="button" role="radio" aria-checked={modoPropina === 'sugerida'} className={modoPropina === 'sugerida' ? 'activo' : ''}
                onClick={() => { setModoPropina('sugerida'); setOtros([]); }}>
                Propina {propinaPorcentaje} % ({formatearPesos(propinaSugerida)})
              </button>
              <button type="button" role="radio" aria-checked={modoPropina === 'sin'} className={modoPropina === 'sin' ? 'activo' : ''}
                onClick={() => { setModoPropina('sin'); setOtros([]); }}>
                Sin propina
              </button>
              <button type="button" role="radio" aria-checked={modoPropina === 'otra'} className={modoPropina === 'otra' ? 'activo' : ''}
                onClick={() => { setPropinaTexto(String(propina || '')); setModoPropina('otra'); setOtros([]); }}>
                Otra
              </button>
            </div>
            {modoPropina === 'otra' && (
              <input aria-label="Monto de la propina" inputMode="numeric" value={propinaTexto} autoFocus
                onChange={(e) => setPropinaTexto(e.target.value)} />
            )}
          </div>
        )}
        <div className="cobro-total">
          <span>{propinaSugerida !== undefined ? 'Total a pagar' : 'Total'}</span>
          <strong>{formatearPesos(total)}</strong>
        </div>

        {credito && (
          <div className="cobro-credito">
            <label className="casilla">
              <input type="checkbox" checked={aCredito} onChange={(e) => setACredito(e.target.checked)} />
              A crédito (vence el {fechaDia(credito.vence)})
            </label>
            <span className="tenue chico">
              Disponible para este cliente: {formatearPesos(Math.max(0, credito.disponible))}{credito.limite > 0 ? ` de ${formatearPesos(credito.limite)}` : ''}{credito.saldoAFavor > 0 ? `, contando ${formatearPesos(credito.saldoAFavor)} a su favor` : ''}
              {credito.bloqueado ? ' · el cliente está bloqueado para crédito' : ''}
            </span>
          </div>
        )}

        {aCredito ? (
          <>
            <div className="segmentos" role="radiogroup" aria-label="Medio del abono">
              {MEDIOS_PAGO.map((m) => (
                <button key={m.codigo} type="button" role="radio" aria-checked={medioAbono === m.codigo} className={medioAbono === m.codigo ? 'activo' : ''} onClick={() => setMedioAbono(m.codigo)}>
                  {m.nombre}
                </button>
              ))}
            </div>
            <div className="campo">
              <label htmlFor="abono">Abono inicial con {nombreMedio(medioAbono).toLowerCase()} (opcional)</label>
              <input id="abono" inputMode="numeric" className="grande" placeholder="$0" value={abonoTexto} onChange={(e) => setAbonoTexto(e.target.value)} autoFocus />
            </div>
            <div className={`cobro-vuelto${excede || credito?.bloqueado ? ' falta' : ''}`}>
              <span>Queda a crédito</span>
              <strong>{formatearPesos(saldoCredito)}</strong>
            </div>
            {(excede || credito?.bloqueado) && (
              <p className="tenue chico">{credito?.bloqueado ? 'El cliente está bloqueado.' : 'Supera el crédito disponible del cliente.'} Se necesita la autorización de un encargado.</p>
            )}
          </>
        ) : (
        <>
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

        {pagosDeMas ? (
          <p className="texto-peligro" role="alert">Los pagos ingresados suman {formatearPesos(sinEfectivo)}, más que el total: quita alguno.</p>
        ) : medio === 'efectivo' ? (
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
        {montoDeMas && !pagosDeMas && <p className="texto-peligro" role="alert">Con {nombreMedio(medio).toLowerCase()} se cobra a lo más lo que falta: {formatearPesos(cobro.efectivoExacto)}.</p>}
        </>
        )}

        {sinConexion && (medio === 'transferencia' || otros.some((p) => p.medio === 'transferencia')) && (
          <p className="aviso aviso-practica" role="status">Sin conexión no se puede comprobar la transferencia: revisa en el banco que haya llegado antes de entregar.</p>
        )}
        {sinConexion && (medio === 'debito' || medio === 'credito') && <p className="tenue chico">Cobra en la máquina de tarjetas y confirma aquí solo si la aprobó.</p>}

        {error && (
          <div className="aviso aviso-error" role="alert">
            {error}
            {alAutorizar && aCredito && (
              <div className="acciones">
                <button type="button" className="boton secundario chico" onClick={alAutorizar} disabled={enviando}>{textoAutorizar}</button>
              </div>
            )}
          </div>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Volver (Esc)</button>
          <button className="boton primario grande" disabled={enviando || (!aCredito && (pagosDeMas || montoDeMas || (medio === 'efectivo' && falta)))}>
            {enviando ? 'Registrando…' : aCredito ? 'Confirmar venta a crédito (Enter)' : 'Confirmar venta (Enter)'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
