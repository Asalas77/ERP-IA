import { FormEvent, useEffect, useState } from 'react';
import { formatearPesos } from '@erpia/dominio';
import { textoTasa, useTasaIva } from '../../impuestos';
import { Campo } from '../../componentes/Campos';
import { aPesos, fechaDia, formatearMoneda, leerDecimalMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { hoy } from '../compras/tipos';
import { aEntero } from '../tesoreria/comun';
import { type Din, type ImportacionDetalle } from './tipos';
import { aTexto, leerOrigen } from './ImportacionPiezas';

/* ------------------------------------------------------------------ DIN */

interface FormDin {
  numero: string;
  fechaAceptacion: string;
  tipoCambio: string;
  fob: string;
  flete: string;
  seguro: string;
  derechosPorcentaje: string;
  derechos: string;
  iva: string;
  otrosImpuestos: string;
}

const formDin = (din: Din): FormDin => ({
  numero: din.numero ?? '',
  fechaAceptacion: din.fechaAceptacion ?? '',
  tipoCambio: aTexto(din.tipoCambio),
  fob: aTexto(din.fob),
  flete: aTexto(din.flete),
  seguro: aTexto(din.seguro),
  derechosPorcentaje: String(din.derechosPorcentaje).replace('.', ','),
  derechos: din.derechos ? String(din.derechos) : '',
  iva: din.iva ? String(din.iva) : '',
  otrosImpuestos: din.otrosImpuestos ? String(din.otrosImpuestos) : '',
});

/**
 * Datos de la DIN: FOB, flete y seguro en la moneda de la importación; el CIF y su equivalente en pesos se calculan.
 * Los derechos y el IVA se proponen con la fórmula (su tasa sobre el CIF; la del IVA sobre CIF más derechos) y se pueden cambiar.
 */
export function BloqueDin({ importacion: d, editable, ocupado, alGuardar }: { importacion: ImportacionDetalle; editable: boolean; ocupado: boolean; alGuardar(din: Record<string, unknown>): Promise<boolean> }) {
  const [f, setF] = useState<FormDin>(() => formDin(d.din));
  const [manual, setManual] = useState({ derechos: false, iva: false });
  const [cambiado, setCambiado] = useState(false);
  useEffect(() => {
    setF(formDin(d.din));
    setManual({ derechos: false, iva: false });
    setCambiado(false);
  }, [d.din]);
  const cambiar = (p: Partial<FormDin>) => {
    setF({ ...f, ...p });
    setCambiado(true);
  };

  const tasaIva = useTasaIva(f.fechaAceptacion || undefined);
  const tc = leerDecimalMoneda(f.tipoCambio);
  const cif = Math.round((leerOrigen(f.fob) + leerOrigen(f.flete) + leerOrigen(f.seguro)) * 10_000) / 10_000;
  const cifPesos = tc > 0 ? aPesos(cif, tc) : 0;
  const porcentaje = leerOrigen(f.derechosPorcentaje);
  const derechosCalculados = Math.round((cifPesos * porcentaje) / 100);
  const derechos = manual.derechos ? aEntero(f.derechos) : derechosCalculados;
  const ivaCalculado = Math.round(((cifPesos + derechos) * tasaIva) / 100);
  const iva = manual.iva ? aEntero(f.iva) : ivaCalculado;
  const invalido = [f.fob, f.flete, f.seguro, f.tipoCambio, f.derechosPorcentaje].some((t) => t.trim() !== '' && Number.isNaN(leerDecimalMoneda(t)));

  const guardar = (e: FormEvent) => {
    e.preventDefault();
    if (invalido) return;
    void alGuardar({
      numero: f.numero.trim() || null,
      fechaAceptacion: f.fechaAceptacion || null,
      tipoCambio: tc > 0 ? tc : null,
      fob: leerOrigen(f.fob),
      flete: leerOrigen(f.flete),
      seguro: leerOrigen(f.seguro),
      derechosPorcentaje: porcentaje,
      otrosImpuestos: aEntero(f.otrosImpuestos),
      // Sin cambio a mano, la API los recalcula con la fórmula.
      ...(manual.derechos ? { derechos } : {}),
      ...(manual.iva ? { iva } : {}),
    });
  };

  const sigla = siglaMoneda(d.moneda);
  if (!editable) {
    const din = d.din;
    return (
      <section className="tarjeta">
        <h2>DIN (declaración de ingreso)</h2>
        <dl className="datos-din">
          <dt>N° de DIN</dt><dd>{din.numero ?? <span className="tenue">—</span>}</dd>
          <dt>Fecha de aceptación</dt><dd>{din.fechaAceptacion ? fechaDia(din.fechaAceptacion) : <span className="tenue">—</span>}</dd>
          <dt>Tipo de cambio de Aduana</dt><dd>{din.tipoCambio ? textoTipoCambio(din.tipoCambio) : <span className="tenue">—</span>}</dd>
          <dt>FOB</dt><dd>{formatearMoneda(din.fob, d.moneda)}</dd>
          <dt>Flete</dt><dd>{formatearMoneda(din.flete, d.moneda)}</dd>
          <dt>Seguro</dt><dd>{formatearMoneda(din.seguro, d.moneda)}</dd>
          <dt>CIF</dt><dd>{formatearMoneda(din.cif, d.moneda)} <span className="tenue">({formatearPesos(din.cifPesos)})</span></dd>
          <dt>Derechos ad valorem ({String(din.derechosPorcentaje).replace('.', ',')} %)</dt><dd>{formatearPesos(din.derechos)}</dd>
          {din.otrosImpuestos > 0 && <><dt>Otros impuestos</dt><dd>{formatearPesos(din.otrosImpuestos)}</dd></>}
          <dt>IVA de importación</dt><dd>{formatearPesos(din.iva)}</dd>
        </dl>
        {d.estado === 'abierta' && d.din.pago && <p className="tenue chico">Con la DIN pagada sus datos ya no se cambian.</p>}
      </section>
    );
  }

  return (
    <section className="tarjeta">
      <h2>DIN (declaración de ingreso)</h2>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-3">
          <Campo etiqueta="N° de DIN" valor={f.numero} alCambiar={(numero) => cambiar({ numero })} maxLength={30} />
          <Campo etiqueta="Fecha de aceptación" type="date" valor={f.fechaAceptacion} alCambiar={(fechaAceptacion) => cambiar({ fechaAceptacion })} max={hoy()} />
          <Campo
            etiqueta={`Tipo de cambio de Aduana (pesos por ${sigla})`}
            inputMode="decimal"
            valor={f.tipoCambio}
            alCambiar={(tipoCambio) => cambiar({ tipoCambio })}
            error={f.tipoCambio && !(tc > 0) ? 'Indica un número mayor que cero' : undefined}
            ayuda="El que indica la DIN"
          />
          <Campo etiqueta={`FOB (${sigla})`} inputMode="decimal" valor={f.fob} alCambiar={(fob) => cambiar({ fob })} error={f.fob && Number.isNaN(leerDecimalMoneda(f.fob)) ? 'Número no válido' : undefined} />
          <Campo etiqueta={`Flete (${sigla})`} inputMode="decimal" valor={f.flete} alCambiar={(flete) => cambiar({ flete })} error={f.flete && Number.isNaN(leerDecimalMoneda(f.flete)) ? 'Número no válido' : undefined} />
          <Campo etiqueta={`Seguro (${sigla})`} inputMode="decimal" valor={f.seguro} alCambiar={(seguro) => cambiar({ seguro })} error={f.seguro && Number.isNaN(leerDecimalMoneda(f.seguro)) ? 'Número no válido' : undefined} />
          <div className="campo">
            <span className="etiqueta">CIF (calculado)</span>
            <strong className="valor-fijo">{formatearMoneda(cif, d.moneda)}</strong>
            <small className="campo-ayuda">{tc > 0 ? `${formatearPesos(cifPesos)} al tipo de cambio de Aduana` : 'Falta el tipo de cambio de Aduana'}</small>
          </div>
          <Campo
            etiqueta="Derechos ad valorem (%)"
            inputMode="decimal"
            valor={f.derechosPorcentaje}
            alCambiar={(derechosPorcentaje) => cambiar({ derechosPorcentaje })}
            ayuda="6 % general; 0 % si hay tratado de libre comercio"
          />
          <Campo
            etiqueta="Derechos (pesos)"
            inputMode="numeric"
            valor={manual.derechos ? f.derechos : String(derechosCalculados)}
            alCambiar={(t) => { setManual({ ...manual, derechos: true }); cambiar({ derechos: t }); }}
            ayuda={manual.derechos ? <button type="button" className="boton fantasma chico" onClick={() => setManual({ ...manual, derechos: false })}>Usar el calculado ({formatearPesos(derechosCalculados)})</button> : 'Calculado sobre el CIF en pesos'}
          />
          <Campo etiqueta="Otros impuestos (pesos)" inputMode="numeric" valor={f.otrosImpuestos} alCambiar={(otrosImpuestos) => cambiar({ otrosImpuestos })} ayuda="Van al costo, como los derechos" />
          <Campo
            etiqueta="IVA de importación (pesos)"
            inputMode="numeric"
            valor={manual.iva ? f.iva : String(ivaCalculado)}
            alCambiar={(t) => { setManual({ ...manual, iva: true }); cambiar({ iva: t }); }}
            ayuda={manual.iva ? <button type="button" className="boton fantasma chico" onClick={() => setManual({ ...manual, iva: false })}>Usar el calculado ({formatearPesos(ivaCalculado)})</button> : `${textoTasa(tasaIva)} sobre CIF más derechos`}
          />
        </div>
        <p className="tenue chico">Total a pagar en la DIN: {formatearPesos(derechos + aEntero(f.otrosImpuestos) + iva)}.</p>
        {cambiado && (
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => { setF(formDin(d.din)); setManual({ derechos: false, iva: false }); setCambiado(false); }} disabled={ocupado}>Descartar</button>
            <button className="boton primario" disabled={ocupado || invalido}>Guardar la DIN</button>
          </div>
        )}
      </form>
    </section>
  );
}
