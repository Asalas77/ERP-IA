import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { plural, rutVisible } from '../../formato';
import { hoy } from '../contabilidad/tipos';
import { useGrupo } from './comun';
import { DialogoGrupo } from './Grupos';
import PestanaEliminaciones from './PestanaEliminaciones';
import PestanaEmpresas from './PestanaEmpresas';
import PestanaEstados from './PestanaEstados';
import PestanaIntercompania from './PestanaIntercompania';
import { MONEDAS_GRUPO } from './tipos';

type Pestana = 'estados' | 'entre' | 'eliminaciones' | 'empresas';
const PESTANAS: { valor: Pestana; texto: string }[] = [
  { valor: 'estados', texto: 'Estados consolidados' },
  { valor: 'entre', texto: 'Entre empresas' },
  { valor: 'eliminaciones', texto: 'Eliminaciones manuales' },
  { valor: 'empresas', texto: 'Empresas del grupo' },
];

/** Filtros del grupo guardados en la dirección (?ver=&hasta=&comparativo=), compartidos por las pestañas. */
export function useFiltrosGrupo() {
  const [parametros, setParametros] = useSearchParams();
  const hastaParam = parametros.get('hasta');
  const hasta = hastaParam && /^\d{4}-\d{2}-\d{2}$/.test(hastaParam) ? hastaParam : hoy();
  const comparativo = parametros.get('comparativo') !== 'no';
  const verParam = parametros.get('ver');
  const pestana: Pestana = PESTANAS.some((p) => p.valor === verParam) ? (verParam as Pestana) : 'estados';
  const cambiar = (p: Record<string, string>) => {
    const siguiente = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(p)) {
      if (v) siguiente.set(k, v);
      else siguiente.delete(k);
    }
    setParametros(siguiente, { replace: true });
  };
  return { hasta, comparativo, pestana, cambiar };
}

/** Un grupo de empresas: sus estados consolidados, lo que hay entre empresas, las eliminaciones manuales y sus empresas. */
export default function Grupo() {
  const { id = '' } = useParams();
  const { puede } = useAuth();
  const gestionar = puede('consolidacion.gestionar');
  const consulta = useGrupo(id);
  const filtros = useFiltrosGrupo();
  const [editando, setEditando] = useState(false);
  const g = consulta.data;

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/consolidacion">Grupos de empresas</Link></p>
          <h1>{g?.nombre ?? 'Grupo de empresas'}</h1>
          {g && (
            <p className="tenue no-imprimir">
              Matriz {g.matriz.nombre} ({rutVisible(g.matriz.rut)}) · {g.miembros === 0 ? 'sin otras empresas' : plural(g.miembros, 'empresa más', 'empresas más')} ·
              presentado en {(MONEDAS_GRUPO.find((m) => m.valor === g.moneda)?.texto ?? g.moneda).replace(/^\p{Lu}(?=\p{Ll})/u, (l) => l.toLowerCase())}
            </p>
          )}
        </div>
        {g && gestionar && (
          <div className="acciones-linea no-imprimir">
            <button className="boton secundario" onClick={() => setEditando(true)}>Editar grupo</button>
          </div>
        )}
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}

      {g && (
        <>
          {g.lista.some((m) => !m.accesible) && (
            <Aviso tipo="practica">
              Ya no tienes acceso a {g.lista.filter((m) => !m.accesible).map((m) => m.nombre).join(', ')}: los estados consolidados no se pueden calcular
              hasta que te den el permiso Ver consolidación en esa empresa o la quites del grupo.
            </Aviso>
          )}

          <div className="segmentos pestanas-estados no-imprimir" role="tablist" aria-label="Grupo de empresas">
            {PESTANAS.map((p) => (
              <button
                key={p.valor}
                role="tab"
                aria-selected={filtros.pestana === p.valor}
                className={filtros.pestana === p.valor ? 'activo' : ''}
                onClick={() => filtros.cambiar({ ver: p.valor === 'estados' ? '' : p.valor })}
              >
                {p.texto}
              </button>
            ))}
          </div>

          {filtros.pestana === 'estados' && <PestanaEstados grupo={g} hasta={filtros.hasta} comparativo={filtros.comparativo} cambiar={filtros.cambiar} />}
          {filtros.pestana === 'entre' && <PestanaIntercompania grupo={g} hasta={filtros.hasta} cambiar={filtros.cambiar} />}
          {filtros.pestana === 'eliminaciones' && <PestanaEliminaciones grupo={g} hasta={filtros.hasta} gestionar={gestionar} />}
          {filtros.pestana === 'empresas' && <PestanaEmpresas grupo={g} gestionar={gestionar} />}
        </>
      )}

      {g && editando && (
        <DialogoGrupo
          grupo={g}
          alCerrar={() => setEditando(false)}
          alGuardar={() => setEditando(false)}
        />
      )}
    </div>
  );
}
