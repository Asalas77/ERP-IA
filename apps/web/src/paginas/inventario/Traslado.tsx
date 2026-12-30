import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { cantidad, fechaDia, fechaHora } from '../../formato';
import { useAccesoSucursales } from '../../sucursales';
import GuiaTraslado from '../pedidos/GuiaTraslado';
import EditorTraslado from './EditorTraslado';
import RecepcionTraslado from './RecepcionTraslado';
import { ESTADOS_TRASLADO, type LineaTraslado, type LoteCantidad, type TrasladoDetalle } from './tipos';

/** Un traslado: armarlo, enviarlo, recibirlo contando lo que llegó, anularlo e imprimirlo. */
export default function Traslado() {
  const { id } = useParams();
  if (id === 'nuevo') {
    return (
      <div className="pagina">
        <header className="pagina-encabezado">
          <p className="miga"><Link to="/inventario/traslados">Traslados</Link></p>
          <h1>Nuevo traslado</h1>
        </header>
        <EditorTraslado key="nuevo" />
      </div>
    );
  }
  return <Existente key={id} id={id!} />;
}

function Existente({ id }: { id: string }) {
  const qc = useQueryClient();
  const { confirmar, preguntar } = useConfirmar();
  const { permitida } = useAccesoSucursales();
  const consulta = useQuery({ queryKey: ['traslado', id], queryFn: async () => (await api.get<TrasladoDetalle>(`/inventario/traslados/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const t = consulta.data;
  if (consulta.error && !t) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/inventario/traslados">Traslados</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos el traslado')}</Aviso>
      </div>
    );
  }
  if (!t) return <div className="pagina tenue">Cargando…</div>;
  const estado = ESTADOS_TRASLADO[t.estado];
  // Envía y anula quien tiene a cargo el origen; recibe quien tiene el destino.
  const [envia, recibe] = [permitida(t.origen.id), permitida(t.destino.id)];

  const mostrar = async (nuevo: TrasladoDetalle) => {
    qc.setQueryData(['traslado', id], nuevo);
    for (const clave of [['traslados'], ['series'], ['producto'], ['productos'], ['alertas-stock'], ['lotes']]) await qc.invalidateQueries({ queryKey: clave });
  };
  const anular = async () => {
    const titulo = `¿Anular el traslado N° ${t.numero}?`;
    let motivo: string | undefined;
    if (t.estado === 'borrador') {
      if (!(await confirmar({ titulo, detalle: 'Todavía no sale nada del origen: el stock no cambia.', accion: 'Anular traslado', peligro: true }))) return;
    } else {
      const texto = await preguntar({ titulo, detalle: `La mercadería vuelve al stock de ${t.origen.nombre}.`, etiqueta: 'Motivo', accion: 'Anular traslado', peligro: true });
      if (!texto) return;
      motivo = texto;
    }
    setError('');
    setOcupado(true);
    try {
      await mostrar((await api.post<TrasladoDetalle>(`/inventario/traslados/${id}/anular`, { motivo })).data);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/inventario/traslados">Traslados</Link></p>
          <h1>Traslado N° {t.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">De {t.origen.nombre} a {t.destino.nombre}{t.valor !== null ? ` · ${formatearPesos(t.valor)} al costo` : ''}</p>
          <p className="tenue chico">
            Creado por {t.creadoPor} el {fechaHora(t.creadoEn)}
            {t.enviadoEn ? ` · Enviado por ${t.enviadoPor} el ${fechaHora(t.enviadoEn)}` : ''}
            {t.recibidoEn ? ` · Recibido por ${t.recibidoPor} el ${fechaHora(t.recibidoEn)}` : ''}
            {t.anuladoEn ? ` · Anulado por ${t.anuladoPor} el ${fechaHora(t.anuladoEn)}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {envia && (t.estado === 'borrador' || t.estado === 'en_transito') && <button type="button" className="boton secundario" onClick={anular} disabled={ocupado}>Anular</button>}
          <button type="button" className="boton secundario" onClick={() => window.print()}>Imprimir</button>
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {t.motivoAnulacion && <Aviso tipo="info">Motivo de la anulación: {t.motivoAnulacion}</Aviso>}
      {t.estado !== 'borrador' && t.nota && <p className="tenue">Nota: {t.nota}</p>}

      {t.estado === 'borrador' && (envia ? <EditorTraslado traslado={t} /> : <Aviso>Todavía es un borrador: lo envía alguien con acceso a {t.origen.nombre}.</Aviso>)}
      {t.estado === 'en_transito' && (recibe ? <RecepcionTraslado traslado={t} alRecibir={mostrar} /> : <Aviso>Va en camino: lo recibe alguien con acceso a {t.destino.nombre}.</Aviso>)}
      {(t.estado !== 'borrador' || !envia) && <Detalle traslado={t} />}
      <GuiaTraslado trasladoId={t.id} estado={t.estado} envia={envia} />
      <Hoja traslado={t} />
    </div>
  );
}

const textoLotes = (lotes: LoteCantidad[]) => lotes.map((l) => `${l.codigo}${l.vencimiento ? ` (vence ${fechaDia(l.vencimiento)})` : ''}: ${l.cantidad.toLocaleString('es-CL')}`);

/** Los números que viajaron, y los que no llegaron. */
function SeriesLinea({ linea: l }: { linea: LineaTraslado }) {
  if (!l.series.length) return null;
  const faltan = l.series.filter((x) => x.llego === false).map((x) => x.numero);
  return (
    <div className="tenue chico">
      Series: {l.series.map((x) => x.numero).join(', ')}
      {faltan.length > 0 && <div className="texto-peligro">No llegó: {faltan.join(', ')}</div>}
    </div>
  );
}

function Detalle({ traslado: t }: { traslado: TrasladoDetalle }) {
  const { puede } = useAuth();
  const recibido = t.estado === 'recibido';
  const conCostos = t.valor !== null;
  return (
    <section className="tarjeta sin-relleno">
      <h2 className="encabezado-tabla">{recibido ? 'Lo enviado y lo recibido' : t.estado === 'borrador' ? 'Lo que se enviará' : 'Lo que se envió'}</h2>
      <div className="tabla-ancha">
        <table className="tabla compacta">
          <thead>
            <tr><th scope="col">Producto</th><th scope="col" className="numero">Enviado</th>{recibido && <th scope="col" className="numero">Recibido</th>}{conCostos && <th scope="col" className="numero">Costo unitario</th>}<th scope="col">Lotes</th></tr>
          </thead>
          <tbody>
            {t.lineas.map((l) => (
              <tr key={l.linea}>
                <td><Link to={`/productos/${l.producto.id}`}>{l.producto.nombre}</Link><div className="tenue chico">{l.producto.sku}</div><SeriesLinea linea={l} /></td>
                <td className="numero">{cantidad(l.cantidad, l.producto.unidad)}</td>
                {recibido && (
                  <td className="numero">
                    {cantidad(l.recibida ?? 0, l.producto.unidad)}
                    {l.motivoDiferencia && <div className="chico texto-peligro">Faltan {cantidad(Math.round((l.cantidad - (l.recibida ?? 0)) * 1000) / 1000, l.producto.unidad)}: {l.motivoDiferencia}</div>}
                  </td>
                )}
                {conCostos && <td className="numero">{l.costoUnitario === null ? '—' : formatearPesos(Math.round(l.costoUnitario))}</td>}
                <td className="chico">
                  {l.lotes.length ? textoLotes(l.lotes).map((x, i) => <div key={l.lotes[i].id}>{puede('stock.ajustar') ? <Link to={`/inventario/lotes/${l.lotes[i].id}`}>{x}</Link> : x}</div>) : <span className="tenue">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Lo que sale por la impresora: para preparar el envío, viajar con la mercadería y contarla al llegar. */
function Hoja({ traslado: t }: { traslado: TrasladoDetalle }) {
  const { yo } = useAuth();
  const lugar = (s: TrasladoDetalle['origen']) => [s.nombre, s.direccion, s.comuna].filter(Boolean).join(', ');
  return (
    <section className="hoja-traslado imprimible" aria-hidden="true">
      <h1>Traslado N° {t.numero}{t.estado === 'borrador' || t.estado === 'anulado' ? ` (${ESTADOS_TRASLADO[t.estado].texto.toLowerCase()})` : ''}</h1>
      <p>{yo?.empresa.razonSocial}</p>
      <p>Sale de: {lugar(t.origen)}<br />Va a: {lugar(t.destino)}</p>
      <p>{t.enviadoEn ? `Enviado el ${fechaHora(t.enviadoEn)} por ${t.enviadoPor}` : `Creado el ${fechaHora(t.creadoEn)} por ${t.creadoPor}`}{t.nota ? ` · ${t.nota}` : ''}</p>
      <table className="tabla">
        <thead><tr><th scope="col">Código</th><th scope="col">Producto</th><th scope="col">Lotes</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Llegó</th></tr></thead>
        <tbody>
          {t.lineas.map((l) => (
            <tr key={l.linea}>
              <td>{l.producto.sku}</td>
              <td>{l.producto.nombre}{l.series.length > 0 && <div className="chico">Series: {l.series.map((x) => x.numero).join(', ')}</div>}</td>
              <td>{textoLotes(l.lotes).map((x) => <div key={x}>{x}</div>)}</td>
              <td className="numero">{cantidad(l.cantidad, l.producto.unidad)}</td>
              <td className="numero">{l.recibida === null ? '' : cantidad(l.recibida, l.producto.unidad)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="firmas-traslado"><span>Entregó</span><span>Recibió</span></div>
      <p className="chico">Documento interno.</p>
    </section>
  );
}
