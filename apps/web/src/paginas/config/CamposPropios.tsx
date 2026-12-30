import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';

interface CampoPropio {
  id: string;
  entidad: string;
  nombre: string;
  tipo: string;
  ayuda: string | null;
  opciones: string[];
  activo: boolean;
  usos: number;
}

const FICHAS: [string, string][] = [
  ['producto', 'Productos'], ['cliente', 'Clientes'], ['proveedor', 'Proveedores'], ['pedido', 'Pedidos'], ['contrato', 'Contratos'], ['orden_compra', 'Órdenes de compra'], ['activo', 'Activos fijos'],
];
const TIPOS: Record<string, string> = { texto: 'Texto', numero: 'Número', fecha: 'Fecha', si_no: 'Sí o no', lista: 'Lista de opciones' };
const CLAVE = ['campos-propios', 'config'];

export default function ConfigCampos() {
  const campos = useQuery({ queryKey: CLAVE, queryFn: async () => (await api.get<CampoPropio[]>('/campos-propios')).data });
  const [creando, setCreando] = useState(false);
  const conCampos = FICHAS.map(([clave, nombre]) => ({ clave, nombre, campos: campos.data?.filter((c) => c.entidad === clave) ?? [] })).filter((f) => f.campos.length);

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Campos propios</h1>
          <p className="tenue">Agrega a tus fichas los datos que tu negocio necesita. Los de productos, clientes, proveedores y pedidos también sirven para agrupar y filtrar en los reportes a medida.</p>
        </div>
        {!creando && <button className="boton primario" onClick={() => setCreando(true)}><IconoMas tam={16} /> Nuevo campo</button>}
      </header>
      {campos.error && <Aviso tipo="error">{mensajeError(campos.error)}</Aviso>}
      {creando && <EditorCampo alTerminar={() => setCreando(false)} />}
      {campos.isPending && <p className="tenue">Cargando…</p>}
      {campos.data?.length === 0 && !creando && <section className="tarjeta"><p className="vacio tenue">Todavía no hay campos. Por ejemplo: la zona de reparto de un cliente, la temporada de un producto o el N° de contrato de un pedido.</p></section>}
      {conCampos.map((f) => (
        <section className="tarjeta" key={f.clave}>
          <h2>{f.nombre}</h2>
          <ul className="lista-simple lista-campos">{f.campos.map((c) => <FilaCampo key={c.id} campo={c} />)}</ul>
        </section>
      ))}
    </div>
  );
}

/** Lo que cambia aquí se ve en las fichas y en los reportes. */
function useRefrescar() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['campos-propios'] }), qc.invalidateQueries({ queryKey: ['medida', 'catalogo'] })]);
}

function FilaCampo({ campo }: { campo: CampoPropio }) {
  const refrescar = useRefrescar();
  const { confirmar } = useConfirmar();
  const [editando, setEditando] = useState(false);
  const [error, setError] = useState('');

  const intentar = async (hacer: () => Promise<unknown>) => {
    setError('');
    try {
      await hacer();
      await refrescar();
    } catch (err) {
      setError(mensajeError(err));
    }
  };
  const archivar = async () => {
    const detalle = campo.usos ? `Deja de aparecer en las fichas. Se conserva lo escrito en ${plural(campo.usos, 'registro')} y puedes volver a usarlo.` : 'Deja de aparecer en las fichas. Puedes volver a usarlo.';
    if (await confirmar({ titulo: `¿Archivar «${campo.nombre}»?`, detalle, accion: 'Archivar campo' })) await intentar(() => api.patch(`/campos-propios/${campo.id}`, { activo: false }));
  };
  const eliminar = async () => {
    if (await confirmar({ titulo: `¿Eliminar «${campo.nombre}»?`, detalle: 'No se puede deshacer.', accion: 'Eliminar campo', peligro: true })) await intentar(() => api.delete(`/campos-propios/${campo.id}`));
  };

  if (editando) return <li><EditorCampo campo={campo} alTerminar={() => setEditando(false)} /></li>;
  return (
    <li>
      <div className="adjunto-datos">
        <strong>{campo.nombre}</strong>{!campo.activo && <> <span className="insignia neutra">Archivado</span></>}
        <div className="tenue chico">
          {TIPOS[campo.tipo]}{campo.opciones.length > 0 && `: ${campo.opciones.join(', ')}`} · {campo.usos ? `en ${plural(campo.usos, 'registro')}` : 'sin usar'}
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
      </div>
      <div className="acciones-linea">
        <button className="boton fantasma chico" aria-label={`Editar ${campo.nombre}`} onClick={() => setEditando(true)}>Editar</button>
        {campo.activo
          ? <button className="boton fantasma chico" aria-label={`Archivar ${campo.nombre}`} onClick={() => void archivar()}>Archivar</button>
          : <button className="boton fantasma chico" aria-label={`Volver a usar ${campo.nombre}`} onClick={() => void intentar(() => api.patch(`/campos-propios/${campo.id}`, { activo: true }))}>Volver a usar</button>}
        {campo.usos === 0 && <button className="boton fantasma chico peligro" aria-label={`Eliminar ${campo.nombre}`} onClick={() => void eliminar()}>Eliminar</button>}
      </div>
    </li>
  );
}

function EditorCampo({ campo, alTerminar }: { campo?: CampoPropio; alTerminar(): void }) {
  const refrescar = useRefrescar();
  const [entidad, setEntidad] = useState(campo?.entidad ?? 'cliente');
  const [tipo, setTipo] = useState(campo?.tipo ?? 'texto');
  const [nombre, setNombre] = useState(campo?.nombre ?? '');
  const [ayuda, setAyuda] = useState(campo?.ayuda ?? '');
  const [opciones, setOpciones] = useState(campo?.opciones.join('\n') ?? '');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setGuardando(true);
    const cuerpo = { nombre, ayuda: ayuda.trim() || null, ...(tipo === 'lista' ? { opciones: opciones.split('\n').map((x) => x.trim()).filter(Boolean) } : {}) };
    try {
      if (campo) await api.patch(`/campos-propios/${campo.id}`, cuerpo);
      else await api.post('/campos-propios', { ...cuerpo, entidad, tipo });
      await refrescar();
      alTerminar();
    } catch (err) {
      setError(mensajeError(err));
      setGuardando(false);
    }
  };

  return (
    <form className={campo ? 'campo-en-linea' : 'tarjeta'} onSubmit={guardar} aria-label={campo ? `Editar ${campo.nombre}` : 'Nuevo campo'}>
      {!campo && <h2>Nuevo campo</h2>}
      {!campo && (
        <div className="rejilla-2">
          <label className="campo">
            <span>Aparece en</span>
            <select value={entidad} onChange={(e) => setEntidad(e.target.value)}>{FICHAS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          </label>
          <label className="campo">
            <span>Tipo de dato</span>
            <select value={tipo} onChange={(e) => setTipo(e.target.value)}>{Object.entries(TIPOS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
            <small className="campo-ayuda">Después no se puede cambiar.</small>
          </label>
        </div>
      )}
      <div className="rejilla-2">
        <Campo etiqueta="Nombre del campo" required maxLength={40} valor={nombre} alCambiar={setNombre} placeholder="Zona de reparto" />
        <Campo etiqueta="Ayuda para quien lo llena (opcional)" maxLength={120} valor={ayuda} alCambiar={setAyuda} />
      </div>
      {tipo === 'lista' && (
        <label className="campo">
          <span>Opciones, una por línea</span>
          <textarea rows={5} required value={opciones} onChange={(e) => setOpciones(e.target.value)} placeholder={'Norte\nCentro\nSur'} />
          {campo && <small className="campo-ayuda">Puedes agregar y ordenar. Una opción en uso no se puede quitar.</small>}
        </label>
      )}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alTerminar}>Cancelar</button>
        <button className="boton primario" disabled={guardando}>{guardando ? 'Guardando…' : campo ? 'Guardar cambios' : 'Crear campo'}</button>
      </div>
    </form>
  );
}
