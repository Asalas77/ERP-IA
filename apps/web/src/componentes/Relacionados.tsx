import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaDia, nombreDocumento } from '../formato';
import { ESTADOS_ORDEN, nombreCompra } from '../paginas/compras/tipos';
import Modal from './Modal';
import { Aviso } from './Campos';

type Tipo = 'traslado' | 'orden_servicio' | 'cotizacion' | 'pedido' | 'despacho' | 'venta' | 'devolucion' | 'cobro' | 'importacion' | 'orden_compra' | 'recepcion' | 'compra' | 'pago' | 'devolucion_proveedor' | 'solicitud_compra' | 'cotizacion_compra' | 'contrato' | 'recurrente';

interface Relacionado {
  tipo: Tipo;
  id: string;
  numero: number | null;
  /** Tipo de la venta, de la compra o de la guía, o medio del cobro o pago. */
  clase: string | null;
  estado: string;
  fecha: string;
  monto: number | null;
  dte: { id: string; tipo: number; folio: number | null; estado: string } | null;
  actual: boolean;
  desde: string[];
}
interface Cadena {
  truncado: boolean;
  documentos: Relacionado[];
}

const esNota = (d: Relacionado) => d.tipo === 'devolucion' || d.clase === 'nota_debito' || d.clase === 'nota_credito';
/** Las etapas, en el orden en que ocurren. Una cadena es de ventas o de compras, nunca de ambas. */
const ETAPAS: { titulo: string; es(d: Relacionado): boolean }[] = [
  { titulo: 'Contrato', es: (d) => d.tipo === 'contrato' },
  { titulo: 'Recurrente', es: (d) => d.tipo === 'recurrente' },
  { titulo: 'Solicitud de compra', es: (d) => d.tipo === 'solicitud_compra' },
  { titulo: 'Cotización a proveedores', es: (d) => d.tipo === 'cotizacion_compra' },
  { titulo: 'Traslado', es: (d) => d.tipo === 'traslado' },
  { titulo: 'Servicio técnico', es: (d) => d.tipo === 'orden_servicio' },
  { titulo: 'Cotización', es: (d) => d.tipo === 'cotizacion' },
  { titulo: 'Pedido', es: (d) => d.tipo === 'pedido' },
  { titulo: 'Despacho', es: (d) => d.tipo === 'despacho' && d.clase !== 'devolucion' },
  { titulo: 'Venta', es: (d) => d.tipo === 'venta' && !esNota(d) },
  { titulo: 'Importación', es: (d) => d.tipo === 'importacion' },
  { titulo: 'Orden de compra', es: (d) => d.tipo === 'orden_compra' },
  { titulo: 'Recepción', es: (d) => d.tipo === 'recepcion' },
  { titulo: 'Compra', es: (d) => d.tipo === 'compra' && !esNota(d) },
  { titulo: 'Devolución a proveedor', es: (d) => d.tipo === 'devolucion_proveedor' },
  { titulo: 'Guía de devolución', es: (d) => d.tipo === 'despacho' && d.clase === 'devolucion' },
  { titulo: 'Notas', es: esNota },
  { titulo: 'Cobro', es: (d) => d.tipo === 'cobro' },
  { titulo: 'Pago', es: (d) => d.tipo === 'pago' },
];

const RUTAS: Partial<Record<Tipo, { a(id: string): string; permiso: string }>> = {
  // La API solo entrega los contratos que la persona puede ver.
  contrato: { a: (id) => `/contratos/${id}`, permiso: '' },
  recurrente: { a: (id) => `/recurrentes/${id}`, permiso: 'recurrentes.gestionar' },
  solicitud_compra: { a: (id) => `/solicitudes-compra/${id}`, permiso: 'compras.ver' },
  cotizacion_compra: { a: (id) => `/cotizaciones-compra/${id}`, permiso: 'compras.ver' },
  traslado: { a: (id) => `/inventario/traslados/${id}`, permiso: 'stock.trasladar' },
  orden_servicio: { a: (id) => `/servicio/${id}`, permiso: 'servicio.gestionar' },
  cotizacion: { a: (id) => `/cotizaciones/${id}`, permiso: 'ventas.crear' },
  pedido: { a: (id) => `/pedidos/${id}`, permiso: 'pedidos.ver' },
  despacho: { a: (id) => `/despachos/${id}`, permiso: 'pedidos.ver' },
  importacion: { a: (id) => `/importaciones/${id}`, permiso: 'compras.ver' },
  orden_compra: { a: (id) => `/ordenes-compra/${id}`, permiso: 'compras.ver' },
  compra: { a: (id) => `/compras/${id}`, permiso: 'compras.ver' },
  devolucion_proveedor: { a: (id) => `/devoluciones-proveedor/${id}`, permiso: 'compras.ver' },
};

/** Los estados que dicen algo. «Vigente» o «registrada» no aportan: no se muestran. */
const ESTADOS: Record<string, [texto: string, tono: 'exito' | 'neutra' | 'practica' | 'peligro']> = {
  borrador: ['Borrador', 'neutra'], pausada: ['Pausada', 'practica'], terminado: ['Terminado', 'neutra'], terminada: ['Terminada', 'neutra'], confirmado: ['Confirmado', 'exito'], cerrado: ['Cerrado', 'neutra'], anulado: ['Anulado', 'neutra'], anulada: ['Anulada', 'neutra'],
  pedida: ['Con pedido', 'exito'], vendida: ['Vendida', 'exito'], en_transito: ['En tránsito', 'practica'], recibido: ['Recibido', 'exito'],
  recibida: ['Recibida', 'practica'], por_aprobar: ['Espera aprobación', 'practica'], en_reparacion: ['En reparación', 'practica'], lista: ['Lista', 'exito'], entregada: ['Entregada', 'neutra'],
  facturado: ['Facturado', 'exito'], pendiente: ['Por cobrar', 'practica'], pagada: ['Pagada', 'exito'], castigada: ['Castigada', 'peligro'], cedida: ['Cedida', 'neutra'],
  por_revisar: ['Por revisar', 'practica'], aceptada: ['Aceptada', 'exito'], reclamada: ['Reclamada', 'peligro'], abierta: ['Abierta', 'practica'], costeada: ['Costeada', 'exito'],
  emitida: ['Espera nota de crédito', 'practica'], acreditada: ['Acreditada', 'exito'], cerrada: ['Cerrada', 'neutra'],
};

function nombre(d: Relacionado): string {
  const n = d.numero === null ? '' : ` N° ${d.numero}`;
  switch (d.tipo) {
    case 'venta': return d.dte ? nombreDocumento(d.dte.tipo, d.dte.folio) : `Venta${n}`;
    case 'devolucion': return d.dte ? nombreDocumento(d.dte.tipo, d.dte.folio) : 'Devolución';
    case 'despacho': return d.dte ? nombreDocumento(d.dte.tipo, d.dte.folio).replace('Guía de despacho', 'Guía') : `Despacho${n}`;
    case 'compra': return nombreCompra(d.clase!, d.numero);
    case 'orden_compra': return `Orden${n}`;
    default: return `${{ contrato: 'Contrato', recurrente: 'Recurrente', traslado: 'Traslado', orden_servicio: 'Orden de servicio', cotizacion: 'Cotización', pedido: 'Pedido', cobro: 'Cobro', importacion: 'Importación', recepcion: 'Recepción', solicitud_compra: 'Solicitud', cotizacion_compra: 'Cotización', pago: 'Pago', devolucion_proveedor: 'Devolución' }[d.tipo]}${n}`;
  }
}

/**
 * Sección de una página de detalle. No aparece si el documento no se relaciona con ningún otro. `documento` son los datos
 * de la página: cuando cambian (se despacha, se paga), la cadena se vuelve a pedir.
 */
export default function Relacionados({ tipo, documento }: { tipo: Tipo; documento: { id: string } }) {
  const { data } = useCadena(tipo, documento.id, documento);
  if (!data || data.documentos.length < 2) return null;
  return (
    <section className="tarjeta no-imprimir">
      <h2>Documentos relacionados</h2>
      <Mapa cadena={data} />
    </section>
  );
}

/** El mismo mapa en un diálogo, para las listas de documentos que no tienen página propia. */
export function BotonRelacionados({ tipo, id }: { tipo: Tipo | 'documento'; id: string }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <>
      <button type="button" className="boton fantasma chico" onClick={() => setAbierto(true)}>Relacionados</button>
      {/* Fuera de la tabla: dentro heredaría la alineación de la celda. */}
      {abierto && createPortal(<Dialogo tipo={tipo} id={id} alCerrar={() => setAbierto(false)} />, document.body)}
    </>
  );
}

function Dialogo({ tipo, id, alCerrar }: { tipo: Tipo | 'documento'; id: string; alCerrar(): void }) {
  const { data, error } = useCadena(tipo, id);
  return (
    <Modal titulo="Documentos relacionados" alCerrar={alCerrar} ancho>
      {error ? <Aviso tipo="error">{mensajeError(error)}</Aviso> : !data ? <p className="tenue">Cargando…</p> : (
        <>
          {data.documentos.length < 2 && <p className="tenue">Este documento no se relaciona con ningún otro.</p>}
          <Mapa cadena={data} />
        </>
      )}
      <div className="acciones"><button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button></div>
    </Modal>
  );
}

const useCadena = (tipo: Tipo | 'documento', id: string, version?: unknown) =>
  useQuery({
    queryKey: ['relacionados', tipo, id, version],
    queryFn: async () => (await api.get<Cadena>(`/relacionados/${id}`, { params: { tipo } })).data,
    staleTime: 0,
    // Mientras se actualiza queda la anterior, salvo que sea la de otro documento.
    placeholderData: (previa, consulta) => (consulta?.queryKey[2] === id ? previa : undefined),
  });

function Mapa({ cadena }: { cadena: Cadena }) {
  const [error, setError] = useState('');
  const etapas = ETAPAS.map((e) => ({ titulo: e.titulo, documentos: cadena.documentos.filter(e.es) })).filter((e) => e.documentos.length);
  return (
    <>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <ol className="mapa-documentos">
        {etapas.map((e, i) => (
          <li key={e.titulo}>
            <h3>{e.titulo}</h3>
            <ul>
              {e.documentos.map((d) => <Tarjeta key={d.id} d={d} origen={origen(d, etapas.slice(0, i).map((x) => x.documentos))} alFallar={setError} />)}
            </ul>
          </li>
        ))}
      </ol>
      {cadena.truncado && <p className="tenue chico">La cadena es muy larga: se muestran los primeros {cadena.documentos.length} documentos.</p>}
    </>
  );
}

/** De cuáles sale, cuando no es evidente: solo si no viene de todos los de la etapa anterior. */
function origen(d: Relacionado, previas: Relacionado[][]): string {
  const etapa = [...previas].reverse().find((docs) => docs.some((x) => d.desde.includes(x.id)));
  if (!etapa || etapa.every((x) => d.desde.includes(x.id))) return '';
  const nombres = etapa.filter((x) => d.desde.includes(x.id)).map(nombre);
  return `De ${nombres.slice(0, 3).join(', ')}${nombres.length > 3 ? ` y ${nombres.length - 3} más` : ''}`;
}

function Tarjeta({ d, origen, alFallar }: { d: Relacionado; origen: string; alFallar(e: string): void }) {
  const { puede } = useAuth();
  const ruta = d.clase === 'factura_exportacion' ? { a: (id: string) => `/exportaciones/${id}`, permiso: 'documentos.leer' } : RUTAS[d.tipo];
  const orden = d.tipo === 'orden_compra' ? ESTADOS_ORDEN[d.estado] : undefined;
  const [texto, tono] = orden ? [orden.texto, orden.tono] : d.dte?.estado === 'rechazado' ? ['Rechazado por el SII', 'peligro'] : ESTADOS[d.estado] ?? ['', ''];
  const dte = d.dte;
  return (
    <li className={d.actual ? 'actual' : undefined} aria-current={d.actual ? 'true' : undefined}>
      {d.actual ? <strong>{nombre(d)}</strong>
        : ruta && (!ruta.permiso || puede(ruta.permiso)) ? <Link to={ruta.a(d.id)}>{nombre(d)}</Link>
          : dte?.folio && puede('documentos.leer') ? <button type="button" className="enlace-boton" onClick={() => { alFallar(''); abrirPdf(dte.id).catch((e) => alFallar(mensajeError(e))); }}>{nombre(d)}</button>
            : <span>{nombre(d)}</span>}
      <div className="tenue chico">{fechaDia(d.fecha)}{d.monto !== null && ` · ${formatearPesos(d.monto)}${d.tipo === 'orden_compra' ? ' neto' : ''}`}</div>
      {origen && <div className="tenue chico">{origen}</div>}
      {texto && <span className={`insignia ${tono}`}>{texto}</span>}
    </li>
  );
}
