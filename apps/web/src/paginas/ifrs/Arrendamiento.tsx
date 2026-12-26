import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia, plural } from '../../formato';
import { hoy, numeroAsiento } from '../contabilidad/tipos';
import { ConfirmarEnLinea } from '../impuestos/comun-renta';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, ESTADOS_ARRIENDO, monto, montoMoneda, nombreTipoArriendo, porcentaje, TRATAMIENTOS } from './comun';
import { DialogoArrendamiento } from './FormArrendamiento';
import { TablaAmortizacion } from './TablaAmortizacion';
import type { Arrendamiento as TipoArrendamiento } from './tipos';

/** Ficha de un contrato de arriendo: condiciones, tabla de amortización, asientos, terminar y borrar. */
export default function Arrendamiento() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const editable = puede('contabilidad.ajustes');
  const [dialogo, setDialogo] = useState<'editar' | 'terminar' | null>(null);
  const [error, setError] = useState('');
  const [borrando, setBorrando] = useState(false);
  const consulta = useQuery({
    queryKey: ['ifrs', 'arrendamientos', id],
    queryFn: async () => (await api.get<TipoArrendamiento>(`/arrendamientos/${id}`)).data,
  });
  const a = consulta.data;

  if (consulta.error) {
    return (
      <div className="pagina">
        <p className="miga"><Link to="/contabilidad/arrendamientos">Arrendamientos</Link></p>
        <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>
      </div>
    );
  }
  if (!a) return <div className="pagina tenue">Cargando…</div>;

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['ifrs', 'arrendamientos'] });
    await qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes'] });
  };
  const borrar = async () => {
    setError('');
    setBorrando(true);
    try {
      await api.delete(`/arrendamientos/${a.id}`);
      await qc.invalidateQueries({ queryKey: ['ifrs', 'arrendamientos'] });
      navegar('/contabilidad/arrendamientos');
    } catch (err) {
      setError(mensajeError(err));
      setBorrando(false);
    }
  };
  const estado = ESTADOS_ARRIENDO[a.estado] ?? ESTADOS_ARRIENDO.vigente;
  const derechoUso = a.tratamiento === 'derecho_uso';
  const vigente = a.estado === 'vigente';

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/arrendamientos">Arrendamientos</Link></p>
          <h1>{a.descripcion} <span className={`insignia ${estado.tono}`}>{estado.texto}</span></h1>
          <p className="tenue">{a.codigo} · {nombreTipoArriendo(a.tipo)}{a.proveedor ? ` · ${a.proveedor.nombre}` : ''} · {TRATAMIENTOS[a.tratamiento]?.texto ?? a.tratamiento}</p>
        </div>
        {editable && (
          <div className="acciones-linea">
            {vigente && <button className="boton secundario" onClick={() => setDialogo('editar')}>Editar</button>}
            {vigente && derechoUso && <button className="boton peligro" onClick={() => setDialogo('terminar')}>Terminar anticipadamente</button>}
            {!a.conAsientos && <ConfirmarEnLinea texto="Borrar" pregunta="¿Borrar el contrato?" ocupado={borrando} alConfirmar={() => void borrar()} />}
          </div>
        )}
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {a.estado === 'terminado' && (
        <Aviso tipo="info">Terminado el {a.fechaTermino ? fechaDia(a.fechaTermino) : '—'}{a.motivoTermino ? `: ${a.motivoTermino}` : ''}. La baja se registra en el ajuste IFRS de ese mes.</Aviso>
      )}
      {!derechoUso && (
        <Aviso tipo="info">{TRATAMIENTOS.gasto.ayuda} No genera asientos IFRS: la cuota sigue como gasto en los dos libros.</Aviso>
      )}
      <AdvertenciasIfrs advertencias={a.advertencias} nota="La tabla y los asientos del arriendo siguen una propuesta simplificada de la NIIF 16: revísalos con tu contador. Los cambios del contrato no se remiden: termina el contrato y crea uno nuevo." />

      <section className="tarjeta datos-fijos">
        <div><span className="tenue chico">Inicio</span><strong>{fechaDia(a.fechaInicio)}</strong></div>
        <div><span className="tenue chico">Plazo</span><strong>{plural(a.plazoMeses, 'mes', 'meses')}</strong></div>
        <div><span className="tenue chico">Reconocido desde</span><strong>{fechaDia(a.fechaReconocimiento)}</strong></div>
        <div><span className="tenue chico">Cuota mensual</span><strong>{montoMoneda(a.cuota, a.moneda)} · {a.pagoAlInicio ? 'anticipada' : 'vencida'}</strong></div>
        <div><span className="tenue chico">Tasa incremental anual</span><strong>{porcentaje(a.tasaAnual, 4)}</strong></div>
        <div><span className="tenue chico">Costos directos</span><strong>{monto(a.costosDirectos)}</strong></div>
        <div><span className="tenue chico">Cuenta de la cuota</span><strong><span className="codigo-cuenta">{a.cuentaGasto.codigo}</span> {a.cuentaGasto.nombre}</strong></div>
        <div><span className="tenue chico">Sucursal</span><strong>{a.sucursal?.nombre ?? '—'}</strong></div>
        <div><span className="tenue chico">Centro de costo</span><strong>{a.centroCosto?.nombre ?? '—'}</strong></div>
        {derechoUso && (
          <>
            <div><span className="tenue chico">Derecho de uso neto hoy</span><strong>{monto(a.derechoUsoNeto)}</strong></div>
            <div><span className="tenue chico">Pasivo corriente</span><strong>{monto(a.pasivoCorriente)}</strong></div>
            <div><span className="tenue chico">Pasivo no corriente</span><strong>{monto(a.pasivoNoCorriente)}</strong></div>
          </>
        )}
        {a.opciones && <div><span className="tenue chico">Opciones</span><strong>{a.opciones}</strong></div>}
      </section>

      {derechoUso && (
        <section className="tarjeta">
          <div className="tarjeta-encabezado">
            <div>
              <h2>Tabla de amortización</h2>
              <p className="tenue chico">El pasivo en {a.moneda === 'CLP' ? 'pesos' : a.moneda}; el derecho de uso se deprecia en línea recta en los meses restantes.</p>
            </div>
          </div>
          <TablaAmortizacion tabla={a.tabla} moneda={a.moneda} />
        </section>
      )}

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-encabezado">
          <div>
            <h2>Asientos</h2>
            <p className="tenue chico">Los registra el ajuste «Arrendamientos» de <Link to="/contabilidad/ajustes">Ajustes IFRS</Link>, un asiento por mes para todos los contratos.</p>
          </div>
        </div>
        {a.asientos.length === 0 ? (
          <p className="vacio tenue">Aún no hay asientos registrados de este contrato.</p>
        ) : (
          <table className="tabla compacta">
            <thead><tr><th scope="col">Asiento</th><th scope="col">Fecha</th><th scope="col">Glosa</th></tr></thead>
            <tbody>
              {a.asientos.map((s) => (
                <tr key={s.id}>
                  <td><Link to={`/contabilidad/asientos/${s.id}`}>{numeroAsiento(s)}</Link></td>
                  <td>{fechaDia(s.fecha)}</td>
                  <td>{s.glosa}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {dialogo === 'editar' && (
        <DialogoArrendamiento actual={a} alCerrar={() => setDialogo(null)} alListo={async () => { await refrescar(); }} />
      )}
      {dialogo === 'terminar' && <DialogoTerminar arriendo={a} alCerrar={() => setDialogo(null)} alListo={refrescar} />}
    </div>
  );
}

function DialogoTerminar({ arriendo, alCerrar, alListo }: { arriendo: TipoArrendamiento; alCerrar(): void; alListo(): Promise<void> }) {
  const [fecha, setFecha] = useState(hoy());
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (motivo.trim().length < 3) return setError('Indica el motivo del término');
    setError('');
    setEnviando(true);
    try {
      await api.post(`/arrendamientos/${arriendo.id}/terminar`, { fecha, motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Terminar ${arriendo.codigo}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          En el ajuste IFRS del mes de la fecha se dan de baja el derecho de uso neto ({monto(arriendo.derechoUsoNeto)} hoy) y el pasivo restante ({monto(arriendo.pasivo)} hoy);
          la diferencia va a otros ingresos u otros gastos. Después ya no hay cuotas.
        </p>
        <Aviso tipo="practica">No se puede deshacer desde aquí. Si el contrato solo cambió de condiciones, termínalo y crea uno nuevo con las condiciones vigentes.</Aviso>
        <div className="rejilla-2">
          <Campo etiqueta="Fecha de término" type="date" valor={fecha} alCambiar={setFecha} required min={arriendo.fechaReconocimiento} />
          <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={3} maxLength={300} placeholder="Ej.: se entregó el local antes del plazo" />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Terminando…' : 'Terminar el contrato'}</button>
        </div>
      </form>
    </Modal>
  );
}
