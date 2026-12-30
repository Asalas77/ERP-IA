import { useEffect, useState, type FormEvent } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoCampana } from '../../componentes/Iconos';
import { fechaDia } from '../../formato';
import Modal from '../../componentes/Modal';
import EditorFiltros from './EditorFiltros';
import FormAlerta from './FormAlerta';
import GraficoReporte from './GraficoReporte';
import TablaReporte from './TablaReporte';
import { definicionInicial, leerDefinicion, paraEjecutar, PERIODOS, type ConjuntoCatalogo, type Definicion, type Periodo, type ReporteGuardado, type Resultado } from './tipos';

const MAX_MEDIDAS = 6;
const MAX_DIMENSIONES = 3;

/**
 * Arma, ejecuta y guarda un reporte. Lo que se está viendo viaja en la dirección (`?d=`): se puede compartir, y al volver
 * de una ficha sigue igual. En un reporte guardado, `d` son los cambios sin guardar.
 */
export default function Reporte() {
  const { id } = useParams();
  const { puede } = useAuth();
  const disena = puede('reportes.disenar');
  const navegar = useNavigate();
  const ubicacion = useLocation();
  const [parametros, setParametros] = useSearchParams();
  const nombreInicial = parametros.get('nombre') ?? '';
  const [abierto, setAbierto] = useState(!id && !nombreInicial);
  const [dialogo, setDialogo] = useState<'guardar' | 'copia' | 'guardar-y-avisar' | 'alerta' | null>((ubicacion.state as { avisar?: boolean } | null)?.avisar ? 'alerta' : null);
  const [aviso, setAviso] = useState('');
  const [errorExportar, setErrorExportar] = useState('');
  const [exportando, setExportando] = useState(false);

  const catalogo = useQuery({ queryKey: ['medida', 'catalogo'], queryFn: async () => (await api.get<ConjuntoCatalogo[]>('/reportes/medida/catalogo')).data });
  const guardado = useQuery({ queryKey: ['medida', 'reporte', id], queryFn: async () => (await api.get<ReporteGuardado>(`/reportes/medida/${id}`)).data, enabled: !!id });
  const enDireccion = leerDefinicion(parametros.get('d'));
  const definicion = enDireccion ?? guardado.data?.definicion ?? null;
  const conjunto = catalogo.data?.find((c) => c.clave === definicion?.conjunto);
  const conCambios = !!enDireccion;
  const nombre = guardado.data?.nombre ?? (nombreInicial || 'Nuevo reporte');

  const cambiar = (cambio: Partial<Definicion>) => {
    if (!definicion) return;
    setAviso('');
    setParametros((p) => { p.set('d', JSON.stringify({ ...definicion, ...cambio })); return p; }, { replace: true });
  };
  const empezar = (c: ConjuntoCatalogo) => setParametros({ d: JSON.stringify(definicionInicial(c)) }, { replace: true });

  /* Se ejecuta tras una pausa corta. La clave es la petición entera, así una respuesta vieja nunca pisa a otra más nueva. */
  const lista = definicion && (id && !guardado.data ? null : paraEjecutar(definicion));
  const peticion = lista ? JSON.stringify(disena ? lista : { periodo: lista.periodo, orden: lista.orden, comparar: lista.comparar ?? null }) : null;
  const [lanzada, setLanzada] = useState(peticion);
  useEffect(() => {
    const espera = setTimeout(() => setLanzada(peticion), lanzada ? 400 : 0);
    return () => clearTimeout(espera);
  }, [peticion, lanzada]);
  const ruta = disena ? '/reportes/medida' : `/reportes/medida/${id}`;
  const resultado = useQuery({
    queryKey: ['medida', 'resultado', ruta, lanzada],
    queryFn: async ({ signal }) => ({ definicion: lista!, resultado: (await api.post<Resultado>(`${ruta}/ejecutar`, JSON.parse(lanzada!), { signal })).data }),
    enabled: !!lanzada && lanzada === peticion,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const actualizando = resultado.isFetching || (!!peticion && peticion !== lanzada);
  const visto = resultado.error ? null : resultado.data;

  const exportar = async () => {
    setErrorExportar('');
    setExportando(true);
    try {
      const { data } = await api.post<Blob>(`${ruta}/exportar`, disena ? { nombre: nombre.slice(0, 80), definicion: lista } : JSON.parse(peticion!), { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const enlace = document.createElement('a');
      enlace.href = url;
      enlace.download = `${nombre}.csv`;
      enlace.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setErrorExportar('No se pudo exportar. Inténtalo de nuevo o acorta el período.');
    } finally {
      setExportando(false);
    }
  };

  const falla = guardado.error ?? catalogo.error;
  if (falla) return <div className="pagina"><Miga /><Aviso tipo="error">{mensajeError(falla)}</Aviso></div>;
  if (!catalogo.data || (id && !guardado.data)) return <div className="pagina"><p className="tenue">Cargando…</p></div>;

  if (!definicion) {
    return (
      <div className="pagina">
        <Miga />
        <header className="pagina-encabezado"><h1>Nuevo reporte</h1><p className="tenue">¿Sobre qué quieres saber?</p></header>
        {catalogo.data.length === 0 && <Aviso>Tu rol no tiene acceso a datos para armar reportes. Pídeselo a quien administra la empresa.</Aviso>}
        <ul className="medida-plantillas">
          {catalogo.data.map((c) => <li key={c.clave}><button type="button" onClick={() => empezar(c)}><strong>{c.nombre}</strong><span className="tenue chico">{c.descripcion}</span></button></li>)}
        </ul>
      </div>
    );
  }
  if (!conjunto) return <div className="pagina"><Miga /><Aviso tipo="error">Tu rol no puede ver los datos de este reporte.</Aviso></div>;

  const r = guardado.data;
  return (
    <div className="pagina pagina-ancha">
      <Miga />
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>{nombre}</h1>
          <p className="tenue">{r?.descripcion ?? conjunto.descripcion}{r && !r.esMio && ` · De ${r.creador}`}</p>
        </div>
        <div className="acciones-linea">
          <button type="button" className="boton secundario" disabled={exportando || !peticion} onClick={() => void exportar()}>{exportando ? 'Exportando…' : 'Exportar a Excel'}</button>
          {disena && (
            <>
              <button type="button" className="boton secundario" onClick={() => setDialogo(id && !conCambios ? 'alerta' : 'guardar-y-avisar')} disabled={!lista}><IconoCampana tam={16} /> Avísame cuando…</button>
              {id && <button type="button" className="boton secundario" disabled={!lista} onClick={() => setDialogo('copia')}>Guardar una copia</button>}
              {(!id || r?.puedeEditar) && <button type="button" className="boton primario" disabled={!lista} onClick={() => setDialogo('guardar')}>Guardar</button>}
            </>
          )}
        </div>
      </header>
      {aviso && <Aviso tipo="exito">{aviso}</Aviso>}
      {errorExportar && <Aviso tipo="error">{errorExportar}</Aviso>}

      <section className="tarjeta filtros medida-barra">
        {conjunto.foto ? <p className="tenue medida-foto">Muestra cómo está hoy.</p> : <SelectorPeriodo definicion={definicion} alCambiar={cambiar} />}
        <div className="espaciador" />
        {id && conCambios && <button type="button" className="boton fantasma chico" onClick={() => setParametros({}, { replace: true })}>Descartar cambios</button>}
        {disena && <button type="button" className="boton secundario chico" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>{abierto ? 'Ocultar el diseño' : 'Cambiar el diseño'}</button>}
      </section>

      <div className={disena && abierto ? 'medida-armador' : undefined}>
        {disena && abierto && <Armador key={definicion.conjunto} catalogo={catalogo.data} conjunto={conjunto} definicion={definicion} alCambiar={cambiar} alEmpezar={empezar} />}
        <section className="tarjeta sin-relleno medida-resultado" aria-busy={actualizando} aria-label="Resultado">
          {resultado.error && !actualizando && <Aviso tipo="error">{mensajeError(resultado.error)}</Aviso>}
          {!lista && <p className="vacio tenue">{definicion.medidas.length ? 'Completa las fechas del período.' : 'Elige al menos una cosa que quieras ver.'}</p>}
          {lista && !visto && actualizando && <p className="vacio tenue">Calculando…</p>}
          {lista && visto && (
            <div className={actualizando ? 'medida-anterior' : undefined}>
              <p className="medida-periodo tenue chico" role="status">
                {conjunto.foto ? `Al ${fechaDia(visto.resultado.periodo.hasta)}` : rango(visto.resultado.periodo)}
                {visto.resultado.anterior && `, contra ${rango(visto.resultado.anterior).toLowerCase()}`}
                {actualizando && ' · Actualizando…'}
              </p>
              {visto.resultado.filas.length === 0 ? (
                <p className="vacio tenue">No hay datos con estas condiciones. Prueba con otro período o quita algún filtro.</p>
              ) : (
                <>
                  <GraficoReporte definicion={visto.definicion} resultado={visto.resultado} />
                  <TablaReporte titulo={nombre} resultado={visto.resultado} orden={definicion.orden} alOrdenar={(orden) => cambiar({ orden })} />
                  {visto.resultado.truncado && (
                    <p className="medida-periodo tenue chico">
                      Se muestran las primeras {visto.definicion.limite} filas; el total sí cuenta todo. {disena ? 'Muestra más filas en el diseño, o exporta para verlas todas.' : 'Exporta para verlas todas.'}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </div>

      {(dialogo === 'guardar' || dialogo === 'copia' || dialogo === 'guardar-y-avisar') && lista && (
        <FormGuardar
          reporte={dialogo !== 'copia' && r?.puedeEditar ? r : undefined}
          inicial={{ nombre: r ? (dialogo === 'copia' || !r.puedeEditar ? `Copia de ${r.nombre}`.slice(0, 80) : r.nombre) : nombreInicial, descripcion: r?.descripcion ?? '', compartido: dialogo !== 'copia' && !!r?.puedeEditar && r.compartido, disponibleApi: dialogo !== 'copia' && !!r?.puedeEditar && r.disponibleApi }}
          definicion={lista}
          alCerrar={() => setDialogo(null)}
          alGuardar={(nuevo) => {
            const avisar = dialogo === 'guardar-y-avisar';
            setDialogo(avisar ? 'alerta' : null);
            setAviso(avisar ? '' : 'Reporte guardado');
            navegar(`/reportes/medida/${nuevo}`, { replace: nuevo === id || !id, state: avisar ? { avisar } : null });
          }}
        />
      )}
      {dialogo === 'alerta' && id && (
        <FormAlerta
          reporteId={id}
          alCerrar={(creada) => {
            setDialogo(null);
            if (creada) setAviso('Alerta creada. Te avisaremos en la campana; la puedes cambiar en «Mis alertas».');
            // Que no se vuelva a abrir al recargar la página.
            if (ubicacion.state) navegar(`${ubicacion.pathname}${ubicacion.search}`, { replace: true, state: null });
          }}
        />
      )}
    </div>
  );
}

const Miga = () => <p className="miga"><Link to="/reportes/medida">Reportes a medida</Link></p>;
const rango = ({ desde, hasta }: { desde: string; hasta: string }) => (desde === hasta ? fechaDia(desde) : `Del ${fechaDia(desde)} al ${fechaDia(hasta)}`);

function SelectorPeriodo({ definicion: { periodo, comparar }, alCambiar }: { definicion: Definicion; alCambiar(c: Partial<Definicion>): void }) {
  const poner = (p: Periodo) => alCambiar({ periodo: p });
  return (
    <>
      <select aria-label="Período" value={periodo.tipo} onChange={(e) => { const tipo = e.target.value as Periodo['tipo']; poner(tipo === 'ultimos_dias' ? { tipo, dias: 30 } : { tipo }); }}>
        {PERIODOS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
      </select>
      {periodo.tipo === 'ultimos_dias' && (
        <label className="medida-dias"><input type="number" aria-label="Cuántos días, contando hoy" min={1} max={1827} value={periodo.dias ?? ''} onChange={(e) => poner({ tipo: 'ultimos_dias', dias: Math.trunc(Number(e.target.value)) || undefined })} /> días</label>
      )}
      {periodo.tipo === 'rango' && (
        <>
          <input type="date" aria-label="Desde" value={periodo.desde ?? ''} max={periodo.hasta} onChange={(e) => poner({ ...periodo, desde: e.target.value || undefined })} />
          <input type="date" aria-label="Hasta" value={periodo.hasta ?? ''} min={periodo.desde} onChange={(e) => poner({ ...periodo, hasta: e.target.value || undefined })} />
        </>
      )}
      <select aria-label="Comparar" value={comparar ?? ''} onChange={(e) => alCambiar({ comparar: (e.target.value || undefined) as Definicion['comparar'] })}>
        <option value="">Sin comparar</option>
        <option value="periodo_anterior">Contra el período anterior</option>
        <option value="anio_anterior">Contra el año anterior</option>
      </select>
    </>
  );
}

/** El diseño del reporte: de qué, qué se ve, agrupado por qué y con qué filtros. */
function Armador({ catalogo, conjunto, definicion: d, alCambiar, alEmpezar }: {
  catalogo: ConjuntoCatalogo[];
  conjunto: ConjuntoCatalogo;
  definicion: Definicion;
  alCambiar(c: Partial<Definicion>): void;
  alEmpezar(c: ConjuntoCatalogo): void;
}) {
  /** Un orden por una agrupación que se quitó ya no vale. */
  const agrupar = (dimensiones: string[]) => {
    const quitada = !!d.orden && conjunto.dimensiones.some((x) => x.clave === d.orden!.campo) && !dimensiones.includes(d.orden.campo);
    // Sin agrupar, no hay filas que elegir por una medida.
    const filtros = dimensiones.length ? d.filtros : d.filtros.filter((f) => !conjunto.medidas.some((m) => m.clave === f.campo));
    alCambiar({ dimensiones, filtros, ...(quitada ? { orden: undefined } : {}) });
  };
  return (
    <section className="tarjeta medida-diseno" aria-label="Diseño del reporte">
      <label className="campo">
        <span>De qué</span>
        <select value={conjunto.clave} onChange={(e) => alEmpezar(catalogo.find((c) => c.clave === e.target.value)!)}>{catalogo.map((c) => <option key={c.clave} value={c.clave}>{c.nombre}</option>)}</select>
        <small className="campo-ayuda">{conjunto.descripcion}</small>
      </label>
      <fieldset className="sin-borde">
        <legend>Qué quieres ver</legend>
        <div className="medida-casillas">
          {conjunto.medidas.map((m) => {
            const marcada = d.medidas.includes(m.clave);
            return (
              <label key={m.clave} className="casilla" title={m.descripcion}>
                <input type="checkbox" checked={marcada} disabled={!marcada && d.medidas.length >= MAX_MEDIDAS} onChange={() => alCambiar({ medidas: marcada ? d.medidas.filter((x) => x !== m.clave) : [...d.medidas, m.clave] })} />
                <span>{m.nombre}<small className="tenue">{m.descripcion}</small></span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="sin-borde">
        <legend>Agrupado por</legend>
        {Array.from({ length: Math.min(d.dimensiones.length + 1, MAX_DIMENSIONES) }, (_, i) => (
          <select key={i} aria-label={i ? `Y también por (${i + 1})` : 'Agrupado por'} value={d.dimensiones[i] ?? ''} onChange={(e) => agrupar(e.target.value ? Object.assign([...d.dimensiones], { [i]: e.target.value }) : d.dimensiones.filter((_x, j) => j !== i))}>
            {d.dimensiones[i] && !conjunto.dimensiones.some((x) => x.clave === d.dimensiones[i]) && <option value={d.dimensiones[i]}>Un dato que no puedes ver</option>}
            <option value="">{i ? 'Nada más' : 'Sin agrupar: solo el total'}</option>
            {conjunto.dimensiones.filter((x) => x.clave === d.dimensiones[i] || !d.dimensiones.includes(x.clave)).map((x) => <option key={x.clave} value={x.clave}>{x.nombre}</option>)}
          </select>
        ))}
      </fieldset>
      <EditorFiltros conjunto={conjunto} definicion={d} alCambiar={(filtros) => alCambiar({ filtros })} />
      <div className="rejilla-2">
        <label className="campo">
          <span>Gráfico</span>
          <select value={d.grafico ?? ''} onChange={(e) => alCambiar({ grafico: (e.target.value || undefined) as Definicion['grafico'] })}>
            <option value="">Automático</option>
            <option value="barras">Barras</option>
            {d.dimensiones.length === 1 && conjunto.dimensiones.find((x) => x.clave === d.dimensiones[0])?.esTiempo && <option value="lineas">Línea</option>}
            <option value="ninguno">Sin gráfico</option>
          </select>
        </label>
        <label className="campo">
          <span>Mostrar hasta</span>
          <select value={d.limite} onChange={(e) => alCambiar({ limite: Number(e.target.value) })}>{[...new Set([10, 20, 50, 100, 200, 500, d.limite])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} filas</option>)}</select>
        </label>
      </div>
    </section>
  );
}

function FormGuardar({ reporte, inicial, definicion, alCerrar, alGuardar }: {
  /** El que se reemplaza; sin él, se crea uno nuevo. */
  reporte?: ReporteGuardado;
  inicial: { nombre: string; descripcion: string; compartido: boolean; disponibleApi: boolean };
  definicion: Definicion;
  alCerrar(): void;
  alGuardar(id: string): void;
}) {
  const qc = useQueryClient();
  const [id] = useState(() => reporte?.id ?? crypto.randomUUID());
  const [f, setF] = useState(inicial);
  const esMio = !reporte || reporte.esMio;
  const [error, setError] = useState<unknown>(null);
  const [enviando, setEnviando] = useState(false);
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setEnviando(true);
    const { disponibleApi, ...resto } = f;
    const cuerpo = { ...resto, descripcion: f.descripcion.trim() || null, definicion, ...(esMio ? { disponibleApi } : {}) };
    try {
      const { data } = reporte ? await api.put<ReporteGuardado>(`/reportes/medida/${id}`, cuerpo) : await api.post<ReporteGuardado>('/reportes/medida', { id, ...cuerpo });
      qc.setQueryData(['medida', 'reporte', id], data);
      await qc.invalidateQueries({ queryKey: ['medida', 'lista'] });
      alGuardar(id);
    } catch (err) {
      setError(err);
      setEnviando(false);
    }
  };
  const campos = erroresDeCampos(error);
  return (
    <Modal titulo={reporte ? 'Guardar los cambios' : 'Guardar el reporte'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <Campo etiqueta="Nombre" required minLength={2} maxLength={80} valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} error={campos.nombre} placeholder="Ej.: Lo que más deja" />
        <Campo etiqueta="Descripción (opcional)" maxLength={300} valor={f.descripcion} alCambiar={(descripcion) => setF({ ...f, descripcion })} error={campos.descripcion} />
        <label className="casilla medida-compartir">
          <input type="checkbox" checked={f.compartido} onChange={(e) => setF({ ...f, compartido: e.target.checked })} />
          <span>Compartir con la empresa<small className="tenue">Lo verán solo quienes ya pueden ver estos datos.</small></span>
        </label>
        {esMio && (
          <label className="casilla medida-compartir">
            <input type="checkbox" checked={f.disponibleApi} onChange={(e) => setF({ ...f, disponibleApi: e.target.checked })} />
            <span>Disponible por la API<small className="tenue">Otro sistema lo podrá leer con una llave que tenga ese permiso. Verá los datos que tú puedas ver ese día.</small></span>
          </label>
        )}
        {!!error && <Aviso tipo="error">{mensajeError(error)}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button type="submit" className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
