import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useImprimirEtiquetas } from '../../componentes/EtiquetasUbicacion';
import Modal from '../../componentes/Modal';
import { useSucursales } from '../../sucursales';
import { Paginacion } from '../precios/Paginacion';
import MoverUbicacion from './MoverUbicacion';
import PorReponerUbicacion from './PorReponerUbicacion';
import FormUbicacion from './FormUbicacion';
import { TIPOS_UBICACION, type Ubicacion } from './ubicaciones-tipos';

const POR_PAGINA = 100;

export default function Ubicaciones() {
  const { puede } = useAuth();
  const sucursales = useSucursales();
  const conUbicaciones = sucursales.data?.filter((s) => s.activa && s.usaUbicaciones) ?? [];
  const [parametros, setParametros] = useSearchParams();
  const sucursalId = parametros.get('sucursalId') ?? conUbicaciones[0]?.id ?? '';
  const vista = parametros.get('vista') ?? 'lista';
  const cambiar = (c: Record<string, string>) => {
    const p = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(c)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParametros(p, { replace: true });
  };
  const puedeMover = puede('stock.ajustar');
  const vistas = [['lista', 'Ubicaciones'], ...(puedeMover ? [['mover', 'Mover'], ['reponer', 'Por reponer']] : [])];

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Ubicaciones</h1>
        <p className="tenue">Dónde está cada cosa. Mover entre ubicaciones no cambia el stock.</p>
      </header>
      {!sucursales.data ? (
        <EstadoConsulta consulta={sucursales} />
      ) : conUbicaciones.length === 0 ? (
        <p className="vacio tenue">
          Ninguna sucursal usa ubicaciones todavía. {puede('configuracion.editar') ? <Link to="/configuracion/sucursales">Actívalas en Sucursales.</Link> : 'Pide que las activen en Configuración.'}
        </p>
      ) : (
        <>
          <section className="tarjeta filtros">
            {conUbicaciones.length > 1 && (
              <select aria-label="Sucursal" value={sucursalId} onChange={(e) => cambiar({ sucursalId: e.target.value, desde: '' })}>
                {conUbicaciones.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            )}
            <div className="pestanas-ubicacion acciones-tactil" role="group" aria-label="Vista">
              {vistas.map(([v, nombre]) => (
                <button key={v} type="button" aria-pressed={vista === v} className={`boton ${vista === v ? 'primario' : 'secundario'}`} onClick={() => cambiar({ vista: v === 'lista' ? '' : v })}>{nombre}</button>
              ))}
            </div>
          </section>
          {vista === 'mover' && puedeMover ? <MoverUbicacion key={sucursalId} sucursalId={sucursalId} /> : vista === 'reponer' && puedeMover ? <PorReponerUbicacion key={sucursalId} sucursalId={sucursalId} /> : <Lista key={sucursalId} sucursalId={sucursalId} />}
        </>
      )}
    </div>
  );
}

function Lista({ sucursalId }: { sucursalId: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const [buscar, setBuscar] = useState('');
  const [tipo, setTipo] = useState('');
  const [zona, setZona] = useState('');
  const [desde, setDesde] = useState(0);
  const [creando, setCreando] = useState(false);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const etiquetas = useImprimirEtiquetas();
  const lista = useQuery({
    queryKey: ['ubicaciones', sucursalId, buscar, zona, tipo, desde],
    queryFn: async () =>
      (await api.get<{ datos: Ubicacion[]; total: number }>('/ubicaciones', { params: { sucursalId, buscar: buscar.trim() || undefined, zona: zona.trim() || undefined, tipo: tipo || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });
  const datos = lista.data?.datos ?? [];
  const zonas = [...new Set(datos.map((u) => u.zona ?? ''))].sort();
  const alternar = (id: string) =>
    setMarcadas((m) => {
      const n = new Set(m);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  return (
    <>
      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar ubicación" placeholder="Código o descripción" value={buscar} onChange={(e) => { setBuscar(e.target.value); setDesde(0); }} />
        <input type="search" aria-label="Zona" placeholder="Zona" value={zona} onChange={(e) => { setZona(e.target.value); setDesde(0); }} />
        <select aria-label="Tipo" value={tipo} onChange={(e) => { setTipo(e.target.value); setDesde(0); }}>
          <option value="">Todos los tipos</option>
          {Object.entries(TIPOS_UBICACION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {puede('configuracion.editar') && <button type="button" className="boton secundario" onClick={() => setCreando(true)}>Agregar ubicación</button>}
        <button type="button" className="boton secundario" disabled={!marcadas.size || etiquetas.ocupado} onClick={() => etiquetas.imprimir([...marcadas])}>Imprimir etiquetas ({marcadas.size})</button>
      </section>
      {etiquetas.error && <Aviso tipo="error">{etiquetas.error}</Aviso>}
      {!lista.data ? (
        <EstadoConsulta consulta={lista} />
      ) : datos.length === 0 ? (
        <p className="vacio tenue">{buscar || zona || tipo ? 'No hay ubicaciones con estos filtros.' : 'Todavía no hay ubicaciones. Créalas aquí o por rango en Sucursales.'}</p>
      ) : (
        zonas.map((z) => (
          <section key={z} className="tarjeta sin-relleno">
            <h2 className="encabezado-tabla">{z ? `Zona ${z}` : 'Sin zona'}</h2>
            <div className="tabla-ancha">
              <table className="tabla compacta">
                <thead><tr><th scope="col"><span className="visualmente-oculto">Etiqueta</span></th><th scope="col">Código</th><th scope="col">Tipo</th><th scope="col" className="numero">Productos</th><th scope="col" className="numero">Unidades</th></tr></thead>
                <tbody>
                  {datos.filter((u) => (u.zona ?? '') === z).map((u) => (
                    <tr key={u.id} className={u.activa ? '' : 'inactiva'}>
                      <td><input type="checkbox" aria-label={`Marcar ${u.codigo} para etiqueta`} checked={marcadas.has(u.id)} onChange={() => alternar(u.id)} /></td>
                      <td>
                        <Link to={`/inventario/ubicaciones/${u.id}`}>{u.codigo}</Link>
                        {!u.activa && <span className="insignia neutra">Inactiva</span>}
                        {u.descripcion && <div className="tenue chico">{u.descripcion}</div>}
                      </td>
                      <td>{TIPOS_UBICACION[u.tipo]}</td>
                      <td className="numero">{u.productos}</td>
                      <td className="numero">{u.unidades.toLocaleString('es-CL')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
      {lista.data && <Paginacion desde={desde} porPagina={POR_PAGINA} total={lista.data.total} alCambiar={setDesde} />}
      {creando && (
        <Modal titulo="Nueva ubicación" alCerrar={() => setCreando(false)}>
          <FormUbicacion sucursalId={sucursalId} alCerrar={() => setCreando(false)} alGuardar={async () => { await qc.invalidateQueries({ queryKey: ['ubicaciones'] }); setCreando(false); }} />
        </Modal>
      )}
      {etiquetas.hoja}
    </>
  );
}

