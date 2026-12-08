import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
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
  const cuentas = useCuentas(true);
  const cuenta = cuentas.data?.find((c) => c.id === cuentaId) ?? null;
  const consulta = useQuery({
    queryKey: ['contabilidad', 'mayor', cuentaId, auxiliarId, filtros],
    queryFn: async () => (await api.get<LibroMayor>('/contabilidad/mayor', { params: { ...consultaLibro(filtros), cuentaId, auxiliarId: auxiliarId || undefined } })).data,
    enabled: !!cuentaId,
  });
  const m = consulta.data;
  const c = m?.cuenta ?? cuenta;

  const exportar = () => {
    if (!m) return;
    const filas: (string | number)[][] = [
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
            <p className="vacio tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
          ) : (
            <div className="tabla-desplazable sin-marco">
              <table className="tabla compacta tabla-libro">
                <thead>
                  <tr><th>Fecha</th><th>Asiento</th><th>Glosa</th><th className="numero">Debe</th><th className="numero">Haber</th><th className="numero">Saldo</th></tr>
                </thead>
                <tbody>
                  <tr className="fila-saldo">
                    <td colSpan={5}>Saldo inicial al {fechaDia(filtros.desde)}</td>
                    <td className="numero">{saldoVisible(m.saldoInicial)}</td>
                  </tr>
                  {m.movimientos.length === 0 && (
                    <tr><td colSpan={6} className="tenue centrado">Sin movimientos en esas fechas.</td></tr>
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
                      <td className="numero">{saldoVisible(x.saldo)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={3}>Totales y saldo final</th>
                    <th className="numero">{formatearPesos(m.totalDebe)}</th>
                    <th className="numero">{formatearPesos(m.totalHaber)}</th>
                    <th className="numero">{saldoVisible(m.saldoFinal)}</th>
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
