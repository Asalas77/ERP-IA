import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, plural } from '../../formato';
import { SelectorCuenta, useCentrosCosto } from '../contabilidad/comun';
import { hoy, leerMonto, type Cuenta } from '../contabilidad/tipos';
import {
  componenteVacio,
  EditorComponentes,
  leerComponentes,
  useClases,
  useEsProPyme,
  useSucursales,
  validarComponentes,
  type BorradorComponente,
} from './comun';
import { ESTADOS_ACTIVO, METODOS_TRIBUTARIOS, type ActivoDetalle, type ActivoFila, type MetodoTributario } from './tipos';

/** Activos fijos: lista con valor, depreciación acumulada en los dos libros y valor libro, y alta manual. */
export default function Activos() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const clases = useClases();
  const sucursales = useSucursales();
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [estado, setEstado] = useState('en_uso');
  const [claseId, setClaseId] = useState('');
  const [sucursalId, setSucursalId] = useState('');
  const [nuevo, setNuevo] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);

  const lista = useQuery({
    queryKey: ['activos', 'lista', estado, claseId, sucursalId, buscar],
    queryFn: async () =>
      (await api.get<ActivoFila[]>('/activos', {
        params: { estado: estado || undefined, claseId: claseId || undefined, sucursalId: sucursalId || undefined, buscar: buscar || undefined },
      })).data,
  });
  const filas = lista.data ?? [];
  const hayFiltros = !!(buscar || estado || claseId || sucursalId);
  const totales = filas.reduce(
    (t, a) => ({
      valor: t.valor + a.valorCompra,
      ifrs: t.ifrs + a.depreciacionIfrs,
      tributaria: t.tributaria + a.depreciacionTributaria,
      libro: t.libro + a.valorLibroIfrs,
    }),
    { valor: 0, ifrs: 0, tributaria: 0, libro: 0 },
  );

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Activos fijos</h1>
          <p className="tenue">
            Los bienes que la empresa usa por más de un año. Los que se compran con factura se crean solos al aceptar la compra, si la línea se clasifica como activo fijo.
          </p>
        </div>
        {puede('activos.gestionar') && !nuevo && (
          <button className="boton primario" onClick={() => setNuevo(true)}><IconoMas tam={16} /> Nuevo activo</button>
        )}
      </header>

      {nuevo && (
        <FormNuevoActivo
          alCancelar={() => setNuevo(false)}
          alCrear={(id) => navegar(`/activos/${id}`)}
        />
      )}

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por código o descripción…" aria-label="Buscar activos" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          <option value="en_uso">En uso</option>
          <option value="dado_de_baja">Dados de baja</option>
        </select>
        <select aria-label="Clase" value={claseId} onChange={(e) => setClaseId(e.target.value)}>
          <option value="">Todas las clases</option>
          {clases.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
        {(sucursales.data?.length ?? 0) > 1 && (
          <select aria-label="Sucursal" value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
            <option value="">Todas las sucursales</option>
            {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
      </section>

      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {!lista.data ? (
          <p className="cargando tenue">{lista.isLoading ? 'Cargando…' : ''}</p>
        ) : filas.length === 0 ? (
          <p className="vacio tenue">{hayFiltros ? 'No hay activos con esos filtros.' : 'Todavía no hay activos fijos.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta tabla-activos">
              <thead>
                <tr>
                  <th scope="col">Activo</th>
                  <th scope="col">Clase</th>
                  <th scope="col">Alta</th>
                  <th scope="col" className="numero">Valor</th>
                  <th scope="col" className="numero">Dep. acum. IFRS</th>
                  <th scope="col" className="numero">Dep. acum. tributaria</th>
                  <th scope="col" className="numero">Valor libro IFRS</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {filas.map((a) => {
                  const e = ESTADOS_ACTIVO[a.estado] ?? { texto: a.estado, tono: 'neutra' as const };
                  return (
                    <tr key={a.id} className={`fila-enlace${a.estado === 'dado_de_baja' ? ' inactiva' : ''}`} onClick={() => navegar(`/activos/${a.id}`)}>
                      <td>
                        <Link to={`/activos/${a.id}`} className="enlace-fila" onClick={(ev) => ev.stopPropagation()}>{a.descripcion}</Link>
                        <div className="tenue chico">{a.codigo}{a.sucursal ? ` · ${a.sucursal.nombre}` : ''}</div>
                      </td>
                      <td>{a.clase.nombre}</td>
                      <td>{fechaDia(a.fechaAlta)}</td>
                      <td className="numero">{formatearPesos(a.valorCompra)}</td>
                      <td className="numero">{formatearPesos(a.depreciacionIfrs)}</td>
                      <td className="numero">{formatearPesos(a.depreciacionTributaria)}</td>
                      <td className="numero">
                        {formatearPesos(a.valorLibroIfrs)}
                        {a.valorLibroTributario !== a.valorLibroIfrs && <div className="tenue chico">Trib.: {formatearPesos(a.valorLibroTributario)}</div>}
                      </td>
                      <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3}>{plural(filas.length, 'activo')}</th>
                  <th role="cell" className="numero">{formatearPesos(totales.valor)}</th>
                  <th role="cell" className="numero">{formatearPesos(totales.ifrs)}</th>
                  <th role="cell" className="numero">{formatearPesos(totales.tributaria)}</th>
                  <th role="cell" className="numero">{formatearPesos(totales.libro)}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Alta manual: el asiento lleva Debe la cuenta de activo fijo de la clase y Haber la contrapartida elegida. */
function FormNuevoActivo({ alCancelar, alCrear }: { alCancelar(): void; alCrear(id: string): void }) {
  const qc = useQueryClient();
  const clases = useClases();
  const sucursales = useSucursales();
  const centros = useCentrosCosto();
  const proPyme = useEsProPyme();
  const [descripcion, setDescripcion] = useState('');
  const [claseId, setClaseId] = useState('');
  const [sucursalId, setSucursalId] = useState('');
  const [centroCostoId, setCentroCostoId] = useState('');
  const [fechaAlta, setFechaAlta] = useState(hoy());
  const [valor, setValor] = useState('');
  const [metodo, setMetodo] = useState<MetodoTributario>('normal');
  const [contrapartida, setContrapartida] = useState<Cuenta | null>(null);
  const [conComponentes, setConComponentes] = useState(false);
  const [componentes, setComponentes] = useState<BorradorComponente[]>([]);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const clasesActivas = (clases.data ?? []).filter((c) => c.activa);
  const clase = clasesActivas.find((c) => c.id === claseId);
  const sucursal = sucursalId || sucursales.data?.[0]?.id || '';
  const valorCompra = leerMonto(valor);
  const errorComponentes = conComponentes ? validarComponentes(componentes, valorCompra) : '';
  const ayudaMetodo = METODOS_TRIBUTARIOS.find((m) => m.valor === metodo)?.ayuda;

  const activarComponentes = (si: boolean) => {
    setConComponentes(si);
    if (si && !componentes.length) {
      const vida = clase ? String(clase.vidaUtilFinancieraMeses) : '';
      setComponentes([{ ...componenteVacio(vida), nombre: descripcion.trim(), valor: valor }, componenteVacio(vida)]);
    }
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!clase) return setError('Elige la clase del activo');
    if (!Number.isFinite(valorCompra) || valorCompra <= 0) return setError('Indica el valor neto de compra');
    if (!contrapartida) return setError('Elige la cuenta de contrapartida');
    if (errorComponentes) return setError(errorComponentes);
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<ActivoDetalle>('/activos', {
        descripcion: descripcion.trim(),
        claseId: clase.id,
        sucursalId: sucursal,
        centroCostoId: centroCostoId || null,
        fechaAlta,
        valorCompra,
        metodoTributario: metodo,
        componentes: conComponentes && componentes.length ? leerComponentes(componentes) : undefined,
        contrapartida: { cuentaId: contrapartida.id },
      });
      await qc.invalidateQueries({ queryKey: ['activos'] });
      await qc.invalidateQueries({ queryKey: ['contabilidad'] });
      alCrear(data.id);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      <h2>Nuevo activo fijo</h2>
      <div className="rejilla-2">
        <Campo etiqueta="Descripción" valor={descripcion} alCambiar={setDescripcion} required minLength={2} maxLength={200} placeholder="Ej.: Notebook para ventas" />
        <label className="campo">
          <span className="etiqueta">Clase</span>
          <select value={claseId} onChange={(e) => setClaseId(e.target.value)} required>
            <option value="">Elige la clase…</option>
            {clasesActivas.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          {clase && (
            <small className="campo-ayuda">
              Vida útil: {clase.vidaUtilFinancieraMeses} meses financiera, {clase.vidaUtilTributariaMeses} meses tributaria · residual {clase.valorResidualPct.toLocaleString('es-CL')} %
            </small>
          )}
        </label>
        <Campo etiqueta="Fecha de alta" type="date" valor={fechaAlta} alCambiar={setFechaAlta} required max={hoy()} ayuda="Deprecia desde el mes siguiente." />
        <Campo etiqueta="Valor neto de compra" inputMode="numeric" className="monto" valor={valor} alCambiar={setValor} required placeholder="0" />
        <label className="campo">
          <span className="etiqueta">Sucursal</span>
          <select value={sucursal} onChange={(e) => setSucursalId(e.target.value)} required>
            {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
        <label className="campo">
          <span className="etiqueta">Centro de costo</span>
          <select value={centroCostoId} onChange={(e) => setCentroCostoId(e.target.value)}>
            <option value="">Ninguno</option>
            {centros.data?.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}</option>)}
          </select>
        </label>
        <label className="campo">
          <span className="etiqueta">Depreciación tributaria</span>
          <select value={metodo} onChange={(e) => setMetodo(e.target.value as MetodoTributario)}>
            {METODOS_TRIBUTARIOS.map((m) => (
              <option key={m.valor} value={m.valor} disabled={m.valor === 'instantanea' && proPyme === false}>
                {m.texto}{m.valor === 'instantanea' && proPyme === false ? ' (solo Pro Pyme)' : ''}
              </option>
            ))}
          </select>
          {ayudaMetodo && <small className="campo-ayuda">{ayudaMetodo}</small>}
        </label>
        <div>
          <SelectorCuenta etiqueta="Contrapartida (Haber)" valor={contrapartida} alCambiar={setContrapartida} requerido />
          <small className="campo-ayuda">Por ejemplo, capital si el activo se trajo como aporte, o la cuenta por pagar si se debe.</small>
        </div>
      </div>

      <label className="casilla">
        <input type="checkbox" checked={conComponentes} onChange={(e) => activarComponentes(e.target.checked)} />
        <span>Separar en componentes con vidas útiles distintas (solo para el libro IFRS)</span>
      </label>
      {conComponentes && (
        <EditorComponentes lista={componentes} alCambiar={setComponentes} valorActivo={valorCompra} vidaPorDefecto={clase ? String(clase.vidaUtilFinancieraMeses) : ''} />
      )}

      {clases.error && <Aviso tipo="error">{mensajeError(clases.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <p className="tenue chico">Se registra un asiento: Debe la cuenta de activo fijo de la clase y Haber la contrapartida, por el valor neto.</p>
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCancelar}>Cancelar</button>
        <button className="boton primario" disabled={enviando || !!errorComponentes}>{enviando ? 'Guardando…' : 'Dar de alta'}</button>
      </div>
    </form>
  );
}
