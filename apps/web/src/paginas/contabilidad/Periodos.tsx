import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaHora, plural } from '../../formato';
import Modal from '../pos/Modal';
import { hoy, nombrePeriodo, type Periodo } from './tipos';

/** Los 12 meses del año: un mes cerrado no admite asientos nuevos con fecha en él. */
export default function Periodos() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const anioActual = Number(hoy().slice(0, 4));
  const mesActual = Number(hoy().slice(5, 7));
  const [anio, setAnio] = useState(anioActual);
  const [reabriendo, setReabriendo] = useState<Periodo | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const periodos = useQuery({
    queryKey: ['contabilidad', 'periodos', anio],
    queryFn: async () => (await api.get<Periodo[]>('/contabilidad/periodos', { params: { anio } })).data,
  });

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['contabilidad'] });
  };
  const cerrar = async (p: Periodo) => {
    if (!window.confirm(`¿Cerrar ${nombrePeriodo(p.anio, p.mes)}? No se podrán registrar ventas, compras ni asientos con fecha en ese mes hasta reabrirlo.`)) return;
    setError('');
    setOcupado(true);
    try {
      await api.post(`/contabilidad/periodos/${p.anio}/${p.mes}/cerrar`);
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Períodos contables</h1>
          <p className="tenue">Cierra cada mes cuando esté revisado: así nada cambia los saldos ya informados. Los meses se cierran en orden.</p>
        </div>
        <div className="acciones-linea selector-anio">
          <button className="boton fantasma chico" onClick={() => setAnio(anio - 1)} aria-label="Año anterior">←</button>
          <strong aria-live="polite">{anio}</strong>
          <button className="boton fantasma chico" onClick={() => setAnio(anio + 1)} disabled={anio >= anioActual} aria-label="Año siguiente">→</button>
        </div>
      </header>
      {(error || periodos.error) && <Aviso tipo="error">{error || mensajeError(periodos.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead><tr><th>Mes</th><th className="numero">Asientos</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {periodos.data?.map((p) => {
              const futuro = p.anio > anioActual || (p.anio === anioActual && p.mes > mesActual);
              return (
                <tr key={p.mes} className={futuro ? 'inactiva' : undefined}>
                  <td>
                    <strong>{nombrePeriodo(p.anio, p.mes)}</strong>
                    {p.anio === anioActual && p.mes === mesActual && <span className="tenue chico"> · mes en curso</span>}
                  </td>
                  <td className="numero">{p.asientos ? p.asientos.toLocaleString('es-CL') : <span className="tenue">—</span>}</td>
                  <td>
                    {p.estado === 'cerrado' ? <span className="insignia neutra">Cerrado</span> : <span className="insignia exito">Abierto</span>}
                    {p.estado === 'cerrado' && p.cerradoEn && <div className="tenue chico">Por {p.cerradoPor ?? '—'} el {fechaHora(p.cerradoEn)}</div>}
                  </td>
                  <td className="numero">
                    {p.estado === 'abierto' && !futuro && puede('contabilidad.cerrar') && (
                      <button className="boton secundario chico" onClick={() => cerrar(p)} disabled={ocupado} aria-label={`Cerrar ${nombrePeriodo(p.anio, p.mes)}`}>Cerrar</button>
                    )}
                    {p.estado === 'cerrado' && puede('contabilidad.reabrir') && (
                      <button className="boton fantasma chico" onClick={() => setReabriendo(p)} aria-label={`Reabrir ${nombrePeriodo(p.anio, p.mes)}`}>Reabrir</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {periodos.data && <p className="tenue chico">{plural(periodos.data.filter((p) => p.estado === 'cerrado').length, 'mes cerrado', 'meses cerrados')} en {anio}.</p>}

      {reabriendo && <DialogoReabrir periodo={reabriendo} alCerrar={() => setReabriendo(null)} alListo={refrescar} />}
    </div>
  );
}

function DialogoReabrir({ periodo, alCerrar, alListo }: { periodo: Periodo; alCerrar(): void; alListo(): Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await api.post(`/contabilidad/periodos/${periodo.anio}/${periodo.mes}/reabrir`, { motivo: motivo.trim() });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };
  return (
    <Modal titulo={`Reabrir ${nombrePeriodo(periodo.anio, periodo.mes)}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p className="tenue">Al reabrirlo se podrán registrar o reversar asientos en ese mes, y cambiarán saldos que quizás ya se informaron. Queda registrado en la auditoría.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={200} placeholder="Ej.: faltó registrar una factura de proveedor" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando}>{enviando ? 'Reabriendo…' : 'Reabrir'}</button>
        </div>
      </form>
    </Modal>
  );
}
