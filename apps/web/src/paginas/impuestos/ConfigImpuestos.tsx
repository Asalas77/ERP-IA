import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type ImpuestoAdicional, type TasaDesde, tasaEn, TRATAMIENTOS_IMPUESTO, type TratamientoImpuesto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { fechaDia } from '../../formato';
import { textoTasa, useImpuestos } from '../../impuestos';
import { hoy } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';

const BASICOS = [
  { impuesto: 'iva', clave: 'iva', nombre: 'IVA', ayuda: 'Ventas, compras e importaciones. Las boletas y facturas electrónicas las emite API_SII con su propia tasa: si cambia por ley, hay que actualizar los dos.' },
  { impuesto: 'retencion_honorarios', clave: 'retencionHonorarios', nombre: 'Retención de honorarios', ayuda: 'Se descuenta de las boletas de honorarios que recibes.' },
  { impuesto: 'derechos_aduana', clave: 'derechosAduana', nombre: 'Derechos de aduana', ayuda: 'Se propone en las importaciones nuevas; en cada una se puede cambiar.' },
  { impuesto: 'renta_pro_pyme_general', clave: 'rentaProPyme', nombre: 'Renta, Pro Pyme general', ayuda: 'Impuesto de primera categoría. La renta de cada año usa la tasa que rige al 31 de diciembre; en el régimen transparente la empresa no lo paga.' },
  { impuesto: 'renta_semi_integrado', clave: 'rentaSemiIntegrado', nombre: 'Renta, semi integrado', ayuda: 'Impuesto de primera categoría del régimen 14 A.' },
  { impuesto: 'restitucion_credito', clave: 'restitucionCredito', nombre: 'Restitución del crédito, semi integrado', ayuda: 'Parte del crédito por ese impuesto que los socios devuelven al retirar.' },
] as const;

interface Editando {
  impuesto: string;
  nombre: string;
  tasas: TasaDesde[];
}

const nombreTratamiento = (t: TratamientoImpuesto) => TRATAMIENTOS_IMPUESTO.find((x) => x.codigo === t)!.nombre;
const leerTasa = (t: string) => (t.trim() ? Number(t.trim().replace(',', '.')) : NaN);
const tasaValida = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

/** Las tasas viajan con la sesión: al cambiarlas se vuelve a pedir, y todas las pantallas usan las nuevas. */
const useRefrescar = () => {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: ['yo'] });
    await qc.invalidateQueries({ queryKey: ['impuestos'] });
  };
};

export function TarjetasImpuestos({ gestionar }: { gestionar: boolean }) {
  const parametros = useImpuestos();
  const [tasas, setTasas] = useState<Editando | null>(null);
  const [adicional, setAdicional] = useState<ImpuestoAdicional | 'nuevo' | null>(null);
  const vigente = (t: TasaDesde[]) => textoTasa(tasaEn(t, hoy()));
  const proxima = (t: TasaDesde[]) => t.find((x) => x.desde > hoy());
  const celdaTasa = (t: TasaDesde[]) => {
    const p = proxima(t);
    return <>{vigente(t)}{p && <div className="tenue chico">{textoTasa(p.tasa)} desde el {fechaDia(p.desde)}</div>}</>;
  };
  // El diálogo muestra siempre lo guardado: al agregar o quitar una tasa se relee de la sesión.
  const actuales = (e: Editando): TasaDesde[] => {
    const b = BASICOS.find((x) => x.impuesto === e.impuesto);
    return b ? parametros[b.clave] : (parametros.adicionales.find((a) => String(a.codigo) === e.impuesto)?.tasas ?? e.tasas);
  };

  return (
    <>
      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <div>
            <h2>Tasas de impuestos</h2>
            <p className="tenue chico">Cada documento usa la tasa que rige en su fecha. Un cambio de ley se agrega con la fecha en que empieza, sin tocar lo anterior.</p>
          </div>
        </div>
        <table className="tabla compacta">
          <thead><tr><th scope="col">Impuesto</th><th scope="col" className="numero">Tasa de hoy</th><th /></tr></thead>
          <tbody>
            {BASICOS.map((b) => (
              <tr key={b.impuesto}>
                <td>{b.nombre}<div className="tenue chico">{b.ayuda}</div></td>
                <td className="numero">{celdaTasa(parametros[b.clave])}</td>
                <td className="numero"><button className="boton secundario chico" aria-label={`Tasas de ${b.nombre}`} onClick={() => setTasas({ impuesto: b.impuesto, nombre: b.nombre, tasas: parametros[b.clave] })}>Tasas</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado encabezado-tabla">
          <div>
            <h2>Impuestos adicionales</h2>
            <p className="tenue chico">Los que traen algunas facturas además del IVA: bebidas, harina, carne. Tú decides si van al costo o se descuentan del IVA.</p>
          </div>
          {gestionar && <button className="boton secundario chico" onClick={() => setAdicional('nuevo')}>Agregar impuesto</button>}
        </div>
        <table className="tabla compacta">
          <thead><tr><th scope="col" className="numero">Código SII</th><th scope="col">Impuesto</th><th scope="col">Qué se hace con él</th><th scope="col" className="numero">Tasa de hoy</th><th /></tr></thead>
          <tbody>
            {parametros.adicionales.map((a) => (
              <tr key={a.codigo}>
                <td className="numero">{a.codigo}</td>
                <td>{a.nombre} {!a.activo && <span className="insignia neutra">Inactivo</span>}</td>
                <td>{nombreTratamiento(a.tratamiento)}</td>
                <td className="numero">{celdaTasa(a.tasas)}</td>
                <td className="numero">
                  <div className="acciones-linea">
                    {gestionar && <button className="boton fantasma chico" aria-label={`Editar ${a.nombre}`} onClick={() => setAdicional(a)}>Editar</button>}
                    <button className="boton secundario chico" aria-label={`Tasas de ${a.nombre}`} onClick={() => setTasas({ impuesto: String(a.codigo), nombre: a.nombre, tasas: a.tasas })}>Tasas</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {tasas && <DialogoTasas impuesto={tasas.impuesto} nombre={tasas.nombre} tasas={actuales(tasas)} gestionar={gestionar} alCerrar={() => setTasas(null)} />}
      {adicional && <DialogoAdicional impuesto={adicional === 'nuevo' ? null : adicional} alCerrar={() => setAdicional(null)} />}
    </>
  );
}

function DialogoTasas({ impuesto, nombre, tasas, gestionar, alCerrar }: { impuesto: string; nombre: string; tasas: TasaDesde[]; gestionar: boolean; alCerrar(): void }) {
  const refrescar = useRefrescar();
  const { confirmar } = useConfirmar();
  const [desde, setDesde] = useState('');
  const [tasa, setTasa] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  /** Una tasa que ya empezó cambia lo que se calcula al vuelo sobre el pasado (márgenes, F29 en borrador). */
  const confirmarPasado = (dia: string, titulo: string, accion: string) =>
    dia > hoy() ? Promise.resolve(true) : confirmar({ titulo, detalle: 'Esa tasa ya empezó a regir. Los documentos guardados conservan sus montos, pero los márgenes, los F29 y las rentas en borrador se calcularán con el cambio.', accion });

  const ejecutar = async (accion: () => Promise<unknown>) => {
    setError('');
    setEnviando(true);
    try {
      await accion();
      await refrescar();
      return true;
    } catch (err) {
      setError(mensajeError(err));
      return false;
    } finally {
      setEnviando(false);
    }
  };
  const agregar = async (e: FormEvent) => {
    e.preventDefault();
    const n = leerTasa(tasa);
    if (!tasaValida(n)) return setError('La tasa es un porcentaje de 0 a 100, por ejemplo 19 o 31,5');
    if (!(await confirmarPasado(desde, `¿Guardar ${textoTasa(n)} desde el ${fechaDia(desde)}?`, 'Guardar tasa'))) return;
    if (await ejecutar(() => api.put('/impuestos/tasas', { impuesto, desde, tasa: n }))) {
      setDesde('');
      setTasa('');
    }
  };
  const quitar = async (t: TasaDesde) => {
    if (!(await confirmarPasado(t.desde, `¿Quitar la tasa de ${textoTasa(t.tasa)}?`, 'Quitar tasa'))) return;
    await ejecutar(() => api.post('/impuestos/tasas/quitar', { impuesto, desde: t.desde }));
  };

  return (
    <Modal titulo={`Tasas de ${nombre}`} alCerrar={alCerrar}>
      <table className="tabla compacta">
        <thead><tr><th scope="col">Rige desde</th><th scope="col" className="numero">Tasa</th>{gestionar && <th />}</tr></thead>
        <tbody>
          {[...tasas].reverse().map((t) => (
            <tr key={t.desde}>
              <td>{fechaDia(t.desde)}</td>
              <td className="numero">{textoTasa(t.tasa)}</td>
              {gestionar && <td className="numero">{tasas.length > 1 && <button className="boton fantasma chico" disabled={enviando} aria-label={`Quitar la tasa desde el ${fechaDia(t.desde)}`} onClick={() => quitar(t)}>Quitar</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {gestionar && (
        <form className="formulario" onSubmit={agregar}>
          <div className="rejilla-2">
            <Campo etiqueta="Rige desde" type="date" valor={desde} alCambiar={setDesde} required ayuda="Con una fecha que ya está, se corrige esa tasa" />
            <Campo etiqueta="Tasa (%)" inputMode="decimal" valor={tasa} alCambiar={setTasa} required placeholder="19" />
          </div>
          <div className="acciones">
            <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar tasa'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function DialogoAdicional({ impuesto: i, alCerrar }: { impuesto: ImpuestoAdicional | null; alCerrar(): void }) {
  const refrescar = useRefrescar();
  const { adicionales } = useImpuestos();
  const [codigo, setCodigo] = useState(i ? String(i.codigo) : '');
  const [nombre, setNombre] = useState(i?.nombre ?? '');
  const [tratamiento, setTratamiento] = useState<TratamientoImpuesto>(i?.tratamiento ?? 'costo');
  const [activo, setActivo] = useState(i?.activo ?? true);
  const [f29, setF29] = useState({ debito: String(i?.f29?.debito ?? ''), compras: String(i?.f29?.compras ?? ''), credito: String(i?.f29?.credito ?? '') });
  const [tasa, setTasa] = useState('');
  const [desde, setDesde] = useState(hoy());
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const n = leerTasa(tasa);
    const codigos = Object.values(f29).filter((c) => c.trim());
    if (tratamiento === 'costo' && codigos.length % 3) return setError('Completa los tres códigos del F29, o déjalos vacíos');
    if (!i && adicionales.some((a) => a.codigo === Number(codigo))) return setError(`El código ${codigo} ya está en la lista: edítalo ahí`);
    if (!i && !tasaValida(n)) return setError('La tasa es un porcentaje de 0 a 100, por ejemplo 12 o 31,5');
    setError('');
    setEnviando(true);
    try {
      await api.put(`/impuestos/adicionales/${codigo}`, { nombre: nombre.trim(), tratamiento, activo,
        f29: tratamiento === 'costo' && codigos.length ? { debito: Number(f29.debito), compras: Number(f29.compras), credito: Number(f29.credito) } : null, ...(i ? {} : { tasa: n, desde }) });
      await refrescar();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={i ? `Editar ${i.nombre}` : 'Agregar impuesto adicional'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        {!i && <Campo etiqueta="Código del SII" type="number" min={1} max={999999} valor={codigo} alCambiar={setCodigo} required ayuda="El que trae la factura electrónica para ese impuesto" />}
        <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={80} />
        <label className="campo">
          <span className="etiqueta">Qué se hace con él</span>
          <select value={tratamiento} onChange={(e) => setTratamiento(e.target.value as TratamientoImpuesto)}>
            {TRATAMIENTOS_IMPUESTO.map((t) => <option key={t.codigo} value={t.codigo}>{t.nombre}</option>)}
          </select>
          <small className="campo-ayuda">{TRATAMIENTOS_IMPUESTO.find((t) => t.codigo === tratamiento)!.descripcion}. {i ? 'El cambio vale para las compras nuevas.' : ''}</small>
        </label>
        {tratamiento === 'costo' && (
          <>
            <div className="rejilla-3">
              <Campo etiqueta="F29: débito" type="number" min={1} max={9999} valor={f29.debito} alCambiar={(debito) => setF29({ ...f29, debito })} />
              <Campo etiqueta="F29: compras" type="number" min={1} max={9999} valor={f29.compras} alCambiar={(compras) => setF29({ ...f29, compras })} />
              <Campo etiqueta="F29: crédito" type="number" min={1} max={9999} valor={f29.credito} alCambiar={(credito) => setF29({ ...f29, credito })} />
            </div>
            <small className="campo-ayuda">Los códigos donde se declara al venderlo a otro comerciante. Sin ellos, no se cobra en tus facturas.</small>
          </>
        )}
        {i ? (
          <label className="casilla"><input type="checkbox" checked={activo} onChange={(e) => setActivo(e.target.checked)} /> Se puede elegir en los productos</label>
        ) : (
          <div className="rejilla-2">
            <Campo etiqueta="Tasa (%)" inputMode="decimal" valor={tasa} alCambiar={setTasa} required placeholder="12" />
            <Campo etiqueta="Rige desde" type="date" valor={desde} alCambiar={setDesde} required />
          </div>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
