import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fecha, fechaDia } from '../../formato';
import { Paginacion } from '../precios/Paginacion';
import { COBROS, ESTADOS_SERVICIO, type OrdenResumen } from './tipos';

const POR_PAGINA = 50;

/** Los equipos que se recibieron para reparar. Parte por los que todavía no se entregan. */
export default function Ordenes() {
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const de = (clave: string) => parametros.get(clave) ?? '';
  const estado = parametros.get('estado') ?? 'abiertas';
  const [buscar, tecnicoId, serieId, atrasadas] = [de('buscar'), de('tecnicoId'), de('serieId'), de('atrasadas') === 'true'];
  const desde = Number(de('desde')) || 0;
  const [texto, setTexto] = useState(buscar);
  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    p.delete('desde');
    for (const [clave, valor] of Object.entries(cambios)) {
      // «Todas» se guarda vacío: sin la clave se muestran las abiertas.
      if (valor || clave === 'estado') p.set(clave, valor);
      else p.delete(clave);
    }
    setParametros(p, { replace: true });
  };
  useEffect(() => {
    if (texto.trim() === buscar) return;
    const espera = setTimeout(() => cambiar({ buscar: texto.trim() }), 300);
    return () => clearTimeout(espera);
  });
  const tecnicos = useQuery({ queryKey: ['servicio', 'tecnicos'], queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/servicio/tecnicos')).data });
  const lista = useQuery({
    queryKey: ['servicio', 'lista', estado, buscar, tecnicoId, serieId, atrasadas, desde],
    queryFn: async () =>
      (await api.get<{ datos: OrdenResumen[]; total: number }>('/servicio/ordenes', {
        params: {
          estado: estado || undefined, buscar: buscar || undefined, tecnicoId: tecnicoId || undefined, serieId: serieId || undefined, atrasadas: atrasadas || undefined, limite: POR_PAGINA, desde,
        },
      })).data,
    placeholderData: keepPreviousData,
  });
  const filtrado = Boolean(parametros.get('estado') || buscar || tecnicoId || serieId || atrasadas);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Servicio técnico</h1>
          <p className="tenue">Equipos recibidos para reparar: su avance, los repuestos usados y su entrega.</p>
        </div>
        <Link to="/servicio/nueva" className="boton primario"><IconoMas tam={16} /> Recibir equipo</Link>
      </header>
      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar" placeholder="N°, nombre, teléfono, equipo o serie" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <select aria-label="Estado" value={estado} onChange={(e) => cambiar({ estado: e.target.value })}>
          <option value="abiertas">Por entregar</option>
          <option value="">Todas</option>
          {Object.entries(ESTADOS_SERVICIO).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        {(tecnicos.data?.length ?? 0) > 1 && (
          <select aria-label="Responsable" value={tecnicoId} onChange={(e) => cambiar({ tecnicoId: e.target.value })}>
            <option value="">Todos los responsables</option>
            {tecnicos.data?.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select>
        )}
        <label className="casilla"><input type="checkbox" checked={atrasadas} onChange={(e) => cambiar({ atrasadas: e.target.checked ? 'true' : '' })} /> Atrasadas</label>
        {serieId && <button type="button" className="boton fantasma" onClick={() => cambiar({ serieId: '' })}>Ver todos los equipos</button>}
      </section>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {!lista.data ? (
          !lista.error && <p className="cargando tenue">Cargando…</p>
        ) : lista.data.datos.length === 0 ? (
          <p className="vacio tenue">{filtrado ? 'No hay órdenes con estos filtros.' : 'No hay equipos por entregar.'}</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla filas-enlace">
              <thead><tr><th scope="col">Orden</th><th scope="col">Equipo</th><th scope="col">Cliente</th><th scope="col" className="solo-escritorio">Para el</th><th scope="col">Estado</th><th scope="col" className="numero">Total</th></tr></thead>
              <tbody>
                {lista.data.datos.map((o) => (
                  <tr key={o.id} onClick={() => navegar(`/servicio/${o.id}`)}>
                    <td><Link className="enlace-fila" to={`/servicio/${o.id}`} onClick={(e) => e.stopPropagation()}>N° {o.numero}</Link><div className="tenue chico">{fecha(o.creadaEn)}</div></td>
                    <td>{o.equipo}{o.numeroSerie && <div className="tenue chico">Serie {o.numeroSerie}</div>}</td>
                    <td>{o.cliente?.razonSocial ?? o.contacto}<div className="tenue chico">{o.telefono}</div></td>
                    <td className="solo-escritorio">{o.comprometidaPara ? fechaDia(o.comprometidaPara) : <span className="tenue">Sin fecha</span>}{o.atrasada && <div className="chico texto-peligro">Atrasada</div>}</td>
                    <td>
                      <span className={`insignia ${ESTADOS_SERVICIO[o.estado].tono}`}>{ESTADOS_SERVICIO[o.estado].texto}</span>
                      <div className="tenue chico">{[o.enGarantia && 'En garantía', o.tecnico?.nombre].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="numero">{o.total > 0 ? formatearPesos(o.total) : <span className="tenue">—</span>}{o.estado !== 'anulada' && COBROS[o.cobro] && <div className="tenue chico">{COBROS[o.cobro]}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {lista.data && <Paginacion desde={desde} porPagina={POR_PAGINA} total={lista.data.total} alCambiar={(d) => {
        const p = new URLSearchParams(parametros);
        if (d) p.set('desde', String(d));
        else p.delete('desde');
        setParametros(p, { replace: true });
      }} />}
    </div>
  );
}
