import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatearPesos, parsearMonto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import type { GrupoModificadores } from '../../tipos';

interface OpcionForm {
  id?: string;
  nombre: string;
  precio: string;
}

/**
 * Grupos de modificadores del restaurante ("Punto de la carne", "Agregados"): opciones con su precio extra, si
 * son obligatorios y cuántas opciones se pueden elegir. Cada producto elige sus grupos en su ficha.
 */
export default function Modificadores() {
  const { puede } = useAuth();
  const editable = puede('productos.editar');
  const qc = useQueryClient();
  const grupos = useQuery({ queryKey: ['modificadores'], queryFn: async () => (await api.get<GrupoModificadores[]>('/modificadores')).data });
  const [editando, setEditando] = useState<GrupoModificadores | 'nuevo' | null>(null);

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/productos">Productos</Link></p>
          <h1>Modificadores</h1>
          <p className="tenue">Opciones que el POS de restaurante ofrece al vender un plato: el punto de la carne, agregados con precio o "sin cebolla".</p>
        </div>
        {editable && !editando && <button className="boton primario" onClick={() => setEditando('nuevo')}>Nuevo grupo</button>}
      </header>
      {grupos.error && <Aviso tipo="error">{mensajeError(grupos.error)}</Aviso>}
      {editando && (
        <FormGrupo
          grupo={editando === 'nuevo' ? undefined : editando}
          alCerrar={() => setEditando(null)}
          alGuardar={async () => { setEditando(null); await qc.invalidateQueries({ queryKey: ['modificadores'] }); }}
        />
      )}
      <section className="tarjeta sin-relleno">
        {grupos.data?.length === 0 ? (
          <p className="vacio tenue">Todavía no hay grupos de modificadores.</p>
        ) : (
          <ul className="lista-categorias">
            {grupos.data?.map((g) => (
              <li key={g.id} className={g.activo ? '' : 'inactiva'}>
                <div>
                  <strong>{g.nombre}</strong>
                  <div className="tenue chico">
                    {g.obligatorio ? 'Obligatorio' : 'Opcional'} · {g.maximo === 1 ? 'una opción' : `hasta ${g.maximo} opciones`}{g.activo ? '' : ' · Inactivo'}
                  </div>
                  <div className="chico">
                    {g.opciones.filter((o) => o.activo).map((o) => `${o.nombre}${o.precioExtra ? ` (+${formatearPesos(o.precioExtra)})` : ''}`).join(' · ')}
                  </div>
                </div>
                {editable && <button className="boton fantasma chico" onClick={() => setEditando(g)}>Editar</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function FormGrupo({ grupo, alCerrar, alGuardar }: { grupo?: GrupoModificadores; alCerrar(): void; alGuardar(): Promise<void> }) {
  const [nombre, setNombre] = useState(grupo?.nombre ?? '');
  const [obligatorio, setObligatorio] = useState(grupo?.obligatorio ?? false);
  const [maximo, setMaximo] = useState(String(grupo?.maximo ?? 1));
  const [activo, setActivo] = useState(grupo?.activo ?? true);
  const [opciones, setOpciones] = useState<OpcionForm[]>(
    grupo ? grupo.opciones.filter((o) => o.activo).map((o) => ({ id: o.id, nombre: o.nombre, precio: o.precioExtra ? String(o.precioExtra) : '' })) : [{ nombre: '', precio: '' }],
  );
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cambiarOpcion = (i: number, p: Partial<OpcionForm>) => setOpciones(opciones.map((o, j) => (j === i ? { ...o, ...p } : o)));

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const validas = opciones.filter((o) => o.nombre.trim());
    if (!validas.length) return setError('Agrega al menos una opción');
    const cuerpo = {
      nombre: nombre.trim(),
      obligatorio,
      maximo: Math.max(1, Number(maximo) || 1),
      ...(grupo ? { activo } : {}),
      opciones: validas.map((o) => ({ ...(o.id ? { id: o.id } : {}), nombre: o.nombre.trim(), precioExtra: o.precio ? (parsearMonto(o.precio) ?? 0) : 0 })),
    };
    setOcupado(true);
    setError('');
    try {
      if (grupo) await api.patch(`/modificadores/${grupo.id}`, cuerpo);
      else await api.post('/modificadores', cuerpo);
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta formulario" onSubmit={guardar}>
      <h2>{grupo ? `Editar ${grupo.nombre}` : 'Nuevo grupo de modificadores'}</h2>
      <div className="rejilla-2">
        <div className="campo">
          <label htmlFor="grupo-nombre">Nombre</label>
          <input id="grupo-nombre" required maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Agregados" autoFocus />
        </div>
        <div className="campo">
          <label htmlFor="grupo-maximo">Opciones que se pueden elegir</label>
          <input id="grupo-maximo" inputMode="numeric" value={maximo} onChange={(e) => setMaximo(e.target.value.replace(/\D/g, ''))} />
        </div>
      </div>
      <div className="casillas">
        <label className="casilla"><input type="checkbox" checked={obligatorio} onChange={(e) => setObligatorio(e.target.checked)} /> Obligatorio: el POS no deja agregar el plato sin elegir una opción</label>
        {grupo && <label className="casilla"><input type="checkbox" checked={activo} onChange={(e) => setActivo(e.target.checked)} /> Activo</label>}
      </div>
      <div className="campo">
        <span className="etiqueta">Opciones y precio extra (con IVA)</span>
        {opciones.map((o, i) => (
          <div key={o.id ?? i} className="fila-entrada">
            <input aria-label={`Opción ${i + 1}`} maxLength={60} value={o.nombre} onChange={(e) => cambiarOpcion(i, { nombre: e.target.value })} placeholder="Palta" />
            <input aria-label={`Precio extra de la opción ${i + 1}`} className="entrada-corta" inputMode="numeric" value={o.precio} onChange={(e) => cambiarOpcion(i, { precio: e.target.value })} placeholder="$0" />
            <button type="button" className="boton fantasma chico" aria-label={`Quitar opción ${i + 1}`} onClick={() => setOpciones(opciones.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <button type="button" className="boton secundario chico" onClick={() => setOpciones([...opciones, { nombre: '', precio: '' }])}>Agregar opción</button>
        <small className="campo-ayuda">Una opción quitada deja de ofrecerse, pero las ventas pasadas la conservan.</small>
      </div>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}
