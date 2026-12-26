import { FormEvent, useState } from 'react';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useSucursales } from '../activos/comun';
import { SelectorAuxiliar, SelectorCuenta, useCentrosCosto, type Auxiliar } from '../contabilidad/comun';
import { hoy, leerMonto, type CuentaCorta } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { leerDecimal, montoMoneda, textoDecimal, TIPOS_ARRIENDO, TRATAMIENTOS } from './comun';
import { TablaAmortizacion } from './TablaAmortizacion';
import type { Arrendamiento, ArrendamientoResumen, CuerpoArrendamiento, MonedaArriendo, TablaArrendamiento, TratamientoArriendo } from './tipos';

/**
 * Crear o editar un contrato de arriendo. Antes de guardar se puede ver la tabla de amortización («Ver tabla»), que
 * la API calcula sin guardar. Un contrato con asientos registrados solo admite cambios de descripción, opciones,
 * sucursal y centro de costo.
 */
export function DialogoArrendamiento({ actual, alCerrar, alListo }: { actual?: Arrendamiento; alCerrar(): void; alListo(a: Arrendamiento): Promise<void> }) {
  const limitado = !!actual?.conAsientos;
  const sucursales = useSucursales();
  const centros = useCentrosCosto();
  const [descripcion, setDescripcion] = useState(actual?.descripcion ?? '');
  const [tipo, setTipo] = useState<ArrendamientoResumen['tipo']>(actual?.tipo ?? 'local');
  const [proveedor, setProveedor] = useState<Auxiliar | null>(actual?.proveedor ? { id: actual.proveedor.id, nombre: actual.proveedor.nombre, rut: null } : null);
  const [sucursalId, setSucursalId] = useState(actual?.sucursal?.id ?? '');
  const [centroCostoId, setCentroCostoId] = useState(actual?.centroCosto?.id ?? '');
  const [fechaInicio, setFechaInicio] = useState(actual?.fechaInicio ?? hoy());
  const [plazo, setPlazo] = useState(actual ? String(actual.plazoMeses) : '36');
  const [moneda, setMoneda] = useState<MonedaArriendo>(actual?.moneda ?? 'UF');
  const [cuota, setCuota] = useState(actual ? textoDecimal(actual.cuota) : '');
  const [pagoAlInicio, setPagoAlInicio] = useState(actual?.pagoAlInicio ?? true);
  const [tasa, setTasa] = useState(actual ? textoDecimal(actual.tasaAnual) : '');
  const [costos, setCostos] = useState(actual ? String(actual.costosDirectos) : '0');
  const [conReconocimiento, setConReconocimiento] = useState(!!actual && actual.fechaReconocimiento !== actual.fechaInicio);
  const [fechaReconocimiento, setFechaReconocimiento] = useState(actual?.fechaReconocimiento ?? hoy());
  const [tratamiento, setTratamiento] = useState<TratamientoArriendo | ''>(actual?.tratamiento ?? '');
  const [cuentaGasto, setCuentaGasto] = useState<CuentaCorta | null>(actual?.cuentaGasto ?? null);
  const [opciones, setOpciones] = useState(actual?.opciones ?? '');
  const [tabla, setTabla] = useState<TablaArrendamiento | null>(null);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [simulando, setSimulando] = useState(false);

  /** El cuerpo validado, o un mensaje de error. */
  const armar = (): CuerpoArrendamiento | string => {
    const plazoMeses = Number(plazo);
    const nCuota = leerDecimal(cuota);
    const tasaAnual = leerDecimal(tasa);
    const costosDirectos = costos.trim() ? leerMonto(costos) : 0;
    if (descripcion.trim().length < 2) return 'Escribe una descripción (al menos 2 caracteres)';
    if (!Number.isInteger(plazoMeses) || plazoMeses < 1 || plazoMeses > 600) return 'El plazo debe ser un número entero de meses entre 1 y 600';
    if (!Number.isFinite(nCuota) || nCuota <= 0) return 'La cuota mensual debe ser mayor que 0';
    if (!Number.isFinite(tasaAnual) || tasaAnual <= 0 || tasaAnual >= 100) return 'La tasa anual debe ser mayor que 0 y menor que 100 %';
    if (!Number.isFinite(costosDirectos) || costosDirectos < 0) return 'Los costos directos deben ser un monto en pesos (0 o más)';
    if (conReconocimiento && fechaReconocimiento < fechaInicio) return 'La fecha de reconocimiento no puede ser anterior al inicio del contrato';
    return {
      descripcion: descripcion.trim(),
      tipo,
      proveedorId: proveedor?.id ?? null,
      sucursalId: sucursalId || null,
      centroCostoId: centroCostoId || null,
      fechaInicio,
      plazoMeses,
      moneda,
      cuota: nCuota,
      pagoAlInicio,
      tasaAnual,
      costosDirectos,
      fechaReconocimiento: conReconocimiento ? fechaReconocimiento : null,
      tratamiento: tratamiento || null,
      cuentaGastoId: cuentaGasto?.id ?? null,
      opciones: opciones.trim() || null,
    };
  };

  const simular = async () => {
    const cuerpo = armar();
    if (typeof cuerpo === 'string') return setError(cuerpo);
    setError('');
    setSimulando(true);
    try {
      const { data } = await api.post<TablaArrendamiento>('/arrendamientos/simular', cuerpo);
      setTabla(data);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setSimulando(false);
    }
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    let cuerpo: Partial<CuerpoArrendamiento> | string;
    if (limitado) {
      if (descripcion.trim().length < 2) return setError('Escribe una descripción (al menos 2 caracteres)');
      cuerpo = { descripcion: descripcion.trim(), opciones: opciones.trim() || null, sucursalId: sucursalId || null, centroCostoId: centroCostoId || null };
    } else {
      cuerpo = armar();
    }
    if (typeof cuerpo === 'string') return setError(cuerpo);
    setError('');
    setEnviando(true);
    try {
      const { data } = actual ? await api.put<Arrendamiento>(`/arrendamientos/${actual.id}`, cuerpo) : await api.post<Arrendamiento>('/arrendamientos', cuerpo);
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  // Cualquier cambio en las condiciones deja vieja la tabla simulada.
  const cambio = <T,>(f: (v: T) => void) => (v: T) => {
    f(v);
    setTabla(null);
  };

  return (
    <Modal titulo={actual ? `Editar ${actual.codigo}` : 'Nuevo contrato de arriendo'} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        {limitado && <Aviso tipo="info">El contrato ya tiene asientos registrados: solo se pueden cambiar la descripción, las opciones, la sucursal y el centro de costo. Para cambiar las condiciones, termínalo y crea uno nuevo.</Aviso>}
        <div className="rejilla-2">
          <Campo etiqueta="Descripción" valor={descripcion} alCambiar={setDescripcion} required minLength={2} maxLength={200} placeholder="Ej.: arriendo local Av. Providencia 1234" />
          <div className="campo">
            <label htmlFor="arriendo-tipo">Tipo</label>
            <select id="arriendo-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as ArrendamientoResumen['tipo'])} disabled={limitado}>
              {TIPOS_ARRIENDO.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
            </select>
          </div>
          {limitado ? (
            <div className="campo"><span className="etiqueta">Arrendador</span><strong>{actual?.proveedor?.nombre ?? '—'}</strong></div>
          ) : (
            <SelectorAuxiliar tipo="proveedor" valor={proveedor} alCambiar={setProveedor} />
          )}
          <div className="campo">
            <label htmlFor="arriendo-sucursal">Sucursal</label>
            <select id="arriendo-sucursal" value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
              <option value="">Ninguna</option>
              {sucursales.data?.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="arriendo-centro">Centro de costo</label>
            <select id="arriendo-centro" value={centroCostoId} onChange={(e) => setCentroCostoId(e.target.value)}>
              <option value="">Ninguno</option>
              {centros.data?.map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}{c.activo ? '' : ' (inactivo)'}</option>)}
            </select>
          </div>
        </div>

        <fieldset className="fieldset-plano" disabled={limitado}>
          <legend>Condiciones</legend>
          <div className="rejilla-2">
            <Campo etiqueta="Fecha de inicio" type="date" valor={fechaInicio} alCambiar={cambio(setFechaInicio)} required />
            <Campo
              etiqueta="Plazo (meses)"
              type="number"
              min={1}
              max={600}
              step={1}
              valor={plazo}
              alCambiar={cambio(setPlazo)}
              required
              ayuda="Incluye las renovaciones que razonablemente se ejercerán. Con 12 meses o menos se trata como gasto (corto plazo)."
            />
            <div className="campo">
              <label htmlFor="arriendo-moneda">Moneda</label>
              <select id="arriendo-moneda" value={moneda} onChange={(e) => cambio(setMoneda)(e.target.value as MonedaArriendo)}>
                <option value="UF">UF</option>
                <option value="CLP">Pesos</option>
                <option value="USD">Dólares</option>
              </select>
            </div>
            <Campo etiqueta={`Cuota mensual (${moneda === 'CLP' ? '$' : moneda})`} valor={cuota} alCambiar={cambio(setCuota)} inputMode="decimal" required />
            <div className="campo">
              <label htmlFor="arriendo-pago">Pago</label>
              <select id="arriendo-pago" value={pagoAlInicio ? 'inicio' : 'fin'} onChange={(e) => cambio(setPagoAlInicio)(e.target.value === 'inicio')}>
                <option value="inicio">Anticipado (al inicio de cada mes)</option>
                <option value="fin">Vencido (al final de cada mes)</option>
              </select>
            </div>
            <Campo etiqueta="Tasa incremental anual (%)" valor={tasa} alCambiar={cambio(setTasa)} inputMode="decimal" required ayuda="La tasa a la que la empresa se endeudaría por un plazo y garantía similares." />
            <Campo etiqueta="Costos directos iniciales ($)" valor={costos} alCambiar={cambio(setCostos)} inputMode="numeric" ayuda="Comisión del corredor, garantías no recuperables…: se suman al derecho de uso." />
            <div className="campo">
              <label htmlFor="arriendo-tratamiento">Tratamiento</label>
              <select id="arriendo-tratamiento" value={tratamiento} onChange={(e) => cambio(setTratamiento)(e.target.value as TratamientoArriendo | '')}>
                <option value="">Según la norma y el plazo (recomendado)</option>
                <option value="derecho_uso">{TRATAMIENTOS.derecho_uso.texto}</option>
                <option value="gasto">{TRATAMIENTOS.gasto.texto}</option>
              </select>
              <small className="campo-ayuda">
                NIIF completas: derecho de uso. NIIF para las pymes (sección 20 vigente): gasto lineal; la tercera edición incorpora el derecho de uso.
              </small>
            </div>
          </div>
          <label className="casilla">
            <input type="checkbox" checked={conReconocimiento} onChange={(e) => cambio(setConReconocimiento)(e.target.checked)} />
            <span>El contrato venía de antes: reconocerlo desde otra fecha, con las cuotas que quedan</span>
          </label>
          {conReconocimiento && (
            <Campo etiqueta="Reconocer desde" type="date" valor={fechaReconocimiento} alCambiar={cambio(setFechaReconocimiento)} min={fechaInicio} required />
          )}
          <SelectorCuenta
            etiqueta="Cuenta donde se registra hoy la cuota"
            valor={cuentaGasto}
            alCambiar={cambio(setCuentaGasto)}
            admite={(c) => c.tipo === 'gasto' || c.tipo === 'costo'}
            deshabilitado={limitado}
          />
          <p className="tenue chico">Si la dejas vacía se usa la cuenta de arriendos de la determinación de cuentas (si existe).</p>
        </fieldset>
        <Campo etiqueta="Opciones del contrato" valor={opciones} alCambiar={setOpciones} maxLength={500} placeholder="Renovación, compra, término anticipado…" />

        {!limitado && (
          <div className="acciones-linea">
            <button type="button" className="boton secundario" onClick={simular} disabled={simulando}>{simulando ? 'Calculando…' : 'Ver tabla'}</button>
            {tabla && (
              <span className="tenue chico">
                Pasivo inicial {montoMoneda(tabla.pasivoInicial, moneda)}
                {tabla.derechoUsoInicial !== null && ` · derecho de uso ${montoMoneda(tabla.derechoUsoInicial, 'CLP')}`}
              </span>
            )}
          </div>
        )}
        {tabla && <TablaAmortizacion tabla={tabla} moneda={moneda} compacta />}

        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : actual ? 'Guardar' : 'Crear contrato'}</button>
        </div>
      </form>
    </Modal>
  );
}
