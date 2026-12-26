import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaHora } from '../../formato';
import Modal from '../../componentes/Modal';
import { AdvertenciasRenta, anioActual, montoConSigno, SelectorAnio, useAnio } from './comun-renta';
import { nombreMes } from './tipos';
import { ESTADOS_DETERMINACION, NOMBRES_REGIMEN, type Determinacion } from './tipos-renta';
import { PestanaConciliacion } from './RentaConciliacion';
import { PestanaCorreccion } from './RentaCorreccion';
import { PestanaDeterminacion } from './RentaDeterminacion';
import { DialogoAccion, type Ejecutar, EnlaceAsiento, ResumenCifras } from './RentaPiezas';
import { PestanaAtribucion, PestanaRegistros } from './RentaRegistros';

type Pestana = 'determinacion' | 'cm' | 'registros' | 'conciliacion';

/** Permisos de la página: escribir el borrador, y contabilizar o reabrir (cierre contable). */
interface Permisos {
  gestionar: boolean;
  cerrar: boolean;
  verAsientos: boolean;
}

/**
 * Renta anual: determinación de la renta líquida imponible desde el libro tributario, corrección monetaria, registros
 * del régimen (o atribución en el transparente) y conciliación con el resultado financiero. Todo por validar con el contador.
 */
export default function Renta() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { anio, parametros, cambiar } = useAnio();
  const permisos: Permisos = { gestionar: puede('impuestos.gestionar'), cerrar: puede('contabilidad.cerrar'), verAsientos: puede('contabilidad.ver') };
  const [dialogo, setDialogo] = useState<'aprobar' | 'contabilizar' | 'reabrir' | null>(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const consulta = useQuery({
    queryKey: ['impuestos', 'renta', anio],
    queryFn: async () => (await api.get<Determinacion>(`/renta/${anio}`)).data,
  });
  const d = consulta.data;
  const borrador = d?.estado === 'borrador';
  const editable = !!d && borrador && permisos.gestionar;

  const semi = d?.regimen === 'semi_integrado';
  const transparente = d?.regimen === 'pro_pyme_transparente';
  const pestanas: { valor: Pestana; texto: string }[] = [
    { valor: 'determinacion', texto: 'Determinación' },
    ...(d?.correccionMonetaria.aplica || semi ? [{ valor: 'cm' as const, texto: 'Corrección monetaria' }] : []),
    ...(d?.registros.aplica || transparente ? [{ valor: 'registros' as const, texto: transparente ? 'Atribución' : 'Registros' }] : []),
    { valor: 'conciliacion', texto: 'Conciliación' },
  ];
  const leida = parametros.get('ver') as Pestana | null;
  const pestana: Pestana = pestanas.some((p) => p.valor === leida) ? leida! : 'determinacion';

  const refrescar = () => qc.invalidateQueries({ queryKey: ['impuestos'] });

  /** Escribe en la API y refresca. Devuelve true si salió bien. */
  const ejecutar = async (accion: () => Promise<unknown>, mensaje?: string) => {
    setError('');
    setExito('');
    setOcupado(true);
    try {
      await accion();
      await refrescar();
      if (mensaje) setExito(mensaje);
      return true;
    } catch (e) {
      setError(mensajeError(e));
      return false;
    } finally {
      setOcupado(false);
    }
  };

  const recalcular = () =>
    ejecutar(async () => {
      const { data } = await api.post<Determinacion>(`/renta/${anio}/calcular`);
      qc.setQueryData(['impuestos', 'renta', anio], data);
    }, d?.guardada ? 'Determinación recalculada.' : 'Borrador guardado.');

  const estado = d ? ESTADOS_DETERMINACION[d.estado] : null;
  const cerrarDialogo = () => setDialogo(null);

  return (
    <div className="pagina pagina-ancha imprimible">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga no-imprimir"><Link to="/impuestos">Impuestos</Link></p>
          <h1>
            Renta anual {anio} {estado && <span className={`insignia ${estado.tono}`}>{estado.texto}</span>}
            {d && !d.guardada && <span className="insignia neutra">Sin guardar</span>}
          </h1>
          <p className="tenue">
            Año tributario {anio + 1}. Renta líquida imponible desde el libro tributario, impuesto de primera categoría y PPM.
            {d && <> Régimen: <strong>{NOMBRES_REGIMEN[d.regimen]}</strong>.</>}
          </p>
          {d && (
            <p className="tenue chico">
              Calculada el {fechaHora(d.calculadaEn)}
              {d.aprobadaEn && <> · Aprobada el {fechaHora(d.aprobadaEn)}{d.aprobadaPor && ` por ${d.aprobadaPor}`}</>}
            </p>
          )}
        </div>
        <div className="acciones-linea no-imprimir">
          <SelectorAnio anio={anio} alCambiar={(a) => { setError(''); setExito(''); cambiar({ anio: String(a) }); }} />
          {d && (
            <>
              <button className="boton secundario" onClick={() => window.print()}>Imprimir</button>
              {editable && (
                <button className="boton secundario" onClick={recalcular} disabled={ocupado}>
                  {ocupado ? 'Calculando…' : d.guardada ? 'Recalcular' : 'Guardar borrador'}
                </button>
              )}
              {editable && (
                <button
                  className="boton primario"
                  onClick={() => setDialogo('aprobar')}
                  disabled={ocupado || anio >= anioActual()}
                  title={anio >= anioActual() ? 'Solo se aprueba cuando el año terminó' : undefined}
                >
                  Aprobar
                </button>
              )}
              {d.estado === 'aprobada' && permisos.cerrar && !transparente && (
                <button className="boton primario" onClick={() => setDialogo('contabilizar')} disabled={ocupado}>Contabilizar</button>
              )}
              {d.estado !== 'borrador' && permisos.cerrar && (
                <button className="boton secundario" onClick={() => setDialogo('reabrir')} disabled={ocupado}>Reabrir</button>
              )}
            </>
          )}
        </div>
      </header>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {consulta.isLoading && <p className="tenue">Calculando la renta de {anio}…</p>}

      {d && (
        <>
          {/* El IPC faltante tiene su propio aviso, con el enlace para ingresarlo. */}
          <AdvertenciasRenta advertencias={d.advertencias.filter((a) => !a.startsWith('Falta el IPC'))} />
          {d.ipcFaltantes.length > 0 && (
            <Aviso tipo="practica">
              Falta el IPC de {d.ipcFaltantes.map(nombreMes).join(', ')}: los factores de esos meses quedan en 0.{' '}
              <Link to="/impuestos/configuracion">Ingrésalo en Configuración tributaria</Link>.
            </Aviso>
          )}
          {d.estado === 'aprobada' && (
            <Aviso tipo="info">
              La determinación está aprobada y congelada: para cambiarla, reábrela.
              {!transparente && ' Al contabilizarla se registra la provisión del impuesto' + (semi ? ' y la corrección monetaria' : '') + ' al 31 de diciembre.'}
            </Aviso>
          )}
          {(d.asientoProvision || d.asientoCm) && (
            <section className="tarjeta datos-fijos">
              {d.asientoProvision && <EnlaceAsiento texto="Provisión del impuesto" asiento={d.asientoProvision} ver={permisos.verAsientos} />}
              {d.asientoCm && <EnlaceAsiento texto="Corrección monetaria (libro tributario)" asiento={d.asientoCm} ver={permisos.verAsientos} />}
            </section>
          )}

          <div className="segmentos pestanas no-imprimir" role="tablist" aria-label="Renta anual">
            {pestanas.map((p) => (
              <button key={p.valor} role="tab" aria-selected={pestana === p.valor} className={pestana === p.valor ? 'activo' : ''} onClick={() => cambiar({ ver: p.valor === 'determinacion' ? '' : p.valor })}>
                {p.texto}
              </button>
            ))}
          </div>

          {pestana === 'determinacion' && <PestanaDeterminacion d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />}
          {pestana === 'cm' && <PestanaCorreccion d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />}
          {pestana === 'registros' && (transparente ? <PestanaAtribucion d={d} /> : <PestanaRegistros d={d} editable={editable} ejecutar={ejecutar} ocupado={ocupado} />)}
          {pestana === 'conciliacion' && <PestanaConciliacion d={d} />}
        </>
      )}

      {d && dialogo === 'aprobar' && (
        <DialogoAccion
          titulo={`Aprobar la renta de ${anio}`}
          boton="Aprobar"
          alCerrar={cerrarDialogo}
          alConfirmar={() => ejecutar(() => api.post(`/renta/${anio}/aprobar`), 'Determinación aprobada.')}
        >
          <p>Se congela el cálculo con sus ajustes{d.registros.aplica ? ' y se guardan los saldos finales de los registros' : ''}. El año siguiente toma de aquí la pérdida de arrastre{d.registros.aplica ? ' y los saldos iniciales' : ''}.</p>
          <ResumenCifras d={d} />
          <p className="tenue chico">Para cambiarla después, hay que reabrirla (con el permiso de cierre contable).</p>
        </DialogoAccion>
      )}
      {d && dialogo === 'contabilizar' && (
        <DialogoAccion
          titulo={`Contabilizar la renta de ${anio}`}
          boton="Contabilizar"
          alCerrar={cerrarDialogo}
          alConfirmar={() => ejecutar(() => api.post(`/renta/${anio}/contabilizar`), 'Determinación contabilizada.')}
        >
          <p>Se registran al 31 de diciembre de {anio}:</p>
          <ul className="lista-advertencias">
            <li>La provisión del impuesto en los dos libros: impuesto a la renta {formatearPesos(d.impuesto)}, contra el PPM y el impuesto por pagar (o por recuperar).</li>
            {semi && <li>La corrección monetaria, solo en el libro tributario ({montoConSigno(d.correccionMonetaria.total)} de efecto en la renta).</li>}
          </ul>
          <p className="tenue chico">Si diciembre de {anio} está cerrado, primero hay que reabrirlo en Contabilidad › Cierre.</p>
        </DialogoAccion>
      )}
      {d && dialogo === 'reabrir' && <DialogoReabrir anio={anio} contabilizada={d.estado === 'contabilizada'} alCerrar={cerrarDialogo} ejecutar={ejecutar} />}
    </div>
  );
}

function DialogoReabrir({ anio, contabilizada, alCerrar, ejecutar }: { anio: number; contabilizada: boolean; alCerrar(): void; ejecutar: Ejecutar }) {
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const valido = motivo.trim().length >= 5;
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!valido) return;
    setEnviando(true);
    await ejecutar(() => api.post(`/renta/${anio}/reabrir`, { motivo: motivo.trim() }), 'Determinación reabierta: vuelve a ser borrador.');
    alCerrar();
  };
  return (
    <Modal titulo={`Reabrir la renta de ${anio}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <p>
          La determinación vuelve a borrador y se borran los registros guardados del año.
          {contabilizada && ' Los asientos de la provisión y de la corrección monetaria se reversan.'}
        </p>
        <p className="tenue chico">Si el año {anio + 1} ya tiene una determinación aprobada, hay que reabrir esa primero.</p>
        <Campo etiqueta="Motivo" valor={motivo} alCambiar={setMotivo} required minLength={5} maxLength={300} ayuda="Queda en la auditoría. Mínimo 5 caracteres." />
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton peligro" disabled={enviando || !valido}>{enviando ? 'Reabriendo…' : 'Reabrir'}</button>
        </div>
      </form>
    </Modal>
  );
}
