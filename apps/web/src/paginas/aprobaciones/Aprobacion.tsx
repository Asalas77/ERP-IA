import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fechaHora } from '../../formato';
import { InsigniaAprobacion, PanelAprobacion } from './piezas';
import { type Aprobacion as TAprobacion, TIPOS_APROBACION } from './tipos';

/** Dónde se ve el documento de una solicitud, y con qué permiso (basta uno). */
const DOCUMENTOS: Record<string, { texto: string; ruta(id: string): string; permisos: string[] }> = {
  solicitud_compra: { texto: 'Ver la solicitud', ruta: (id) => `/solicitudes-compra/${id}`, permisos: ['compras.solicitar', 'compras.ver'] },
  orden_compra: { texto: 'Ver la orden de compra', ruta: (id) => `/ordenes-compra/${id}`, permisos: ['compras.ver'] },
  pedido: { texto: 'Ver el pedido', ruta: (id) => `/pedidos/${id}`, permisos: ['pedidos.ver'] },
  nomina: { texto: 'Ver la nómina', ruta: (id) => `/tesoreria/nominas/${id}`, permisos: ['pagos.crear', 'nominas.aprobar'] },
  nomina_pago: { texto: 'Ver la nómina', ruta: (id) => `/tesoreria/nominas/${id}`, permisos: ['pagos.crear', 'nominas.aprobar'] },
  producto: { texto: 'Ver el producto', ruta: (id) => `/productos/${id}`, permisos: [] },
  proveedor: { texto: 'Ver el proveedor', ruta: (id) => `/proveedores?ver=${id}`, permisos: ['compras.ver'] },
  compra: { texto: 'Ver el documento', ruta: (id) => `/compras/${id}`, permisos: ['compras.ver'] },
};

/** /aprobaciones/:id: qué se pide, por cuánto, en qué etapa va y la decisión. */
export default function Aprobacion() {
  const { id } = useParams();
  const { puede } = useAuth();
  const consulta = useQuery({ queryKey: ['aprobaciones', 'detalle', id], queryFn: async () => (await api.get<TAprobacion>(`/aprobaciones/${id}`)).data, staleTime: 0 });
  const a = consulta.data;
  const miga = <p className="miga"><Link to="/aprobaciones">Aprobaciones</Link></p>;
  if (!a) {
    return (
      <div className="pagina angosta">
        {miga}
        {consulta.error ? (
          <Aviso tipo="error">{mensajeError(consulta.error, 'No encontramos la solicitud')} <button type="button" className="enlace-boton" onClick={() => void consulta.refetch()}>Reintentar</button></Aviso>
        ) : <p className="tenue" role="status">Cargando…</p>}
      </div>
    );
  }
  const documento = a.documento ? DOCUMENTOS[a.documento.tipo] : undefined;
  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        {miga}
        <h1>{a.titulo} <InsigniaAprobacion estado={a.estado} /></h1>
        <p className="tenue">Solicitud N° {a.numero} · {TIPOS_APROBACION[a.tipo].nombre} · La pidió {a.solicitante.nombre} el {fechaHora(a.creadaEn)}</p>
      </header>
      <section className="tarjeta">
        <div className="solicitud-cifra">
          <span className="tenue chico">{TIPOS_APROBACION[a.tipo].monto}</span>
          <strong>{formatearPesos(a.monto)}</strong>
          {a.sucursal && <span className="tenue">{a.sucursal.nombre}</span>}
        </div>
        {!!a.detalle?.length && <dl className="datos-guia solicitud-detalle">{a.detalle.map((x, i) => <div key={i}><dt>{x.etiqueta}</dt><dd>{x.valor}</dd></div>)}</dl>}
        {documento && (!documento.permisos.length || documento.permisos.some(puede)) && <p><Link to={documento.ruta(a.documento!.id)}>{documento.texto}</Link></p>}
      </section>
      <section className="tarjeta">
        <h2>Etapas</h2>
        {a.estado === 'pendiente' && <p className="tenue">{TIPOS_APROBACION[a.tipo].espera}</p>}
        <PanelAprobacion aprobacion={a} />
      </section>
    </div>
  );
}
