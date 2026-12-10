import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { nombreRubro, plural, rutVisible } from '../../formato';
import type { Rubro } from '../../tipos';
import { nombrePeriodo } from '../contabilidad/tipos';
import { ORDEN_GRAVEDAD, TEXTO_GRAVEDAD, type EmpresaBandeja, type Gravedad, type PendienteBandeja, type BandejaContador } from './tipos';

/** 'AAAA-MM' -> 'Noviembre 2026'. */
const periodoVisible = (p: string | null | undefined) => {
  if (!p) return null;
  const [a, m] = p.split('-').map(Number);
  return a && m ? nombrePeriodo(a, m) : p;
};

const ESTADOS_F29: Record<string, string> = { borrador: 'En borrador', presentada: 'Presentada, sin pagar', pagada: 'Pagada' };

/** Opciones de la bandeja: compartida con el menú para decidir si se muestra el ítem. */
export const consultaBandeja = {
  queryKey: ['reportes', 'bandeja-contador'],
  queryFn: async () => (await api.get<BandejaContador>('/reportes/bandeja-contador')).data,
  staleTime: 5 * 60_000,
};

/**
 * Bandeja del contador: los pendientes de todas las empresas donde el usuario ve la contabilidad, ordenadas por la
 * gravedad de lo pendiente. Al abrir un pendiente se cambia a esa empresa y se navega a la página que corresponde.
 */
export default function Bandeja() {
  const { yo, cambiarEmpresa } = useAuth();
  const navegar = useNavigate();
  const consulta = useQuery(consultaBandeja);
  const [cambiando, setCambiando] = useState<string | null>(null);
  const [error, setError] = useState('');

  const abrir = async (empresa: EmpresaBandeja, enlace: string) => {
    setError('');
    if (empresa.activa || (yo && empresa.empresaId === yo.empresa.id)) {
      navegar(enlace);
      return;
    }
    setCambiando(empresa.empresaId);
    try {
      await cambiarEmpresa(empresa.empresaId);
      navegar(enlace);
    } catch (err) {
      setError(mensajeError(err, 'No se pudo cambiar de empresa.'));
    } finally {
      setCambiando(null);
    }
  };

  // La API ya las entrega ordenadas por gravedad (las más graves primero) y luego por nombre.
  const empresas = consulta.data?.empresas ?? [];
  const conPendientes = empresas.filter((e) => e.pendientes.length > 0 || e.error).length;

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/">Inicio</Link></p>
        <h1>Bandeja del contador</h1>
        <p className="tenue">
          Lo pendiente en cada empresa donde llevas la contabilidad, de lo más urgente a lo menos. Al abrir un pendiente se cambia a esa empresa.
        </p>
      </header>

      {(error || consulta.error) && <Aviso tipo="error">{error || mensajeError(consulta.error)}</Aviso>}
      {consulta.data?.advertencias.map((a, i) => <Aviso key={i} tipo="practica">{a}</Aviso>)}
      {consulta.isLoading && <p className="tenue">Revisando tus empresas…</p>}
      {consulta.data && empresas.length === 0 && (
        <div className="tarjeta vacio">
          <strong>No llevas la contabilidad de ninguna empresa</strong>
          <span className="tenue">Aquí aparecen las empresas donde tu rol puede ver la contabilidad.</span>
        </div>
      )}
      {consulta.data && empresas.length > 0 && (
        <p className="tenue chico">
          {plural(empresas.length, 'empresa')} · {conPendientes ? `${conPendientes} con pendientes` : 'todas al día'}
          {consulta.isFetching ? ' · actualizando…' : ''}{' '}
          <button className="enlace-boton" onClick={() => consulta.refetch()} disabled={consulta.isFetching}>Actualizar</button>
        </p>
      )}

      <div className="bandeja">
        {empresas.map((e) => {
          const activa = e.activa || yo?.empresa.id === e.empresaId;
          return (
            <section key={e.empresaId} className={`tarjeta empresa-bandeja${activa ? ' activa' : ''}`} aria-label={e.nombre}>
              <div className="tarjeta-encabezado">
                <div>
                  <h2>
                    {e.nombre}
                    {activa && <span className="insignia exito">Empresa activa</span>}
                  </h2>
                  <p className="tenue chico">
                    {rutVisible(e.rut)} · {nombreRubro(e.rubro as Rubro)} · tu rol: {e.rol}
                  </p>
                </div>
                <dl className="bandeja-estado chico">
                  <div>
                    <dt className="tenue">Último mes cerrado</dt>
                    <dd>{periodoVisible(e.ultimoPeriodoCerrado) ?? 'Ninguno'}</dd>
                  </div>
                  {e.f29 && (
                    <div>
                      <dt className="tenue">F29 {periodoVisible(e.f29.periodo)}</dt>
                      <dd>{e.f29.estado ? ESTADOS_F29[e.f29.estado] ?? e.f29.estado : 'Sin preparar'}</dd>
                    </div>
                  )}
                </dl>
              </div>
              {e.error ? (
                <p className="bloque-error">No se pudo revisar esta empresa. <span className="tenue">{e.error}</span></p>
              ) : e.pendientes.length === 0 ? (
                <p className="texto-exito chico"><span aria-hidden="true">✓</span> Sin pendientes.</p>
              ) : (
                <ul className="lista-alertas">
                  {[...e.pendientes]
                    .sort((a, b) => ORDEN_GRAVEDAD[a.gravedad] - ORDEN_GRAVEDAD[b.gravedad])
                    .map((p) => (
                      <li key={p.clave} className={`alerta-${p.gravedad}`}>
                        <InsigniaGravedad gravedad={p.gravedad} />
                        <span className="alerta-texto">
                          {p.texto}
                          <DetallePendiente p={p} />
                        </span>
                        <button className="boton secundario chico" onClick={() => abrir(e, p.enlace)} disabled={cambiando !== null}>
                          {cambiando === e.empresaId ? 'Cambiando…' : activa ? 'Abrir' : 'Cambiar y abrir'}
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function InsigniaGravedad({ gravedad }: { gravedad: Gravedad }) {
  return <span className={`insignia gravedad-${gravedad}`}>{TEXTO_GRAVEDAD[gravedad]}</span>;
}

function DetallePendiente({ p }: { p: PendienteBandeja }) {
  const partes = [p.cantidad ? p.cantidad.toLocaleString('es-CL') : null, p.monto ? formatearPesos(p.monto) : null].filter(Boolean);
  if (!partes.length) return null;
  return <span className="tenue"> · {partes.join(' · ')}</span>;
}
