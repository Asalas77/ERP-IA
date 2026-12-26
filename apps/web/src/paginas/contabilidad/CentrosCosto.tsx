import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import type { Sucursal } from '../../tipos';
import { useCentrosCosto } from './comun';
import type { CentroCosto, Dimension } from './tipos';

/** Centros de costo (uno por sucursal, más los que se creen) y dimensiones libres para analizar los gastos. */
export default function CentrosCosto() {
  const qc = useQueryClient();
  const centros = useCentrosCosto();
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const [editando, setEditando] = useState<CentroCosto | 'nuevo' | null>(null);
  const [error, setError] = useState('');
  const nombreSucursal = (id: string | null) => sucursales.data?.find((s) => s.id === id)?.nombre;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['contabilidad', 'centros-costo'] });
  };
  const alternar = async (c: CentroCosto) => {
    setError('');
    try {
      await api.patch(`/contabilidad/centros-costo/${c.id}`, { activo: !c.activo });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Centros de costo y dimensiones</h1>
          <p className="tenue">Cada sucursal tiene su centro de costo y sus ventas, compras y movimientos se asignan solos. Las dimensiones (proyecto, canal…) se eligen en los asientos manuales.</p>
        </div>
        {!editando && <button className="boton primario" onClick={() => setEditando('nuevo')}><IconoMas tam={16} /> Nuevo centro de costo</button>}
      </header>
      {(error || centros.error) && <Aviso tipo="error">{error || mensajeError(centros.error)}</Aviso>}

      {editando && (
        <section className="tarjeta">
          <h2>{editando === 'nuevo' ? 'Nuevo centro de costo' : `${editando.codigo} · ${editando.nombre}`}</h2>
          <FormCentro
            centro={editando === 'nuevo' ? undefined : editando}
            sucursales={sucursales.data ?? []}
            alCancelar={() => setEditando(null)}
            alGuardar={async () => { setEditando(null); await refrescar(); }}
          />
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado"><h2>Centros de costo</h2></div>
        {centros.data && centros.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay centros de costo.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Centro de costo</th><th scope="col" className="solo-escritorio">Sucursal</th><th /></tr></thead>
            <tbody>
              {centros.data?.map((c) => (
                <tr key={c.id} className={c.activo ? undefined : 'inactiva'}>
                  <td>
                    <strong>{c.nombre}</strong> {!c.activo && <span className="insignia neutra">Inactivo</span>}
                    <div className="tenue chico">{c.codigo}</div>
                  </td>
                  <td className="solo-escritorio tenue">{nombreSucursal(c.sucursalId) ?? '—'}</td>
                  <td className="numero">
                    <div className="acciones-fila">
                      <button className="boton fantasma chico" onClick={() => setEditando(c)} aria-label={`Editar ${c.nombre}`}>Editar</button>
                      <button className="boton fantasma chico" onClick={() => alternar(c)} aria-label={`${c.activo ? 'Desactivar' : 'Activar'} ${c.nombre}`}>{c.activo ? 'Desactivar' : 'Activar'}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Dimensiones />
    </div>
  );
}

function FormCentro({ centro, sucursales, alCancelar, alGuardar }: { centro?: CentroCosto; sucursales: Sucursal[]; alCancelar(): void; alGuardar(): Promise<void> }) {
  const [codigo, setCodigo] = useState(centro?.codigo ?? '');
  const [nombre, setNombre] = useState(centro?.nombre ?? '');
  const [sucursalId, setSucursalId] = useState(centro?.sucursalId ?? '');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setError('');
    const datos = { codigo: codigo.trim(), nombre: nombre.trim(), sucursalId: sucursalId || null };
    try {
      if (centro) await api.patch(`/contabilidad/centros-costo/${centro.id}`, datos);
      else await api.post('/contabilidad/centros-costo', datos);
      await alGuardar();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
    }
  };
  return (
    <form className="formulario" onSubmit={guardar}>
      <div className="rejilla-2">
        <Campo etiqueta="Código" valor={codigo} alCambiar={setCodigo} required maxLength={20} error={errores.codigo} placeholder="Ej.: ADM" />
        <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={80} error={errores.nombre} placeholder="Ej.: Administración" />
        <label className="campo">
          <span className="etiqueta">Sucursal</span>
          <select value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
            <option value="">Ninguna</option>
            {sucursales.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario">{centro ? 'Guardar' : 'Crear centro de costo'}</button>
      </div>
    </form>
  );
}

function Dimensiones() {
  const qc = useQueryClient();
  const { preguntar } = useConfirmar();
  const dimensiones = useQuery({ queryKey: ['contabilidad', 'dimensiones'], queryFn: async () => (await api.get<Dimension[]>('/contabilidad/dimensiones')).data });
  const [nombre, setNombre] = useState('');
  const [error, setError] = useState('');

  const ejecutar = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'dimensiones'] });
      return true;
    } catch (e) {
      setError(mensajeError(e));
      return false;
    }
  };
  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (await ejecutar(() => api.post('/contabilidad/dimensiones', { nombre: nombre.trim() }))) setNombre('');
  };

  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>Dimensiones</h2>
          <p className="tenue chico">Clasificaciones adicionales para los asientos, por ejemplo Proyecto o Canal de venta, cada una con sus valores.</p>
        </div>
      </div>
      {(error || dimensiones.error) && <Aviso tipo="error">{error || mensajeError(dimensiones.error)}</Aviso>}
      {dimensiones.data?.map((d) => (
        <div key={d.id} className={`bloque-dimension${d.activa ? '' : ' inactiva'}`}>
          <div className="tarjeta-encabezado">
            <h3>{d.nombre} {!d.activa && <span className="insignia neutra">Inactiva</span>}</h3>
            <div className="acciones-fila">
              <button
                className="boton fantasma chico"
                onClick={async () => {
                  const nuevo = await preguntar({ titulo: 'Cambiar el nombre de la dimensión', etiqueta: 'Nombre', valor: d.nombre, accion: 'Guardar' });
                  if (nuevo && nuevo !== d.nombre) void ejecutar(() => api.patch(`/contabilidad/dimensiones/${d.id}`, { nombre: nuevo }));
                }}
                aria-label={`Renombrar ${d.nombre}`}
              >
                Renombrar
              </button>
              <button className="boton fantasma chico" onClick={() => ejecutar(() => api.patch(`/contabilidad/dimensiones/${d.id}`, { activa: !d.activa }))} aria-label={`${d.activa ? 'Desactivar' : 'Activar'} ${d.nombre}`}>
                {d.activa ? 'Desactivar' : 'Activar'}
              </button>
            </div>
          </div>
          {d.valores.length > 0 && (
            <ul className="lista-valores">
              {d.valores.map((v) => (
                <li key={v.id} className={v.activo ? undefined : 'inactiva'}>
                  <span><span className="codigo-cuenta">{v.codigo}</span> {v.nombre}</span>
                  <button className="boton fantasma chico" onClick={() => ejecutar(() => api.patch(`/contabilidad/dimension-valores/${v.id}`, { activo: !v.activo }))} aria-label={`${v.activo ? 'Desactivar' : 'Activar'} ${v.nombre}`}>
                    {v.activo ? 'Desactivar' : 'Activar'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {d.activa && <FormValor dimension={d} alCrear={(codigo, n) => ejecutar(() => api.post(`/contabilidad/dimensiones/${d.id}/valores`, { codigo, nombre: n }))} />}
        </div>
      ))}
      <form className="form-linea dos" onSubmit={crear}>
        <Campo etiqueta="Nueva dimensión" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={60} placeholder="Ej.: Proyecto" />
        <button className="boton secundario"><IconoMas tam={14} /> Agregar dimensión</button>
      </form>
    </section>
  );
}

function FormValor({ dimension, alCrear }: { dimension: Dimension; alCrear(codigo: string, nombre: string): Promise<boolean> }) {
  const [codigo, setCodigo] = useState('');
  const [nombre, setNombre] = useState('');
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (await alCrear(codigo.trim(), nombre.trim())) {
      setCodigo('');
      setNombre('');
    }
  };
  return (
    <form className="form-valor" onSubmit={enviar} aria-label={`Agregar un valor a ${dimension.nombre}`}>
      <input aria-label={`Código del valor de ${dimension.nombre}`} placeholder="Código" value={codigo} onChange={(e) => setCodigo(e.target.value)} required maxLength={20} />
      <input aria-label={`Nombre del valor de ${dimension.nombre}`} placeholder="Nombre del valor" value={nombre} onChange={(e) => setNombre(e.target.value)} required minLength={1} maxLength={80} />
      <button className="boton secundario chico"><IconoMas tam={14} /> Agregar valor</button>
    </form>
  );
}
