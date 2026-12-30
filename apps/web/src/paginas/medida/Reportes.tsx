import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import { enlaceReporte, type Definicion, type ReporteResumen } from './tipos';

interface Lista {
  propios: ReporteResumen[];
  compartidos: ReporteResumen[];
  plantillas: { clave: string; nombre: string; descripcion: string; definicion: Definicion }[];
}

/** Mis reportes, los que otros comparten y las plantillas listas para usar. */
export default function Reportes() {
  const lista = useQuery({ queryKey: ['medida', 'lista'], queryFn: async () => (await api.get<Lista>('/reportes/medida')).data });
  const d = lista.data;
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Reportes a medida</h1>
          <p className="tenue">Elige qué quieres ver y cómo agruparlo. Guarda los que uses seguido y pide que te avisen cuando un número se salga de lo normal.</p>
        </div>
        <Link to="/reportes/medida/nuevo" className="boton primario"><IconoMas tam={16} /> Nuevo reporte</Link>
      </header>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      {lista.isLoading && <p className="tenue">Cargando…</p>}
      {d && (
        <>
          <section className="tarjeta">
            <h2>Mis reportes</h2>
            {d.propios.length ? <Guardados reportes={d.propios} /> : <p className="tenue">Todavía no guardas ninguno. Abre una plantilla de más abajo y guárdala, o arma uno nuevo.</p>}
          </section>
          {d.compartidos.length > 0 && (
            <section className="tarjeta">
              <h2>Compartidos conmigo</h2>
              <Guardados reportes={d.compartidos} />
            </section>
          )}
          {d.plantillas.length > 0 && (
            <section className="tarjeta">
              <h2>Listos para usar</h2>
              <ul className="medida-plantillas">
                {d.plantillas.map((p) => (
                  <li key={p.clave}>
                    <Link to={enlaceReporte(p.definicion, p.nombre)}><strong>{p.nombre}</strong><span className="tenue chico">{p.descripcion}</span></Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Guardados({ reportes }: { reportes: ReporteResumen[] }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [error, setError] = useState('');
  const eliminar = async (r: ReporteResumen) => {
    const detalle = [r.alertas && `Tiene ${plural(r.alertas, 'alerta')}: también se eliminará${r.alertas > 1 ? 'n' : ''}.`, r.compartido && 'Las demás personas dejarán de verlo.', 'No se puede deshacer.'].filter(Boolean).join(' ');
    if (!(await confirmar({ titulo: `¿Eliminar «${r.nombre}»?`, detalle, accion: 'Eliminar reporte', peligro: true }))) return;
    setError('');
    try {
      await api.delete(`/reportes/medida/${r.id}`, { params: { confirmar: r.alertas > 0 } });
    } catch (e) {
      setError(mensajeError(e));
    }
    // También si falló: pudo cambiar cuántas alertas tiene.
    await Promise.all([qc.invalidateQueries({ queryKey: ['medida', 'lista'] }), qc.invalidateQueries({ queryKey: ['alertas'] })]);
  };
  return (
    <>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <ul className="medida-lista">
        {reportes.map((r) => (
          <li key={r.id}>
            <div>
              <Link to={`/reportes/medida/${r.id}`} className="enlace-fila">{r.nombre}</Link>
              <div className="tenue chico">{[r.descripcion, !r.esMio && `De ${r.creador}`, r.esMio && r.compartido && 'Compartido', r.disponibleApi && 'Disponible por la API', r.alertas > 0 && plural(r.alertas, 'alerta')].filter(Boolean).join(' · ')}</div>
            </div>
            {r.puedeEditar && <button type="button" className="boton fantasma chico" aria-label={`Eliminar ${r.nombre}`} onClick={() => void eliminar(r)}>Eliminar</button>}
          </li>
        ))}
      </ul>
    </>
  );
}
