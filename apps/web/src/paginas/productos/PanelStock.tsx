import { FormEvent, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { formatearPesos, parsearCantidad, parsearNumero } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, fechaHora, plural } from '../../formato';
import { useAccesoSucursales } from '../../sucursales';
import type { Movimiento, ProductoDetalle } from '../../tipos';
import { AvisoPorAprobar, EnEspera } from '../aprobaciones/piezas';
import { type Aprobacion, porAprobarDe } from '../aprobaciones/tipos';
import { aEntradas, EditorLotes, errorLotes, type LoteEscrito } from '../inventario/EditorLotes';
import EntradaSeries from '../inventario/EntradaSeries';
import { datosError, NOMBRE_MOVIMIENTO } from '../inventario/tipos';
import Modal from '../../componentes/Modal';
import SelectorUbicacion from '../../componentes/SelectorUbicacion';

const TIPOS = [
  { valor: 'ingreso', nombre: 'Ingreso', ayuda: 'Llegó mercadería' },
  { valor: 'merma', nombre: 'Merma', ayuda: 'Vencido, roto o perdido' },
  { valor: 'conteo', nombre: 'Conteo', ayuda: 'Contaste el stock: se ajusta la diferencia' },
  { valor: 'ajuste', nombre: 'Ajuste', ayuda: 'Suma o resta una cantidad' },
] as const;

/** Lo que la API responde cuando un conteo cambiaría números de serie que hay que confirmar (`confirmar_series`). */
interface PorConfirmar {
  noEncontradas: string[];
  deOtraSucursal: { numero: string; sucursal: string }[];
  nuevas: string[];
  sinNumero: number;
}
interface SeriesCambiadas {
  nuevas: number;
  recuperadas: number;
  deOtraSucursal: number;
  bajas: number;
}
const resumenSeries = (s: SeriesCambiadas) =>
  [
    s.nuevas ? plural(s.nuevas, 'nuevo', 'nuevos') : '',
    s.recuperadas ? plural(s.recuperadas, 'recuperado', 'recuperados') : '',
    s.deOtraSucursal ? `${s.deOtraSucursal} de otra sucursal` : '',
    s.bajas ? `${s.bajas} de baja` : '',
  ].filter(Boolean).join(', ');

/** Stock por sucursal, movimientos de stock y kardex de un producto. */
export default function PanelStock({ producto: completo }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const { limitado, permitida } = useAccesoSucursales();
  // Quien tiene acceso a algunas sucursales ve y mueve solo el stock de esas.
  const producto = limitado ? { ...completo, stockPorSucursal: completo.stockPorSucursal.filter((s) => permitida(s.sucursal.id)) } : completo;
  const puedeMover = puede('stock.ajustar');
  const unidad = producto.tipo === 'pack' ? 'UN' : producto.unidad;
  const total = producto.stockPorSucursal.reduce((t, s) => t + s.cantidad, 0);
  const enCamino = producto.stockPorSucursal.reduce((t, s) => t + (s.enCamino ?? 0), 0);

  return (
    <div className="columna">
      <section className="tarjeta">
        <div className="tarjeta-encabezado">
          <h2>Stock</h2>
          <strong className={!limitado && producto.stockMinimo > 0 && total + enCamino < producto.stockMinimo ? 'texto-peligro' : ''}>{cantidad(total, unidad)}</strong>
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
      {puedeMover && <EnEspera tipo="movimiento_stock" titulo="Movimientos por aprobar" documentoId={producto.id} />}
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
  const [ubicacionId, setUbicacionId] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const [confirmar, setConfirmar] = useState<PorConfirmar | null>(null);
  const [enviando, setEnviando] = useState(false);
  const esPack = producto.tipo === 'pack';
  const conLotes = tipo === 'ingreso' && !!producto.controlLotes;
  // Los lotes de un pack van en unidades del producto base.
  const enUnidades = Math.round((parsearCantidad(cantidadTexto) ?? 0) * (esPack ? (producto.packCantidad ?? 1) : 1) * 1000) / 1000;
  /** Lo que se rompe, se pierde o se resta sale con su número, y queda de baja. */
  const salen = tipo === 'merma' ? enUnidades : tipo === 'ajuste' ? -enUnidades : 0;
  const cuentaSeries = !!producto.controlSeries && !esPack && tipo === 'conteo';
  const conSeries = !!producto.controlSeries && salen > 0;
  const tipos = esPack ? TIPOS.filter((t) => t.valor !== 'conteo') : TIPOS;

  /** Al escanear, la cantidad contada sube sola; se puede subir a mano si hay unidades sin número. */
  const escanear = (numeros: string[]) => {
    if (cantidadTexto.trim() === '' || enUnidades === series.length || enUnidades < numeros.length) setCantidadTexto(String(numeros.length));
    setSeries(numeros);
  };

  const registrar = async (confirmado = false) => {
    setErrores({});
    setMensaje(null);
    setPorAprobar(null);
    const n = parsearCantidad(cantidadTexto);
    if (n === null) {
      setErrores({ cantidad: 'Escribe una cantidad, por ejemplo 12 o 2,5' });
      return;
    }
    if (conLotes && lotes.length && errorLotes(lotes, enUnidades)) return;
    setEnviando(true);
    try {
      const { data } = await api.post<{ sinCambios: boolean; saldo: number; series?: SeriesCambiadas }>('/stock/movimientos', {
        productoId: producto.id,
        sucursalId,
        tipo,
        cantidad: n,
        ...(tipo === 'ingreso' && costo ? { costoUnitario: parsearNumero(costo) ?? undefined } : {}),
        ...(motivo.trim() ? { motivo: motivo.trim() } : {}),
        ...(ubicacionId && tipo !== 'conteo' ? { ubicacionId } : {}),
        ...(conLotes && lotes.length ? { lotes: aEntradas(lotes) } : {}),
        ...(conSeries && series.length ? { series } : {}),
        // Sin escanear nada, el conteo no toca los números; contar cero es no haber encontrado ninguno.
        ...(cuentaSeries && (series.length || n === 0) ? { series, ...(confirmado ? { confirmarSeries: true } : {}) } : {}),
      });
      setConfirmar(null);
      setCantidadTexto('');
      setCosto('');
      setMotivo('');
      setLotes([]);
      setSeries([]);
      setUbicacionId('');
      void qc.invalidateQueries({ queryKey: ['ubicaciones'] });
      const solicitud = porAprobarDe(data);
      if (solicitud) setPorAprobar(solicitud);
      else setMensaje({ tipo: 'exito', texto: data.sinCambios ? 'El conteo coincide con el sistema: no hubo cambios' : `Movimiento registrado${data.series && resumenSeries(data.series) ? `. Números de serie: ${resumenSeries(data.series)}` : ''}` });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['producto', producto.id] }),
        qc.invalidateQueries({ queryKey: ['kardex', producto.id] }),
        qc.invalidateQueries({ queryKey: ['productos'] }),
        qc.invalidateQueries({ queryKey: ['alertas-stock'] }),
        qc.invalidateQueries({ queryKey: ['lotes'] }),
        qc.invalidateQueries({ queryKey: ['series'] }),
        qc.invalidateQueries({ queryKey: ['aprobaciones'] }),
      ]);
    } catch (err) {
      const datos = datosError<PorConfirmar>(err);
      if (datos?.codigo === 'confirmar_series') {
        setConfirmar({ noEncontradas: datos.noEncontradas ?? [], deOtraSucursal: datos.deOtraSucursal ?? [], nuevas: datos.nuevas ?? [], sinNumero: datos.sinNumero ?? 0 });
        return;
      }
      setConfirmar(null);
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos registrar el movimiento') });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form className="form-movimiento" onSubmit={(e: FormEvent) => { e.preventDefault(); void registrar(); }}>
      <h3>Mover stock</h3>
      <div className="segmentos" role="radiogroup" aria-label="Tipo de movimiento">
        {tipos.map((t) => (
          <button key={t.valor} type="button" role="radio" aria-checked={tipo === t.valor} className={tipo === t.valor ? 'activo' : ''} onClick={() => { setTipo(t.valor); setSeries([]); }}>
            {t.nombre}
          </button>
        ))}
      </div>
      <p className="tenue chico">{TIPOS.find((t) => t.valor === tipo)?.ayuda}</p>
      {sucursales.length > 1 && (
        <div className="campo">
          <label htmlFor="sucursal-mov">Sucursal</label>
          <select id="sucursal-mov" value={sucursalId} onChange={(e) => { setSucursalId(e.target.value); setUbicacionId(''); }}>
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
      {tipo !== 'conteo' && <SelectorUbicacion sucursalId={sucursalId} valor={ubicacionId} alCambiar={setUbicacionId} />}
      {conLotes && <EditorLotes lotes={lotes} alCambiar={setLotes} total={enUnidades} unidad={esPack ? 'UN' : producto.unidad} de={producto.nombre} />}
      {conSeries && <EntradaSeries id="series-mov" etiqueta="Números de serie que salen" maximo={salen} valor={series} alCambiar={setSeries} />}
      {cuentaSeries && (
        <div>
          <EntradaSeries id="series-conteo" etiqueta="Números de serie que encontraste" valor={series} alCambiar={escanear} />
          <small className="tenue">Escanea todos los que hay: los que no aparezcan quedarán de baja, y antes te lo preguntamos. Si no escaneas ninguno, solo se ajusta la cantidad.</small>
        </div>
      )}
      {tipo !== 'ingreso' && (
        <Campo etiqueta="Motivo" maxLength={200} required={tipo !== 'conteo'} valor={motivo} alCambiar={setMotivo} error={errores.motivo} placeholder={tipo === 'merma' ? 'Producto vencido' : tipo === 'conteo' ? 'Toma de inventario' : 'Corrección de un error de ingreso'} />
      )}
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      {porAprobar && <AvisoPorAprobar aprobacion={porAprobar} />}
      <button className="boton primario" disabled={enviando}>Registrar</button>
      {confirmar && <ConfirmarSeries c={confirmar} enviando={enviando} alConfirmar={() => registrar(true)} alCerrar={() => setConfirmar(null)} />}
    </form>
  );
}

/** Muestra qué números de serie cambiarán con el conteo antes de guardarlo. */
function ConfirmarSeries({ c, enviando, alConfirmar, alCerrar }: { c: PorConfirmar; enviando: boolean; alConfirmar(): void; alCerrar(): void }) {
  const bajas = c.noEncontradas.length;
  return (
    <Modal titulo="Revisa los números de serie" alCerrar={alCerrar}>
      <div className="formulario">
        {bajas > 0 && (
          <div>
            <strong>{bajas === 1 ? 'No encontraste 1 número: quedará de baja' : `No encontraste ${bajas} números: quedarán de baja`}</strong>
            <ul className="etiquetas etiquetas-series">{c.noEncontradas.map((n) => <li key={n}>{n}</li>)}</ul>
          </div>
        )}
        {c.deOtraSucursal.length > 0 && (
          <div>
            <strong>{c.deOtraSucursal.length === 1 ? 'Este figura en otra sucursal: pasará a esta' : 'Estos figuran en otra sucursal: pasarán a esta'}</strong>
            <ul className="etiquetas etiquetas-series">{c.deOtraSucursal.map((x) => <li key={x.numero}>{x.numero} ({x.sucursal})</li>)}</ul>
            <small className="tenue">El stock de la otra sucursal no cambia: cuéntalo también allá.</small>
          </div>
        )}
        {c.nuevas.length > 0 && (
          <div>
            <strong>Números que no estaban ingresados: se agregarán</strong>
            <ul className="etiquetas etiquetas-series">{c.nuevas.map((n) => <li key={n}>{n}</li>)}</ul>
          </div>
        )}
        {bajas > 0 && c.sinNumero > 0 && <Aviso tipo="info">Contaste {plural(c.sinNumero, 'unidad', 'unidades')} sin escanear su número. Si {c.sinNumero === 1 ? 'es una' : 'son'} de las que faltan, vuelve y escanéa{c.sinNumero === 1 ? 'la' : 'las'}.</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Volver al conteo</button>
          <button type="button" className="boton primario" disabled={enviando} onClick={alConfirmar}>Confirmar conteo</button>
        </div>
      </div>
    </Modal>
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
              <th scope="col">Fecha</th>
              <th scope="col">Movimiento</th>
              <th scope="col" className="numero">Cantidad</th>
              <th scope="col" className="numero">Saldo</th>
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
