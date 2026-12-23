import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, mensajeError } from '../api';
import { fechaHora } from '../formato';
import { IconoCampana } from './Iconos';

interface Notificacion {
  id: string;
  titulo: string;
  cuerpo: string | null;
  enlace: string | null;
  creadaEn: string;
  leida: boolean;
}

const PAGINA = 20;
const MAXIMO = 100;

/** Campana de la barra superior con los avisos sin leer (hito M4). */
export default function Notificaciones() {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [abierto, setAbierto] = useState(false);
  const [limite, setLimite] = useState(PAGINA);
  const [error, setError] = useState('');
  const campana = useRef<HTMLButtonElement>(null);
  const caja = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: PointerEvent) => !caja.current?.contains(e.target as Node) && setAbierto(false);
    document.addEventListener('pointerdown', fuera);
    return () => document.removeEventListener('pointerdown', fuera);
  }, [abierto]);
  const cuenta = useQuery({
    queryKey: ['notificaciones', 'sin-leer'],
    queryFn: async () => (await api.get<{ sinLeer: number }>('/notificaciones/sin-leer')).data.sinLeer,
    refetchInterval: 60_000,
    refetchOnWindowFocus: 'always',
    retry: false,
  });
  const lista = useQuery({
    queryKey: ['notificaciones', 'lista', limite],
    queryFn: async () => (await api.get<{ datos: Notificacion[]; total: number }>('/notificaciones', { params: { limite } })).data,
    enabled: abierto,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const sinLeer = cuenta.data ?? 0;
  const datos = lista.data?.datos;

  const marcar = async (ruta: string) => {
    setError('');
    try {
      await api.post(`/notificaciones/${ruta}`);
      await qc.invalidateQueries({ queryKey: ['notificaciones'] });
    } catch (e) {
      setError(mensajeError(e));
    }
  };
  const abrir = (n: Notificacion) => {
    if (!n.leida) void marcar(`${n.id}/leer`);
    if (!n.enlace) return;
    setAbierto(false);
    navegar(n.enlace);
  };
  const tecla = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !abierto) return;
    e.stopPropagation();
    setAbierto(false);
    campana.current?.focus();
  };

  return (
    <div ref={caja} className="notificaciones" onKeyDown={tecla} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setAbierto(false)}>
      <button ref={campana} type="button" className="boton fantasma notificaciones-campana" aria-expanded={abierto} aria-label={sinLeer ? `Avisos: ${sinLeer} sin leer` : 'Avisos'} onClick={() => setAbierto(!abierto)}>
        <IconoCampana tam={20} />
        {sinLeer > 0 && <span className="notificaciones-cuenta" aria-hidden="true">{sinLeer > 99 ? '99+' : sinLeer}</span>}
      </button>
      {abierto && (
        <section className="notificaciones-panel" aria-label="Avisos">
          <header>
            <h2>Avisos</h2>
            {sinLeer > 0 && <button type="button" className="boton fantasma chico" onClick={() => void marcar('leer-todas')}>Marcar todos como leídos</button>}
          </header>
          {(error || lista.error) && <p className="texto-peligro chico" role="alert">{error || mensajeError(lista.error)}</p>}
          {lista.isLoading && <p className="tenue">Cargando…</p>}
          {datos?.length === 0 && <p className="tenue">No tienes avisos. Aquí llegan los de tus alertas.</p>}
          <ul>
            {datos?.map((n) => (
              <li key={n.id}>
                <button type="button" className={n.leida ? undefined : 'sin-leer'} onClick={() => abrir(n)}>
                  <strong>{!n.leida && <span className="visualmente-oculto">Sin leer: </span>}{n.titulo}</strong>
                  {n.cuerpo && <span>{n.cuerpo}</span>}
                  <span className="tenue chico">{fechaHora(n.creadaEn)}</span>
                </button>
              </li>
            ))}
          </ul>
          {lista.data && lista.data.total > limite && limite < MAXIMO && <button type="button" className="boton secundario chico" onClick={() => setLimite(limite + PAGINA)}>Ver más</button>}
        </section>
      )}
    </div>
  );
}
