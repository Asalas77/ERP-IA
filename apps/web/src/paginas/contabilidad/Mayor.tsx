import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia, formatearMoneda, siglaMoneda, textoTipoCambio } from '../../formato';
import { BarraFiltros, BotonesInforme, consultaLibro, EncabezadoImpresion, rutaCon, SelectorCuenta, textoCuenta, useCuentas, useFiltrosLibro } from './comun';
import { descargarCsv, hoy, inicioAnio, nombreTipoAsiento, nombreTipoCuenta, type LibroMayor } from './tipos';

/** Saldo con signo deudor positivo: "$1.000" deudor o "$1.000 Cr" acreedor. */
const saldoVisible = (n: number) => (n < 0 ? `${formatearPesos(-n)} Cr` : formatearPesos(n));

/** Libro mayor de una cuenta: saldo inicial, cada movimiento con su saldo acumulado y el saldo final. */
export default function Mayor() {
  const navegar = useNavigate();
  const { filtros, parametros, cambiar } = useFiltrosLibro({ desde: inicioAnio(), hasta: hoy() });
  const cuentaId = parametros.get('cuentaId') ?? '';
  const auxiliarId = parametros.get('auxiliarId') ?? '';
  // Moneda de origen (C7.1): solo se pide a la API cuando la persona activa el filtro.
  const enOrigen = parametros.get('enOrigen') === '1';
  const monedaParam = parametros.get('moneda') ?? '';
  const cuentas = useCuentas(true);
  const cuenta = cuentas.data?.find((c) => c.id === cuentaId) ?? null;
  const consulta = useQuery({
    queryKey: ['contabilidad', 'mayor', cuentaId, auxiliarId, filtros, enOrigen, monedaParam],
    queryFn: async () =>
      (
        await api.get<LibroMayor>('/contabilidad/mayor', {
          params: { ...consultaLibro(filtros), cuentaId, auxiliarId: auxiliarId || undefined, ...(enOrigen ? { enOrigen: 1, moneda: monedaParam || undefined } : {}) },
        })
      ).data,
    enabled: !!cuentaId,
  });
  const m = consulta.data;
  const c = m?.cuenta ?? cuenta;
  const monedas = m?.monedas ?? [];
  const origen = enOrigen ? m?.origen ?? null : null;
  const conColumnaOrigen = !origen && monedas.length > 0;
  const columnas = origen ? 9 : conColumnaOrigen ? 7 : 6;
  const textoOrigen = (x: { moneda?: string | null; montoOrigen?: number | null; tipoCambio?: number | null }) =>
    x.moneda && x.montoOrigen != null ? `${formatearMoneda(Math.abs(x.montoOrigen), x.moneda)}${x.tipoCambio ? ` a ${textoTipoCambio(x.tipoCambio)}` : ''}` : '';

  const exportar = () => {
    if (!m) return;
    const o = enOrigen ? m.origen ?? null : null;
    const filas: (string | number)[][] = o
      ? [
          [`Cuenta ${textoCuenta(m.cuenta)} en ${siglaMoneda(o.moneda)}`],
          ['Fecha', 'Asiento', 'Tipo', 'Glosa', 'Auxiliar', 'Debe', 'Haber', `Monto ${siglaMoneda(o.moneda)}`, 'Tipo de cambio', `Saldo ${siglaMoneda(o.moneda)}`, 'Saldo'],
          ['', '', '', 'Saldo inicial', '', '', '', '', '', o.saldoInicial, m.saldoInicial],
          ...m.movimientos.map((x) => [x.fecha, x.numero, nombreTipoAsiento(x.tipo), x.glosa, x.auxiliar ?? '', x.debe, x.haber, x.montoOrigen ?? '', x.tipoCambio ?? '', x.saldoOrigen ?? '', x.saldo]),
          ['', '', '', 'Totales', '', m.totalDebe, m.totalHaber, '', '', o.saldoFinal, m.saldoFinal],
        ]
      : [
          [`Cuenta ${textoCuenta(m.cuenta)}`],
          ['Fecha', 'Asiento', 'Tipo', 'Glosa', 'Auxiliar', 'Debe', 'Haber', 'Saldo'],
          ['', '', '', 'Saldo inicial', '', '', '', m.saldoInicial],
          ...m.movimientos.map((x) => [x.fecha, x.numero, nombreTipoAsiento(x.tipo), x.glosa, x.auxiliar ?? '', x.debe, x.haber, x.saldo]),
          ['', '', '', 'Totales', '', m.totalDebe, m.totalHaber, m.saldoFinal],
        ];
    descargarCsv(`mayor-${m.cuenta.codigo}-${filtros.desde}-al-${filtros.hasta}`, filas);
  };

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/contabilidad">Contabilidad</Link><Link to={rutaCon('/contabilidad/balance', filtros)}>Balance</Link></p>
          <h1>Libro mayor{c ? `: ${textoCuenta(c)}` : ''}</h1>
          {c && (
            <p className="tenue">
              {nombreTipoCuenta(c.tipo)}{!c.activa ? ' · inactiva' : ''}{c.exigeAuxiliar ? ` · con detalle por ${c.exigeAuxiliar}` : ''}
            </p>
          )}
        </div>
        <BotonesInforme alExportar={exportar} deshabilitado={!m} />
      </header>
      <BarraFiltros filtros={filtros} cambiar={cambiar}>
        <div className="filtro-cuenta">
          <SelectorCuenta
            etiqueta="Cuenta"
            ocultarEtiqueta
            incluirInactivas
            valor={cuenta}
            alCambiar={(x) => cambiar({ cuentaId: x?.id ?? '', auxiliarId: '' })}
          />
        </div>
      </BarraFiltros>
      {(monedas.length > 0 || enOrigen) && (
        <section className="tarjeta filtros no-imprimir">
          <label className="casilla">
            <input type="checkbox" checked={enOrigen} onChange={(e) => cambiar({ enOrigen: e.target.checked ? '1' : '', moneda: '' })} />
            <span>Ver en moneda de origen</span>
          </label>
          {enOrigen && monedas.length > 1 && (
            <label className="filtro-fecha">
              <span>Moneda</span>
              <select value={monedaParam || origen?.moneda || ''} onChange={(e) => cambiar({ moneda: e.target.value })}>
                {monedas.map((x) => <option key={x} value={x}>{siglaMoneda(x)}</option>)}
              </select>
            </label>
          )}
          {origen && <span className="tenue chico">Solo los movimientos en {siglaMoneda(origen.moneda)}, con su monto, tipo de cambio y saldo en esa moneda.</span>}
        </section>
      )}
      {c && <EncabezadoImpresion titulo={`Libro mayor ${textoCuenta(c)}`} filtros={filtros} />}
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {auxiliarId && (
        <Aviso tipo="info">Solo los movimientos de un auxiliar. <button className="boton fantasma chico" onClick={() => cambiar({ auxiliarId: '' })}>Ver todos</button></Aviso>
      )}

      {!cuentaId ? (
        <section className="tarjeta"><p className="vacio tenue">Elige una cuenta para ver sus movimientos, o llega desde el <Link to={rutaCon('/contabilidad/balance', filtros)}>balance</Link>.</p></section>
      ) : (
        <section className="tarjeta sin-relleno">
          {!m ? (
            <p className="cargando tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
          ) : (
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-libro">
                <thead>
                  <tr>
                    <th scope="col">Fecha</th><th scope="col">Asiento</th><th scope="col">Glosa</th><th scope="col" className="numero">Debe</th><th scope="col" className="numero">Haber</th>
                    {conColumnaOrigen && <th scope="col" className="numero">En moneda de origen</th>}
                    {origen && (
                      <>
                        <th scope="col" className="numero">Monto {siglaMoneda(origen.moneda)}</th>
                        <th scope="col" className="numero">Tipo de cambio</th>
                        <th scope="col" className="numero">Saldo {siglaMoneda(origen.moneda)}</th>
                      </>
                    )}
                    <th scope="col" className="numero">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="fila-saldo">
                    <td colSpan={columnas - (origen ? 2 : 1)}>Saldo inicial al {fechaDia(filtros.desde)}</td>
                    {origen && <td className="numero">{formatearMoneda(origen.saldoInicial, origen.moneda)}</td>}
                    <td className="numero">{saldoVisible(m.saldoInicial)}</td>
                  </tr>
                  {m.movimientos.length === 0 && (
                    <tr><td colSpan={columnas} className="tenue centrado">Sin movimientos en esas fechas.</td></tr>
                  )}
                  {m.movimientos.map((x, i) => (
                    <tr key={`${x.asientoId}-${i}`} className="fila-enlace" onClick={() => navegar(`/contabilidad/asientos/${x.asientoId}`)}>
                      <td>{fechaDia(x.fecha)}</td>
                      <td>
                        <Link to={`/contabilidad/asientos/${x.asientoId}`} onClick={(e) => e.stopPropagation()}>N° {x.numero}</Link>
                        <div className="tenue chico">{nombreTipoAsiento(x.tipo)}</div>
                      </td>
                      <td>
                        {x.glosa}
                        {x.auxiliar && <div className="tenue chico">{x.auxiliar}</div>}
                      </td>
                      <td className="numero">{x.debe ? formatearPesos(x.debe) : ''}</td>
                      <td className="numero">{x.haber ? formatearPesos(x.haber) : ''}</td>
                      {conColumnaOrigen && <td className="numero tenue chico">{textoOrigen(x)}</td>}
                      {origen && (
                        <>
                          <td className="numero">{x.montoOrigen != null ? formatearMoneda(x.montoOrigen, origen.moneda) : ''}</td>
                          <td className="numero">{x.tipoCambio ? textoTipoCambio(x.tipoCambio) : ''}</td>
                          <td className="numero">{x.saldoOrigen !== undefined ? formatearMoneda(x.saldoOrigen, origen.moneda) : ''}</td>
                        </>
                      )}
                      <td className="numero">{saldoVisible(x.saldo)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={3}>Totales y saldo final</th>
                    <th role="cell" className="numero">{formatearPesos(m.totalDebe)}</th>
                    <th role="cell" className="numero">{formatearPesos(m.totalHaber)}</th>
                    {conColumnaOrigen && <th />}
                    {origen && (
                      <>
                        <th />
                        <th />
                        <th role="cell" className="numero">{formatearMoneda(origen.saldoFinal, origen.moneda)}</th>
                      </>
                    )}
                    <th role="cell" className="numero">{saldoVisible(m.saldoFinal)}</th>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
