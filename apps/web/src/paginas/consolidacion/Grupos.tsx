import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import { ConfirmarEnLinea } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { claveGrupos, useGrupos } from './comun';
import { MONEDAS_GRUPO, type CuerpoGrupo, type Grupo, type GrupoResumen, type MonedaGrupo } from './tipos';

/**
 * Grupos de empresas de la empresa activa (la matriz): cada grupo junta filiales y asociadas para presentar sus estados
 * consolidados, sin las ventas ni los saldos entre ellas.
 */
export default function Grupos() {
  const { yo, puede } = useAuth();
  const gestionar = puede('consolidacion.gestionar');
  const navegar = useNavigate();
  const qc = useQueryClient();
  const lista = useGrupos();
  const [dialogo, setDialogo] = useState<GrupoResumen | 'nuevo' | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');

  const borrar = async (g: GrupoResumen) => {
    setError('');
    setExito('');
    setBorrando(g.id);
    try {
      await api.delete(`/consolidacion/grupos/${g.id}`);
      await qc.invalidateQueries({ queryKey: claveGrupos });
      setExito(`Se borró el grupo ${g.nombre}.`);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setBorrando(null);
    }
  };

  const matriz = yo ? yo.empresa.nombreFantasia || yo.empresa.razonSocial : '';

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Grupos de empresas</h1>
          <p className="tenue">
            Estados consolidados de {matriz} con sus filiales y asociadas: se suman los estados IFRS de cada empresa y se eliminan las ventas, compras y
            saldos entre ellas. Se calcula al consultar; no se contabiliza nada.
          </p>
        </div>
        {gestionar && <button className="boton primario" onClick={() => setDialogo('nuevo')}><IconoMas tam={16} /> Nuevo grupo</button>}
      </header>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.isLoading && <p className="cargando tenue">Cargando…</p>}
        {lista.data && lista.data.length === 0 && (
          <div className="vacio">
            <p className="tenue">{matriz} no tiene grupos de empresas.</p>
            {gestionar ? (
              <button className="boton secundario" onClick={() => setDialogo('nuevo')}>Crear el primer grupo</button>
            ) : (
              <p className="tenue chico">Para crear uno se necesita el permiso Gestionar consolidación.</p>
            )}
          </div>
        )}
        {lista.data && lista.data.length > 0 && (
          <table className="tabla">
            <thead>
              <tr>
                <th scope="col">Grupo</th>
                <th scope="col">Moneda de presentación</th>
                <th scope="col" className="numero">Empresas</th>
                {gestionar && <th scope="col" className="no-imprimir"><span className="visualmente-oculto">Acciones</span></th>}
              </tr>
            </thead>
            <tbody>
              {lista.data.map((g) => (
                <tr key={g.id} className="fila-enlace" onClick={() => navegar(`/consolidacion/${g.id}`)}>
                  <td>
                    <Link to={`/consolidacion/${g.id}`} onClick={(ev) => ev.stopPropagation()}><strong>{g.nombre}</strong></Link>
                  </td>
                  <td>{MONEDAS_GRUPO.find((m) => m.valor === g.moneda)?.texto ?? g.moneda}</td>
                  <td className="numero">{g.miembros === 0 ? <span className="tenue">Solo la matriz</span> : `Matriz + ${plural(g.miembros, 'empresa')}`}</td>
                  {gestionar && (
                    <td className="no-imprimir" onClick={(ev) => ev.stopPropagation()}>
                      <div className="acciones-linea">
                        <button type="button" className="boton fantasma chico" onClick={() => setDialogo(g)} disabled={borrando === g.id}>Editar</button>
                        <ConfirmarEnLinea
                          texto={borrando === g.id ? 'Borrando…' : 'Borrar'}
                          pregunta={`¿Borrar ${g.nombre} con sus empresas y eliminaciones manuales?`}
                          ocupado={borrando !== null}
                          alConfirmar={() => borrar(g)}
                        />
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {dialogo && (
        <DialogoGrupo
          grupo={dialogo === 'nuevo' ? null : dialogo}
          alCerrar={() => setDialogo(null)}
          alGuardar={(g, nuevo) => {
            setDialogo(null);
            if (nuevo) navegar(`/consolidacion/${g.id}?ver=empresas`);
            else setExito(`Se guardó el grupo ${g.nombre}.`);
          }}
        />
      )}
    </div>
  );
}

/** Crear o editar un grupo: nombre y moneda de presentación. */
export function DialogoGrupo({ grupo, alCerrar, alGuardar }: { grupo: GrupoResumen | null; alCerrar(): void; alGuardar(g: GrupoResumen, nuevo: boolean): void }) {
  const qc = useQueryClient();
  const [nombre, setNombre] = useState(grupo?.nombre ?? '');
  const [moneda, setMoneda] = useState<MonedaGrupo>(grupo?.moneda ?? 'CLP');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const limpio = nombre.trim();
    if (limpio.length < 2 || limpio.length > 100) return setError('El nombre debe tener entre 2 y 100 caracteres');
    setError('');
    setEnviando(true);
    const cuerpo: CuerpoGrupo = { nombre: limpio, moneda };
    try {
      if (grupo) {
        await api.put(`/consolidacion/grupos/${grupo.id}`, cuerpo);
        await qc.invalidateQueries({ queryKey: ['consolidacion'] });
        alGuardar({ ...grupo, ...cuerpo }, false);
      } else {
        const { data } = await api.post<Grupo>('/consolidacion/grupos', cuerpo);
        await qc.invalidateQueries({ queryKey: claveGrupos });
        alGuardar(data, true);
      }
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={grupo ? `Editar ${grupo.nombre}` : 'Nuevo grupo de empresas'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} minLength={2} maxLength={100} placeholder="Grupo Pérez, Holding…" required />
        <label className="campo">
          <span className="etiqueta">Moneda de presentación</span>
          <select value={moneda} onChange={(e) => setMoneda(e.target.value as MonedaGrupo)}>
            {MONEDAS_GRUPO.map((m) => <option key={m.valor} value={m.valor}>{m.texto}</option>)}
          </select>
          <small className="campo-ayuda">
            Los libros de cada empresa están en pesos. En dólares o euros se convierten con los tipos de cambio de la matriz (Configuración › Monedas) y la
            diferencia de conversión va a otros resultados integrales.
          </small>
        </label>
        {!grupo && <p className="tenue chico">Después de crearlo, agrega las empresas del grupo.</p>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : grupo ? 'Guardar' : 'Crear grupo'}</button>
        </div>
      </form>
    </Modal>
  );
}
