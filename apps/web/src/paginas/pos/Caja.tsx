import { FormEvent, useState } from 'react';
import { formatearPesos, MEDIOS_PAGO, MedioPago, parsearMonto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { fechaHora } from '../../formato';
import Modal from '../../componentes/Modal';
import type { InformeTurno } from './tipos';

/** Apertura de turno con el fondo inicial contado. */
export function AbrirTurno({ cajaId, alAbrir }: { cajaId: string; alAbrir(): void }) {
  const [fondo, setFondo] = useState('');
  const [error, setError] = useState('');
  const abrir = async (e: FormEvent) => {
    e.preventDefault();
    const fondoInicial = fondo ? parsearMonto(fondo) : 0;
    if (fondoInicial === null || fondoInicial < 0) {
      setError('Escribe el fondo en pesos, por ejemplo 20.000');
      return;
    }
    try {
      await api.post(`/cajas/${cajaId}/turnos`, { fondoInicial });
      alAbrir();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <form className="tarjeta pos-centro" onSubmit={abrir}>
      <h2>Abrir turno</h2>
      <p className="tenue">Cuenta el efectivo con que parte la caja.</p>
      <div className="campo">
        <label htmlFor="fondo">Fondo inicial</label>
        <input id="fondo" inputMode="numeric" className="grande" value={fondo} onChange={(e) => setFondo(e.target.value)} placeholder="$0" autoFocus />
      </div>
      {error && <div className="aviso aviso-error">{error}</div>}
      <button className="boton primario grande">Abrir turno</button>
    </form>
  );
}

/** Ingreso o retiro de efectivo durante el turno. */
export function MovimientoCaja({ turnoId, alTerminar, alCerrar }: { turnoId: string; alTerminar(): void; alCerrar(): void }) {
  const [tipo, setTipo] = useState<'retiro' | 'ingreso'>('retiro');
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const registrar = async (e: FormEvent) => {
    e.preventDefault();
    const n = parsearMonto(monto);
    if (!n || n <= 0) {
      setError('Escribe un monto mayor que cero');
      return;
    }
    try {
      await api.post(`/turnos/${turnoId}/movimientos`, { tipo, monto: n, motivo });
      alTerminar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  return (
    <Modal titulo="Ingreso o retiro de efectivo" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={registrar}>
        <div className="segmentos" role="radiogroup" aria-label="Tipo">
          {(['retiro', 'ingreso'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={tipo === t} className={tipo === t ? 'activo' : ''} onClick={() => setTipo(t)}>
              {t === 'retiro' ? 'Retiro' : 'Ingreso'}
            </button>
          ))}
        </div>
        <div className="campo">
          <label htmlFor="monto-caja">Monto</label>
          <input id="monto-caja" inputMode="numeric" required value={monto} onChange={(e) => setMonto(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="motivo-caja">Motivo</label>
          <input id="motivo-caja" required minLength={2} maxLength={200} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={tipo === 'retiro' ? 'Depósito al banco' : 'Sencillo para vuelto'} />
        </div>
        {error && <div className="aviso aviso-error">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario">Registrar</button>
        </div>
      </form>
    </Modal>
  );
}

const nombreMedio = (m: MedioPago) => MEDIOS_PAGO.find((x) => x.codigo === m)?.nombre ?? m;

/** Cierre ciego: se declara lo contado sin ver lo esperado; al cerrar se muestran el informe y las diferencias. */
export function CerrarTurno({ turnoId, alCerrar, alTerminar }: { turnoId: string; alCerrar(): void; alTerminar(): void }) {
  const [declarado, setDeclarado] = useState<Record<MedioPago, string>>({ efectivo: '', debito: '', credito: '', transferencia: '' });
  const [informe, setInforme] = useState<InformeTurno | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const cerrar = async (e: FormEvent) => {
    e.preventDefault();
    const montos = Object.fromEntries(MEDIOS_PAGO.map((m) => [m.codigo, declarado[m.codigo] ? parsearMonto(declarado[m.codigo]) : 0]));
    if (Object.values(montos).some((v) => v === null || v < 0)) {
      setError('Revisa los montos: deben ser pesos, por ejemplo 125.000');
      return;
    }
    setOcupado(true);
    try {
      setInforme((await api.post<InformeTurno>(`/turnos/${turnoId}/cerrar`, { declarado: montos })).data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  if (informe) {
    return (
      <Modal titulo="Turno cerrado" alCerrar={alTerminar} ancho>
        <div className="formulario">
          <p className="tenue">
            {informe.caja} · {informe.sucursal} · de {fechaHora(informe.abiertoEn)} a {informe.cerradoEn ? fechaHora(informe.cerradoEn) : ''}
          </p>
          <div className="cifras">
            <div><strong>{informe.ventas.cantidad}</strong><span>ventas</span></div>
            <div><strong>{formatearPesos(informe.ventas.total)}</strong><span>vendido</span></div>
            <div className={informe.diferencia ? 'con-error' : ''}><strong>{formatearPesos(informe.diferencia ?? 0)}</strong><span>diferencia</span></div>
          </div>
          <table className="tabla compacta">
            <thead>
              <tr><th scope="col">Medio</th><th scope="col" className="numero">Esperado</th><th scope="col" className="numero">Contado</th><th scope="col" className="numero">Diferencia</th></tr>
            </thead>
            <tbody>
              {informe.porMedio.map((m) => (
                <tr key={m.medio}>
                  <td>{nombreMedio(m.medio)}</td>
                  <td className="numero">{formatearPesos(m.esperado)}</td>
                  <td className="numero">{formatearPesos(m.declarado ?? 0)}</td>
                  <td className={`numero${m.diferencia ? ' texto-peligro' : ''}`}>{formatearPesos(m.diferencia ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="tenue chico">
            Efectivo esperado = fondo {formatearPesos(informe.fondoInicial)} + ventas en efectivo + ingresos {formatearPesos(informe.ingresos)} − retiros {formatearPesos(informe.retiros)}.
            {informe.garantias > 0 && ` Lo cobrado incluye ${formatearPesos(informe.garantias)} de garantías de envases, que no son venta.`}
          </p>
          <div className="acciones">
            <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>
            <button className="boton primario" onClick={alTerminar}>Listo</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal titulo="Cerrar turno" alCerrar={alCerrar}>
      <form className="formulario" onSubmit={cerrar}>
        <p className="tenue">Cuenta lo que hay en la caja y anota cada medio de pago. Verás la diferencia después de cerrar.</p>
        {MEDIOS_PAGO.map((m) => (
          <div className="campo" key={m.codigo}>
            <label htmlFor={`decl-${m.codigo}`}>{m.codigo === 'efectivo' ? 'Efectivo contado (con el fondo)' : `${m.nombre} (vouchers o comprobantes)`}</label>
            <input id={`decl-${m.codigo}`} inputMode="numeric" value={declarado[m.codigo]} onChange={(e) => setDeclarado({ ...declarado, [m.codigo]: e.target.value })} placeholder="$0" />
          </div>
        ))}
        {error && <div className="aviso aviso-error">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Cerrando…' : 'Cerrar turno'}</button>
        </div>
      </form>
    </Modal>
  );
}
