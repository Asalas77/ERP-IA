import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, siglaMoneda, textoTipoCambio } from '../../formato';
import type { Flujo as TFlujo } from './tipos';

const PLAZOS = [30, 60, 90] as const;
const celda = (n: number) => (n ? formatearPesos(n) : <span className="tenue">—</span>);

/** Flujo de caja proyectado por semana: lo que se espera cobrar y pagar, y cómo queda el saldo. */
export default function Flujo() {
  const [dias, setDias] = useState<(typeof PLAZOS)[number]>(30);
  const flujo = useQuery({
    queryKey: ['tesoreria', 'flujo', dias],
    queryFn: async () => (await api.get<TFlujo>('/tesoreria/flujo', { params: { dias } })).data,
    placeholderData: keepPreviousData,
  });
  const f = flujo.data;
  const maximo = Math.max(1, ...(f?.semanas.map((s) => Math.abs(s.saldo)) ?? []), Math.abs(f?.saldoInicial ?? 0));
  const negativas = f?.semanas.filter((s) => s.saldo < 0).length ?? 0;

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
          <h1>Flujo de caja</h1>
          <p className="tenue">Proyección desde los saldos de hoy, con las facturas por cobrar y por pagar según su vencimiento, las cuotas de créditos y las inversiones que vencen.</p>
        </div>
        <div className="segmentos selector-plazo" role="radiogroup" aria-label="Plazo">
          {PLAZOS.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={dias === d} className={dias === d ? 'activo' : ''} onClick={() => setDias(d)}>{d} días</button>
          ))}
        </div>
      </header>
      {flujo.error && <Aviso tipo="error">{mensajeError(flujo.error)}</Aviso>}
      {f?.advertencias?.map((t, i) => <Aviso key={i} tipo="practica">{t}</Aviso>)}
      {negativas > 0 && <Aviso tipo="practica">En {negativas === 1 ? 'una semana' : `${negativas} semanas`} el saldo proyectado queda negativo. Revisa qué cobros adelantar o qué pagos postergar.</Aviso>}

      {f && (
        <>
          <section className="tarjeta">
            <h2>Saldo acumulado</h2>
            <div className="barras-flujo" role="img" aria-label="Saldo acumulado por semana">
              <div className="barra-flujo">
                <span className="tenue chico">Hoy</span>
                <div className="barra-pista"><div className={`barra-valor${f.saldoInicial < 0 ? ' negativa' : ''}`} style={{ width: `${(Math.abs(f.saldoInicial) / maximo) * 100}%` }} /></div>
                <span className="numero chico">{formatearPesos(f.saldoInicial)}</span>
              </div>
              {f.semanas.map((s) => (
                <div key={s.desde} className="barra-flujo">
                  <span className="tenue chico">{fechaDia(s.desde)}</span>
                  <div className="barra-pista"><div className={`barra-valor${s.saldo < 0 ? ' negativa' : ''}`} style={{ width: `${(Math.abs(s.saldo) / maximo) * 100}%` }} /></div>
                  <span className={`numero chico${s.saldo < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(s.saldo)}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="tarjeta sin-relleno">
            <div className="tabla-desplazable sin-marco">
              <table className="tabla">
                <thead>
                  <tr>
                    <th scope="col">Semana</th>
                    <th scope="col" className="numero">Cobros</th>
                    <th scope="col" className="numero">Vencido por cobrar</th>
                    <th scope="col" className="numero">Pagos</th>
                    <th scope="col" className="numero">Cuotas de créditos</th>
                    <th scope="col" className="numero">Inversiones</th>
                    <th scope="col" className="numero">Neto</th>
                    <th scope="col" className="numero">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Saldo inicial</strong><div className="tenue chico">Bancos, caja chica e inversiones</div></td>
                    <td colSpan={6} />
                    <td className="numero"><strong>{formatearPesos(f.saldoInicial)}</strong></td>
                  </tr>
                  {f.semanas.map((s) => (
                    <tr key={s.desde} className={s.saldo < 0 ? 'semana-negativa' : undefined}>
                      <td className="sin-salto">{fechaDia(s.desde)} al {fechaDia(s.hasta)}</td>
                      <td className="numero">{celda(s.cobros)}</td>
                      <td className="numero">{celda(s.vencidoPorCobrar)}</td>
                      <td className="numero">{s.pagos ? formatearPesos(-Math.abs(s.pagos)) : celda(0)}</td>
                      <td className="numero">{s.cuotas ? formatearPesos(-Math.abs(s.cuotas)) : celda(0)}</td>
                      <td className="numero">{celda(s.inversiones)}</td>
                      <td className={`numero${s.neto < 0 ? ' texto-peligro' : ''}`}>{formatearPesos(s.neto)}</td>
                      <td className={`numero${s.saldo < 0 ? ' texto-peligro' : ''}`}><strong>{formatearPesos(s.saldo)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          {(f.conversiones?.length ?? 0) > 0 && (
            <p className="tenue chico">
              Las cuotas y los documentos en moneda extranjera se convirtieron a pesos al tipo de cambio vigente:{' '}
              {f.conversiones!.map((c) => `${siglaMoneda(c.moneda)} ${textoTipoCambio(c.valor)} (${fechaDia(c.fecha)})`).join(', ')}.
            </p>
          )}
          <p className="tenue chico">El vencido por cobrar se suma en la primera semana, pero conviene no contar con todo. Las oportunidades de venta del CRM se sumarán cuando esté disponible.</p>
        </>
      )}
    </div>
  );
}
