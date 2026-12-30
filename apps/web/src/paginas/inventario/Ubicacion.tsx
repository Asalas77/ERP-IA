import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import { useImprimirEtiquetas } from '../../componentes/EtiquetasUbicacion';
import Modal from '../../componentes/Modal';
import { cantidad, fechaHora } from '../../formato';
import { AvisoPorAprobar } from '../aprobaciones/piezas';
import { type Aprobacion, porAprobarDe } from '../aprobaciones/tipos';
import { BuscadorProducto } from '../pedidos/comun';
import EntradaSeries from './EntradaSeries';
import FormUbicacion from './FormUbicacion';
import { type DetalleUbicacion, TIPOS_UBICACION } from './ubicaciones-tipos';

export default function Ubicacion() {
  const { id } = useParams();
  return <Detalle key={id} id={id!} />;
}

function Detalle({ id }: { id: string }) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['ubicaciones', 'detalle', id], queryFn: async () => (await api.get<DetalleUbicacion>(`/ubicaciones/${id}`)).data });
  const etiquetas = useImprimirEtiquetas();
  const [contando, setContando] = useState(false);
  const [editando, setEditando] = useState(false);
  const [error, setError] = useState('');
  const u = consulta.data;
  if (!u) return <div className="pagina"><p className="miga"><Link to="/inventario/ubicaciones">Ubicaciones</Link></p><EstadoConsulta consulta={consulta} /></div>;
  const invalidar = () => qc.invalidateQueries({ queryKey: ['ubicaciones'] });
  const cambiarEstado = async () => {
    if (u.activa && !(await confirmar({ titulo: `¿Desactivar ${u.codigo}?`, detalle: 'No se puede desactivar si tiene mercadería.', accion: 'Desactivar' }))) return;
    setError('');
    try {
      await api.patch(`/ubicaciones/${u.id}`, { activa: !u.activa });
      await invalidar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/inventario/ubicaciones">Ubicaciones</Link></p>
          <h1>{u.codigo} {!u.activa && <span className="insignia neutra">Inactiva</span>}</h1>
          <p className="tenue">{[TIPOS_UBICACION[u.tipo], u.zona && `Zona ${u.zona}`, u.descripcion].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="acciones-linea">
          {puede('stock.ajustar') && !contando && <button type="button" className="boton primario" onClick={() => setContando(true)}>Contar</button>}
          <button type="button" className="boton secundario" disabled={etiquetas.ocupado} onClick={() => etiquetas.imprimir([u.id])}>Etiqueta</button>
          {puede('configuracion.editar') && <button type="button" className="boton secundario" onClick={() => setEditando(true)}>Editar</button>}
          {puede('configuracion.editar') && <button type="button" className="boton fantasma" onClick={cambiarEstado}>{u.activa ? 'Desactivar' : 'Activar'}</button>}
        </div>
      </header>
      {(error || etiquetas.error) && <Aviso tipo="error">{error || etiquetas.error}</Aviso>}
      {contando ? (
        <Conteo ubicacion={u} alTerminar={() => setContando(false)} />
      ) : (
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Contenido</h2>
          {u.contenido.length === 0 ? (
            <p className="vacio tenue">Esta ubicación está vacía.</p>
          ) : (
            <div className="tabla-ancha">
              <table className="tabla">
                <thead><tr><th scope="col">Producto</th><th scope="col">Lote</th><th scope="col" className="numero">Cantidad</th></tr></thead>
                <tbody>
                  {u.contenido.map((c) => (
                    <tr key={`${c.producto.id}-${c.lote?.id ?? ''}`}>
                      <td><Link to={`/productos/${c.producto.id}`}>{c.producto.nombre}</Link>{c.habitual && <span className="insignia neutra">Habitual</span>}<div className="tenue chico">{c.producto.sku}</div></td>
                      <td>{c.lote?.codigo ?? <span className="tenue">—</span>}</td>
                      <td className="numero">{cantidad(c.cantidad, c.producto.unidad)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {!contando && u.movimientos.length > 0 && (
        <section className="tarjeta sin-relleno">
          <h2 className="encabezado-tabla">Últimos movimientos</h2>
          <div className="tabla-ancha">
            <table className="tabla compacta">
              <thead><tr><th scope="col">Fecha</th><th scope="col">Producto</th><th scope="col" className="numero">Cantidad</th><th scope="col">Quién</th></tr></thead>
              <tbody>
                {u.movimientos.map((m) => (
                  <tr key={m.id}>
                    <td className="tenue sin-salto">{fechaHora(m.creadoEn)}</td>
                    <td>{m.producto.nombre}</td>
                    <td className={`numero ${m.cantidad < 0 ? 'texto-peligro' : 'texto-exito'}`}>{m.cantidad > 0 ? '+' : ''}{m.cantidad.toLocaleString('es-CL')}</td>
                    <td className="tenue chico">{m.usuario}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {editando && (
        <Modal titulo={`Editar ${u.codigo}`} alCerrar={() => setEditando(false)}>
          <FormUbicacion sucursalId={u.sucursalId} ubicacion={u} alCerrar={() => setEditando(false)} alGuardar={async () => { await invalidar(); setEditando(false); }} />
        </Modal>
      )}
      {etiquetas.hoja}
    </div>
  );
}

interface Fila {
  productoId: string;
  nombre: string;
  loteId?: string;
  lote?: string;
  series: boolean;
  numeros: string[];
  texto: string;
}

function Conteo({ ubicacion: u, alTerminar }: { ubicacion: DetalleUbicacion; alTerminar(): void }) {
  const qc = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [filas, setFilas] = useState<Fila[]>(() => u.contenido.map((c) => ({ productoId: c.producto.id, nombre: c.producto.nombre, loteId: c.lote?.id, lote: c.lote?.codigo, series: !!c.producto.controlSeries, numeros: [], texto: '' })));
  const [completo, setCompleto] = useState(false);
  const [error, setError] = useState('');
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const editar = (i: number, c: Partial<Fila>) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, ...c } : f)));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const contadas = filas.filter((f) => f.texto.trim() !== '');
    const mala = contadas.find((f) => parsearCantidad(f.texto) === null || parsearCantidad(f.texto)! < 0);
    if (mala) return setError(`Revisa la cantidad de ${mala.nombre}`);
    if (!contadas.length && !completo) return setError('Anota al menos una cantidad');
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post(`/ubicaciones/${u.id}/contar`, {
        id, completo,
        lineas: contadas.map((f) => ({ productoId: f.productoId, cantidad: parsearCantidad(f.texto), ...(f.loteId ? { loteId: f.loteId } : {}), ...(f.numeros.length ? { series: f.numeros } : {}) })),
      });
      await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
      void qc.invalidateQueries({ queryKey: ['producto'] });
      const solicitud = porAprobarDe(data);
      if (solicitud) setPorAprobar(solicitud);
      else alTerminar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  if (porAprobar) return <><AvisoPorAprobar aprobacion={porAprobar} /><button type="button" className="boton secundario" onClick={alTerminar}>Cerrar</button></>;
  return (
    <form className="tarjeta preparar formulario" onSubmit={enviar}>
      <h2>Contar {u.codigo}</h2>
      <p className="tenue chico">Anota lo que encuentres. Lo que dejes en blanco no cambia, salvo que marques que contaste todo.</p>
      <BuscadorProducto
        sucursalId={u.sucursalId}
        alElegir={(p) => {
          if (filas.some((f) => f.productoId === p.id)) return `${p.nombre} ya está en la lista`;
          setFilas((fs) => [...fs, { productoId: p.id, nombre: p.nombre, series: !!p.controlSeries, numeros: [], texto: '' }]);
          return `Se agregó ${p.nombre}`;
        }}
      />
      {filas.map((f, i) => (
        <div key={`${f.productoId}-${f.loteId ?? ''}`}>
          <label className="campo">
            <span>{f.nombre}{f.lote ? ` · lote ${f.lote}` : ''}</span>
            <input inputMode="decimal" value={f.texto} onChange={(e) => editar(i, { texto: e.target.value })} />
          </label>
          {f.series && <EntradaSeries id={`conteo-${f.productoId}`} etiqueta="Números de serie encontrados" valor={f.numeros} alCambiar={(numeros) => editar(i, { numeros, texto: String(numeros.length) })} />}
        </div>
      ))}
      <label className="casilla"><input type="checkbox" checked={completo} onChange={(e) => setCompleto(e.target.checked)} /> Conté todo: lo que no anoté queda en cero</label>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar conteo'}</button>
      </div>
    </form>
  );
}
