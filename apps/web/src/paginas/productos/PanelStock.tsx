import { FormEvent, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos, parsearCantidad, parsearNumero } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, fechaHora } from '../../formato';
import type { Movimiento, ProductoDetalle } from '../../tipos';
import { aEntradas, EditorLotes, errorLotes, type LoteEscrito } from '../inventario/EditorLotes';
import EntradaSeries from '../inventario/EntradaSeries';
import { NOMBRE_MOVIMIENTO } from '../inventario/tipos';

const TIPOS = [
  { valor: 'ingreso', nombre: 'Ingreso', ayuda: 'Llegó mercadería' },
  { valor: 'merma', nombre: 'Merma', ayuda: 'Vencido, roto o perdido' },
  { valor: 'conteo', nombre: 'Conteo', ayuda: 'Contaste el stock: se ajusta la diferencia' },
  { valor: 'ajuste', nombre: 'Ajuste', ayuda: 'Suma o resta una cantidad' },
] as const;

/** Stock por sucursal, movimientos de stock y kardex de un producto. */
export default function PanelStock({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const puedeMover = puede('stock.ajustar');
  const unidad = producto.tipo === 'pack' ? 'UN' : producto.unidad;
  const total = producto.stockPorSucursal.reduce((t, s) => t + s.cantidad, 0);
  const enCamino = producto.stockPorSucursal.reduce((t, s) => t + (s.enCamino ?? 0), 0);

  return (
    <div className="columna">
      <section className="tarjeta">
        <div className="tarjeta-encabezado">
          <h2>Stock</h2>
          <strong className={producto.stockMinimo > 0 && total + enCamino < producto.stockMinimo ? 'texto-peligro' : ''}>{cantidad(total, unidad)}</strong>
        </div>
        {producto.tipo === 'pack' && (
          <p className="tenue chico">Packs completos según el stock de {producto.productoBase?.nombre}. Los movimientos se registran en ese producto.</p>
        )}
        <ul className="lista-simple">
          {producto.stockPorSucursal.map((s) => (
            <li key={s.sucursal.id} className={s.sucursal.activa ? '' : 'inactiva'}>
              <span>{s.sucursal.nombre}</span>
              <span className="existencia">
                {cantidad(s.cantidad, unidad)}
                {!!s.enCamino && <small className="tenue linea-dialogo">+{s.enCamino.toLocaleString('es-CL')} en camino</small>}
                {!!s.comprometido && (
                  <small className={`linea-dialogo ${(s.disponible ?? 0) < 0 ? 'texto-peligro' : 'tenue'}`}>
                    {s.comprometido.toLocaleString('es-CL')} en pedidos · {(s.disponible ?? 0).toLocaleString('es-CL')} disponible
                  </small>
                )}
              </span>
            </li>
          ))}
        </ul>
        {puedeMover && <FormMovimiento producto={producto} />}
      </section>
      {puedeMover && producto.tipo !== 'pack' && <Kardex producto={producto} />}
    </div>
  );
}

function FormMovimiento({ producto }: { producto: ProductoDetalle }) {
  const qc = useQueryClient();
  const sucursales = producto.stockPorSucursal.filter((s) => s.sucursal.activa);
  const [tipo, setTipo] = useState<(typeof TIPOS)[number]['valor']>('ingreso');
  const [sucursalId, setSucursalId] = useState(sucursales[0]?.sucursal.id ?? '');
  const [cantidadTexto, setCantidadTexto] = useState('');
  const [costo, setCosto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [lotes, setLotes] = useState<LoteEscrito[]>([]);
  const [series, setSeries] = useState<string[]>([]);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const esPack = producto.tipo === 'pack';
  const conLotes = tipo === 'ingreso' && !!producto.controlLotes;
  // Los lotes de un pack van en unidades del producto base.
  const enUnidades = Math.round((parsearCantidad(cantidadTexto) ?? 0) * (esPack ? (producto.packCantidad ?? 1) : 1) * 1000) / 1000;
  /** Lo que se rompe, se pierde o se resta sale con su número, y queda de baja. */
  const salen = tipo === 'merma' ? enUnidades : tipo === 'ajuste' ? -enUnidades : 0;
  const conSeries = !!producto.controlSeries && salen > 0;
  const tipos = esPack ? TIPOS.filter((t) => t.valor !== 'conteo') : TIPOS;

  const registrar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setMensaje(null);
    const n = parsearCantidad(cantidadTexto);
    if (n === null) {
      setErrores({ cantidad: 'Escribe una cantidad, por ejemplo 12 o 2,5' });
      return;
    }
    if (conLotes && lotes.length && errorLotes(lotes, enUnidades)) return;
    try {
      const { data } = await api.post<{ sinCambios: boolean; saldo: number }>('/stock/movimientos', {
        productoId: producto.id,
        sucursalId,
        tipo,
        cantidad: n,
        ...(tipo === 'ingreso' && costo ? { costoUnitario: parsearNumero(costo) ?? undefined } : {}),
        ...(motivo.trim() ? { motivo: motivo.trim() } : {}),
        ...(conLotes && lotes.length ? { lotes: aEntradas(lotes) } : {}),
        ...(conSeries && series.length ? { series } : {}),
      });
      setCantidadTexto('');
      setCosto('');
      setMotivo('');
      setLotes([]);
      setSeries([]);
      setMensaje({ tipo: 'exito', texto: data.sinCambios ? 'El conteo coincide con el sistema: no hubo cambios' : 'Movimiento registrado' });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['producto', producto.id] }),
        qc.invalidateQueries({ queryKey: ['kardex', producto.id] }),
        qc.invalidateQueries({ queryKey: ['productos'] }),
        qc.invalidateQueries({ queryKey: ['alertas-stock'] }),
        qc.invalidateQueries({ queryKey: ['lotes'] }),
        qc.invalidateQueries({ queryKey: ['series'] }),
      ]);
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos registrar el movimiento') });
    }
  };

  return (
    <form className="form-movimiento" onSubmit={registrar}>
      <h3>Mover stock</h3>
      <div className="segmentos" role="radiogroup" aria-label="Tipo de movimiento">
        {tipos.map((t) => (
          <button key={t.valor} type="button" role="radio" aria-checked={tipo === t.valor} className={tipo === t.valor ? 'activo' : ''} onClick={() => setTipo(t.valor)}>
            {t.nombre}
          </button>
        ))}
      </div>
      <p className="tenue chico">{TIPOS.find((t) => t.valor === tipo)?.ayuda}</p>
      {sucursales.length > 1 && (
        <div className="campo">
          <label htmlFor="sucursal-mov">Sucursal</label>
          <select id="sucursal-mov" value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
            {sucursales.map((s) => <option key={s.sucursal.id} value={s.sucursal.id}>{s.sucursal.nombre}</option>)}
          </select>
        </div>
      )}
      <div className="rejilla-2">
        <Campo
          etiqueta={tipo === 'conteo' ? 'Cantidad contada' : esPack ? 'Cantidad de packs' : 'Cantidad'}
          inputMode="decimal"
          required
          valor={cantidadTexto}
          alCambiar={setCantidadTexto}
          error={errores.cantidad}
          ayuda={tipo === 'ajuste' ? 'Negativa para restar, por ejemplo -2' : undefined}
        />
        {tipo === 'ingreso' && (
          <Campo etiqueta={esPack ? 'Costo por pack (sin IVA)' : 'Costo unitario (sin IVA)'} inputMode="numeric" valor={costo} alCambiar={setCosto} error={errores.costoUnitario} ayuda="Opcional: actualiza el costo promedio" />
        )}
      </div>
      {conLotes && <EditorLotes lotes={lotes} alCambiar={setLotes} total={enUnidades} unidad={esPack ? 'UN' : producto.unidad} de={producto.nombre} />}
      {conSeries && <EntradaSeries id="series-mov" etiqueta="Números de serie que salen" maximo={salen} valor={series} alCambiar={setSeries} />}
      {tipo !== 'ingreso' && (
        <Campo etiqueta="Motivo" maxLength={200} required={tipo !== 'conteo'} valor={motivo} alCambiar={setMotivo} error={errores.motivo} placeholder={tipo === 'merma' ? 'Producto vencido' : tipo === 'conteo' ? 'Toma de inventario' : 'Corrección de un error de ingreso'} />
      )}
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <button className="boton primario">Registrar</button>
    </form>
  );
}

function Kardex({ producto }: { producto: ProductoDetalle }) {
  const consulta = useInfiniteQuery({
    queryKey: ['kardex', producto.id],
    queryFn: async ({ pageParam }) =>
      (await api.get<{ datos: Movimiento[]; siguiente: string | null }>(`/productos/${producto.id}/kardex`, { params: { limite: 20, ...(pageParam ? { antesDe: pageParam } : {}) } })).data,
    initialPageParam: null as string | null,
    getNextPageParam: (ultima) => ultima.siguiente,
  });
  const movimientos = consulta.data?.pages.flatMap((p) => p.datos) ?? [];
  const varias = producto.stockPorSucursal.length > 1;

  return (
    <section className="tarjeta sin-relleno">
      <h2 className="encabezado-tabla">Kardex</h2>
      {movimientos.length === 0 ? (
        <p className="vacio tenue">Sin movimientos todavía.</p>
      ) : (
        <table className="tabla compacta">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Movimiento</th>
              <th className="numero">Cantidad</th>
              <th className="numero">Saldo</th>
            </tr>
          </thead>
          <tbody>
            {movimientos.map((m) => (
              <tr key={m.id}>
                <td className="tenue sin-salto" title={fechaHora(m.creadoEn)}>
                  {new Date(m.creadoEn).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </td>
                <td>
                  {NOMBRE_MOVIMIENTO[m.tipo] ?? m.tipo}
                  <div className="tenue chico">
                    {[m.productoVenta ? `por ${m.productoVenta.nombre}` : null, m.motivo, varias ? m.sucursal.nombre : null, m.usuario, m.tipo === 'ingreso' || m.tipo === 'inicial' || m.tipo === 'produccion_ingreso' ? `costo ${formatearPesos(m.costoUnitario)}` : null].filter(Boolean).join(' · ')}
                  </div>
                  {!!m.lotes?.length && <div className="tenue chico">Lotes: {m.lotes.map((l) => `${l.codigo} (${Math.abs(l.cantidad).toLocaleString('es-CL')})`).join(', ')}</div>}
                </td>
                <td className={`numero ${m.cantidad < 0 ? 'texto-peligro' : 'texto-exito'}`}>{m.cantidad > 0 ? '+' : ''}{m.cantidad.toLocaleString('es-CL')}</td>
                <td className="numero">{m.saldo.toLocaleString('es-CL')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {consulta.hasNextPage && (
        <div className="pie-tabla">
          <button className="boton secundario chico" onClick={() => consulta.fetchNextPage()} disabled={consulta.isFetchingNextPage}>Ver más</button>
        </div>
      )}
    </section>
  );
}
