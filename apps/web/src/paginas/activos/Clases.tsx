import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { useClases } from './comun';
import { textoVida, type ClaseActivo } from './tipos';

interface Borrador {
  codigo: string;
  nombre: string;
  financiera: string;
  tributaria: string;
  residual: string;
}

const vacio: Borrador = { codigo: '', nombre: '', financiera: '', tributaria: '', residual: '0' };
const aBorrador = (c: ClaseActivo): Borrador => ({
  codigo: c.codigo,
  nombre: c.nombre,
  financiera: String(c.vidaUtilFinancieraMeses),
  tributaria: String(c.vidaUtilTributariaMeses),
  residual: String(c.valorResidualPct),
});

/** Clases de activo fijo: vidas útiles (financiera y tributaria) y valor residual que toman los activos nuevos. */
export default function Clases() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('activos.gestionar');
  const clases = useClases();
  const [editando, setEditando] = useState<string | 'nueva' | null>(null);
  const [error, setError] = useState('');

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['activos', 'clases'] });
  };
  const alternar = async (c: ClaseActivo) => {
    setError('');
    try {
      await api.patch(`/activos/clases/${c.id}`, { activa: !c.activa });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/activos">Activos fijos</Link></p>
          <h1>Clases de activo</h1>
          <p className="tenue">
            Cada activo toma de su clase la vida útil y el valor residual. La vida tributaria viene de la tabla del SII; la financiera es la estimación de uso real.
          </p>
        </div>
        {editable && editando === null && (
          <button className="boton primario" onClick={() => setEditando('nueva')}><IconoMas tam={16} /> Nueva clase</button>
        )}
      </header>
      <Aviso tipo="practica">Valida las vidas útiles con tu contador. Un cambio rige para los activos que se den de alta después.</Aviso>
      {(error || clases.error) && <Aviso tipo="error">{error || mensajeError(clases.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {!clases.data ? (
          <p className="cargando tenue">{clases.isLoading ? 'Cargando…' : ''}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta tabla-clases">
              <thead>
                <tr>
                  <th scope="col">Clase</th>
                  <th scope="col">Vida útil financiera</th>
                  <th scope="col">Vida útil tributaria</th>
                  <th scope="col" className="numero">Valor residual</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {editando === 'nueva' && (
                  <FilaEdicion alCancelar={() => setEditando(null)} alGuardar={async () => { setEditando(null); await refrescar(); }} />
                )}
                {clases.data.length === 0 && editando !== 'nueva' && (
                  <tr><td colSpan={5} className="tenue centrado">Todavía no hay clases de activo.</td></tr>
                )}
                {clases.data.map((c) =>
                  editando === c.id ? (
                    <FilaEdicion key={c.id} clase={c} alCancelar={() => setEditando(null)} alGuardar={async () => { setEditando(null); await refrescar(); }} />
                  ) : (
                    <tr key={c.id} className={c.activa ? undefined : 'inactiva'}>
                      <td>
                        <strong>{c.nombre}</strong> {!c.activa && <span className="insignia neutra">Inactiva</span>}
                        <div className="tenue chico">{c.codigo}</div>
                      </td>
                      <td>{textoVida(c.vidaUtilFinancieraMeses)}</td>
                      <td>{textoVida(c.vidaUtilTributariaMeses)}</td>
                      <td className="numero">{c.valorResidualPct.toLocaleString('es-CL')} %</td>
                      <td className="numero">
                        {editable && editando === null && (
                          <div className="acciones-fila">
                            <button className="boton fantasma chico" onClick={() => setEditando(c.id)} aria-label={`Editar ${c.nombre}`}>Editar</button>
                            <button className="boton fantasma chico" onClick={() => alternar(c)} aria-label={`${c.activa ? 'Desactivar' : 'Activar'} ${c.nombre}`}>
                              {c.activa ? 'Desactivar' : 'Activar'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Una fila de la tabla convertida en formulario (crear o editar). */
function FilaEdicion({ clase, alCancelar, alGuardar }: { clase?: ClaseActivo; alCancelar(): void; alGuardar(): Promise<void> }) {
  const [b, setB] = useState<Borrador>(clase ? aBorrador(clase) : vacio);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const cambiar = (p: Partial<Borrador>) => setB({ ...b, ...p });
  const formId = `clase-${clase?.id ?? 'nueva'}`;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const financiera = Math.round(Number(b.financiera));
    const tributaria = Math.round(Number(b.tributaria));
    const residual = Number(b.residual.replace(',', '.'));
    if (!(financiera >= 1) || !(tributaria >= 1)) return setError('Las vidas útiles deben ser de al menos 1 mes');
    if (!Number.isFinite(residual) || residual < 0 || residual >= 100) return setError('El valor residual debe estar entre 0 % y menos de 100 %');
    setError('');
    setEnviando(true);
    const datos = { codigo: b.codigo.trim(), nombre: b.nombre.trim(), vidaUtilFinancieraMeses: financiera, vidaUtilTributariaMeses: tributaria, valorResidualPct: residual };
    try {
      if (clase) await api.patch(`/activos/clases/${clase.id}`, datos);
      else await api.post('/activos/clases', datos);
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <>
      <tr className="fila-edicion">
        <td>
          <form id={formId} onSubmit={enviar} className="form-clase">
            <label className="campo">
              <span className="etiqueta">Nombre</span>
              <input value={b.nombre} onChange={(e) => cambiar({ nombre: e.target.value })} required minLength={2} maxLength={80} />
            </label>
            <label className="campo">
              <span className="etiqueta">Código</span>
              <input value={b.codigo} onChange={(e) => cambiar({ codigo: e.target.value })} required maxLength={20} />
            </label>
          </form>
        </td>
        <td>
          <label className="campo">
            <span className="etiqueta">Financiera (meses)</span>
            <input form={formId} type="number" min={1} step={1} value={b.financiera} onChange={(e) => cambiar({ financiera: e.target.value })} required />
          </label>
        </td>
        <td>
          <label className="campo">
            <span className="etiqueta">Tributaria (meses)</span>
            <input form={formId} type="number" min={1} step={1} value={b.tributaria} onChange={(e) => cambiar({ tributaria: e.target.value })} required />
          </label>
        </td>
        <td>
          <label className="campo">
            <span className="etiqueta">Residual (%)</span>
            <input form={formId} inputMode="decimal" className="monto" value={b.residual} onChange={(e) => cambiar({ residual: e.target.value })} required />
          </label>
        </td>
        <td className="numero">
          <div className="acciones-fila">
            <button type="button" className="boton fantasma chico" onClick={alCancelar}>Cancelar</button>
            <button form={formId} className="boton primario chico" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
          </div>
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={5}><Aviso tipo="error">{error}</Aviso></td>
        </tr>
      )}
    </>
  );
}
