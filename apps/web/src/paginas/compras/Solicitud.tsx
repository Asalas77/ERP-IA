import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import Modal from '../../componentes/Modal';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import Relacionados from '../../componentes/Relacionados';
import { cantidad, fechaDia, fechaHora } from '../../formato';
import { AprobacionDeFicha } from '../aprobaciones/piezas';
import { type Aprobacion, enCurso } from '../aprobaciones/tipos';
import { SelectorProveedor } from './SelectorProveedor';
import type { Proveedor } from './tipos';
import { ESTADOS_SOLICITUD, type PorCotizar, type SolicitudCompra } from './abastecimiento';

export default function Solicitud() {
  const { id } = useParams();
  const { puede, yo } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const { confirmar, preguntar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['solicitud-compra', id], queryFn: async () => (await api.get<SolicitudCompra & { aprobacion?: Aprobacion | null }>(`/solicitudes-compra/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [ordenando, setOrdenando] = useState(false);
  const s = consulta.data;
  if (!s) return <div className="pagina"><EstadoConsulta consulta={consulta} /></div>;
  const estado = ESTADOS_SOLICITUD[s.estado] ?? { texto: s.estado, tono: 'neutra' as const };
  const compra = puede('compras.editar');
  const abierta = s.estado === 'enviada' && !enCurso(s.aprobacion);
  const propia = s.solicitante.id === yo?.usuario.id;

  const accion = async (ruta: 'rechazar' | 'anular', cuerpo: object) => {
    setError('');
    setOcupado(true);
    try {
      await api.post(`/solicitudes-compra/${id}/${ruta}`, cuerpo);
      await qc.invalidateQueries({ queryKey: ['solicitud-compra', id] });
      await qc.invalidateQueries({ queryKey: ['solicitudes-compra'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const rechazar = async () => {
    const motivo = await preguntar({ titulo: `¿Rechazar la solicitud N° ${s.numero}?`, detalle: `Le avisamos a ${s.solicitante.nombre}.`, etiqueta: 'Motivo', accion: 'Rechazar', peligro: true });
    if (motivo) await accion('rechazar', { motivo });
  };
  const anular = async () => {
    if (await confirmar({ titulo: `¿Anular la solicitud N° ${s.numero}?`, accion: 'Anular solicitud', peligro: true })) await accion('anular', {});
  };
  const cotizar = () => {
    const estado: PorCotizar = { sucursalId: s.sucursal.id, lineas: s.lineas.map((l) => ({ producto: l.producto, descripcion: l.descripcion, cantidad: l.cantidad, solicitudId: s.id })) };
    navegar('/cotizaciones-compra/nueva', { state: estado });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/solicitudes-compra">Solicitudes de compra</Link></p>
          <h1>Solicitud N° {s.numero} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{s.solicitante.nombre} · {s.sucursal.nombre} · {fechaHora(s.creadaEn)}{s.para ? ` · Para el ${fechaDia(s.para)}` : ''}</p>
          {s.motivo && <p>{s.motivo}</p>}
        </div>
        <div className="acciones-linea">
          {abierta && compra && <button type="button" className="boton primario" onClick={cotizar}>Cotizar a proveedores</button>}
          {abierta && compra && s.lineas.every((l) => l.producto) && <button type="button" className="boton secundario" onClick={() => setOrdenando(true)}>Crear orden de compra</button>}
          {abierta && compra && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => void rechazar()}>Rechazar</button>}
          {abierta && propia && <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void anular()}>Anular</button>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {s.aprobacion && <AprobacionDeFicha aprobacion={s.aprobacion} />}
      {s.motivoRechazo && <Aviso>Rechazada: {s.motivoRechazo}</Aviso>}
      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead><tr><th scope="col">Qué</th><th scope="col" className="numero">Cantidad</th></tr></thead>
          <tbody>
            {s.lineas.map((l) => (
              <tr key={l.linea}>
                <td>{l.descripcion}{!l.producto && <div className="tenue chico">Fuera del catálogo</div>}</td>
                <td className="numero">{cantidad(l.cantidad, l.producto?.unidad ?? 'UN')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {(s.cotizacion || s.ordenes.length > 0) && (
        <p>
          {s.cotizacion && <><Link to={`/cotizaciones-compra/${s.cotizacion.id}`}>Cotización N° {s.cotizacion.numero}</Link>{' '}</>}
          {s.ordenes.map((o) => <Link key={o.id} to={`/ordenes-compra/${o.id}`}> Orden de compra N° {o.numero}</Link>)}
        </p>
      )}
      {ordenando && <OrdenDirecta solicitud={s} alCerrar={() => setOrdenando(false)} />}
      <Relacionados tipo="solicitud_compra" documento={s} />
    </div>
  );
}

/** Atiende la solicitud con una orden de compra, sin cotizar. */
function OrdenDirecta({ solicitud: s, alCerrar }: { solicitud: SolicitudCompra; alCerrar(): void }) {
  const qc = useQueryClient();
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [costos, setCostos] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!proveedor) return setError('Elige el proveedor');
    const lineas = s.lineas.map((l) => ({ productoId: l.producto!.id, cantidad: l.cantidad, costoUnitario: Number((costos[l.linea] ?? '').replace(',', '.') || NaN) }));
    if (lineas.some((l) => !(l.costoUnitario >= 0))) return setError('Escribe el costo neto de cada producto');
    setError('');
    setOcupado(true);
    try {
      await api.post(`/solicitudes-compra/${s.id}/orden`, { proveedorId: proveedor.id, lineas });
      await qc.invalidateQueries({ queryKey: ['solicitud-compra', s.id] });
      await qc.invalidateQueries({ queryKey: ['ordenes-compra'] });
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={`Orden para la solicitud N° ${s.numero}`} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <SelectorProveedor valor={proveedor} alCambiar={setProveedor} />
        {s.lineas.map((l) => (
          <Campo key={l.linea} etiqueta={`Costo neto de ${l.descripcion}`} inputMode="decimal" valor={costos[l.linea] ?? ''} alCambiar={(v) => setCostos((c) => ({ ...c, [l.linea]: v }))} />
        ))}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Creando…' : 'Crear orden'}</button>
        </div>
      </form>
    </Modal>
  );
}
