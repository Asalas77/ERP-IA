import { type FormEvent, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { useUbicaciones } from '../../componentes/SelectorUbicacion';
import { cantidad } from '../../formato';
import { BuscadorProducto } from '../pedidos/comun';
import type { Producto } from '../../tipos';
import EntradaSeries from './EntradaSeries';
import type { DetalleUbicacion, Ubicacion } from './ubicaciones-tipos';

/** Escanear la ubicación y aceptar también su texto escrito. «SIN UBICAR» o vacío es lo sin ubicar. */
function CampoUbicacion({ etiqueta, lista, valor, alElegir, entrada }: {
  etiqueta: string;
  lista: Ubicacion[];
  valor: Ubicacion | null;
  alElegir(u: Ubicacion | null): void;
  entrada?: React.RefObject<HTMLInputElement>;
}) {
  const [texto, setTexto] = useState(valor?.codigo ?? '');
  const [aviso, setAviso] = useState('');
  const id = `ubicacion-${etiqueta}`;
  const leer = (t: string) => {
    const codigo = t.trim().toUpperCase();
    setTexto(codigo);
    const u = lista.find((x) => x.codigo === codigo || x.id === t.trim()) ?? null;
    setAviso(codigo && !u ? `No encontramos la ubicación ${codigo}` : '');
    alElegir(u);
  };
  return (
    <div className="campo">
      <label htmlFor={id}>{etiqueta}</label>
      <input
        id={id} ref={entrada} list={`${id}-lista`} autoComplete="off" placeholder="Escanea o escribe el código (vacío: sin ubicar)" value={texto}
        onChange={(e) => leer(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
      />
      <datalist id={`${id}-lista`}>{lista.filter((u) => u.activa).map((u) => <option key={u.id} value={u.codigo} />)}</datalist>
      <small role="status" className={aviso ? 'campo-error' : 'campo-ayuda'}>{aviso || (valor ? `Ubicación ${valor.codigo}` : 'Sin ubicar')}</small>
    </div>
  );
}

interface Linea {
  producto: Producto;
  cantidad: string;
  loteId: string;
  series: string[];
}

export default function MoverUbicacion({ sucursalId }: { sucursalId: string }) {
  const qc = useQueryClient();
  const lista = useUbicaciones(sucursalId).data ?? [];
  // El mismo id hasta que se confirme: reintentar tras un corte no mueve dos veces.
  const [id, setId] = useState(() => crypto.randomUUID());
  const [vuelta, setVuelta] = useState(0);
  const [desde, setDesde] = useState<Ubicacion | null>(null);
  const [hacia, setHacia] = useState<Ubicacion | null>(null);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const entradaProducto = useRef<HTMLInputElement>(null);
  const origen = useQuery({
    queryKey: ['ubicaciones', 'detalle', desde?.id],
    queryFn: async () => (await api.get<DetalleUbicacion>(`/ubicaciones/${desde!.id}`)).data,
    enabled: !!desde,
  });
  const lotesDe = (p: Producto) => origen.data?.contenido.filter((c) => c.producto.id === p.id && c.lote) ?? [];
  const editar = (i: number, c: Partial<Linea>) => setLineas((ls) => ls.map((l, j) => (j === i ? { ...l, ...c } : l)));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    if (!lineas.length) return setMensaje({ tipo: 'error', texto: 'Agrega al menos un producto' });
    if ((desde?.id ?? null) === (hacia?.id ?? null)) return setMensaje({ tipo: 'error', texto: 'Elige dos lugares distintos' });
    const mala = lineas.find((l) => !((parsearCantidad(l.cantidad) ?? 0) > 0));
    if (mala) return setMensaje({ tipo: 'error', texto: `Revisa la cantidad de ${mala.producto.nombre}` });
    setOcupado(true);
    try {
      await api.post('/ubicaciones/mover', {
        id, sucursalId,
        lineas: lineas.map((l) => ({
          productoId: l.producto.id, desdeId: desde?.id ?? null, haciaId: hacia?.id ?? null, cantidad: parsearCantidad(l.cantidad),
          ...(l.loteId ? { loteId: l.loteId } : {}), ...(l.series.length ? { series: l.series } : {}),
        })),
      });
      setId(crypto.randomUUID());
      setLineas([]);
      setDesde(null);
      setHacia(null);
      setVuelta((v) => v + 1);
      setMensaje({ tipo: 'exito', texto: 'Movimiento registrado' });
      await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta preparar formulario" onSubmit={enviar}>
      <div key={vuelta} className="rejilla-2">
        <CampoUbicacion etiqueta="Desde" lista={lista} valor={desde} alElegir={setDesde} />
        <CampoUbicacion etiqueta="Hacia" lista={lista} valor={hacia} alElegir={setHacia} />
      </div>
      <BuscadorProducto
        sucursalId={sucursalId}
        campo={entradaProducto}
        alElegir={(p, n) => {
          setLineas((ls) => {
            const i = ls.findIndex((l) => l.producto.id === p.id);
            if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, cantidad: String(Math.round(((parsearCantidad(l.cantidad) ?? 0) + n) * 1000) / 1000).replace('.', ',') } : l));
            return [...ls, { producto: p, cantidad: String(n).replace('.', ','), loteId: '', series: [] }];
          });
          return `Se agregó ${cantidad(n, p.unidad)} de ${p.nombre}`;
        }}
      />
      {lineas.length === 0 && <p className="tenue">Escanea la ubicación, después el producto y anota cuánto mueves.</p>}
      {lineas.map((l, i) => (
        <div key={l.producto.id} className="rejilla-2">
          <div><strong>{l.producto.nombre}</strong><div className="tenue chico">{l.producto.sku}</div></div>
          <div className="fila-entrada">
            <input inputMode="decimal" aria-label={`Cantidad de ${l.producto.nombre}`} value={l.cantidad} onChange={(e) => editar(i, { cantidad: e.target.value })} />
            <button type="button" className="boton fantasma" aria-label={`Quitar ${l.producto.nombre}`} onClick={() => setLineas((ls) => ls.filter((_, j) => j !== i))}>Quitar</button>
          </div>
          {l.producto.controlLotes && desde && (
            <label className="campo">
              <span>Lote</span>
              <select value={l.loteId} onChange={(e) => editar(i, { loteId: e.target.value })}>
                <option value="">El que vence antes</option>
                {lotesDe(l.producto).map((c) => <option key={c.lote!.id} value={c.lote!.id}>{c.lote!.codigo} ({c.cantidad.toLocaleString('es-CL')})</option>)}
              </select>
            </label>
          )}
          {l.producto.controlSeries && <EntradaSeries id={`series-${l.producto.id}`} etiqueta="Números de serie que mueves" valor={l.series} alCambiar={(series) => editar(i, { series })} />}
        </div>
      ))}
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones">
        <button className="boton primario" disabled={ocupado || !lineas.length}>{ocupado ? 'Moviendo…' : mensaje?.tipo === 'error' ? 'Reintentar' : 'Mover'}</button>
      </div>
    </form>
  );
}
