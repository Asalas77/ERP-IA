import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import axios, { type AxiosError } from 'axios';
import { formatearPesos } from '@erpia/dominio';
import { mensajeError } from '../../api';
import Foto from '../../componentes/Foto';
import Modal from '../../componentes/Modal';
import { plural } from '../../formato';
import local from '../../ilustraciones/local-restaurante.svg';
import ElegirPlatos, { LineasNuevas } from './ElegirPlatos';
import { type Avance, type Carta, cuerpoDe, type LineaNueva, nuevoId, totalNuevo, unidadesDe } from './tipos';

// Sin la sesión de la app: esta página es de quien se sienta a la mesa, aunque el celular sea de alguien del local.
const qr = axios.create({ baseURL: '/api/qr' });

interface DatosMesa {
  local: string;
  mesa: string;
  pideDesdeAqui: boolean;
  mesaAbierta: boolean;
  pago: 'al_final' | 'al_pedir';
  carta: Carta;
}
interface MisPedidos {
  mesaAbierta: boolean;
  llamado: 'mozo' | 'cuenta' | null;
  pedidos: { id: string; avance: Avance; motivo: string | null; creadoEn: string; total: number; lineas: { descripcion: string; cantidad: number; modificadores: string[]; nota: string | null }[] }[];
}

const AVANCES: Record<Avance, { texto: string; detalle: string }> = {
  por_aprobar: { texto: 'Esperando al mozo', detalle: 'El mozo lo revisa y lo manda a la cocina.' },
  por_pagar: { texto: 'Falta pagarlo', detalle: 'Está aprobado. Págalo en la caja para que empiecen a prepararlo.' },
  en_preparacion: { texto: 'En preparación', detalle: 'Ya lo están preparando.' },
  listo: { texto: 'Listo', detalle: 'Va camino a tu mesa.' },
  rechazado: { texto: 'No se pudo tomar', detalle: '' },
  anulado: { texto: 'Anulado', detalle: '' },
};

/** Lee y guarda en el celular; en modo privado puede no estar disponible, y la página funciona igual hasta que se cierre. */
const guardar = (clave: string, valor: string) => {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Sin almacenamiento: se pierde al recargar.
  }
};
const leer = (clave: string) => {
  try {
    return localStorage.getItem(clave);
  } catch {
    return null;
  }
};
const leerLineas = (clave: string): LineaNueva[] => {
  try {
    const x: unknown = JSON.parse(leer(clave) ?? '[]');
    return Array.isArray(x) ? (x as LineaNueva[]) : [];
  } catch {
    return [];
  }
};

/** Lo que ve quien escanea el QR de su mesa: la carta, su pedido y cómo va. Nada se prepara hasta que el mozo lo aprueba. */
export default function Comensal({ codigo }: { codigo: string }) {
  const claveCarrito = `erpia.mesa.${codigo}`;
  const [dispositivo] = useState(() => {
    const id = leer('erpia.mesa.dispositivo') ?? nuevoId();
    guardar('erpia.mesa.dispositivo', id);
    return id;
  });
  const [vista, setVista] = useState<'carta' | 'pedidos'>('carta');
  const [lineas, setLineas] = useState<LineaNueva[]>(() => leerLineas(claveCarrito));
  const [nombre, setNombre] = useState(() => leer('erpia.mesa.nombre') ?? '');
  const [revisando, setRevisando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  // El mismo hasta que se envía: si la señal se corta a medio camino, reintentar no pide dos veces.
  const idPedido = useRef(nuevoId());

  const datos = useQuery({
    queryKey: ['qr', codigo], queryFn: async () => (await qr.get<DatosMesa>(`/${codigo}`)).data, refetchInterval: 60_000, refetchOnWindowFocus: true,
    // Un código que no existe no mejora reintentando.
    retry: (veces, e) => veces < 2 && (e as AxiosError).response?.status !== 404,
  });
  const mios = useQuery({
    queryKey: ['qr', codigo, 'pedidos'],
    queryFn: async () => (await qr.get<MisPedidos>(`/${codigo}/pedidos`, { params: { dispositivo } })).data,
    enabled: !!datos.data?.pideDesdeAqui, refetchInterval: 8000, refetchOnWindowFocus: true,
  });

  useEffect(() => guardar(claveCarrito, JSON.stringify(lineas)), [claveCarrito, lineas]);
  useEffect(() => {
    if (datos.data) document.title = `${datos.data.local} · Mesa ${datos.data.mesa}`;
  }, [datos.data]);

  if (datos.isPending) return <div className="pantalla-carga" role="status">Abriendo la carta…</div>;
  if (!datos.data) {
    const noSirve = (datos.error as AxiosError)?.response?.status === 404;
    return (
      <main className="comensal comensal-error">
        <img src={local} alt="" width="220" height="160" />
        <h1>{noSirve ? 'Este código ya no sirve' : 'No pudimos abrir la carta'}</h1>
        <p>{noSirve ? 'Pide ayuda al personal del local.' : mensajeError(datos.error, 'Revisa tu conexión a internet.')}</p>
        {!noSirve && <button className="boton primario grande" onClick={() => void datos.refetch()}>Reintentar</button>}
      </main>
    );
  }

  const d = datos.data;
  const abierta = mios.data?.mesaAbierta ?? d.mesaAbierta;
  const pedidos = mios.data?.pedidos ?? [];

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    setError('');
    guardar('erpia.mesa.nombre', nombre.trim());
    try {
      await qr.post(`/${codigo}/pedidos`, { id: idPedido.current, dispositivo, lineas: cuerpoDe(lineas), ...(nombre.trim() ? { nombre: nombre.trim() } : {}) });
      idPedido.current = nuevoId();
      setLineas([]);
      setRevisando(false);
      setVista('pedidos');
      await mios.refetch();
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(mensajeError(err, 'No pudimos enviar tu pedido. Revisa la conexión e inténtalo de nuevo: no se pedirá dos veces.'));
      // Algo se acabó o cambió de precio: se muestra la carta al día.
      if ((err as AxiosError).response) void datos.refetch();
    } finally {
      setEnviando(false);
    }
  };
  const llamar = async (para: 'mozo' | 'cuenta') => {
    setAviso('');
    try {
      await qr.post(`/${codigo}/llamar`, { para });
      setAviso(para === 'cuenta' ? 'Avisamos que quieres la cuenta.' : 'Avisamos al mozo: ya viene.');
      void mios.refetch();
    } catch (err) {
      setAviso(mensajeError(err));
    }
  };

  return (
    <div className="comensal">
      <header className="comensal-portada">
        <div>
          <h1>{d.local}</h1>
          <p>Mesa {d.mesa}</p>
        </div>
        <img src={local} alt="" width="150" height="110" />
      </header>

      {d.pideDesdeAqui && (
        <div className="comensal-barra">
          <div className="segmentos" role="radiogroup" aria-label="Qué ver">
            <button type="button" role="radio" aria-checked={vista === 'carta'} className={vista === 'carta' ? 'activo' : ''} onClick={() => setVista('carta')}>Carta</button>
            <button type="button" role="radio" aria-checked={vista === 'pedidos'} className={vista === 'pedidos' ? 'activo' : ''} onClick={() => setVista('pedidos')}>Mis pedidos{pedidos.length ? ` (${pedidos.length})` : ''}</button>
          </div>
        </div>
      )}
      {aviso && <div className="aviso aviso-info" role="status">{aviso}</div>}
      {!d.pideDesdeAqui && <div className="aviso aviso-info">Mira la carta y pide al mozo cuando quieras.</div>}
      {d.pideDesdeAqui && !abierta && <div className="aviso aviso-practica">Tu mesa todavía no está abierta. Elige con calma y avisa al mozo para poder enviar tu pedido.</div>}

      {vista === 'carta' || !d.pideDesdeAqui ? (
        d.pideDesdeAqui ? <ElegirPlatos carta={d.carta} lineas={lineas} alAgregar={(l) => setLineas((x) => [...x, l])} /> : <SoloCarta carta={d.carta} />
      ) : (
        <main className="comensal-pedidos">
          {!pedidos.length && <p className="vacio tenue">Todavía no has pedido nada. Elige en la carta y envía tu pedido.</p>}
          {pedidos.map((p) => (
            <article key={p.id} className={`pedido-estado avance-${p.avance}`}>
              <header>
                <strong>{AVANCES[p.avance].texto}</strong>
                <span>{new Date(p.creadoEn).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}</span>
              </header>
              <p className="chico">{p.motivo ?? AVANCES[p.avance].detalle}</p>
              <ul>
                {p.lineas.map((l, i) => (
                  <li key={i}>{l.cantidad} × {l.descripcion}{l.modificadores.length > 0 && <span className="chico tenue"> · {l.modificadores.join(' · ')}</span>}{l.nota && <span className="chico tenue"> » {l.nota}</span>}</li>
                ))}
              </ul>
              <strong>{formatearPesos(p.total)}</strong>
            </article>
          ))}
          {abierta && (
            <div className="comensal-llamar">
              <button className="boton secundario" onClick={() => llamar('mozo')}>Llamar al mozo</button>
              <button className="boton secundario" onClick={() => llamar('cuenta')}>Pedir la cuenta</button>
            </div>
          )}
          <p className="chico tenue">Aquí ves lo que pediste desde este celular. La cuenta de la mesa, con todo, la lleva el mozo.</p>
        </main>
      )}

      {lineas.length > 0 && d.pideDesdeAqui && (
        <div className="comensal-pie">
          <button className="boton primario grande" onClick={() => { setError(''); setRevisando(true); }}>
            <span>Ver mi pedido ({unidadesDe(lineas)})</span>
            <strong>{formatearPesos(totalNuevo(lineas))}</strong>
          </button>
        </div>
      )}
      {revisando && (
        <Modal titulo="Mi pedido" alCerrar={() => setRevisando(false)}>
          <form className="formulario" onSubmit={enviar}>
            {lineas.length ? <LineasNuevas lineas={lineas} alCambiar={setLineas} /> : <p className="tenue">Tu pedido está vacío.</p>}
            <div className="campo">
              <label htmlFor="nombre-comensal">Tu nombre (opcional)</label>
              <input id="nombre-comensal" maxLength={40} autoComplete="given-name" value={nombre} onChange={(e) => setNombre(e.target.value)} />
              <small className="campo-ayuda">Para saber a quién llevarle cada plato.</small>
            </div>
            <div className="cobro-total"><span>Total</span><strong>{formatearPesos(totalNuevo(lineas))}</strong></div>
            <p className="chico tenue">
              {d.pago === 'al_final' ? 'El mozo lo revisa y lo manda a la cocina. Pagas al final.' : 'El mozo lo revisa, pagas en la caja y empiezan a prepararlo.'} Si hay una promoción, se descuenta al pagar.
            </p>
            {error && <div className="aviso aviso-error" role="alert">{error}</div>}
            {!abierta && <div className="aviso aviso-practica">Tu mesa todavía no está abierta: avisa al mozo.</div>}
            <div className="acciones">
              <button type="button" className="boton secundario" onClick={() => setRevisando(false)}>Seguir eligiendo</button>
              <button className="boton primario grande" disabled={enviando || !lineas.length || !abierta}>{enviando ? 'Enviando…' : `Pedir ${plural(unidadesDe(lineas), 'producto')}`}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

/** La carta para mirar, cuando el local toma los pedidos solo con el mozo. */
function SoloCarta({ carta }: { carta: Carta }) {
  return (
    <div className="carta">
      {[...carta.categorias, { id: null, nombre: 'Otros' }].map((c, i) => {
        const productos = carta.productos.filter((p) => p.categoriaId === c.id);
        return productos.length ? (
          <section key={c.id ?? 'otros'} data-tono={i % 8} className="carta-seccion">
            <h2>{c.nombre}</h2>
            <ul>
              {productos.map((p) => (
                <li key={p.id}>
                  <div className="carta-plato">
                    <Foto id={p.foto} clase="carta-foto" />
                    <span className="carta-nombre">{p.nombre}</span>
                    {p.descripcion && <span className="chico tenue">{p.descripcion}</span>}
                    <strong>{p.agotado ? 'Se acabó por hoy' : formatearPesos(p.precio)}</strong>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null;
      })}
    </div>
  );
}
