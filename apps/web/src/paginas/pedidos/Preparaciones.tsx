import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { fechaDia, fechaHora, plural } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import { Paginacion } from '../precios/Paginacion';
import { ESTADOS_PREPARACION, type PedidoPorPreparar, type Preparacion } from './preparacion-tipos';

const POR_PAGINA = 30;

export default function Preparaciones() {
  const [parametros, setParametros] = useSearchParams();
  const vista = parametros.get('vista') ?? 'pendientes';
  return (
    <div className="pagina preparar">
      <header className="pagina-encabezado">
        <h1>Preparación de pedidos</h1>
        <p className="tenue">Junta pedidos, prepáralos desde el celular y despacha.</p>
      </header>
      <div className="pestanas-ubicacion" role="group" aria-label="Vista">
        {[['pendientes', 'Por preparar'], ['lista', 'Preparaciones']].map(([v, nombre]) => (
          <button key={v} type="button" aria-pressed={vista === v} className={`boton ${vista === v ? 'primario' : 'secundario'}`} onClick={() => setParametros(v === 'pendientes' ? {} : { vista: v }, { replace: true })}>{nombre}</button>
        ))}
      </div>
      {vista === 'lista' ? <Lista /> : <PorPreparar />}
    </div>
  );
}

function PorPreparar() {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const { yo } = useAuth();
  const sucursales = useSucursales();
  const [elegida, setSucursal] = useState('');
  const sucursalId = elegida || sucursales.data?.find((s) => s.activa)?.id || '';
  const consulta = useQuery({
    queryKey: ['preparaciones', 'por-preparar', sucursalId],
    queryFn: async () => {
      const { data } = await api.get<PedidoPorPreparar[] | { datos: PedidoPorPreparar[] }>('/preparaciones/por-preparar', { params: { sucursalId } });
      return Array.isArray(data) ? data : data.datos;
    },
    enabled: !!sucursalId,
  });
  const [marcados, setMarcados] = useState<string[]>([]);
  const [mia, setMia] = useState(true);
  // El mismo id en cada intento: repetir una petición que no respondió no crea dos.
  const [id] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const crear = async () => {
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post<Preparacion>('/preparaciones', { id, sucursalId, pedidoIds: marcados, ...(mia ? { responsableId: yo!.usuario.id } : {}) });
      await qc.invalidateQueries({ queryKey: ['preparaciones'] });
      navegar(`/pedidos/preparacion/${data.id}`);
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <>
      {(sucursales.data?.filter((s) => s.activa).length ?? 0) > 1 && (
        <section className="tarjeta filtros">
          <select aria-label="Sucursal" value={sucursalId} onChange={(e) => { setSucursal(e.target.value); setMarcados([]); }}>
            {sucursales.data!.filter((s) => s.activa).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </section>
      )}
      {!consulta.data ? (
        <EstadoConsulta consulta={consulta} />
      ) : consulta.data.length === 0 ? (
        <p className="vacio tenue">No hay pedidos confirmados por preparar.</p>
      ) : (
        <>
          {consulta.data.map((p) => (
            <label key={p.id} className="tarjeta casilla">
              <input type="checkbox" checked={marcados.includes(p.id)} disabled={!marcados.includes(p.id) && marcados.length >= 30} onChange={(e) => setMarcados((m) => (e.target.checked ? [...m, p.id] : m.filter((x) => x !== p.id)))} />
              <span>
                <strong>N° {p.numero} · {p.cliente}</strong>
                <span className="linea-dialogo tenue chico">{p.entrega ? `Entrega ${fechaDia(p.entrega)}` : 'Sin fecha de entrega'} · {p.lineas.map((l) => `${l.cantidad.toLocaleString('es-CL')} × ${l.descripcion}${l.alcanza ? '' : ' (falta stock)'}`).join(', ')}</span>
                <span className={`insignia ${p.alcanza ? 'exito' : 'practica'}`}>{p.alcanza ? 'Alcanza el stock' : 'No alcanza el stock'}</span>
              </span>
            </label>
          ))}
          <label className="casilla"><input type="checkbox" checked={mia} onChange={(e) => setMia(e.target.checked)} /> La preparo yo</label>
          {error && <Aviso tipo="error">{error}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton primario" disabled={ocupado || !marcados.length} onClick={crear}>{ocupado ? 'Creando…' : `Preparar ${plural(marcados.length, 'pedido')}`}</button>
          </div>
        </>
      )}
    </>
  );
}

function Lista() {
  const [estado, setEstado] = useState('');
  const [sucursalId, setSucursal] = useState('');
  const [desde, setDesde] = useState(0);
  const sucursales = useSucursales();
  const { textoTodas } = useAccesoSucursales();
  const consulta = useQuery({
    queryKey: ['preparaciones', 'lista', estado, sucursalId, desde],
    queryFn: async () => (await api.get<{ datos: Preparacion[]; total: number }>('/preparaciones', { params: { estado: estado || undefined, sucursalId: sucursalId || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => { setEstado(e.target.value); setDesde(0); }}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_PREPARACION).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
        <select aria-label="Sucursal" value={sucursalId} onChange={(e) => { setSucursal(e.target.value); setDesde(0); }}>
          <option value="">{textoTodas}</option>
          {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </select>
      </section>
      {!consulta.data ? (
        <EstadoConsulta consulta={consulta} />
      ) : consulta.data.datos.length === 0 ? (
        <p className="vacio tenue">No hay preparaciones.</p>
      ) : (
        consulta.data.datos.map((p) => (
          <Link key={p.id} to={`/pedidos/preparacion/${p.id}`} className="tarjeta">
            <strong>N° {p.numero}</strong> <span className={`insignia ${ESTADOS_PREPARACION[p.estado].tono}`}>{ESTADOS_PREPARACION[p.estado].texto}</span>
            <span className="linea-dialogo tenue chico">{p.sucursal.nombre} · {p.responsable?.nombre ?? 'Sin responsable'} · {fechaHora(p.creadaEn)} · {p.pedidos.map((x) => x.cliente).join(', ')}</span>
          </Link>
        ))
      )}
      {consulta.data && <Paginacion desde={desde} porPagina={POR_PAGINA} total={consulta.data.total} alCambiar={setDesde} />}
    </>
  );
}
