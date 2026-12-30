import { FormEvent, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { cantidad, fechaDia, plural } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import { SelectorProveedor } from '../compras/SelectorProveedor';
import { ESTADOS_ORDEN, type OrdenDetalle, type Proveedor } from '../compras/tipos';
import { leerNumero, numero, pesosUnitarios, type FilaCompraSugerida, type GrupoProveedor, type RespuestaComprasSugeridas } from './tipos';
import { useParametros } from '../../parametros';
import type { PorCotizar } from '../compras/abastecimiento';

const entero = (texto: string | null, porDefecto: number, min: number, max: number) => {
  const n = Number(texto);
  return Number.isInteger(n) && n >= min && n <= max ? n : porDefecto;
};
// El producto aparece en un solo grupo, así que basta para identificar la fila (aunque se elija proveedor después).
const claveFila = (_g: GrupoProveedor, f: FilaCompraSugerida) => f.producto.id;

/**
 * Compras sugeridas (MRP simple): por insumo y producto comprable, lo que falta para cubrir los próximos días según el
 * consumo reciente, lo comprometido en producción, el stock mínimo y lo que ya viene en camino. Se eligen las filas, se
 * ajusta la cantidad y se crean las órdenes de compra, una por proveedor.
 */
export default function ComprasSugeridas() {
  const { puede } = useAuth();
  const crearOrdenes = puede('compras.editar');
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const { coberturaDias, salidasDias } = useParametros();
  const sucursalId = parametros.get('sucursalId') ?? '';
  const dias = entero(parametros.get('dias'), coberturaDias, 1, 120);
  const historico = entero(parametros.get('historico'), salidasDias, 7, 365);
  const sucursales = useSucursales();
  const { limitado, textoTodas } = useAccesoSucursales();
  const activas = (sucursales.data ?? []).filter((s) => s.activa);

  const [form, setForm] = useState({ sucursalId, dias: String(dias), historico: String(historico) });
  const [errorForm, setErrorForm] = useState('');
  const consulta = useQuery({
    queryKey: ['compras-sugeridas', sucursalId, dias, historico],
    queryFn: async () =>
      (await api.get<RespuestaComprasSugeridas>('/produccion/compras-sugeridas', { params: { sucursalId: sucursalId || undefined, dias, historico } })).data,
    placeholderData: keepPreviousData,
  });

  const calcular = (e: FormEvent) => {
    e.preventDefault();
    const d = Number(form.dias);
    const h = Number(form.historico);
    if (!Number.isInteger(d) || d < 1 || d > 120) return setErrorForm('Los días de cobertura van de 1 a 120.');
    if (!Number.isInteger(h) || h < 7 || h > 365) return setErrorForm('El histórico va de 7 a 365 días.');
    setErrorForm('');
    const p: Record<string, string> = { dias: String(d), historico: String(h) };
    if (form.sucursalId) p.sucursalId = form.sucursalId;
    setParametros(p, { replace: true });
  };

  // Lo que la persona cambió en la tabla: casillas y cantidades, por proveedor y producto. Al recalcular se descarta.
  const [cambios, setCambios] = useState<Record<string, { marcada?: boolean; cantidad?: string }>>({});
  const [claveCambios, setClaveCambios] = useState(`${sucursalId}|${dias}|${historico}`);
  const claveActual = `${sucursalId}|${dias}|${historico}`;
  if (claveCambios !== claveActual) {
    setClaveCambios(claveActual);
    setCambios({});
  }
  const [sucursalDestino, setSucursalDestino] = useState('');
  const [creadas, setCreadas] = useState<OrdenDetalle[] | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const d = consulta.data;
  // Productos que nunca se han comprado: la persona elige a quién pedírselos.
  const [proveedorSinCompras, setProveedorSinCompras] = useState<Proveedor | null>(null);
  const grupos = (d?.grupos ?? []).map((g) => ({
    ...g,
    sinCompras: !g.proveedor,
    proveedor: g.proveedor ?? (proveedorSinCompras ? { id: proveedorSinCompras.id, razonSocial: proveedorSinCompras.razonSocial } : null),
  }));
  const estadoFila = (g: GrupoProveedor, f: FilaCompraSugerida) => {
    const c = cambios[claveFila(g, f)] ?? {};
    const texto = c.cantidad ?? String(f.sugerido);
    const cant = leerNumero(texto);
    const valida = cant > 0 && (f.producto.unidad !== 'UN' || Number.isInteger(cant));
    const marcada = !!g.proveedor && crearOrdenes && (c.marcada ?? true);
    return { texto, cant, valida, marcada, total: valida ? Math.round(cant * f.costoUnitario) : 0 };
  };
  const cambiar = (clave: string, cambio: { marcada?: boolean; cantidad?: string }) => setCambios((c) => ({ ...c, [clave]: { ...c[clave], ...cambio } }));

  const elegidas = grupos.flatMap((g) => g.filas.map((f) => ({ g, f, e: estadoFila(g, f) }))).filter((x) => x.e.marcada);
  const proveedoresElegidos = new Set(elegidas.map((x) => x.g.proveedor!.id)).size;
  const totalElegido = elegidas.reduce((t, x) => t + x.e.total, 0);
  const destino = sucursalId || sucursalDestino || activas[0]?.id || '';

  const crear = async () => {
    if (!elegidas.length) return setError('Marca al menos un producto con proveedor.');
    const mala = elegidas.find((x) => !x.e.valida);
    if (mala) return setError(`Revisa la cantidad de «${mala.f.producto.nombre}»: debe ser mayor que cero${mala.f.producto.unidad === 'UN' ? ' y entera' : ''}.`);
    if (!destino) return setError('Elige la sucursal donde se reciben.');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<{ ordenes: OrdenDetalle[] }>('/produccion/compras-sugeridas/ordenes', {
        sucursalId: destino,
        lineas: elegidas.map((x) => ({ productoId: x.f.producto.id, proveedorId: x.g.proveedor!.id, cantidad: x.e.cant, costoUnitario: x.f.costoUnitario })),
      });
      setCreadas(data.ordenes);
      setCambios({});
      await qc.invalidateQueries({ queryKey: ['ordenes-compra'] });
      await qc.invalidateQueries({ queryKey: ['compras-sugeridas'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setEnviando(false);
    }
  };

  // Se llevan las filas marcadas; los proveedores se eligen en la cotización.
  const pedirCotizacion = () => {
    const filas = grupos.flatMap((g) => g.filas.map((f) => ({ f, e: estadoFila(g, f) }))).filter(({ e }) => e.marcada);
    if (!filas.length) return setError('Marca al menos un producto.');
    if (filas.some(({ e }) => !e.valida)) return setError('Revisa las cantidades antes de pedir la cotización.');
    const estado: PorCotizar = { sucursalId: destino, lineas: filas.map(({ f, e }) => ({ producto: f.producto, descripcion: f.producto.nombre, cantidad: e.cant })) };
    navegar('/cotizaciones-compra/nueva', { state: estado });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Compras sugeridas</h1>
        <p className="tenue">
          Lo que conviene comprar para cubrir los próximos días: el consumo diario reciente (ventas, producción y mermas) por los
          días de cobertura, más lo comprometido en órdenes de producción y el stock mínimo, menos el stock y lo que ya viene en
          órdenes de compra aprobadas.
        </p>
      </header>

      <form className="tarjeta parametros-sugeridas" onSubmit={calcular}>
        <label className="campo">
          <span className="etiqueta">Sucursal</span>
          <select value={form.sucursalId} onChange={(e) => setForm({ ...form, sucursalId: e.target.value })}>
            {!(limitado && activas.length === 1) && <option value="">{limitado ? textoTodas : 'Toda la empresa'}</option>}
            {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
        <label className="campo">
          <span className="etiqueta">Días de cobertura</span>
          <input type="number" min={1} max={120} step={1} value={form.dias} onChange={(e) => setForm({ ...form, dias: e.target.value })} required />
        </label>
        <label className="campo">
          <span className="etiqueta">Histórico (días)</span>
          <input type="number" min={7} max={365} step={1} value={form.historico} onChange={(e) => setForm({ ...form, historico: e.target.value })} required />
        </label>
        <button className="boton secundario" disabled={consulta.isFetching}>{consulta.isFetching ? 'Calculando…' : 'Calcular'}</button>
        {errorForm && <Aviso tipo="error">{errorForm}</Aviso>}
      </form>

      {creadas && <ResultadoCreacion ordenes={creadas} alCerrar={() => setCreadas(null)} />}
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {consulta.isLoading && <p className="vacio tenue">Calculando…</p>}
        {d && d.grupos.length === 0 && (
          <div className="vacio">
            <p className="tenue">No hace falta comprar nada para cubrir {plural(d.dias, 'día')} con el consumo de los últimos {plural(d.historico, 'día')}.</p>
          </div>
        )}
        {d && d.grupos.length > 0 && (
          <>
            <div className="tabla-desplazable">
              <table className="tabla compacta tabla-sugeridas">
                <caption className="visualmente-oculto">Compras sugeridas por proveedor para {plural(d.dias, 'día')} de cobertura</caption>
                <thead>
                  <tr>
                    <th scope="col" className="celda-casilla"><span className="visualmente-oculto">Incluir</span></th>
                    <th scope="col">Producto</th>
                    <th scope="col" className="numero">Stock</th>
                    <th scope="col" className="numero">Consumo diario</th>
                    <th scope="col" className="numero">Cobertura</th>
                    <th scope="col" className="numero">Comprometido</th>
                    <th scope="col" className="numero">En camino</th>
                    <th scope="col" className="numero">Pronóstico</th>
                    <th scope="col">Plazo</th>
                    <th scope="col" className="numero">Sugerido</th>
                    <th scope="col" className="numero">A pedir</th>
                    <th scope="col" className="numero">Costo unitario</th>
                    <th scope="col" className="numero">Total</th>
                  </tr>
                </thead>
                {grupos.map((g, indice) => {
                  const estados = g.filas.map((f) => estadoFila(g, f));
                  const todas = estados.every((e) => e.marcada);
                  const algunas = estados.some((e) => e.marcada);
                  const totalGrupo = estados.reduce((t, e) => t + (e.marcada ? e.total : 0), 0);
                  const nombre = g.sinCompras ? (g.proveedor ? `${g.proveedor.razonSocial} (elegido)` : 'Sin compras anteriores') : (g.proveedor?.razonSocial ?? '');
                  return (
                    <tbody key={g.sinCompras ? 'sin-compras' : `${g.proveedor?.id}-${indice}`}>
                      <tr className="fila-grupo-proveedor">
                        <th role="cell" className="celda-casilla">
                          {g.proveedor && crearOrdenes && (
                            <input
                              type="checkbox"
                              aria-label={`Incluir todo lo de ${nombre}`}
                              checked={todas}
                              ref={(el) => { if (el) el.indeterminate = algunas && !todas; }}
                              onChange={(e) => setCambios((c) => {
                                const nuevo = { ...c };
                                for (const f of g.filas) nuevo[claveFila(g, f)] = { ...nuevo[claveFila(g, f)], marcada: e.target.checked };
                                return nuevo;
                              })}
                            />
                          )}
                        </th>
                        <th scope="row" colSpan={11}>
                          {nombre}
                          <span className="tenue chico">
                            {' '}· {plural(g.filas.length, 'producto')}
                            {g.sinCompras && !crearOrdenes && ' · nunca se han comprado'}
                          </span>
                          {g.sinCompras && crearOrdenes && (
                            <div className="selector-proveedor-sugeridas">
                              <span className="tenue chico">Nunca se han comprado: elige a qué proveedor pedirlos.</span>
                              <SelectorProveedor valor={proveedorSinCompras} alCambiar={setProveedorSinCompras} />
                            </div>
                          )}
                        </th>
                        <th role="cell" className="numero">{formatearPesos(g.proveedor && crearOrdenes ? totalGrupo : g.total)}</th>
                      </tr>
                      {g.filas.map((f, i) => {
                        const e = estados[i];
                        const clave = claveFila(g, f);
                        const u = f.producto.unidad;
                        return (
                          <tr key={clave} className={g.proveedor && crearOrdenes && !e.marcada ? 'inactiva' : undefined}>
                            <td className="celda-casilla">
                              {g.proveedor && crearOrdenes && (
                                <input type="checkbox" aria-label={`Incluir ${f.producto.nombre}`} checked={e.marcada} onChange={(ev) => cambiar(clave, { marcada: ev.target.checked })} />
                              )}
                            </td>
                            <td>
                              {f.producto.nombre}
                              <div className="tenue chico">{f.producto.sku}{f.stockMinimo > 0 ? ` · mínimo ${cantidad(f.stockMinimo, u)}` : ''}{f.preferido ? ' · proveedor preferido' : ''}</div>
                              {f.aviso && <div className="chico texto-peligro">{f.aviso}</div>}
                            </td>
                            <td className={`numero${f.stock <= 0 ? ' texto-peligro' : ''}`}>{cantidad(f.stock, u)}</td>
                            <td className="numero">{numero(f.consumoDiario)}</td>
                            <td className={`numero${f.diasCobertura !== null && f.diasCobertura < d.dias ? ' texto-peligro' : ''}`}>
                              {f.diasCobertura === null ? <span className="tenue">sin consumo</span> : `${numero(f.diasCobertura, 1)} ${Math.round(f.diasCobertura * 10) === 10 ? 'día' : 'días'}`}
                            </td>
                            <td className="numero">{f.comprometido ? numero(f.comprometido) : <span className="tenue">—</span>}</td>
                            <td className="numero">{f.enCamino ? numero(f.enCamino) : <span className="tenue">—</span>}</td>
                            <td className="numero">{f.pronostico ? numero(f.pronostico) : <span className="tenue">—</span>}</td>
                            <td className="chico">
                              {!!f.plazoDias && <div>Demora {plural(f.plazoDias, 'día')}</div>}
                              {f.pedirAntesDe && <div>Pedir antes del {fechaDia(f.pedirAntesDe)}</div>}
                              {f.seAgotaEl && <div className="texto-peligro">Se agota el {fechaDia(f.seAgotaEl)}</div>}
                              {!!(f.minimo || f.multiplo) && <div className="tenue">{[f.minimo ? `mínimo ${numero(f.minimo)}` : '', f.multiplo ? `múltiplo ${numero(f.multiplo)}` : ''].filter(Boolean).join(', ')}</div>}
                            </td>
                            <td className="numero">{cantidad(f.sugerido, u)}</td>
                            <td className="numero">
                              {g.proveedor && crearOrdenes ? (
                                <input
                                  type="number"
                                  min={0}
                                  step={u === 'UN' ? 1 : 'any'}
                                  className="corto"
                                  aria-label={`Cantidad a pedir de ${f.producto.nombre}`}
                                  aria-invalid={e.marcada && !e.valida ? true : undefined}
                                  value={e.texto}
                                  onChange={(ev) => cambiar(clave, { cantidad: ev.target.value })}
                                  disabled={!e.marcada}
                                />
                              ) : (
                                numero(f.sugerido)
                              )}
                            </td>
                            <td className="numero">{pesosUnitarios(f.costoUnitario)}</td>
                            <td className="numero">{formatearPesos(g.proveedor && crearOrdenes ? e.total : f.costoEstimado)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  );
                })}
              </table>
            </div>
            <div className="pie-grilla">
              {crearOrdenes ? (
                <>
                  <p>
                    <strong>{plural(elegidas.length, 'producto')} de {plural(proveedoresElegidos, 'proveedor', 'proveedores')}: {formatearPesos(totalElegido)} neto</strong>
                    <span className="tenue chico"> · se crea una orden de compra por proveedor, con la aprobación y el control de presupuesto de siempre.</span>
                  </p>
                  {!sucursalId && activas.length > 1 && (
                    <label className="campo">
                      <span className="etiqueta">Se reciben en</span>
                      <select value={destino} onChange={(e) => setSucursalDestino(e.target.value)}>
                        {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                      </select>
                    </label>
                  )}
                  {error && <Aviso tipo="error">{error}</Aviso>}
                  <div className="acciones-linea">
                    <button type="button" className="boton secundario" onClick={pedirCotizacion} disabled={!elegidas.length}>Pedir cotización</button>
                    <button type="button" className="boton primario" onClick={crear} disabled={enviando || !elegidas.length}>
                      {enviando ? 'Creando…' : 'Crear órdenes de compra'}
                    </button>
                  </div>
                </>
              ) : (
                <p className="tenue chico">Total estimado {formatearPesos(d.total)} neto. Crear las órdenes exige el permiso para editar compras.</p>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** Las órdenes creadas, con su enlace y si alguna quedó por aprobar (por ejemplo, porque excede el presupuesto). */
function ResultadoCreacion({ ordenes, alCerrar }: { ordenes: OrdenDetalle[]; alCerrar(): void }) {
  const porAprobar = ordenes.filter((o) => o.estado === 'por_aprobar');
  return (
    <Aviso tipo={porAprobar.length ? 'practica' : 'exito'}>
      <strong>Se {ordenes.length === 1 ? 'creó 1 orden de compra' : `crearon ${ordenes.length} órdenes de compra`}.</strong>
      {porAprobar.length > 0 && ` ${porAprobar.length === 1 ? 'Una queda' : `${porAprobar.length} quedan`} por aprobar.`}
      <ul className="resultado-sugeridas">
        {ordenes.map((o) => {
          const e = ESTADOS_ORDEN[o.estado] ?? { texto: o.estado, tono: 'neutra' as const };
          return (
            <li key={o.id}>
              <Link to={`/ordenes-compra/${o.id}`}>OC N° {o.numero}</Link> · {o.proveedor.razonSocial} · {formatearPesos(o.neto)} · {e.texto}
              {o.excedePresupuesto ? (o.estado === 'por_aprobar' ? ' porque excede el presupuesto' : ' · excede el presupuesto') : o.estado === 'por_aprobar' && o.motivoPorAprobar ? ` (${o.motivoPorAprobar.toLowerCase()})` : ''}
            </li>
          );
        })}
      </ul>
      <button type="button" className="boton fantasma chico" onClick={alCerrar}>Ocultar</button>
    </Aviso>
  );
}
