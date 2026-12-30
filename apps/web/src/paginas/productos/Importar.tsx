import { ChangeEvent, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  aplicarPlan, CAMPOS_IMPORTACION, letraColumna, parsearCsv, proponerPlan, type CeldaPlanilla, type PlanPlanilla, type UnidadPlanilla,
} from '@erpia/dominio';
import { textoTasa, useTasaIva } from '../../impuestos';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { useAccesoSucursales, useSucursales } from '../../sucursales';

interface Resultado {
  soloValidar: boolean;
  creados: number;
  actualizados: number;
  omitidos: number;
  errores: { indice: number; mensaje: string }[];
  avisos: { indice: number; mensaje: string }[];
}

const MAXIMO = 5000;
/** Lo que se le muestra a la IA: basta para entender la planilla. */
const FILAS_IA = 40;
const COLUMNAS_IA = 60;

interface Hoja {
  nombre: string;
  filas: CeldaPlanilla[][];
}

/** Excel en Chile suele guardar los CSV en Windows-1252: si no es UTF-8 válido, se lee así. */
async function leerTexto(archivo: File): Promise<string> {
  const bytes = await archivo.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Las hojas de un Excel, o un CSV como una sola, con todas sus filas. */
async function leerArchivo(archivo: File): Promise<Hoja[]> {
  if (/\.(csv|txt)$/i.test(archivo.name)) return [{ nombre: archivo.name, filas: parsearCsv(await leerTexto(archivo), true) }];
  if (!/\.xlsx$/i.test(archivo.name)) throw new Error('Ese formato no se puede leer. Ábrelo en Excel y guárdalo como .xlsx o CSV');
  const { default: leerExcel } = await import('read-excel-file/browser');
  let hojas;
  try {
    hojas = await leerExcel(archivo);
  } catch {
    throw new Error('No pudimos leer el Excel: puede estar dañado o protegido con clave');
  }
  return hojas.map((h) => ({
    nombre: h.sheet,
    filas: (h.data as unknown[][]).map((fila) => fila.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : ((c as CeldaPlanilla) ?? null)))),
  }));
}

export default function Importar() {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const tasaIva = useTasaIva();
  const { limitado } = useAccesoSucursales();
  const activas = useSucursales().data?.filter((s) => s.activa) ?? [];
  const ia = useQuery({
    queryKey: ['asistente', 'estado'], enabled: puede('asistente.usar'),
    queryFn: async () => (await api.get<{ disponible: boolean; activo: boolean; puedeUsar: boolean; agotado: boolean }>('/asistente/estado')).data,
  });
  const [archivo, setArchivo] = useState<string>('');
  const [hojas, setHojas] = useState<Hoja[]>([]);
  const [hoja, setHoja] = useState(0);
  const [plan, setPlan] = useState<PlanPlanilla | null>(null);
  const [notas, setNotas] = useState<string[] | null>(null);
  const [sucursalElegida, setSucursalId] = useState('');
  // Sin elegir, el stock entra en la principal; a quien no la tiene a cargo, en la primera de las suyas.
  const sucursalId = sucursalElegida || (limitado ? activas[0]?.id ?? '' : '');
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [error, setError] = useState('');
  const [errorIa, setErrorIa] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [leyendo, setLeyendo] = useState(false);
  /** Cambia con cada archivo u hoja: la respuesta de la IA para la anterior no debe pisar la nueva. */
  const vuelta = useRef(0);

  const abrirHoja = (todas: Hoja[], i: number) => {
    vuelta.current++;
    setHoja(i);
    setPlan(proponerPlan(todas[i].filas));
    setNotas(null);
    setErrorIa('');
    setLeyendo(false);
    setResultado(null);
  };
  const cambiarPlan = (cambio: Partial<PlanPlanilla>) => {
    setPlan((p) => p && { ...p, ...cambio });
    setResultado(null);
  };

  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    setResultado(null);
    try {
      const todas = (await leerArchivo(f)).filter((h) => h.filas.some((fila) => fila.some((c) => String(c ?? '').trim())));
      if (!todas.length) throw new Error('El archivo está vacío');
      // Parte por la hoja con más datos: la primera suele ser una portada.
      const mayor = todas.reduce((m, h, i) => (h.filas.length > todas[m].filas.length ? i : m), 0);
      setArchivo(f.name);
      setHojas(todas);
      abrirHoja(todas, mayor);
    } catch (err) {
      setArchivo('');
      setHojas([]);
      setPlan(null);
      setError(err instanceof Error ? err.message : 'No pudimos leer el archivo');
    }
  };

  const crudas = useMemo(() => hojas[hoja]?.filas ?? [], [hojas, hoja]);
  const leido = useMemo(() => (plan ? aplicarPlan(crudas, plan, tasaIva) : null), [crudas, plan, tasaIva]);
  const filas = useMemo(() => leido?.filas.map((f) => f.datos) ?? [], [leido]);
  const columnas = plan?.columnas ?? {};
  const cabeza = plan && plan.encabezado !== null ? crudas[plan.encabezado] : [];
  const ancho = useMemo(() => crudas.reduce((n, f) => Math.max(n, f.length), 0), [crudas]);
  /** «C · Precio», o un ejemplo de lo que trae si no tiene encabezado. */
  const nombreColumna = (i: number) => {
    const ejemplo = String(cabeza[i] ?? '').trim() || String(crudas.slice((plan?.encabezado ?? -1) + 1).find((f) => String(f[i] ?? '').trim())?.[i] ?? '').trim();
    return `${letraColumna(i)}${ejemplo ? ` · ${ejemplo.slice(0, 40)}` : ''}`;
  };
  const visibles = CAMPOS_IMPORTACION.filter((c) => columnas[c.campo] !== undefined || (c.campo === 'categoria' && plan?.categoriaEnTitulos));
  const faltan = CAMPOS_IMPORTACION.filter((c) => c.obligatorio && columnas[c.campo] === undefined && !(c.campo === 'precio' && (columnas.sku !== undefined || columnas.codigoBarras !== undefined)));
  /** Las que faltan por decir y las ya dichas a mano o por la IA que sí aparecen en la planilla. */
  const unidadesPorDecir = useMemo(() => (plan ? aplicarPlan(crudas, { ...plan, unidades: {} }, tasaIva).unidadesDesconocidas.slice(0, 30) : []), [crudas, plan, tasaIva]);
  const sobran = filas.length > MAXIMO;
  const iaLista = !!ia.data?.disponible && ia.data.activo && ia.data.puedeUsar && !ia.data.agotado;

  const preguntarIa = async () => {
    const esta = vuelta.current;
    setLeyendo(true);
    setErrorIa('');
    try {
      const muestra = crudas.slice(0, FILAS_IA).map((f) => f.slice(0, COLUMNAS_IA).map((c) => (typeof c === 'string' ? c.slice(0, 100) : c)));
      const { data } = await api.post<PlanPlanilla & { notas: string[] }>('/asistente/planilla', { filas: muestra });
      if (esta !== vuelta.current) return;
      const { notas: dichas, ...nuevo } = data;
      cambiarPlan(nuevo);
      setNotas(dichas);
    } catch (err) {
      if (esta === vuelta.current) setErrorIa(mensajeError(err));
    } finally {
      if (esta === vuelta.current) setLeyendo(false);
    }
  };

  const enviar = async (soloValidar: boolean) => {
    setOcupado(true);
    setError('');
    try {
      const { data } = await api.post<Resultado>('/productos/importar', { filas, soloValidar, ...(sucursalId ? { sucursalId } : {}) });
      setResultado(data);
      if (!soloValidar) await Promise.all([qc.invalidateQueries({ queryKey: ['productos'] }), qc.invalidateQueries({ queryKey: ['categorias'] })]);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos procesar la planilla'));
    } finally {
      setOcupado(false);
    }
  };

  const filaDelArchivo = (indice: number) => leido!.filas[indice].origen + 1;

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/productos">Productos</Link></p>
        <h1>Importar productos</h1>
        <p className="tenue">Sube un Excel (.xlsx) o un CSV, también la lista de un proveedor o lo que exporta otro sistema. Cada producto se busca por su código interno o, si no trae, por su código de barras: si ya existe se actualiza y si no, se crea.</p>
      </header>

      <section className="tarjeta">
        <h2>1. Elige el archivo</h2>
        <label className="zona-archivo">
          <input type="file" accept=".xlsx,.csv,.txt" onChange={elegir} />
          <strong>{archivo || 'Elegir archivo'}</strong>
          <span className="tenue chico">{archivo ? `${filas.length.toLocaleString('es-CL')} productos` : `Excel o CSV, hasta ${MAXIMO.toLocaleString('es-CL')} productos`}</span>
        </label>
        {error && <Aviso tipo="error">{error}</Aviso>}
      </section>

      {plan && (
        <section className="tarjeta">
          <h2>2. Revisa cómo se leyó</h2>
          <p className="tenue chico">Lo deducimos de los encabezados y de lo que trae cada columna. Corrige lo que no corresponda.</p>
          {iaLista && (
            <div className="planilla-ia">
              <button type="button" className="boton secundario" disabled={leyendo || ocupado} onClick={() => void preguntarIa()}>{leyendo ? 'Leyendo la planilla…' : 'Pedirle a la IA que la lea'}</button>
              <span className="tenue chico">Sirve si las columnas quedaron mal. Le envía las primeras {Math.min(FILAS_IA, crudas.length)} filas del archivo.</span>
            </div>
          )}
          {errorIa && <Aviso tipo="error">{errorIa}</Aviso>}
          {notas && <Aviso>La IA propuso esta lectura: revísala antes de importar.{notas.length > 0 && <ul className="lista-errores">{notas.map((n) => <li key={n}>{n}</li>)}</ul>}</Aviso>}
          <div className="rejilla-2">
            {hojas.length > 1 && (
              <div className="campo">
                <label htmlFor="hoja-imp">Hoja</label>
                <select id="hoja-imp" value={hoja} onChange={(e) => abrirHoja(hojas, Number(e.target.value))}>
                  {hojas.map((h, i) => <option key={i} value={i}>{h.nombre}</option>)}
                </select>
              </div>
            )}
            <div className="campo">
              <label htmlFor="enc-imp">Los nombres de las columnas están en</label>
              <select id="enc-imp" value={plan.encabezado ?? ''} onChange={(e) => { setPlan(proponerPlan(crudas, e.target.value === '' ? null : Number(e.target.value))); setNotas(null); setResultado(null); }}>
                <option value="">No trae nombres</option>
                {crudas.slice(0, 40).map((f, i) => {
                  const texto = f.map((c) => String(c ?? '').trim()).filter(Boolean).join(', ');
                  return texto || i === plan.encabezado ? <option key={i} value={i}>Fila {i + 1}: {texto.slice(0, 60)}</option> : null;
                })}
              </select>
            </div>
          </div>
          <div className="rejilla-2">
            {CAMPOS_IMPORTACION.map((c) => (
              <div className="campo" key={c.campo}>
                <label htmlFor={`col-${c.campo}`}>{c.campo === 'precio' && plan.preciosNetos ? 'Precio de venta (sin IVA)' : c.etiqueta}{c.obligatorio ? ' *' : ''}</label>
                <select id={`col-${c.campo}`} value={columnas[c.campo] ?? ''} onChange={(e) => cambiarPlan({ columnas: { ...columnas, [c.campo]: e.target.value === '' ? undefined : Number(e.target.value) } })}>
                  <option value="">{c.campo === 'categoria' && plan.categoriaEnTitulos ? 'De los títulos' : 'No importar'}</option>
                  {Array.from({ length: ancho }, (_, i) => <option key={i} value={i}>{nombreColumna(i)}</option>)}
                </select>
              </div>
            ))}
            {columnas.stock !== undefined && activas.length > 1 && (
              <div className="campo">
                <label htmlFor="suc-imp">Sucursal del stock inicial</label>
                <select id="suc-imp" value={sucursalId} onChange={(e) => { setSucursalId(e.target.value); setResultado(null); }}>
                  {!limitado && <option value="">{activas[0].nombre} (principal)</option>}
                  {activas.slice(limitado ? 0 : 1).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              </div>
            )}
          </div>
          <label className="casilla"><input type="checkbox" checked={plan.preciosNetos} onChange={(e) => cambiarPlan({ preciosNetos: e.target.checked })} /> <span>Los precios de venta vienen sin IVA: sumarles el {textoTasa(tasaIva)}</span></label>
          <label className="casilla"><input type="checkbox" checked={plan.categoriaEnTitulos} onChange={(e) => cambiarPlan({ categoriaEnTitulos: e.target.checked })} /> <span>Una fila con un solo texto es la categoría de los productos que siguen</span></label>
          {unidadesPorDecir.length > 0 && (
            <fieldset className="sin-borde planilla-unidades">
              <legend>¿Cómo se vende lo que dice…?</legend>
              <div className="rejilla-2">
                {unidadesPorDecir.map((u) => (
                  <div className="campo" key={u}>
                    <label htmlFor={`uni-${u}`}>{u}</label>
                    <select
                      id={`uni-${u}`} value={plan.unidades[u] ?? ''}
                      onChange={(e) => {
                        const { [u]: _, ...resto } = plan.unidades;
                        cambiarPlan({ unidades: e.target.value ? { ...resto, [u]: e.target.value as UnidadPlanilla } : resto });
                      }}
                    >
                      <option value="">Elige…</option>
                      <option value="UN">Por unidad</option>
                      <option value="KG">Por kilo</option>
                      <option value="MT">Por metro</option>
                      <option value="LT">Por litro</option>
                    </select>
                  </div>
                ))}
              </div>
            </fieldset>
          )}
          {sobran && <Aviso tipo="error">Trae {filas.length.toLocaleString('es-CL')} productos: el máximo por importación es {MAXIMO.toLocaleString('es-CL')}. Divide el archivo.</Aviso>}
          {faltan.length > 0 && <Aviso tipo="error">Falta elegir la columna de: {faltan.map((c) => c.etiqueta).join(', ')}</Aviso>}

          <div className="tabla-desplazable">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th scope="col">Fila</th>
                  {visibles.map((c) => <th scope="col" key={c.campo}>{c.etiqueta}</th>)}
                </tr>
              </thead>
              <tbody>
                {filas.slice(0, 5).map((f, i) => (
                  <tr key={i}>
                    <td className="tenue">{filaDelArchivo(i)}</td>
                    {visibles.map((c) => <td key={c.campo}>{String(f[c.campo] ?? '')}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="tenue chico">{filas.length > 5 ? `Vista previa de los primeros 5 de ${filas.length.toLocaleString('es-CL')} productos.` : 'Así se leyeron.'}{leido!.saltadas > 0 && ` Se saltan ${leido!.saltadas.toLocaleString('es-CL')} filas que no son productos: títulos, encabezados repetidos o totales.`}</p>
          <div className="acciones">
            <button className="boton secundario" disabled={ocupado || leyendo || !filas.length || sobran || faltan.length > 0} onClick={() => enviar(true)}>{ocupado ? 'Revisando…' : 'Revisar sin guardar'}</button>
            <button className="boton primario" disabled={ocupado || leyendo || !filas.length || sobran || faltan.length > 0 || !resultado?.soloValidar} onClick={() => enviar(false)} title={resultado?.soloValidar ? undefined : 'Primero revisa la planilla'}>
              Importar
            </button>
          </div>
        </section>
      )}

      {resultado && (
        <section className="tarjeta">
          <h2>{resultado.soloValidar ? '3. Resultado de la revisión' : 'Importación terminada'}</h2>
          <div className="cifras">
            <div><strong>{resultado.creados.toLocaleString('es-CL')}</strong><span>{resultado.soloValidar ? 'se crearán' : 'creados'}</span></div>
            <div><strong>{resultado.actualizados.toLocaleString('es-CL')}</strong><span>{resultado.soloValidar ? 'se actualizarán' : 'actualizados'}</span></div>
            <div className={resultado.omitidos ? 'con-error' : ''}><strong>{resultado.omitidos.toLocaleString('es-CL')}</strong><span>con errores{resultado.soloValidar ? ' (se omitirán)' : ' (omitidos)'}</span></div>
          </div>
          {resultado.soloValidar && <p className="tenue chico">Todavía no se guardó nada. Si está bien, presiona Importar.</p>}
          {!resultado.soloValidar && <Aviso tipo="exito">Listo. <Link to="/productos">Ver los productos</Link></Aviso>}
          {resultado.errores.length > 0 && (
            <details open={resultado.errores.length <= 20}>
              <summary>Filas con errores ({resultado.omitidos})</summary>
              <ul className="lista-errores">
                {resultado.errores.map((e) => <li key={e.indice}><strong>Fila {filaDelArchivo(e.indice)}:</strong> {e.mensaje}</li>)}
              </ul>
            </details>
          )}
          {resultado.avisos.length > 0 && (
            <details>
              <summary>Avisos ({resultado.avisos.length})</summary>
              <ul className="lista-errores">
                {resultado.avisos.map((a) => <li key={a.indice}><strong>Fila {filaDelArchivo(a.indice)}:</strong> {a.mensaje}</li>)}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
