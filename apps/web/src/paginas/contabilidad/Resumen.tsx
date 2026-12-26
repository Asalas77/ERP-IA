import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, plural } from '../../formato';
import { hoy, nombreOrigen, nombrePeriodo, nombreTipoAsiento, numeroAsiento, restarMeses, type ResultadoRecontabilizar, type ResumenContable } from './tipos';

const ACCESOS: { a: string; texto: string; detalle: string; permiso?: string }[] = [
  { a: '/contabilidad/asientos', texto: 'Asientos', detalle: 'Todos los asientos, automáticos y manuales' },
  { a: '/contabilidad/diario', texto: 'Libro diario', detalle: 'Los asientos del período, en orden' },
  { a: '/contabilidad/mayor', texto: 'Libro mayor', detalle: 'Movimientos y saldo de una cuenta' },
  { a: '/contabilidad/balance', texto: 'Balance de 8 columnas', detalle: 'Sumas, saldos, inventario y resultados' },
  { a: '/contabilidad/cuentas', texto: 'Plan de cuentas', detalle: 'Las cuentas de la empresa' },
  { a: '/contabilidad/estados', texto: 'Estados financieros', detalle: 'Situación, resultados, patrimonio y flujo' },
  { a: '/contabilidad/cierre', texto: 'Cierre de mes', detalle: 'Lista de verificación, cierre del mes y del ejercicio' },
  { a: '/activos', texto: 'Activos fijos', detalle: 'Altas, bajas y depreciación' },
];

/** Estado de la contabilidad: período en curso, último asiento y lo que falta llevar al libro. */
export default function Resumen() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const resumen = useQuery({ queryKey: ['contabilidad', 'resumen'], queryFn: async () => (await api.get<ResumenContable>('/contabilidad/resumen')).data });
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const [resultado, setResultado] = useState<ResultadoRecontabilizar | null>(null);

  const contabilizar = async () => {
    setError('');
    setResultado(null);
    setOcupado(true);
    try {
      const hasta = hoy();
      const { data } = await api.post<ResultadoRecontabilizar>('/contabilidad/recontabilizar', { desde: restarMeses(hasta, 24), hasta });
      setResultado(data);
      await qc.invalidateQueries({ queryKey: ['contabilidad'] });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const r = resumen.data;
  const u = r?.ultimoAsiento;
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Contabilidad</h1>
          <p className="tenue">Las ventas, compras, pagos y movimientos de stock y caja se contabilizan solos. Aquí revisas los libros y registras lo que falta.</p>
        </div>
        {puede('contabilidad.asientos') && (
          <div className="acciones-linea">
            <Link to="/contabilidad/asientos/nuevo" className="boton primario"><IconoMas tam={16} /> Nuevo asiento</Link>
          </div>
        )}
      </header>
      {(error || resumen.error) && <Aviso tipo="error">{error || mensajeError(resumen.error)}</Aviso>}

      {r && (
        <section className="tarjeta cifras">
          <div>
            <span className="tenue chico">Período actual</span>
            <strong>{nombrePeriodo(r.periodoActual.anio, r.periodoActual.mes)}</strong>
            <span>{r.periodoActual.estado === 'cerrado' ? <span className="insignia neutra">Cerrado</span> : <span className="insignia exito">Abierto</span>}</span>
          </div>
          <div>
            <span className="tenue chico">Asientos del mes</span>
            <strong>{r.asientosMes.toLocaleString('es-CL')}</strong>
          </div>
          <div className={r.sinContabilizar ? 'con-aviso' : undefined}>
            <span className="tenue chico">Hechos sin contabilizar</span>
            <strong>{r.sinContabilizar.toLocaleString('es-CL')}</strong>
            {r.sinContabilizar > 0 && puede('contabilidad.asientos') && (
              <button className="boton secundario chico" onClick={contabilizar} disabled={ocupado}>{ocupado ? 'Contabilizando…' : 'Contabilizar pendientes'}</button>
            )}
          </div>
        </section>
      )}

      {r && r.sinContabilizar > 0 && !resultado && (
        <Aviso tipo="practica">
          Hay {plural(r.sinContabilizar, 'hecho', 'hechos')} de los últimos 24 meses (ventas, compras, pagos o movimientos registrados antes de activar la contabilidad) que todavía no están en el libro.
          {!puede('contabilidad.asientos') && ' Pídele a quien lleva la contabilidad que los contabilice.'}
        </Aviso>
      )}
      {resultado && (
        <Aviso tipo={resultado.errores.length ? 'practica' : 'exito'}>
          {resultado.creados ? `Se ${resultado.creados === 1 ? 'creó' : 'crearon'} ${plural(resultado.creados, 'asiento')}.` : 'No se creó ningún asiento.'}
          {resultado.omitidos ? ` ${plural(resultado.omitidos, 'hecho omitido', 'hechos omitidos')}.` : ''}
          {resultado.errores.length > 0 && (
            <details>
              <summary>No se pudieron contabilizar ({resultado.errores.length})</summary>
              <ul className="lista-errores">
                {resultado.errores.map((e, i) => <li key={i}><strong>{nombreOrigen(e.origen)}:</strong> {e.mensaje}</li>)}
              </ul>
            </details>
          )}
        </Aviso>
      )}

      <section className="tarjeta">
        <h2>Último asiento</h2>
        {u ? (
          <p className="ultimo-asiento">
            <Link to={`/contabilidad/asientos/${u.id}`}><strong>{numeroAsiento(u)}</strong></Link> · {fechaDia(u.fecha)} · {nombreTipoAsiento(u.tipo)}
            {u.origen ? ` (${nombreOrigen(u.origen)})` : ''} · {u.glosa} · <strong>{formatearPesos(u.total)}</strong>
          </p>
        ) : (
          <p className="tenue">{r ? 'Todavía no hay asientos.' : resumen.error ? '' : 'Cargando…'}</p>
        )}
      </section>

      <nav className="accesos-contables" aria-label="Libros y reportes">
        {ACCESOS.filter((a) => !a.permiso || puede(a.permiso)).map((a) => (
          <Link key={a.a} to={a.a} className="tarjeta acceso-contable">
            <strong>{a.texto}</strong>
            <span className="tenue chico">{a.detalle}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
