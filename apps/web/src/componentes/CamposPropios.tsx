import { type FormEvent, type MutableRefObject, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaDia } from '../formato';
import { Aviso, Campo } from './Campos';

type Valor = string | number | boolean | null;
interface CampoConValor {
  id: string;
  nombre: string;
  tipo: 'texto' | 'numero' | 'fecha' | 'si_no' | 'lista';
  ayuda: string | null;
  opciones: string[];
  valor: Valor;
}

/** Con qué permiso se llenan en cada ficha: los mismos que revisa la API. */
const EDITAR = {
  contrato: 'contratos.gestionar', producto: 'productos.editar', cliente: 'clientes.editar', proveedor: 'compras.editar', pedido: 'pedidos.crear', orden_compra: 'compras.editar', activo: 'activos.gestionar',
};

const enTexto = (v: Valor) => (v === null ? '' : String(v));
const leer = (c: CampoConValor, t: string): Valor => (t.trim() === '' ? null : c.tipo === 'numero' ? Number(t) : c.tipo === 'si_no' ? t === 'true' : t.trim());

/** Para una ficha que se cierra al guardarla: si quedan datos adicionales sin guardar, no se cierra y lo dice. */
export function useCierreConCampos(cerrar: () => void) {
  const pendientes = useRef(false);
  const [avisos, setAvisos] = useState(0);
  return { campos: { pendientes, avisos }, alGuardarFicha: () => (pendientes.current ? setAvisos((n) => n + 1) : cerrar()) };
}

interface Props {
  entidad: keyof typeof EDITAR;
  id: string;
  /** Queda en verdadero mientras hay algo escrito sin guardar. */
  pendientes?: MutableRefObject<boolean>;
  /** Cuántas veces se guardó la ficha dejando estos datos sin guardar. */
  avisos?: number;
}

/** Los datos que la empresa agregó a esta ficha. Se guardan aparte del resto; si no hay ninguno, no aparece nada. */
export default function CamposPropios({ entidad, id, pendientes, avisos = 0 }: Props) {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const clave = ['campos-propios', entidad, id];
  const campos = useQuery({ queryKey: clave, queryFn: async () => (await api.get<CampoConValor[]>('/campos-propios/valores', { params: { entidad, entidadId: id } })).data });
  /** Solo lo que se ha tocado: lo demás sigue mostrando lo guardado. */
  const [escrito, setEscrito] = useState<Record<string, string>>({});
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(false);

  const cambios = campos.data?.filter((c) => c.id in escrito && leer(c, escrito[c.id]) !== c.valor) ?? [];
  const formulario = useRef<HTMLFormElement>(null);
  const hayCambios = cambios.length > 0;
  useEffect(() => {
    if (!pendientes) return;
    pendientes.current = hayCambios;
    return () => { pendientes.current = false; };
  }, [pendientes, hayCambios]);
  useEffect(() => {
    if (avisos) formulario.current?.scrollIntoView({ block: 'center' });
  }, [avisos]);

  if (campos.error) return <Aviso tipo="error">No se pudieron cargar los datos adicionales: {mensajeError(campos.error)}</Aviso>;
  if (!campos.data?.length) return null;

  if (!puede(EDITAR[entidad])) {
    const llenos = campos.data.filter((c) => c.valor !== null);
    return llenos.length === 0 ? null : (
      <section className="tarjeta">
        <h2>Datos adicionales</h2>
        <dl className="campos-propios">{llenos.map((c) => <div key={c.id}><dt>{c.nombre}</dt><dd>{mostrar(c)}</dd></div>)}</dl>
      </section>
    );
  }

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setErrores({});
    setGuardando(true);
    try {
      const { data } = await api.put<CampoConValor[]>('/campos-propios/valores', { entidad, entidadId: id, valores: Object.fromEntries(cambios.map((c) => [c.id, leer(c, escrito[c.id])])) });
      qc.setQueryData(clave, data);
      setEscrito({});
      setGuardado(true);
    } catch (err) {
      const deCampos = erroresDeCampos(err);
      setErrores(deCampos);
      if (!campos.data.some((c) => deCampos[c.id])) setError(mensajeError(err));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <form ref={formulario} className="tarjeta no-imprimir" onSubmit={guardar} aria-label="Datos adicionales">
      <h2>Datos adicionales</h2>
      <div className="rejilla-2">
        {campos.data.map((c) => {
          const valor = escrito[c.id] ?? enTexto(c.valor);
          const cambiar = (t: string) => {
            setGuardado(false);
            setEscrito((x) => ({ ...x, [c.id]: t }));
          };
          if (c.tipo === 'si_no' || c.tipo === 'lista') {
            const opciones: [string, string][] = c.tipo === 'si_no' ? [['true', 'Sí'], ['false', 'No']] : c.opciones.map((o) => [o, o]);
            const idCampo = `campo-${c.id}`;
            const nota = errores[c.id] ?? c.ayuda;
            return (
              <div className="campo" key={c.id}>
                <label htmlFor={idCampo}>{c.nombre}</label>
                <select id={idCampo} value={valor} onChange={(e) => cambiar(e.target.value)} aria-invalid={errores[c.id] ? true : undefined} aria-describedby={nota ? `${idCampo}-ayuda` : undefined}>
                  <option value="">Sin dato</option>
                  {opciones.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
                {nota && <small id={`${idCampo}-ayuda`} className={errores[c.id] ? 'campo-error' : 'campo-ayuda'}>{nota}</small>}
              </div>
            );
          }
          return (
            <Campo
              key={c.id} etiqueta={c.nombre} valor={valor} alCambiar={cambiar} error={errores[c.id]} ayuda={c.ayuda ?? undefined} maxLength={200}
              type={c.tipo === 'fecha' ? 'date' : c.tipo === 'numero' ? 'number' : 'text'} step={c.tipo === 'numero' ? 'any' : undefined}
            />
          );
        })}
      </div>
      {avisos > 0 && hayCambios && <Aviso>Lo demás ya se guardó. Falta guardar estos datos.</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {guardado && <span className="tenue chico" role="status">Datos guardados</span>}
        <button className="boton secundario" disabled={guardando || !cambios.length}>{guardando ? 'Guardando…' : 'Guardar datos adicionales'}</button>
      </div>
    </form>
  );
}

function mostrar(c: CampoConValor): string {
  if (c.tipo === 'si_no') return c.valor ? 'Sí' : 'No';
  if (c.tipo === 'fecha') return fechaDia(String(c.valor));
  return typeof c.valor === 'number' ? c.valor.toLocaleString('es-CL', { maximumFractionDigits: 6 }) : String(c.valor);
}
