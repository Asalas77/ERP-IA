import { createContext, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AxiosError } from 'axios';
import { api } from '../api';
import { useAuth } from '../auth';
import { fechaHora, plural } from '../formato';
import { Aviso } from './Campos';
import Modal from './Modal';

/** Una ficha que se puede editar entre varios: `version` cambia cada vez que alguien la guarda. */
export interface ConVersion {
  version?: string;
}
type Dato = string | number | boolean | null | undefined;
/** Algo que se elige: calza por su id, aunque entre medio le hayan cambiado el nombre. */
interface Elegido {
  id: string;
  nombre?: string | null;
}
type Item = string | number;
/** Una lista calza si tiene lo mismo, en cualquier orden. */
type Valor = Dato | Elegido | Item[];

/** Un dato de la ficha, para saber quién lo cambió: se compara cómo se abrió, cómo está guardado y cómo quedó en el formulario. */
export interface CampoFicha<F> {
  dato: string;
  en(ficha: F): Valor;
  mio: Valor;
  /**
   * Con qué nombres viaja en el cuerpo («entrega.comuna», si va dentro de otro). Los datos que comparten una clave no tienen
   * sentido por separado (el tipo de una promoción y su porcentaje): si se cambió uno, van todos los propios.
   */
  claves?: string[];
  /**
   * Una lista en que cada elemento vale por sí solo (permisos, códigos de barra). `en` y `mio` llevan lo mismo que viaja en su
   * única clave, y lo de las dos personas se combina uno por uno. Sin esto, una lista es un solo dato: va entera.
   */
  conjunto?: {
    nombre?(x: Item): string;
    /** Qué quiere decir vacía, si es «todos»: ahí marcar uno restringe en vez de sumar, y combinar cambiaría el sentido. */
    vacio?: string;
  };
}

export interface Edicion<F extends ConVersion> {
  /** Con su artículo: «este producto», «esta lista de precios». */
  que: string;
  metodo: 'patch' | 'put' | 'post';
  ruta: string;
  cuerpo: object;
  /** La ficha tal como se abrió, no como esté ahora: de ella salen la versión que se envía y qué cambió cada persona. */
  abierta: F;
  /** Entre todos nombran cada clave del cuerpo: lo que no se nombra se guarda siempre como lo dejó esta persona. */
  campos: CampoFicha<F>[];
  /** Para una ruta que exige la ficha entera: el cuerpo que la deja como está. Sin esto se envía solo lo que cambió esta persona. */
  completo?(actual: F): object;
  /** Agrega a la ficha vigente lo que falte para compararla. */
  preparar?(actual: F): Promise<F>;
  /** Por qué no queda nada con qué juntar lo propio, que entonces se guarda entero (una receta que se desactivó). */
  sinBase?(actual: F): string | null;
  /** Por qué ya no se puede guardar lo propio (un pedido que dejó de ser borrador). */
  impedimento?(actual: F): string | null;
  /** No es guardar sino actuar sobre lo que se vio (confirmar un pedido): dice qué no se hizo, y no se puede insistir a ciegas. */
  soloVer?: string;
  nota?: string;
}

export type ResultadoEdicion<R> =
  /** `encima`: alguien la había cambiado y se juntó lo de los dos. El formulario ya no muestra lo guardado: hay que rehacerlo. */
  | { fin: 'guardada'; datos: R; encima: boolean }
  /** Prefirió ver lo nuevo: hay que rehacer el formulario con la ficha vigente, y `aviso` lo dice. */
  | { fin: 'descartada'; aviso: AvisoFicha }
  /** Sigue editando: no se guardó nada. */
  | { fin: 'pendiente' };

type Guardar = <F extends ConVersion, R = F>(e: Edicion<F>) => Promise<ResultadoEdicion<R>>;

interface Conflicto {
  codigo?: string;
  por?: string | null;
  en?: string | null;
  actual?: ConVersion;
}
interface Diferencia {
  dato: string;
  /** Qué pasa al guardar lo propio: pisa lo ajeno, se le suma, lo deja como está, o cambia algo que nadie más tocó. */
  efecto: 'reemplaza' | 'combina' | 'conserva' | 'mio';
  esLista: boolean;
  antes: string | null;
  guardado: string | null;
  mio: string | null;
}
type Eleccion = 'seguir' | 'ver' | 'encima';
interface Pregunta {
  que: string;
  por: string | null;
  en: string | null;
  /** null: no se pudieron comparar. */
  diferencias: Diferencia[] | null;
  /** Hay algo propio y se puede guardar. */
  puedeGuardar: boolean;
  hayMio: boolean;
  /** Se guarda todo lo propio, no solo lo que cambió esta persona. */
  entero: boolean;
  avisos: string[];
  soloVer?: string;
  nota?: string;
  resolver(e: Eleccion): void;
}

const esElegido = (v: Valor): v is Elegido => typeof v === 'object' && v !== null && !Array.isArray(v);
const normal = (d: Dato) => (d === undefined || d === '' ? null : typeof d === 'string' ? d.trim() : d);
const enumerar = (xs: Item[]) => (xs.length > 6 ? `${xs.slice(0, 5).join(', ')} y ${xs.length - 5} más` : xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

/** Los de `a` que no están en `b`; los repetidos se cuentan. */
function menos(a: Item[], b: Item[]): Item[] {
  const resto = [...b];
  return a.filter((x) => {
    const i = resto.indexOf(x);
    if (i >= 0) resto.splice(i, 1);
    return i < 0;
  });
}
const lista = (v: Valor): Item[] => (Array.isArray(v) ? v : []);
function iguales(a: Valor, b: Valor): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return !menos(lista(a), lista(b)).length && !menos(lista(b), lista(a)).length;
  if (esElegido(a) || esElegido(b)) return (esElegido(a) ? a.id : null) === (esElegido(b) ? b.id : null);
  return normal(a) === normal(b);
}

/** Cómo se lee un valor; null si está vacío. De una lista se dice solo en qué se distingue de la otra. */
function enTexto(v: Valor, contra: Valor, conjunto?: CampoFicha<unknown>['conjunto']): string | null {
  if (Array.isArray(v) || Array.isArray(contra)) {
    const nombres = (xs: Item[]) => xs.map((x) => conjunto?.nombre?.(x) ?? x);
    const [tiene, falta] = [nombres(menos(lista(v), lista(contra))), nombres(menos(lista(contra), lista(v)))];
    if (conjunto?.vacio && (!lista(v).length || !lista(contra).length)) return tiene.length ? `Solo ${enumerar(tiene)}` : conjunto.vacio;
    return tiene.length ? `Con ${enumerar(tiene)}` : falta.length ? `Sin ${enumerar(falta)}` : null;
  }
  if (esElegido(v)) return v.nombre ?? 'Otro';
  const d = normal(v as Dato);
  return typeof d === 'boolean' ? (d ? 'Sí' : 'No') : typeof d === 'number' ? d.toLocaleString('es-CL', { maximumFractionDigits: 6 }) : d;
}

/** Los datos que cambió esta persona: ya no están como cuando abrió la ficha. */
function propios<F extends ConVersion>(e: Edicion<F>): Set<CampoFicha<F>> {
  const tocados = e.campos.filter((c) => !iguales(c.en(e.abierta), c.mio));
  const claves = new Set(tocados.flatMap((c) => c.claves ?? []));
  return new Set(e.campos.filter((c) => tocados.includes(c) || c.claves?.some((k) => claves.has(k))));
}

/** Un conjunto con lo de los dos: al vigente se le suma lo que marcó esta persona y se le quita lo que desmarcó. null: va el suyo entero. */
function combinar<F extends ConVersion>(e: Edicion<F>, c: CampoFicha<F>, actual: F): Item[] | null {
  if (!c.conjunto) return null;
  const [antes, vigente, mio] = [lista(c.en(e.abierta)), lista(c.en(actual)), lista(c.mio)];
  const quitados = menos(antes, mio);
  const quedan = vigente.filter((x) => !quitados.includes(x));
  const junto = [...quedan, ...menos(menos(mio, antes), quedan)];
  if (c.conjunto.vacio && [antes, vigente, mio, junto].some((xs) => !xs.length)) return null;
  return junto.every((x) => typeof x === 'number') ? junto.sort((a, b) => Number(a) - Number(b)) : junto;
}

/** «Agregas: A, B. Quitas: C.» Con todos sus nombres: en unos permisos, ninguno da lo mismo. */
function cambiosEnTexto(desde: Item[], hasta: Item[], nombre: ((x: Item) => string) | undefined, [agrega, quita]: [string, string]): string | null {
  const parte = (titulo: string, xs: Item[]) => xs.length > 0 && `${titulo}: ${xs.map((x) => nombre?.(x) ?? x).join(', ')}.`;
  return [parte(agrega, menos(hasta, desde)), parte(quita, menos(desde, hasta))].filter(Boolean).join(' ') || null;
}

/** Lo propio sobre la ficha vigente: lo que cambió la otra persona y esta no tocó queda como está. */
function juntar<F extends ConVersion>(e: Edicion<F>, actual: F): object {
  if (e.sinBase?.(actual)) return e.cuerpo;
  const mios = propios(e);
  const ajenas = new Set(e.campos.filter((c) => !mios.has(c)).flatMap((c) => c.claves ?? []));
  const junto: Record<string, any> = { ...e.completo?.(actual) };
  for (const [k, v] of Object.entries(e.cuerpo)) {
    if (ajenas.has(k)) continue;
    const anidado = v && typeof v === 'object' && !Array.isArray(v);
    junto[k] = anidado ? { ...junto[k], ...Object.fromEntries(Object.entries(v).filter(([x]) => !ajenas.has(`${k}.${x}`))) } : v;
  }
  for (const c of mios) if (c.conjunto && c.claves) junto[c.claves[0]] = combinar(e, c, actual) ?? c.mio;
  return junto;
}

async function compararCon<F extends ConVersion>(e: Edicion<F>, vigente: F): Promise<Diferencia[] | null> {
  try {
    const actual = (await e.preparar?.(vigente)) ?? vigente;
    const orden = { reemplaza: 0, combina: 1, conserva: 2, mio: 3 };
    const mios = propios(e);
    return e.campos
      .flatMap((c): Diferencia[] => {
        const [antes, guardado] = [c.en(e.abierta), c.en(actual)];
        const ajeno = !iguales(antes, guardado);
        const junto = mios.has(c) ? combinar(e, c, actual) : null;
        // Lo que marcó o desmarcó puede estar ya hecho por la otra persona.
        const mio = mios.has(c) && !(junto && iguales(junto, guardado));
        if (c.conjunto && (junto || !mio)) {
          if (!mio && !ajeno) return [];
          const { nombre, vacio } = c.conjunto;
          const [xs, ys] = [lista(antes), lista(guardado)];
          const suyo = vacio && !(xs.length && ys.length) ? enTexto(guardado, antes, c.conjunto) : cambiosEnTexto(xs, ys, nombre, ['Agregado', 'Quitado']);
          return [{
            dato: c.dato, efecto: !mio ? 'conserva' : ajeno ? 'combina' : 'mio', esLista: true, antes: enTexto(antes, guardado, c.conjunto),
            guardado: ajeno ? suyo : 'Sin cambios', mio: mio ? cambiosEnTexto(xs, lista(c.mio), nombre, ['Agregas', 'Quitas']) : null,
          }];
        }
        if (mio ? iguales(guardado, c.mio) : !ajeno) return [];
        return [{
          dato: c.dato, efecto: !mio ? 'conserva' : ajeno ? 'reemplaza' : 'mio', esLista: Array.isArray(c.mio),
          antes: enTexto(antes, guardado, c.conjunto), guardado: enTexto(guardado, mio ? c.mio : antes, c.conjunto), mio: enTexto(c.mio, guardado, c.conjunto),
        }];
      })
      .sort((a, b) => orden[a.efecto] - orden[b.efecto]);
  } catch {
    return null;
  }
}

const Contexto = createContext<Guardar>(null!);

/**
 * Guarda una ficha avisando si otra persona la cambió mientras tanto. Envía la versión que se abrió; si ya no es la
 * vigente, muestra quién la cambió, qué se conserva y qué se reemplaza, y deja elegir. Los demás errores se lanzan, como siempre.
 */
export const useGuardarFicha = () => useContext(Contexto);

export function ProveedorEdicion({ children }: { children: ReactNode }) {
  const [pregunta, setPregunta] = useState<Pregunta | null>(null);
  const guardar = useMemo<Guardar>(() => async <F extends ConVersion, R = F>(e: Edicion<F>): Promise<ResultadoEdicion<R>> => {
    const boton = document.activeElement as HTMLElement | null;
    let version = e.abierta.version;
    let cuerpo = e.cuerpo;
    let preguntado = false;
    try {
      for (;;) {
        try {
          const { data } = await api.request<R>({ method: e.metodo, url: e.ruta, data: cuerpo, headers: version ? { 'If-Match': version } : {} });
          return { fin: 'guardada', datos: data, encima: preguntado };
        } catch (err) {
          const c = (err as AxiosError<Conflicto>).response?.data;
          if (c?.codigo !== 'editado_por_otro' || !c.actual) throw err;
          const actual = c.actual as F;
          const [sinBase, impedimento] = [e.sinBase?.(actual) ?? null, e.impedimento?.(actual) ?? null];
          // Sin nada con qué comparar, basta con decir por qué.
          const diferencias = sinBase ? [] : await compararCon(e, actual);
          const hayMio = !!sinBase || propios(e).size > 0;
          const eleccion = await new Promise<Eleccion>((resolver) =>
            setPregunta({
              que: e.que, por: c.por ?? null, en: c.en ?? null, diferencias, hayMio, puedeGuardar: hayMio && !impedimento && !e.soloVer, entero: !!sinBase,
              avisos: [impedimento, sinBase].filter((x): x is string => !!x), soloVer: e.soloVer, nota: e.nota, resolver,
            }));
          setPregunta(null);
          if (eleccion === 'ver') return { fin: 'descartada', aviso: hayMio && !e.soloVer ? DESCARTADA : VIGENTE };
          preguntado = true;
          if (eleccion === 'seguir') return { fin: 'pendiente' };
          // Si alguien la vuelve a cambiar antes de que llegue lo propio, se compara y se pregunta otra vez.
          version = actual.version;
          cuerpo = juntar(e, actual);
        }
      }
    } finally {
      // Mientras se guardaba, el botón estuvo deshabilitado y perdió el foco: se le devuelve cuando la página lo reactiva.
      if (preguntado) setTimeout(() => boton?.isConnected && document.activeElement === document.body && boton.focus(), 80);
    }
  }, []);
  return (
    <Contexto.Provider value={guardar}>
      {children}
      {pregunta && <DialogoConflicto pregunta={pregunta} />}
    </Contexto.Provider>
  );
}

function DialogoConflicto({ pregunta: p }: { pregunta: Pregunta }) {
  const { yo } = useAuth();
  const idTexto = useId();
  const propio = !!p.por && p.por === yo?.usuario.nombre;
  const cuando = p.en ? ` el ${fechaHora(p.en)}` : '';
  // Sin nada propio que guardar, basta con lo que cambió la otra persona.
  const filas = p.diferencias?.filter((d) => p.puedeGuardar || d.efecto !== 'mio');
  const cuantos = (efecto: Diferencia['efecto']) => filas?.filter((d) => d.efecto === efecto).length ?? 0;
  const [reemplaza, conserva] = [cuantos('reemplaza'), cuantos('conserva') + cuantos('combina')];
  return (
    <Modal titulo={propio ? `Ya cambiaste ${p.que} en otra ventana` : `Otra persona cambió ${p.que}`} alCerrar={() => p.resolver('seguir')} descripcion={idTexto} ancho>
      <div id={idTexto} className="formulario">
        <p>
          {propio ? `Guardaste otros cambios${cuando}, desde otra ventana o equipo.` : `${p.por ?? 'Alguien'} guardó sus cambios${cuando}, mientras tú ${p.hayMio ? 'editabas' : 'tenías esto abierto'}.`}{' '}
          <strong>{p.soloVer ?? (p.hayMio ? 'Lo que escribiste aquí todavía no se guarda.' : 'Tú no has cambiado nada.')}</strong>
        </p>
        {p.avisos.map((a) => <Aviso key={a} tipo="practica">{a}</Aviso>)}
        {p.diferencias === null && <p className="tenue">No pudimos comparar los datos. Si no estás seguro, revisa lo nuevo antes de guardar.</p>}
        {filas?.length === 0 && !p.avisos.length && <p className="tenue">{p.puedeGuardar ? 'Los datos de este formulario ya coinciden con lo guardado.' : 'Cambió algo que no se ve en este formulario.'}</p>}
      </div>
      {!!filas?.length && (
        <div className="tabla-desplazable diferencias-ficha" role="region" aria-label="Qué cambió" tabIndex={0}>
          <table className="tabla compacta">
            <caption className="visualmente-oculto">{p.puedeGuardar ? 'Qué se reemplaza y qué se conserva si guardas lo tuyo' : 'Qué cambió desde que lo abriste'}</caption>
            <thead>
              <tr><th scope="col">Dato</th><th scope="col">{p.puedeGuardar ? 'Guardado ahora' : 'Como lo viste'}</th><th scope="col">{p.puedeGuardar ? 'Si guardas lo tuyo' : 'Guardado ahora'}</th></tr>
            </thead>
            <tbody>
              {filas.map((d, i) => (
                <tr key={i}>
                  <th scope="row">{d.dato}</th>
                  {p.puedeGuardar ? (
                    <>
                      <td><Texto valor={d.guardado} /></td>
                      <td>
                        {d.efecto === 'conserva' ? 'Se conserva' : <Texto valor={d.mio} />}
                        {d.efecto === 'mio' && <small className="tenue">Tu cambio</small>}
                        {d.efecto === 'combina' && <small className="tenue">Se combina con lo guardado</small>}
                        {d.efecto === 'reemplaza' && <small className="diferencia-reemplaza">{d.esLista ? 'Reemplaza la lista completa' : 'Reemplaza lo guardado'}</small>}
                      </td>
                    </>
                  ) : <><td><Texto valor={d.antes} /></td><td><Texto valor={d.guardado} /></td></>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {p.puedeGuardar && (
        <p className="tenue chico">
          «Guardar lo mío encima» guarda {p.entero ? 'todo lo que ves en el formulario' : 'solo lo que cambiaste tú'}
          {reemplaza > 0 && `: reemplaza ${plural(reemplaza, 'dato')} que también cambió ${propio ? 'la otra ventana' : 'la otra persona'}`}
          {conserva > 0 && ` y conserva ${propio ? 'lo demás' : reemplaza ? 'el resto de sus cambios' : 'sus cambios'}`}. «Ver lo nuevo» descarta lo que escribiste.
          {p.nota && ` ${p.nota}`}
        </p>
      )}
      {/* «Seguir editando» va primero: el foco parte ahí, y un Enter apurado no descarta ni reemplaza nada. */}
      <div className="acciones">
        <button type="button" className="boton fantasma" onClick={() => p.resolver('seguir')}>Seguir editando</button>
        <button type="button" className={`boton ${p.puedeGuardar ? 'secundario' : 'primario'}`} onClick={() => p.resolver('ver')}>Ver lo nuevo</button>
        {p.puedeGuardar && <button type="button" className="boton primario" onClick={() => p.resolver('encima')}>Guardar lo mío encima</button>}
      </div>
    </Modal>
  );
}

const Texto = ({ valor }: { valor: string | null }) => (valor === null ? <span className="tenue">Vacío</span> : <span>{valor}</span>);

/** Por qué un formulario se volvió a armar con lo guardado. */
export interface AvisoFicha {
  tono: 'info' | 'exito';
  texto: string;
}
const VIGENTE: AvisoFicha = { tono: 'info', texto: 'Esto es lo que está guardado ahora.' };
const DESCARTADA: AvisoFicha = { tono: 'info', texto: `${VIGENTE.texto} Lo que habías escrito se descartó.` };
export const JUNTADA: AvisoFicha = { tono: 'exito', texto: 'Se guardó lo que cambiaste tú y se conservó lo demás que ya estaba. Así quedó.' };

/** Para volver a armar un formulario con lo guardado: `vuelta` va en su `key` y `aviso` dice por qué. */
export function useRehacer() {
  const [estado, setEstado] = useState<{ vuelta: number; aviso: AvisoFicha | null }>({ vuelta: 0, aviso: null });
  return { ...estado, rehacer: (aviso: AvisoFicha | null) => setEstado((e) => ({ vuelta: e.vuelta + 1, aviso })) };
}

/** Arriba del formulario que se volvió a armar. Recibe el foco: el botón que se presionó ya no existe. */
export function FichaRecargada({ aviso }: { aviso: AvisoFicha }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return <div ref={ref} tabIndex={-1} role="status" className={`aviso aviso-${aviso.tono}`}>{aviso.texto}</div>;
}
