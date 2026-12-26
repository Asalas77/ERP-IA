import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { BarraFiltros, BotonesInforme, consultaLibro, EncabezadoImpresion, rutaCon, useFiltrosLibro } from './comun';
import { descargarCsv, hoy, inicioAnio, type Balance as TBalance, type ColumnasBalance } from './tipos';

const COLUMNAS: { clave: keyof ColumnasBalance; texto: string; grupo: string }[] = [
  { clave: 'debitos', texto: 'Débitos', grupo: 'Sumas' },
  { clave: 'creditos', texto: 'Créditos', grupo: 'Sumas' },
  { clave: 'deudor', texto: 'Deudor', grupo: 'Saldos' },
  { clave: 'acreedor', texto: 'Acreedor', grupo: 'Saldos' },
  { clave: 'activo', texto: 'Activo', grupo: 'Inventario' },
  { clave: 'pasivo', texto: 'Pasivo', grupo: 'Inventario' },
  { clave: 'perdida', texto: 'Pérdida', grupo: 'Resultados' },
  { clave: 'ganancia', texto: 'Ganancia', grupo: 'Resultados' },
];
const GRUPOS = ['Sumas', 'Saldos', 'Inventario', 'Resultados'];

const cero = (): ColumnasBalance => ({ debitos: 0, creditos: 0, deudor: 0, acreedor: 0, activo: 0, pasivo: 0, perdida: 0, ganancia: 0 });
const monto = (n: number) => (n ? formatearPesos(n) : '');

/**
 * Balance de 8 columnas (balance tributario). La utilidad se suma al pasivo y a la pérdida (la pérdida, al activo y
 * a la ganancia) para que ambos pares cuadren. Cada cuenta lleva a su mayor; el mayor, al asiento; y el asiento, al
 * hecho que lo originó.
 */
export default function Balance() {
  const navegar = useNavigate();
  const { filtros: elegidos, cambiar } = useFiltrosLibro({ desde: inicioAnio(), hasta: hoy() });
  // El balance es siempre acumulado del ejercicio: desde el 1 de enero del año de la fecha elegida.
  const filtros = { ...elegidos, desde: `${elegidos.hasta.slice(0, 4)}-01-01` };
  const consulta = useQuery({
    queryKey: ['contabilidad', 'balance', filtros],
    queryFn: async () => (await api.get<TBalance>('/contabilidad/balance', { params: consultaLibro(filtros) })).data,
  });
  const b = consulta.data;

  // Las sumas se calculan desde las filas: así la fila del resultado se agrega una sola vez, venga o no en los totales.
  const sumas = cero();
  for (const f of b?.filas ?? []) for (const { clave } of COLUMNAS) sumas[clave] += f[clave];
  const resultado = b?.resultado ?? 0;
  const filaResultado = cero();
  if (resultado > 0) {
    filaResultado.pasivo = resultado;
    filaResultado.perdida = resultado;
  } else if (resultado < 0) {
    filaResultado.activo = -resultado;
    filaResultado.ganancia = -resultado;
  }
  const finales = cero();
  for (const { clave } of COLUMNAS) finales[clave] = sumas[clave] + filaResultado[clave];
  const cuadra = b?.cuadra ?? true;

  const exportar = () => {
    if (!b) return;
    const filas: (string | number)[][] = [
      ['Código', 'Cuenta', ...COLUMNAS.map((c) => c.texto)],
      ...b.filas.map((f) => [f.cuenta.codigo, f.cuenta.nombre, ...COLUMNAS.map((c) => f[c.clave])]),
      ['', 'Sumas', ...COLUMNAS.map((c) => sumas[c.clave])],
      ['', resultado >= 0 ? 'Utilidad del ejercicio' : 'Pérdida del ejercicio', ...COLUMNAS.map((c) => filaResultado[c.clave])],
      ['', 'Totales', ...COLUMNAS.map((c) => finales[c.clave])],
    ];
    descargarCsv(`balance-8-columnas-${filtros.desde}-al-${filtros.hasta}`, filas);
  };

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Balance de 8 columnas</h1>
          <p className="tenue no-imprimir">Haz clic en una cuenta para ver su libro mayor.</p>
        </div>
        <BotonesInforme alExportar={exportar} deshabilitado={!b?.filas.length} />
      </header>
      <BarraFiltros filtros={filtros} cambiar={cambiar} sinDesde />
      <EncabezadoImpresion titulo="Balance de 8 columnas" filtros={filtros} />
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {b && b.filas.length > 0 && !cuadra && (
        <Aviso tipo="error">El balance no cuadra. Revisa que todos los asientos estén completos o avisa a soporte.</Aviso>
      )}
      {b && b.filas.length > 0 && (
        <section className="tarjeta cifras no-imprimir">
          <div><span className="tenue chico">Activo</span><strong>{formatearPesos(sumas.activo)}</strong></div>
          <div><span className="tenue chico">Pasivo y patrimonio, con el resultado</span><strong>{formatearPesos(sumas.pasivo + resultado)}</strong></div>
          <div>
            <span className="tenue chico">{resultado >= 0 ? 'Utilidad del período' : 'Pérdida del período'}</span>
            <strong className={resultado < 0 ? 'texto-peligro' : 'texto-exito'}>{formatearPesos(Math.abs(resultado))}</strong>
          </div>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {b && b.filas.length === 0 ? (
          <p className="vacio tenue">No hay movimientos en esas fechas.</p>
        ) : !b ? (
          !consulta.error && <p className="cargando tenue">Cargando…</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta tabla-balance">
              <thead>
                <tr>
                  <th scope="col" rowSpan={2}>Cuenta</th>
                  {GRUPOS.map((g) => <th scope="col" key={g} colSpan={2} className="centrado grupo-columnas">{g}</th>)}
                </tr>
                <tr>{COLUMNAS.map((c) => <th scope="col" key={c.clave} className="numero">{c.texto}</th>)}</tr>
              </thead>
              <tbody>
                {b.filas.map((f) => {
                  const ruta = rutaCon('/contabilidad/mayor', filtros, { cuentaId: f.cuenta.id });
                  return (
                    <tr key={f.cuenta.id} className="fila-enlace" onClick={() => navegar(ruta)}>
                      <td>
                        <Link to={ruta} onClick={(e) => e.stopPropagation()} className="enlace-cuenta">
                          <span className="codigo-cuenta">{f.cuenta.codigo}</span> {f.cuenta.nombre}
                        </Link>
                      </td>
                      {COLUMNAS.map((c) => <td key={c.clave} className="numero">{monto(f[c.clave])}</td>)}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Sumas</th>
                  {COLUMNAS.map((c) => <th role="cell" key={c.clave} className="numero">{formatearPesos(sumas[c.clave])}</th>)}
                </tr>
                {resultado !== 0 && (
                  <tr>
                    <th scope="row">{resultado > 0 ? 'Utilidad del ejercicio' : 'Pérdida del ejercicio'}</th>
                    {COLUMNAS.map((c) => <th role="cell" key={c.clave} className="numero">{monto(filaResultado[c.clave])}</th>)}
                  </tr>
                )}
                <tr className="fila-total">
                  <th scope="row">Totales</th>
                  {COLUMNAS.map((c) => <th role="cell" key={c.clave} className="numero">{formatearPesos(finales[c.clave])}</th>)}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
