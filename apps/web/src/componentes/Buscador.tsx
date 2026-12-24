import { type KeyboardEvent as TeclaReact, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaDia, nombreDocumento } from '../formato';
import Modal from '../paginas/pos/Modal';
import { Aviso } from './Campos';
import { IconoLupa } from './Iconos';
import { useMenu } from './menu';
import { RECIENTES, useListaPersistente } from './persistente';

type Tipo = 'producto' | 'cliente' | 'proveedor' | 'pedido' | 'documento' | 'guia' | 'cotizacion' | 'compra' | 'orden_compra' | 'traslado' | 'orden_servicio';

interface Resultado {
  tipo: Tipo;
  id: string;
  numero: number | null;
  dte: number | null;
  nombre: string | null;
  detalle: string | null;
  monto: number | null;
  fecha: string | null;
}

/** Lo que se puede elegir. Los recientes se guardan tal cual. */
interface Opcion {
  grupo: string;
  texto: string;
  detalle: string;
  /** Página que abre. */
  a?: string;
  /** Documento tributario: se abre su PDF. */
  pdf?: string;
}

const conNumero = (nombre: string) => (r: Resultado) => `${nombre} N° ${r.numero}`;
const TIPOS: Record<Tipo, { grupo: string; texto(r: Resultado): string; a?(id: string): string }> = {
  producto: { grupo: 'Productos', texto: (r) => r.nombre ?? '', a: (id) => `/productos/${id}` },
  cliente: { grupo: 'Clientes', texto: (r) => r.nombre ?? '', a: (id) => `/cobranza/clientes/${id}` },
  proveedor: { grupo: 'Proveedores', texto: (r) => r.nombre ?? '', a: (id) => `/proveedores?ver=${id}` },
  pedido: { grupo: 'Pedidos', texto: conNumero('Pedido'), a: (id) => `/pedidos/${id}` },
  documento: { grupo: 'Documentos emitidos', texto: (r) => nombreDocumento(r.dte!, r.numero) },
  guia: { grupo: 'Despachos', texto: conNumero('Despacho'), a: (id) => `/despachos/${id}` },
  cotizacion: { grupo: 'Cotizaciones', texto: conNumero('Cotización'), a: (id) => `/cotizaciones/${id}` },
  orden_servicio: { grupo: 'Servicio técnico', texto: conNumero('Orden de servicio'), a: (id) => `/servicio/${id}` },
  compra: { grupo: 'Compras', texto: (r) => nombreDocumento(r.dte!, r.numero), a: (id) => `/compras/${id}` },
  orden_compra: { grupo: 'Órdenes de compra', texto: conNumero('Orden de compra'), a: (id) => `/ordenes-compra/${id}` },
  traslado: { grupo: 'Traslados', texto: conNumero('Traslado'), a: (id) => `/inventario/traslados/${id}` },
};

const palabrasDe = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Buscador de la barra superior y de Ctrl+K: páginas, productos, clientes y documentos. */
export default function Buscador() {
  const { yo } = useAuth();
  const [abierto, setAbierto] = useState(false);
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      // Con otro diálogo abierto no se busca: se perdería lo que se está llenando.
      if (!document.querySelector('[role="dialog"][aria-modal="true"]')) setAbierto(true);
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, []);
  if (!yo) return null;
  return (
    <>
      <button type="button" className="buscador-boton" onClick={() => setAbierto(true)} aria-label="Buscar" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
        <IconoLupa tam={16} />
        <span className="solo-escritorio">Buscar</span>
        <kbd className="solo-escritorio">{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      {/* Fuera de la barra: su fondo difuminado atraparía al diálogo, que es de toda la pantalla. */}
      {abierto && createPortal(<Dialogo clave={`${RECIENTES}${yo.usuario.id}.${yo.empresa.id}`} alCerrar={() => setAbierto(false)} />, document.body)}
    </>
  );
}

function Dialogo({ clave, alCerrar }: { clave: string; alCerrar(): void }) {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const menu = useMenu();
  const id = useId();
  const [recientes, setRecientes] = useListaPersistente<Opcion>(clave, []);
  const [texto, setTexto] = useState('');
  const [consulta, setConsulta] = useState('');
  const [marcada, setMarcada] = useState(0);
  const [entrarAlLlegar, setEntrarAlLlegar] = useState(false);
  const [error, setError] = useState('');

  const limpio = texto.trim();
  useEffect(() => {
    const espera = setTimeout(() => setConsulta(limpio), 180);
    return () => clearTimeout(espera);
  }, [limpio]);
  const busca = limpio.length >= 2;
  const datos = useQuery({
    queryKey: ['buscar', consulta],
    queryFn: async ({ signal }) => (await api.get<Resultado[]>('/buscar', { params: { texto: consulta }, signal })).data,
    enabled: busca && consulta.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  /** Lo que se ve todavía es de lo que se había escrito antes. */
  const pendiente = busca && (consulta !== limpio || datos.isFetching) && !datos.isError;

  const paginas = (): Opcion[] => {
    const escritas = palabrasDe(limpio);
    if (!escritas.length) return [];
    const calza = (donde: string[]) => escritas.every((w) => donde.some((p) => p.startsWith(w)));
    // Los sinónimos esperan tres letras: con dos, casi cualquier cosa calza y taparía a los productos.
    const porSinonimo = limpio.length >= 3;
    return menu
      .flatMap((g) => g.items.map((it) => ({ it, grupo: g.grupo ?? '' })))
      .map(({ it, grupo }) => {
        const titulo = palabrasDe(it.texto);
        const orden = calza(titulo) ? (titulo[0].startsWith(escritas[0]) ? 0 : 1) : porSinonimo && calza([...titulo, ...palabrasDe(grupo), ...palabrasDe(it.palabras ?? '')]) ? 2 : null;
        return { orden, opcion: { grupo: 'Páginas', texto: it.texto, detalle: grupo, a: it.a } };
      })
      .filter((x) => x.orden !== null)
      .sort((a, b) => a.orden! - b.orden!)
      .slice(0, 6)
      .map((x) => x.opcion);
  };
  const deDato = (r: Resultado): Opcion => {
    const t = TIPOS[r.tipo];
    const texto = t.texto(r);
    return {
      grupo: t.grupo,
      texto,
      detalle: [r.nombre === texto ? null : r.nombre, r.detalle, r.fecha && fechaDia(r.fecha), r.monto !== null && formatearPesos(r.monto)].filter(Boolean).join(' · '),
      // Sin acceso a la cobranza, la ficha del cliente se ve en la lista de clientes.
      ...(r.tipo === 'cliente' && !puede('cobranza.ver') ? { a: `/clientes?buscar=${encodeURIComponent(r.nombre ?? '')}` } : t.a ? { a: t.a(r.id) } : { pdf: r.id }),
    };
  };
  // Con dos palabras o más puede ser una pregunta: va al final, y el asistente la deja escrita sin enviarla.
  const pregunta: Opcion[] = limpio.length >= 8 && limpio.includes(' ') && menu.some((g) => g.items.some((it) => it.a === '/asistente'))
    ? [{ grupo: 'Asistente', texto: `Preguntar: «${limpio}»`, detalle: '', a: `/asistente?pregunta=${encodeURIComponent(limpio)}` }] : [];
  const opciones = limpio ? [...paginas(), ...(busca ? (datos.data ?? []).map(deDato) : []), ...(pendiente ? [] : pregunta)] : recientes.map((r) => ({ ...r, grupo: 'Recientes' }));
  const actual = Math.min(marcada, opciones.length - 1);

  const elegir = async (o: Opcion | undefined) => {
    if (!o) return;
    const misma = (r: Opcion) => (r.a ?? r.pdf) === (o.a ?? o.pdf);
    if (o.grupo !== 'Asistente') setRecientes([o, ...recientes.filter((r) => !misma(r))].slice(0, 8));
    if (o.a) navegar(o.a);
    else {
      try {
        await abrirPdf(o.pdf!);
      } catch (e) {
        setError(mensajeError(e, 'No pudimos abrir el documento'));
        return;
      }
    }
    alCerrar();
  };

  // Un lector de códigos escribe y da Enter antes de que llegue la respuesta: se abre lo primero que llegue.
  const listaParaEntrar = entrarAlLlegar && !pendiente;
  useEffect(() => {
    if (!listaParaEntrar) return;
    setEntrarAlLlegar(false);
    void elegir(opciones[0]);
    // Solo cuando termina la búsqueda que se estaba esperando.
  }, [listaParaEntrar]);

  const tecla = (e: TeclaReact) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (opciones.length) setMarcada((actual + (e.key === 'ArrowDown' ? 1 : -1) + opciones.length) % opciones.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (pendiente && marcada === 0) setEntrarAlLlegar(true);
      else void elegir(opciones[actual]);
    }
  };
  useEffect(() => {
    document.getElementById(`${id}-${actual}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, actual]);

  const grupos = [...new Set(opciones.map((o) => o.grupo))];
  const sinResultados = busca && !pendiente && !opciones.length;

  return (
    <Modal titulo="Buscar" alCerrar={alCerrar} ancho>
      <div className="buscador">
        <input
          type="search" value={texto} onKeyDown={tecla} placeholder="Página, producto, cliente, RUT o número de documento" autoComplete="off" spellCheck={false} maxLength={60}
          onChange={(e) => { setTexto(e.target.value); setMarcada(0); setEntrarAlLlegar(false); setError(''); }}
          role="combobox" aria-label="Qué buscas" aria-expanded={opciones.length > 0} aria-controls={`${id}-lista`} aria-autocomplete="list"
          aria-activedescendant={opciones.length ? `${id}-${actual}` : undefined}
        />
        {error && <Aviso tipo="error">{error}</Aviso>}
        {busca && datos.isError && <Aviso tipo="error">{mensajeError(datos.error, 'No pudimos buscar en tus datos')}</Aviso>}
        <div className="buscador-lista" id={`${id}-lista`} role="listbox" aria-label="Resultados" aria-busy={pendiente}>
          {grupos.map((g) => (
            <div key={g} role="group" aria-label={g}>
              <div className="buscador-grupo" aria-hidden="true">{g}</div>
              {opciones.map((o, i) => o.grupo === g && (
                <div
                  key={o.a ?? o.pdf} id={`${id}-${i}`} role="option" aria-selected={i === actual} className="buscador-opcion"
                  onMouseMove={() => i !== actual && setMarcada(i)} onClick={() => void elegir(o)}
                >
                  <span>{o.texto}</span>
                  {o.detalle && <small className="tenue">{o.detalle}</small>}
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="tenue chico" role="status">
          {sinResultados ? 'No encontramos nada con ese texto.'
            : pendiente ? 'Buscando…'
              : limpio ? '' : recientes.length ? '' : 'Prueba con «factura 123», un RUT, un código de barras o el nombre de una página.'}
        </p>
      </div>
    </Modal>
  );
}
