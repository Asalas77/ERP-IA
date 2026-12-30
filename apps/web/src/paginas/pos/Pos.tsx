import AvisoAlternativos from '../../componentes/AvisoAlternativos';
import { FormEvent, type KeyboardEvent as EventoTeclado, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos, leerEtiquetaBalanza, momentoEnChile, parsearCantidad, unidadAdmiteDecimales } from '@erpia/dominio';
import { useTasaIva } from '../../impuestos';
import { useParametros } from '../../parametros';
import { useAccesoSucursales } from '../../sucursales';
import { abrirPdf, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { fechaDia, nombreDocumento, plural, textoPedido, cantidad as textoCantidad } from '../../formato';
import type { Categoria, Cliente, Cotizacion, GrupoModificadores, Producto, Sucursal } from '../../tipos';
import { equipoPreparado, olvidarCopias, prepararEquipo } from '../../sin-conexion/almacen';
import { comandasImpresas, dejarPorSubir, estaPorSubir, referencia, siguientePedido, useVentasPorSubir } from '../../sin-conexion/cola';
import Franja from '../../sin-conexion/Franja';
import { conCopia, ESPERA, esCorte, hayCorte, marcarCorte, useCorte } from '../../sin-conexion/red';
import { AbrirTurno, CerrarTurno, MovimientoCaja } from './Caja';
import { useCatalogoPos, usePreciosPos } from './catalogo';
import CobrarMesa, { leerCuenta, porCobrar } from './CobrarMesa';
import Cobro, { type CreditoCliente } from './Cobro';
import Comprobante from './Comprobante';
import { abrirCotizacion, BuscarCotizacion, GuardarCotizacion } from './Cotizaciones';
import Devolucion from './Devolucion';
import DevolverEnvases from './DevolverEnvases';
import SeriesLinea, { seriesDeLinea, seriesQuePide } from './SeriesLinea';
import ElegirModificadores from './ElegirModificadores';
import { leerBorrador, leerEspera } from './espera';
import ImpresionComandas from './ImpresionComandas';
import AvisoSegundoFactor from '../../componentes/AvisoSegundoFactor';
import Foto from '../../componentes/Foto';
import Modal from '../../componentes/Modal';
import { cotizacionEnVenta, precioEnLista, preciarCarrito } from './precios';
import type { CuentaMesa } from '../mesas/tipos';
import SelectorCliente from './SelectorCliente';
import type { ClienteVenta, CotizacionEnVenta, EstadoCaja, LineaCarrito, MesaEnVenta, OpcionElegida, PagoCarrito, VentaEnEspera, VentaRegistrada } from './tipos';

const CLAVE_CAJA = 'erpia.caja';
/** Colores de categoría en estilos-pos-color.css. */
const TONOS = 8;
const redondear3 = (n: number) => Math.round(n * 1000) / 1000;
/** Hoy más n días, AAAA-MM-DD en hora de Chile. */
const sumarDias = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
/** Separa la sintaxis "3*término" (o "2,5*término") en cantidad y término. */
const separarCantidad = (texto: string): { cantidad: number; termino: string } => {
  const termino = texto.trim();
  const multiplicado = /^(\d+(?:[.,]\d+)?)\*(.+)$/.exec(termino);
  if (!multiplicado) return { cantidad: 1, termino };
  return { cantidad: parsearCantidad(multiplicado[1]) ?? 1, termino: multiplicado[2].trim() };
};
/** Un término de solo dígitos y 6 o más caracteres se trata como un código escaneado. */
const pareceCodigo = (termino: string) => /^\d{6,}$/.test(termino);

let contextoAudio: AudioContext | null = null;
/** Pitido corto de error (220 Hz, 150 ms). Si el navegador no permite audio, no hace nada. */
function pitarError() {
  try {
    const Contexto = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Contexto) return;
    contextoAudio ??= new Contexto();
    const ctx = contextoAudio;
    if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    const oscilador = ctx.createOscillator();
    const volumen = ctx.createGain();
    oscilador.type = 'square';
    oscilador.frequency.value = 220;
    volumen.gain.value = 0.15;
    oscilador.connect(volumen).connect(ctx.destination);
    oscilador.start();
    oscilador.stop(ctx.currentTime + 0.15);
  } catch {
    // Sin audio disponible: el aviso en pantalla basta.
  }
}

/**
 * Punto de venta. El modo de la caja decide la pantalla: rápido (lector de códigos primero), mesón (cliente, stock
 * a la vista y cotizaciones) o restaurante (grilla táctil, modificadores, propina y comandas).
 */
export default function Pos() {
  const { yo, puede } = useAuth();
  const qc = useQueryClient();
  const [cajaId, setCajaId] = useState(() => localStorage.getItem(CLAVE_CAJA) ?? '');
  const sucursales = useQuery({
    queryKey: ['sucursales'],
    queryFn: () => conCopia('sucursales', async (timeout) => (await api.get<Sucursal[]>('/sucursales', { timeout })).data),
    networkMode: 'always',
  });
  const { limitado, permitida } = useAccesoSucursales();
  const cajas = (sucursales.data ?? []).filter((s) => s.activa && permitida(s.id)).flatMap((s) => s.cajas.filter((c) => c.activa).map((c) => ({ ...c, sucursal: s.nombre })));
  const valida = cajas.some((c) => c.id === cajaId);
  const estado = useQuery({
    queryKey: ['pos-caja', cajaId],
    queryFn: () => conCopia(`caja:${cajaId}`, async (timeout) => (await api.get<EstadoCaja>(`/cajas/${cajaId}/turno`, { timeout })).data),
    enabled: valida,
    networkMode: 'always',
  });
  const corte = useCorte();
  // Este equipo se prepara (o deja de estarlo) según la caja que usa. La primera vez se vuelve a leer todo, para guardarlo.
  const sinConexion = estado.data?.caja.sinConexion;
  useEffect(() => {
    if (sinConexion === undefined) return;
    if (!sinConexion) return void olvidarCopias();
    const nuevo = !equipoPreparado();
    void prepararEquipo().then(() => {
      if (nuevo) void qc.invalidateQueries({ predicate: (q) => ['yo', 'sucursales', 'pos-caja', 'pos-catalogo', 'precios', 'categorias', 'modificadores'].includes(String(q.queryKey[0])) });
    });
  }, [sinConexion, qc]);

  const elegir = (id: string) => {
    localStorage.setItem(CLAVE_CAJA, id);
    setCajaId(id);
  };
  const refrescar = () => qc.invalidateQueries({ queryKey: ['pos-caja', cajaId] });

  if (!yo) return null;
  if (sucursales.isLoading || (valida && estado.isLoading)) return <div className="pantalla-carga">Cargando…</div>;

  if (!valida) {
    return (
      <div className={`pos-fondo portada-${yo.empresa.rubro}`}>
        <div className="tarjeta pos-centro">
          <h2>¿En qué caja vas a vender?</h2>
          <p className="tenue">{limitado && sucursales.data && !cajas.length ? 'No hay cajas activas en las sucursales a las que tienes acceso. Pídeselas a quien administra los usuarios.' : 'Este equipo recordará la caja elegida.'}</p>
          <ul className="lista-simple">
            {cajas.map((c) => (
              <li key={c.id}>
                <span>
                  <strong>{c.nombre}</strong> <span className="tenue">· {c.sucursal}</span>
                </span>
                <button className="boton primario chico" onClick={() => elegir(c.id)}>Usar esta caja</button>
              </li>
            ))}
          </ul>
          <Link to="/" className="boton fantasma">Volver al inicio</Link>
        </div>
      </div>
    );
  }

  const datos = estado.data;
  if (!datos) {
    return (
      <div className={`pos-fondo portada-${yo.empresa.rubro}`}>
        <div className="tarjeta pos-centro">
          <h2>No pudimos abrir la caja</h2>
          <p className="tenue">{mensajeError(estado.error)}</p>
          <div className="acciones-linea">
            <button className="boton primario" onClick={() => estado.refetch()}>Reintentar</button>
            <button className="boton fantasma" onClick={() => elegir('')}>Cambiar de caja</button>
          </div>
        </div>
      </div>
    );
  }
  if (!datos.turno) {
    return (
      <div className={`pos-fondo portada-${yo.empresa.rubro}`}>
        <Franja />
        <AvisoSegundoFactor />
        {corte && <p className="tenue">El turno se abre con conexión.</p>}
        {puede('caja.abrir') ? (
          <AbrirTurno cajaId={cajaId} alAbrir={refrescar} />
        ) : (
          <div className="tarjeta pos-centro"><p>La caja {datos.caja.nombre} no tiene un turno abierto y no tienes permiso para abrirlo.</p></div>
        )}
        <div className="pos-centro acciones-linea">
          <button className="boton fantasma" onClick={() => elegir('')}>Cambiar de caja</button>
          <Link to="/" className="boton fantasma">Volver al inicio</Link>
        </div>
      </div>
    );
  }
  return <Venta estado={datos} alCambiarCaja={() => elegir('')} alRefrescar={refrescar} />;
}

type Pendiente = { producto: Producto; cantidad: number; paso: 'alcohol' | 'envase' | 'modificadores' };
type Dialogo = null | 'cobro' | 'cantidad' | 'descuento' | 'espera' | 'movimiento' | 'cerrar' | 'exito' | 'cliente' | 'devolucion' | 'cotizar' | 'cotizaciones' | 'cotizada' | 'cliente-venta' | 'envases' | 'mesas';

function Venta({ estado, alCambiarCaja, alRefrescar }: { estado: EstadoCaja; alCambiarCaja(): void; alRefrescar(): void }) {
  const { yo, puede } = useAuth();
  const qc = useQueryClient();
  const modo = estado.caja.modoPos;
  const esMeson = modo === 'meson';
  const esRestaurante = modo === 'restaurante';
  const catalogo = useCatalogoPos(estado.caja.sucursal.id);
  const grupos = useQuery({
    queryKey: ['modificadores'],
    queryFn: () => conCopia('modificadores', async (timeout) => (await api.get<GrupoModificadores[]>('/modificadores', { timeout })).data),
    enabled: esRestaurante,
    networkMode: 'always',
  });
  const categorias = useQuery({
    queryKey: ['categorias'],
    queryFn: () => conCopia('categorias', async (timeout) => (await api.get<Categoria[]>('/categorias', { timeout })).data),
    networkMode: 'always',
  });
  const claveEspera = `erpia.espera.${estado.caja.id}`;
  const buscador = useRef<HTMLInputElement>(null);

  // La venta en curso sobrevive a una recarga del navegador o a un corte de luz, por caja y persona.
  const claveBorrador = `erpia.carrito.${estado.caja.id}.${yo?.usuario.id}`;
  const [borrador] = useState(() => leerBorrador(claveBorrador));

  const [lineas, setLineas] = useState<LineaCarrito[]>(borrador?.lineas ?? []);
  const [seleccion, setSeleccion] = useState((borrador?.lineas.length ?? 0) - 1);
  const [texto, setTexto] = useState('');
  const [aviso, setAviso] = useState('');
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  // La línea a la que se le piden sus números de serie. Si se llegó desde Cobrar, al completarlos se sigue cobrando.
  const [pidiendoSeries, setPidiendoSeries] = useState<{ uid: string; cobrar: boolean } | null>(null);
  const [pendiente, setPendiente] = useState<Pendiente | null>(null);
  const [edadVerificada, setEdadVerificada] = useState(false);
  const [categoria, setCategoria] = useState('');
  const [tipoDocumento, setTipoDocumento] = useState<'boleta' | 'factura'>(borrador?.tipoDocumento ?? 'boleta');
  const [cliente, setCliente] = useState<ClienteVenta | null>(borrador?.cliente ?? null);
  // El id de la venta se genera una vez: si el envío falla y se reintenta, la API no la duplica.
  const [ventaId, setVentaId] = useState(() => borrador?.id ?? crypto.randomUUID());
  const [enviando, setEnviando] = useState(false);
  const [errorCobro, setErrorCobro] = useState('');
  // El total que se ve en el cobro. No cambia solo con el diálogo abierto: si los precios cambiaron, lo avisa la API.
  const [totalACobrar, setTotalACobrar] = useState(0);
  const [ultima, setUltima] = useState<VentaRegistrada | null>(null);
  const [enEspera, setEnEspera] = useState<VentaEnEspera[]>(() => leerEspera(localStorage.getItem(claveEspera)));
  // Mesón: cotización que se está vendiendo (sus precios se respetan) y la recién guardada.
  const [cotizacion, setCotizacion] = useState<CotizacionEnVenta | null>(borrador?.cotizacion ?? null);
  // Restaurante: la mesa que se está cobrando.
  const [mesa, setMesa] = useState<MesaEnVenta | null>(borrador?.mesa ?? null);
  const [cotizada, setCotizada] = useState<Cotizacion | null>(null);
  const [imprimirComandas, setImprimirComandas] = useState(false);
  // Venta a crédito rechazada por límite o bloqueo: se guarda el intento para reenviarlo autorizado.
  const [rechazoCredito, setRechazoCredito] = useState<{ pagos: PagoCarrito[]; propina: number } | null>(null);
  // Condiciones de crédito y deuda del cliente de la factura, solo al abrir el cobro.
  const creditoCliente = useQuery({
    queryKey: ['clientes', 'credito', cliente?.id],
    queryFn: async () => (await api.get<Cliente>(`/clientes/${cliente!.id}`)).data,
    enabled: !!cliente && tipoDocumento === 'factura' && dialogo === 'cobro',
    staleTime: 0,
  });

  const turno = estado.turno!;
  const corte = useCorte();
  const { ventas: porSubir } = useVentasPorSubir(yo?.empresa.id);
  const deEstaCaja = porSubir.filter((v) => v.cuerpo.cajaId === estado.caja.id);
  const precios = usePreciosPos(estado.caja.sucursal.id, cliente?.id ?? null);
  const tasaIva = useTasaIva();
  const { propinaPorcentaje } = useParametros();
  const datosPrecios = useMemo(
    () => ({
      contexto: precios.contexto, productos: catalogo.porId, cotizacion, documento: tipoDocumento, tasaIva, garantiaEnvases: estado.configuracion.garantiaEnvases,
      extras: new Map((grupos.data ?? []).flatMap((g) => g.opciones.map((o) => [o.id, o.precioExtra] as const))),
    }),
    [precios.contexto, catalogo.porId, cotizacion, tipoDocumento, tasaIva, estado.configuracion.garantiaEnvases, grupos.data],
  );
  const carrito = useMemo(() => preciarCarrito(lineas, datosPrecios), [lineas, datosPrecios]);
  const { totales } = carrito;
  const puedeCobrar = carrito.lineas.some((l) => !l.garantia) && precios.listos && !carrito.errorContrato;
  // Resultados del buscador: se busca el término sin el prefijo de cantidad ("3*leche" busca "leche").
  const busqueda = separarCantidad(texto);
  const resultados = busqueda.termino.length >= 2 ? catalogo.buscar(busqueda.termino) : [];
  // Resultado marcado con las flechas (-1: ninguno) y lista cerrada con Escape; ambos se reinician al escribir.
  const [resultadoActivo, setResultadoActivo] = useState(-1);
  const [listaCerrada, setListaCerrada] = useState(false);
  const listaAbierta = resultados.length > 0 && !listaCerrada;
  // Factura a un cliente con límite de crédito o con saldo a favor: el cobro ofrece "A crédito". Los datos del cliente se refrescan al cobrar.
  const datosCliente = creditoCliente.data ?? cliente;
  const ofertaCredito: CreditoCliente | undefined =
    tipoDocumento === 'factura' && datosCliente && (datosCliente.limiteCredito ?? 0) + (datosCliente.saldoAFavor ?? 0) > 0
      ? {
          vence: sumarDias(datosCliente.diasCredito ?? 30),
          limite: datosCliente.limiteCredito ?? 0,
          disponible: (datosCliente.limiteCredito ?? 0) - (datosCliente.deuda ?? 0) + (datosCliente.saldoAFavor ?? 0),
          saldoAFavor: datosCliente.saldoAFavor ?? 0,
          bloqueado: datosCliente.bloqueado ?? false,
        }
      : undefined;
  const grilla = useMemo(
    // Los productos a $0 (insumos de cocina, por ejemplo) no van en la grilla: se siguen encontrando con el buscador.
    () => catalogo.productos.filter((p) => p.precio > 0 && (!categoria || p.categoria?.id === categoria)).slice(0, 30),
    [catalogo.productos, categoria],
  );
  const categoriasConVenta = useMemo(() => new Set(catalogo.productos.filter((p) => p.precio > 0).map((p) => p.categoria?.id)), [catalogo.productos]);

  const enfocar = () => setTimeout(() => buscador.current?.focus(), 0);
  const avisar = (mensaje: string) => {
    setAviso(mensaje);
    setTimeout(() => setAviso((a) => (a === mensaje ? '' : a)), 3000);
  };

  const meter = useCallback((producto: Producto, cantidad: number, extra: { modificadores?: OpcionElegida[]; nota?: string } = {}) => {
    setLineas((actuales) => {
      // Las líneas con modificadores o nota no se juntan: cada una va así a la cocina.
      const juntable = !extra.modificadores?.length && !extra.nota && !unidadAdmiteDecimales(producto.unidad);
      const i = !juntable ? -1 : actuales.findIndex((l) => l.producto.id === producto.id && l.descuentoPorcentaje === 0 && !l.modificadores?.length && !l.nota);
      if (i >= 0) {
        const copia = [...actuales];
        copia[i] = { ...copia[i], cantidad: copia[i].cantidad + cantidad };
        setSeleccion(i);
        return copia;
      }
      setSeleccion(actuales.length);
      return [...actuales, { uid: crypto.randomUUID(), producto, cantidad, descuentoPorcentaje: 0, ...(extra.modificadores?.length ? { modificadores: extra.modificadores } : {}), ...(extra.nota ? { nota: extra.nota } : {}) }];
    });
  }, []);

  /** Agrega un producto pasando por el aviso de edad y la pregunta del envase retornable. */
  const agregar = (producto: Producto, cantidad = 1, desde: 'inicio' | 'alcohol' = 'inicio') => {
    if (!producto.activo) return avisar(`${producto.nombre} está inactivo`);
    if (desde === 'inicio' && producto.esAlcohol && !edadVerificada) {
      setPendiente({ producto, cantidad, paso: 'alcohol' });
      return;
    }
    if (esRestaurante && producto.gruposModificadores.length) {
      // Sin los grupos no se sabe qué opciones son obligatorias ni cuánto cuestan.
      if (!grupos.data) return avisar('Todavía no cargan las opciones de los platos: inténtalo de nuevo');
      setPendiente({ producto, cantidad, paso: 'modificadores' });
      return;
    }
    if (producto.envaseId && catalogo.porId.get(producto.envaseId)) {
      setPendiente({ producto, cantidad, paso: 'envase' });
      return;
    }
    meter(producto, cantidad);
    enfocar();
  };

  const cambiarTexto = (valor: string) => {
    setTexto(valor);
    setResultadoActivo(-1);
    setListaCerrada(false);
  };

  /** Agrega un producto elegido de la lista de resultados, con la cantidad escrita como "3*término". */
  const elegirResultado = (producto: Producto) => {
    const { cantidad } = separarCantidad(texto);
    cambiarTexto('');
    agregar(producto, cantidad);
  };

  const buscarYAgregar = (e: FormEvent) => {
    e.preventDefault();
    if (listaAbierta && resultadoActivo >= 0 && resultados[resultadoActivo]) return elegirResultado(resultados[resultadoActivo]);
    const { cantidad, termino } = separarCantidad(texto);
    if (!termino) return;
    const etiqueta = leerEtiquetaBalanza(termino, estado.configuracion.formatoBalanza);
    if (etiqueta) {
      cambiarTexto('');
      const p = catalogo.porCodigo.get(etiqueta.codigoProducto.toLowerCase());
      if (!p) {
        pitarError();
        return avisar(`No hay un producto con el código de balanza ${etiqueta.codigoProducto}`);
      }
      return agregar(p, estado.configuracion.formatoBalanza === 'peso' ? etiqueta.valor : redondear3(etiqueta.valor / p.precio));
    }
    const exacto = catalogo.porCodigo.get(termino.toLowerCase());
    if (exacto) {
      cambiarTexto('');
      return agregar(exacto, cantidad);
    }
    // Un código escaneado que no existe no se busca por parecido: se avisa con un pitido para no agregar otro producto.
    if (pareceCodigo(termino)) {
      cambiarTexto('');
      pitarError();
      return avisar(`No hay un producto con el código ${termino}`);
    }
    const encontrados = catalogo.buscar(termino, 2);
    if (encontrados.length === 1) {
      cambiarTexto('');
      return agregar(encontrados[0], cantidad);
    }
    if (encontrados.length > 1) {
      // Varias coincidencias: el texto se queda y la lista queda abierta para que la cajera elija.
      setListaCerrada(false);
      return avisar('Hay varios productos que coinciden: elige uno de la lista (flechas y Enter)');
    }
    cambiarTexto('');
    avisar(`No encontramos "${termino}"`);
  };

  /** Flechas, Enter y Escape sobre la lista de resultados mientras está abierta. */
  const teclaBuscador = (e: EventoTeclado<HTMLInputElement>) => {
    if (!listaAbierta) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setResultadoActivo((i) => (i + 1) % resultados.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setResultadoActivo((i) => (i <= 0 ? resultados.length - 1 : i - 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setListaCerrada(true);
      setResultadoActivo(-1);
    }
  };

  const quitar = (i: number) => {
    if (lineas.length === 1) {
      setCotizacion(null);
      setMesa(null);
    }
    setLineas((ls) => ls.filter((_, j) => j !== i));
    setSeleccion((s) => Math.min(s, lineas.length - 2));
  };

  /** La venta del carrito tal como se guarda en espera: con su cliente, documento y cotización. */
  const ventaActual = (): VentaEnEspera => ({
    id: ventaId, creada: new Date().toISOString(), lineas, total: carrito.aCobrar, tipoDocumento, cotizacion, mesa,
    cliente: cliente && { id: cliente.id, razonSocial: cliente.razonSocial },
  });

  const dejarEnEspera = () => {
    if (!lineas.length) return;
    const nuevas = [...enEspera, ventaActual()];
    setEnEspera(nuevas);
    localStorage.setItem(claveEspera, JSON.stringify(nuevas));
    limpiarCarrito();
    setVentaId(crypto.randomUUID());
    avisar('Venta dejada en espera (F9 para recuperarla)');
  };

  const recuperar = (v: VentaEnEspera) => {
    let nuevas = enEspera.filter((x) => x.id !== v.id);
    if (lineas.length) nuevas = [...nuevas, ventaActual()];
    setEnEspera(nuevas);
    localStorage.setItem(claveEspera, JSON.stringify(nuevas));
    setVentaId(v.id);
    setLineas(v.lineas);
    setSeleccion(v.lineas.length - 1);
    setCliente(v.cliente);
    setTipoDocumento(v.tipoDocumento);
    setCotizacion(v.cotizacion);
    setMesa(v.mesa ?? null);
    setDialogo(null);
    enfocar();
  };

  /** Mesón: carga una cotización vigente en el carrito, con sus precios y su cliente. */
  const cargarCotizacion = (c: Cotizacion) => {
    const nuevas: LineaCarrito[] = [];
    const faltan: string[] = [];
    for (const l of c.lineas) {
      const producto = catalogo.porId.get(l.productoId);
      if (!producto) faltan.push(l.descripcion);
      else nuevas.push({ uid: crypto.randomUUID(), producto, cantidad: l.cantidad, descuentoPorcentaje: l.descuentoPorcentaje });
    }
    setLineas(nuevas);
    setSeleccion(nuevas.length - 1);
    setCotizacion(cotizacionEnVenta(c));
    setTipoDocumento(c.tipoDocumento);
    setCliente(c.cliente);
    setDialogo(null);
    avisar(faltan.length ? `Cotización N° ${c.numero} cargada sin: ${faltan.join(', ')} (inactivos)` : `Cotización N° ${c.numero} cargada con sus precios`);
    enfocar();
  };

  /** Restaurante: carga la cuenta de una mesa para cobrarla. Lo que hubiera en el carrito queda en espera. */
  const cargarMesa = (c: CuentaMesa) => {
    if (lineas.length && mesa?.cuentaId !== c.id) dejarEnEspera();
    const pedidos = porCobrar(c);
    const nuevas = new Map<string, LineaCarrito>();
    const faltan: string[] = [];
    for (const l of pedidos.flatMap((p) => p.lineas)) {
      const producto = catalogo.porId.get(l.productoId);
      if (!producto) {
        faltan.push(l.descripcion);
        continue;
      }
      // Lo mismo pedido dos veces va en una sola línea de la boleta.
      const clave = [l.productoId, ...l.modificadores.map((m) => m.id).sort(), l.nota ?? ''].join('|');
      const ya = nuevas.get(clave);
      if (ya) ya.cantidad += l.cantidad;
      else nuevas.set(clave, { uid: crypto.randomUUID(), producto, cantidad: l.cantidad, descuentoPorcentaje: 0, ...(l.modificadores.length ? { modificadores: l.modificadores } : {}), ...(l.nota ? { nota: l.nota } : {}) });
    }
    setLineas([...nuevas.values()]);
    setSeleccion(nuevas.size - 1);
    setCotizacion(null);
    setMesa({ cuentaId: c.id, nombre: c.mesa.nombre, pedidoIds: pedidos.map((p) => p.id) });
    // El mozo ya la verificó al aprobar el pedido.
    setEdadVerificada(true);
    setDialogo(null);
    avisar(faltan.length ? `Mesa ${c.mesa.nombre} cargada sin: ${faltan.join(', ')} (inactivos)` : `Mesa ${c.mesa.nombre} cargada: revisa y cobra`);
    enfocar();
  };

  // Desde la pantalla de mesas se llega con la que se va a cobrar: se carga una vez, cuando ya están los productos.
  const [consulta, setConsulta] = useSearchParams();
  const mesaPedida = consulta.get('mesa');
  useEffect(() => {
    if (!mesaPedida || catalogo.cargando || !catalogo.productos.length) return;
    setConsulta({}, { replace: true });
    leerCuenta(mesaPedida).then(cargarMesa, (e) => avisar(e instanceof Error && !('response' in e) ? e.message : mensajeError(e)));
  }, [mesaPedida, catalogo.cargando, catalogo.productos.length]);

  const cuerpoLineas = () =>
    lineas.map((l, i) => ({
      productoId: l.producto.id, cantidad: l.cantidad, descuentoPorcentaje: carrito.lineas[i].garantia ? 0 : l.descuentoPorcentaje,
      ...(l.modificadores?.length ? { modificadores: l.modificadores.map((o) => o.id) } : {}),
      ...(l.nota ? { nota: l.nota } : {}),
      ...(seriesQuePide(l) ? { series: seriesDeLinea(l) } : {}),
    }));

  const limpiarCarrito = () => {
    setLineas([]);
    setSeleccion(-1);
    setEdadVerificada(false);
    setTipoDocumento('boleta');
    setCliente(null);
    setCotizacion(null);
    setMesa(null);
  };

  /** Las ventas que faltan por subir son de este turno: si se cierra antes, el cuadre saldría con diferencia. */
  const cerrarTurno = () => {
    const faltan = deEstaCaja.filter((v) => !v.error).length;
    if (faltan) return avisar(`Todavía ${faltan === 1 ? 'falta subir 1 venta' : `faltan subir ${faltan} ventas`} de este turno. Espera un momento y ciérralo después.`);
    setDialogo('cerrar');
  };

  const abrirCobro = (actuales = lineas) => {
    if (!puedeCobrar) return;
    if (corte && (cotizacion || mesa || tipoDocumento === 'factura')) return avisar(`Sin conexión no se puede ${mesa ? 'cobrar una mesa' : `vender una ${cotizacion ? 'cotización' : 'factura'}`}: déjala en espera (F8) hasta que vuelva`);
    const incompleta = actuales.find((l) => seriesDeLinea(l).length < seriesQuePide(l));
    if (incompleta) return setPidiendoSeries({ uid: incompleta.uid, cobrar: true });
    setErrorCobro('');
    setTotalACobrar(carrito.aCobrar);
    setDialogo('cobro');
  };

  /**
   * Guarda la venta en este equipo para subirla después. Va con lo que se cobró, y el servidor no lo recalcula: por eso
   * aquí se revisa lo que en línea revisaría él. Entrega por qué no se puede, o vacío si quedó guardada.
   */
  const registrarSinConexion = async (pagos: PagoCarrito[], propina: number): Promise<string> => {
    if (carrito.aCobrar !== totalACobrar) {
      setTotalACobrar(carrito.aCobrar);
      return `Los precios cambiaron: el total ahora es ${formatearPesos(carrito.aCobrar)}. Avísale al cliente y confirma de nuevo.`;
    }
    const tope = estado.configuracion.topeDescuento;
    if (!puede('descuentos.sobre_tope') && carrito.lineas.some((l) => l.descuentoPorcentaje > tope)) {
      return `Hay un descuento sobre tu tope de ${tope} % y sin conexión nadie puede autorizarlo: bájalo o deja la venta en espera.`;
    }
    const creadaEn = precios.ahora().toISOString();
    // Las garantías de envases van aparte: no son líneas de la boleta.
    const filas = lineas.map((l, i) => ({ l, p: carrito.lineas[i], producto: catalogo.porId.get(l.producto.id) ?? l.producto }));
    const vendidas = filas.filter((f) => !f.p.garantia);
    const garantias = filas.filter((f) => f.p.garantia).map(({ l, p, producto }) => ({ productoId: producto.id, descripcion: producto.nombre, cantidad: l.cantidad, precio: p.precioUnitario }));
    const descripcion = (l: LineaCarrito, producto: Producto) =>
      (l.modificadores?.length ? `${producto.nombre} (${l.modificadores.map((o) => o.nombre).join(', ')})` : producto.nombre).slice(0, 200);
    // La cocina no ve este pedido en su pantalla: va con el número de esta caja y en papel.
    const pedido = esRestaurante && estado.caja.seriePedido ? { serie: estado.caja.seriePedido, numero: siguientePedido(estado.caja.id, momentoEnChile(new Date(creadaEn)).fecha) } : null;
    const comandas = !pedido ? [] : (['cocina', 'bar'] as const).flatMap((estacion) => {
      const suyas = vendidas.filter(({ producto }) => categorias.data?.find((c) => c.id === producto.categoria?.id)?.estacion === estacion);
      return suyas.length ? [{ estacion, lineas: suyas.map(({ l, producto }) => ({ descripcion: producto.nombre, cantidad: l.cantidad, modificadores: (l.modificadores ?? []).map((o) => o.nombre), nota: l.nota ?? null })) }] : [];
    });
    try {
      await dejarPorSubir({
        comandas: comandas.map((c) => ({ ...c, pedido: pedido!.numero, pedidoSerie: pedido!.serie, creadaEn })),
        id: ventaId, empresaId: yo!.empresa.id, caja: estado.caja.nombre,
        cuerpo: {
          id: ventaId, cajaId: estado.caja.id, turnoId: turno.id, vendedorId: yo!.usuario.id, clienteId: cliente?.id ?? null, ocurridaEn: creadaEn, pagos, total: totales.total, garantias, propina, pedido, comandasImpresas: false,
          // Lo de contrato y lo que sobró van como líneas separadas, cada una con sus series.
          lineas: vendidas.flatMap(({ l, p, producto }) => p.partes.map((x, i) => {
            const antes = p.partes.slice(0, i).reduce((t, y) => t + y.cantidad, 0);
            return {
              productoId: producto.id, descripcion: descripcion(l, producto), cantidad: x.cantidad, precio: x.precioUnitario, precioBase: x.precioBase,
              descuentoPorcentaje: x.descuentoPorcentaje, descuentoPromocion: x.descuentoPromocion, exento: producto.exento, listaId: x.listaId,
              promocion: x.promocion && { id: x.promocion.id, nombre: x.promocion.nombre },
              series: p.partes.length > 1 ? seriesDeLinea(l).slice(Math.round(antes * (seriesDeLinea(l).length / l.cantidad)), Math.round((antes + x.cantidad) * (seriesDeLinea(l).length / l.cantidad))) : seriesDeLinea(l),
              // El extra que se cobró es el de hoy, no el de cuando se armó la línea.
              modificadores: (l.modificadores ?? []).map((o) => ({ ...o, precioExtra: datosPrecios.extras.get(o.id) ?? o.precioExtra })), nota: l.nota ?? null,
            };
          })),
        },
      });
    } catch {
      return 'Este equipo no pudo guardar la venta, así que no quedó registrada. Libera espacio en el disco o espera a que vuelva la conexión.';
    }
    const cobrado = pagos.reduce((t, p) => t + p.monto, 0);
    setUltima({
      id: ventaId, documento: null, numero: 0, referencia: referencia(ventaId), creadaEn, caja: estado.caja.nombre, sucursal: estado.caja.sucursal.nombre, vendedor: yo!.usuario.nombre,
      lineas: vendidas.map(({ l, p, producto }) => ({
        descripcion: descripcion(l, producto), cantidad: l.cantidad, precioUnitario: p.precioUnitario, descuento: p.descuento, total: p.total, nota: l.nota ?? null,
        promocion: p.promocion && { id: p.promocion.id, nombre: p.promocion.nombre }, series: seriesDeLinea(l),
      })),
      garantias: garantias.map((g) => ({ ...g, total: g.cantidad * g.precio })),
      totales, redondeo: cobrado - carrito.aCobrar - propina, propina, pedido: pedido?.numero ?? null, pedidoSerie: pedido?.serie, comandas, totalCobrado: cobrado,
      pagos: pagos.map((p) => ({ medio: p.medio, monto: p.monto, recibido: p.medio === 'efectivo' ? (p.recibido ?? p.monto) : null, vuelto: p.medio === 'efectivo' ? (p.recibido ?? p.monto) - p.monto : null })),
    });
    limpiarCarrito();
    setVentaId(crypto.randomUUID());
    setDialogo('exito');
    return '';
  };

  const confirmarVenta = async (pagos: PagoCarrito[], propina: number, aCredito = false, autorizar = false) => {
    setEnviando(true);
    setErrorCobro('');
    setRechazoCredito(null);
    // Lo que esta caja puede vender aunque el servidor no conteste.
    const seGuarda = estado.caja.sinConexion && tipoDocumento === 'boleta' && !cotizacion && !mesa && !aCredito;
    try {
      if (seGuarda && hayCorte()) return setErrorCobro(await registrarSinConexion(pagos, propina));
      const { data } = await api.post<VentaRegistrada>('/ventas', {
        id: ventaId,
        cajaId: estado.caja.id,
        lineas: cuerpoLineas(),
        pagos,
        tipoDocumento,
        totalMostrado: totalACobrar,
        ...(propina ? { propina } : {}),
        ...(cliente ? { clienteId: cliente.id } : {}),
        ...(cotizacion ? { cotizacionId: cotizacion.id } : {}),
        ...(mesa ? { mesa: { cuentaId: mesa.cuentaId, pedidoIds: mesa.pedidoIds } } : {}),
        ...(aCredito ? { condicion: 'credito', ...(autorizar ? { autorizarSobreLimite: true } : {}) } : {}),
      }, seGuarda ? { timeout: ESPERA } : {});
      setUltima(data);
      limpiarCarrito();
      setVentaId(crypto.randomUUID());
      setDialogo('exito');
      alRefrescar();
    } catch (err) {
      // No contestó: se sigue sin él. Si la venta alcanzó a llegar, al subirla el servidor la reconoce por su id.
      if (seGuarda && esCorte(err)) {
        marcarCorte();
        return setErrorCobro(await registrarSinConexion(pagos, propina));
      }
      const respuesta = (err as AxiosError<{ codigo?: string; total: number }>).response;
      if (respuesta?.data?.codigo === 'total_cambio') {
        // No se registró: se muestra el total nuevo y quien vende decide si cobra de nuevo.
        const { total } = respuesta.data;
        setTotalACobrar(total);
        setErrorCobro(`Los precios cambiaron: el total ahora es ${formatearPesos(total)} (antes ${formatearPesos(totalACobrar)}). Todavía no se registra la venta: avísale al cliente y confirma de nuevo.`);
        for (const clave of [['precios', 'vigentes'], ['pos-catalogo'], ['modificadores']]) qc.invalidateQueries({ queryKey: clave });
        return;
      }
      if (aCredito && respuesta?.status === 409) setRechazoCredito({ pagos, propina });
      setErrorCobro(mensajeError(err, 'No pudimos registrar la venta. Revisa la conexión e inténtalo de nuevo: no se cobrará dos veces.'));
    } finally {
      setEnviando(false);
    }
  };

  useEffect(() => {
    if (lineas.length) localStorage.setItem(claveBorrador, JSON.stringify(ventaActual()));
    else localStorage.removeItem(claveBorrador);
  }, [claveBorrador, lineas, cliente, tipoDocumento, cotizacion, mesa, ventaId]);

  // Al volver: si el cobro alcanzó a registrarse y solo se perdió la respuesta, no se ofrece cobrarla otra vez.
  useEffect(() => {
    if (!borrador) return;
    let vigente = true;
    avisar('Recuperamos la venta que estaba en curso');
    estaPorSubir(borrador.id).then(async (guardada) => void (guardada || (await api.get(`/ventas/${borrador.id}`)))).then(
      () => {
        if (!vigente) return;
        limpiarCarrito();
        setVentaId(crypto.randomUUID());
        avisar('La venta que estaba en curso ya quedó registrada');
      },
      () => undefined,
    );
    return () => {
      vigente = false;
    };
  }, [borrador]);

  // Atajos de teclado del POS (solo con el carrito en pantalla, sin diálogos abiertos).
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (dialogo || pendiente || pidiendoSeries) return;
      const atajos: Record<string, () => void> = {
        F2: () => buscador.current?.focus(),
        F4: () => seleccion >= 0 && setDialogo('cantidad'),
        F6: () => seleccion >= 0 && puede('descuentos.aplicar') && setDialogo('descuento'),
        F8: dejarEnEspera,
        F9: () => enEspera.length && setDialogo('espera'),
        F7: () => esMeson && puedeCobrar && !cotizacion && !corte && setDialogo('cotizar'),
        F10: () => (tipoDocumento === 'factura' ? (setTipoDocumento('boleta'), !esMeson && setCliente(null)) : setDialogo('cliente')),
        F12: () => abrirCobro(),
        Delete: () => seleccion >= 0 && quitar(seleccion),
        ArrowUp: () => setSeleccion((s) => Math.max(s - 1, 0)),
        ArrowDown: () => setSeleccion((s) => Math.min(s + 1, lineas.length - 1)),
      };
      const accion = atajos[e.key];
      if (!accion) return;
      if (e.key === 'Delete' && texto) return;
      // Con la lista de resultados abierta, las flechas la recorren (lo maneja el buscador), no el carrito.
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && listaAbierta) return;
      e.preventDefault();
      accion();
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  });

  const lineaConSeries = pidiendoSeries && lineas.find((l) => l.uid === pidiendoSeries.uid);
  const lineaSeleccionada = seleccion >= 0 ? lineas[seleccion] : undefined;
  const nombreEmpresa = yo?.empresa.nombreFantasia || yo?.empresa.razonSocial || '';

  /** Cada categoría mantiene su color, en el orden en que están configuradas. */
  const tono = (id: string | undefined) => {
    const i = categorias.data?.findIndex((c) => c.id === id) ?? -1;
    return i < 0 ? undefined : i % TONOS;
  };

  return (
    <div className="pos">
      <header className="pos-barra">
        <Link to="/" className="marca"><span className="marca-logo">E</span><span className="solo-escritorio">ERP-IA</span></Link>
        <div className="pos-caja">
          <strong>{estado.caja.nombre}</strong>
          <span className="tenue chico">{estado.caja.sucursal.nombre} · turno de {turno.abiertoPor} · {turno.ventas + deEstaCaja.length} ventas</span>
        </div>
        {yo?.empresa.ambienteSii === 'certificacion' && <span className="insignia practica">Modo práctica</span>}
        <div className="espaciador" />
        {!esRestaurante && <button className="boton fantasma chico" disabled={corte} onClick={() => setDialogo('cotizaciones')}>Vender cotización</button>}
        {esRestaurante && puede('mesas.atender') && <button className="boton fantasma chico" disabled={corte} onClick={() => setDialogo('mesas')}>Cobrar una mesa</button>}
        {esRestaurante && <Link to="/cocina" target="_blank" className="boton fantasma chico">Pantalla de cocina</Link>}
        <button className="boton fantasma chico" disabled={corte} onClick={() => setDialogo('devolucion')}>Devolución</button>
        {estado.configuracion.recibeEnvases && <button className="boton fantasma chico" disabled={corte} onClick={() => setDialogo('envases')}>Recibir envases</button>}
        <button className="boton fantasma chico" disabled={corte} onClick={() => setDialogo('movimiento')}>Ingreso / retiro</button>
        {puede('caja.cerrar') && <button className="boton fantasma chico" disabled={corte} onClick={cerrarTurno}>Cerrar turno</button>}
        <button className="boton fantasma chico" onClick={alCambiarCaja}>Cambiar caja</button>
        <Link to={`/ayuda/${corte ? 'vender-sin-conexion' : 'vender-en-la-caja'}`} target="_blank" className="boton fantasma chico">Ayuda</Link>
      </header>
      <Franja />

      <main className="pos-cuerpo">
        <section className="pos-venta">
          <form className="pos-buscador" onSubmit={buscarYAgregar}>
            <input
              ref={buscador}
              value={texto}
              onChange={(e) => cambiarTexto(e.target.value)}
              onKeyDown={teclaBuscador}
              placeholder={esRestaurante ? 'Busca un plato o bebida' : esMeson ? 'Busca por nombre, SKU o código (2,5*código para metros o kilos)' : 'Escanea o escribe un producto (3*código para varios)'}
              aria-label="Buscar o escanear producto"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={listaAbierta}
              aria-controls="pos-resultados"
              aria-activedescendant={listaAbierta && resultadoActivo >= 0 ? `pos-resultado-${resultadoActivo}` : undefined}
              autoFocus
              autoComplete="off"
            />
            {listaAbierta && (
              <ul className="pos-resultados" id="pos-resultados" role="listbox" aria-label="Productos encontrados">
                {resultados.map((p, i) => (
                  <li key={p.id} role="presentation">
                    <button
                      type="button"
                      id={`pos-resultado-${i}`}
                      role="option"
                      aria-selected={i === resultadoActivo}
                      tabIndex={-1}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => elegirResultado(p)}
                    >
                      <span>
                        {p.nombre} <span className="tenue chico">{p.sku}</span>
                        {esMeson && <span className="chico tenue"> · {p.stock === null ? 'servicio' : `stock ${textoCantidad(p.stock, p.unidad)}`}{p.ubicacion ? ` · ${p.ubicacion}` : ''}</span>}
                      </span>
                      <strong>{formatearPesos(precioEnLista(p, precios.contexto))}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>
          {aviso && <div className="aviso aviso-info pos-aviso" role="status">{aviso}</div>}
          {catalogo.error && <div className="aviso aviso-error">No pudimos cargar el catálogo: {mensajeError(catalogo.error)}</div>}
          {precios.error && (
            <div className="aviso aviso-error pos-precios-error" role="alert">
              <span>No pudimos cargar los precios{cliente ? ` de ${cliente.razonSocial}` : ''}: {mensajeError(precios.error)}. Sin ellos no se puede cobrar.</span>
              <button className="boton secundario chico" onClick={() => precios.reintentar()}>Reintentar</button>
            </div>
          )}

          {carrito.errorContrato && <div className="aviso aviso-error" role="alert">{carrito.errorContrato}</div>}
          <div className="pos-carrito">
            {lineas.length === 0 ? (
              <div className="vacio tenue">
                <strong>Carrito vacío</strong>
                <span>{esRestaurante ? 'Toca un plato o bebida de la derecha.' : 'Escanea un código o elige un producto de la derecha.'}</span>
                {enEspera.length > 0 && <button className="boton secundario chico" onClick={() => setDialogo('espera')}>{enEspera.length} en espera (F9)</button>}
              </div>
            ) : (
              <table className="tabla pos-tabla">
                <thead>
                  <tr><th scope="col">Producto</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Total</th><th /></tr>
                </thead>
                <tbody>
                  {lineas.map((l, i) => {
                    const p = carrito.lineas[i];
                    return (
                      <tr key={l.uid} className={i === seleccion ? 'seleccionada' : ''} onClick={() => setSeleccion(i)}>
                        <td>
                          {l.producto.nombre}
                          {p.descuentoPorcentaje > 0 && <span className="insignia exito">-{p.descuentoPorcentaje} %</span>}
                          {(p.motivo || p.ahorro > 0) && (
                            <div className="chico pos-motivo">{[p.motivo, p.ahorro > 0 && `ahorra ${formatearPesos(p.ahorro)}`].filter(Boolean).join(' · ')}</div>
                          )}
                          {l.descuentoPorcentaje > 0 && p.promocion && p.descuentoPorcentaje === 0 && <div className="chico tenue">Rebaja más que el {l.descuentoPorcentaje} % manual</div>}
                          {l.modificadores?.length ? <div className="chico tenue">{l.modificadores.map((o) => o.nombre).join(' · ')}</div> : null}
                          {l.nota && <div className="chico tenue">» {l.nota}</div>}
                          {seriesQuePide(l) > 0 && (
                            <div>
                              <button type="button" className="boton fantasma chico pos-series" onClick={(e) => { e.stopPropagation(); setPidiendoSeries({ uid: l.uid, cobrar: false }); }}>
                                {seriesDeLinea(l).length < seriesQuePide(l) ? `Anotar serie (${seriesDeLinea(l).length} de ${seriesQuePide(l)})` : `Serie ${seriesDeLinea(l).join(', ')}`}
                              </button>
                            </div>
                          )}
                          {esMeson && l.producto.ubicacion && <div className="chico tenue">{l.producto.ubicacion}</div>}
                          {esMeson && !corte && l.producto.stock !== null && l.cantidad > l.producto.stock && (
                            <AvisoAlternativos productoId={l.producto.id} sucursalId={estado.caja.sucursal.id} clienteId={cliente?.id} alElegir={(a) => { const x = catalogo.porId.get(a.producto.id); if (x) agregar(x); }} />
                          )}
                        </td>
                        <td className="numero">{textoCantidad(l.cantidad, l.producto.unidad)}</td>
                        <td className="numero">{formatearPesos(p.precioUnitario)}</td>
                        <td className="numero">
                          {p.ahorro > 0 && <s className="chico tenue pos-gondola" title="Precio de góndola">{formatearPesos(p.gondola)}</s>}
                          <strong>{formatearPesos(p.total)}</strong>
                        </td>
                        <td className="numero">
                          <button className="boton fantasma chico" aria-label={`Quitar ${l.producto.nombre}`} onClick={(e) => { e.stopPropagation(); quitar(i); }}>×</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <aside className="pos-lateral">
          <div className="pos-totales">
            {yo?.empresa.facturacionActiva && (
              <div className="segmentos" role="radiogroup" aria-label="Documento">
                <button type="button" role="radio" aria-checked={tipoDocumento === 'boleta'} className={tipoDocumento === 'boleta' ? 'activo' : ''} onClick={() => { setTipoDocumento('boleta'); if (!esMeson) setCliente(null); }}>
                  Boleta
                </button>
                <button type="button" role="radio" aria-checked={tipoDocumento === 'factura'} className={tipoDocumento === 'factura' ? 'activo' : ''} onClick={() => setDialogo('cliente')}>
                  Factura <span className="tenue">F10</span>
                </button>
              </div>
            )}
            {esMeson ? (
              <div className="fila chico">
                <span>{cliente ? cliente.razonSocial : <span className="tenue">Sin cliente</span>}</span>
                <span>
                  {cliente && tipoDocumento === 'boleta' && <button className="boton fantasma chico" onClick={() => setCliente(null)}>Quitar</button>}
                  <button className="boton fantasma chico" onClick={() => setDialogo('cliente-venta')}>{cliente ? 'Cambiar' : 'Elegir cliente'}</button>
                </span>
              </div>
            ) : (
              tipoDocumento === 'factura' && cliente && (
                <div className="fila chico"><span>{cliente.razonSocial}</span><button className="boton fantasma chico" onClick={() => setDialogo('cliente')}>Cambiar</button></div>
              )
            )}
            {cotizacion && (
              <div className="fila chico">
                <span className="insignia practica">Cotización N° {cotizacion.numero}</span>
                <button className="boton fantasma chico" onClick={limpiarCarrito}>Descartar</button>
              </div>
            )}
            {mesa && (
              <div className="fila chico">
                <span className="comanda-mesa">Mesa {mesa.nombre}</span>
                <button className="boton fantasma chico" onClick={() => { limpiarCarrito(); setVentaId(crypto.randomUUID()); }}>Dejarla para después</button>
              </div>
            )}
            <div className="fila tenue"><span>Neto</span><span>{formatearPesos(totales.neto)}</span></div>
            <div className="fila tenue"><span>IVA</span><span>{formatearPesos(totales.iva)}</span></div>
            {!!totales.impuestoAdicional && <div className="fila tenue"><span>Impuesto adicional (ILA)</span><span>{formatearPesos(totales.impuestoAdicional)}</span></div>}
            {carrito.garantias > 0 && <div className="fila tenue"><span>Garantía de envases (fuera de la {tipoDocumento})</span><span>{formatearPesos(carrito.garantias)}</span></div>}
            <div className="pos-total"><span>Total</span><strong>{formatearPesos(carrito.aCobrar)}</strong></div>
            {carrito.ahorro > 0 && <div className="pos-ahorro">Ahorras {formatearPesos(carrito.ahorro)}</div>}
            {!precios.listos && !precios.error && <div className="chico tenue" role="status">{cliente ? `Cargando los precios de ${cliente.razonSocial}…` : 'Cargando precios…'}</div>}
            <button className="boton primario pos-cobrar" disabled={!puedeCobrar} onClick={() => abrirCobro()}>
              Cobrar <span className="tecla">F12</span>
            </button>
            {esMeson && (
              <button className="boton secundario" disabled={!puedeCobrar || !!cotizacion || corte} onClick={() => setDialogo('cotizar')}>
                Guardar como cotización <span className="tenue">F7</span>
              </button>
            )}
          </div>
          <div className="pos-categorias" role="group" aria-label="Categorías">
            <button className={!categoria ? 'activo' : ''} onClick={() => setCategoria('')}>Todos</button>
            {categorias.data?.filter((c) => c.activa && c.productos > 0 && categoriasConVenta.has(c.id)).map((c) => (
              <button key={c.id} data-tono={tono(c.id)} className={categoria === c.id ? 'activo' : ''} onClick={() => setCategoria(c.id)}>{c.nombre}</button>
            ))}
          </div>
          <div className={`pos-grilla${esRestaurante ? ' grande' : ''}`}>
            {grilla.map((p) => (
              <button key={p.id} data-tono={tono(p.categoria?.id)} className="pos-producto" onClick={() => agregar(p)}>
                <Foto id={p.foto} />
                <span>{p.nombre}</span>
                {esMeson && p.stock !== null && <span className={`chico ${p.stock <= 0 ? 'texto-peligro' : 'tenue'}`}>Stock {textoCantidad(p.stock, p.unidad)}</span>}
                <strong>{formatearPesos(precioEnLista(p, precios.contexto))}{p.tipo === 'pesable' ? `/${p.unidad.toLowerCase()}` : ''}</strong>
              </button>
            ))}
            {!catalogo.cargando && catalogo.productos.length === 0 && <p className="tenue chico">No hay productos activos. Cárgalos en Inventario.</p>}
          </div>
        </aside>
      </main>

      <footer className="pos-atajos" aria-label="Atajos de teclado">
        <span><kbd>F2</kbd> Buscar</span>
        <span><kbd>F4</kbd> Cantidad</span>
        {puede('descuentos.aplicar') && <span><kbd>F6</kbd> Descuento</span>}
        <span><kbd>F8</kbd> En espera</span>
        <span><kbd>F9</kbd> Recuperar{enEspera.length ? ` (${enEspera.length})` : ''}</span>
        {esMeson && <span><kbd>F7</kbd> Cotizar</span>}
        {yo?.empresa.facturacionActiva && <span><kbd>F10</kbd> Factura</span>}
        <span><kbd>F12</kbd> Cobrar</span>
        <span><kbd>Supr</kbd> Quitar línea</span>
      </footer>

      {pendiente?.paso === 'alcohol' && (
        <Modal titulo="Producto con alcohol" alCerrar={() => { setPendiente(null); enfocar(); }}>
          <div className="formulario">
            <p>Verifica que la persona sea <strong>mayor de 18 años</strong> antes de vender {pendiente.producto.nombre}.</p>
            <div className="acciones">
              <button className="boton secundario" onClick={() => { setPendiente(null); enfocar(); }}>No vender</button>
              <button className="boton primario" onClick={() => { setEdadVerificada(true); const p = pendiente; setPendiente(null); agregar(p.producto, p.cantidad, 'alcohol'); }}>
                Edad verificada
              </button>
            </div>
          </div>
        </Modal>
      )}
      {pendiente?.paso === 'modificadores' && (
        <ElegirModificadores
          producto={pendiente.producto}
          precio={precioEnLista(pendiente.producto, precios.contexto)}
          grupos={grupos.data ?? []}
          cantidad={pendiente.cantidad}
          alAceptar={(r) => { const p = pendiente; setPendiente(null); meter(p.producto, r.cantidad, { modificadores: r.opciones, nota: r.nota }); enfocar(); }}
          alCerrar={() => { setPendiente(null); enfocar(); }}
        />
      )}
      {pendiente?.paso === 'envase' && (
        <Modal titulo="Envase retornable" alCerrar={() => { setPendiente(null); enfocar(); }}>
          <div className="formulario">
            <p>¿El cliente trae el envase para {pendiente.producto.nombre}?</p>
            <div className="acciones">
              <button className="boton secundario" onClick={() => {
                const p = pendiente;
                setPendiente(null);
                meter(p.producto, p.cantidad);
                meter(catalogo.porId.get(p.producto.envaseId!)!, Math.ceil(p.cantidad));
                enfocar();
              }}>
                No, cobrar {estado.configuracion.garantiaEnvases ? 'garantía' : 'envase'} ({formatearPesos(estado.configuracion.garantiaEnvases ? catalogo.porId.get(pendiente.producto.envaseId!)!.precio : precioEnLista(catalogo.porId.get(pendiente.producto.envaseId!)!, precios.contexto))})
              </button>
              <button className="boton primario" onClick={() => { const p = pendiente; setPendiente(null); meter(p.producto, p.cantidad); enfocar(); }}>Sí, trae envase</button>
            </div>
          </div>
        </Modal>
      )}

      {lineaConSeries && (
        <SeriesLinea
          key={lineaConSeries.uid}
          linea={lineaConSeries}
          textoAceptar={pidiendoSeries!.cobrar ? 'Seguir' : 'Guardar'}
          alAceptar={(series) => {
            const nuevas = lineas.map((l) => (l.uid === lineaConSeries.uid ? { ...l, series } : l));
            setLineas(nuevas);
            setPidiendoSeries(null);
            if (pidiendoSeries!.cobrar) abrirCobro(nuevas);
            else enfocar();
          }}
          alCerrar={() => { setPidiendoSeries(null); enfocar(); }}
        />
      )}
      {dialogo === 'cantidad' && lineaSeleccionada && (
        <DialogoNumero
          titulo={`Cantidad de ${lineaSeleccionada.producto.nombre}`}
          inicial={String(lineaSeleccionada.cantidad).replace('.', ',')}
          validar={(n) => (n <= 0 ? 'Debe ser mayor que cero' : !unidadAdmiteDecimales(lineaSeleccionada.producto.unidad) && !Number.isInteger(n) ? 'Este producto se vende por unidades' : '')}
          alAceptar={(n) => setLineas((ls) => ls.map((l, i) => (i === seleccion ? { ...l, cantidad: n } : l)))}
          alCerrar={() => { setDialogo(null); enfocar(); }}
        />
      )}
      {dialogo === 'descuento' && lineaSeleccionada && (
        <DialogoNumero
          titulo={`Descuento en ${lineaSeleccionada.producto.nombre} (%)`}
          inicial={String(lineaSeleccionada.descuentoPorcentaje)}
          ayuda={`Tu tope es ${estado.configuracion.topeDescuento} %${puede('descuentos.sobre_tope') ? ', pero puedes superarlo' : ': si lo pasas, al cobrar un encargado debe autorizarlo'}. No se suma a una promoción: queda lo que más rebaje.`}
          validar={(n) => (n < 0 || n > 100 ? 'Entre 0 y 100' : '')}
          alAceptar={(n) => setLineas((ls) => ls.map((l, i) => (i === seleccion ? { ...l, descuentoPorcentaje: n } : l)))}
          alCerrar={() => { setDialogo(null); enfocar(); }}
        />
      )}
      {dialogo === 'espera' && (
        <Modal titulo="Ventas en espera" alCerrar={() => { setDialogo(null); enfocar(); }}>
          <ul className="lista-simple">
            {enEspera.map((v) => (
              <li key={v.id}>
                <span>
                  {new Date(v.creada).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })} · {v.mesa ? `Mesa ${v.mesa.nombre} · ` : ''}{v.cliente ? `${v.cliente.razonSocial} · ` : ''}{plural(v.lineas.length, 'producto')} ·{' '}
                  {formatearPesos(v.total)}
                </span>
                <button className="boton primario chico" onClick={() => recuperar(v)}>Recuperar</button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
      {dialogo === 'mesas' && <CobrarMesa sucursalId={estado.caja.sucursal.id} alElegir={cargarMesa} alCerrar={() => { setDialogo(null); enfocar(); }} />}
      {dialogo === 'cobro' && (
        <Cobro
          total={totalACobrar}
          propinaSugerida={esRestaurante ? Math.round((totales.total * propinaPorcentaje) / 100) : undefined}
          enviando={enviando}
          sinConexion={corte}
          error={errorCobro}
          credito={ofertaCredito}
          textoAutorizar={puede('credito.autorizar') ? 'Autorizar igual' : 'Pedir autorización'}
          alAutorizar={rechazoCredito ? () => confirmarVenta(rechazoCredito.pagos, rechazoCredito.propina, true, true) : undefined}
          alConfirmar={confirmarVenta}
          alCerrar={() => { setDialogo(null); setRechazoCredito(null); enfocar(); }}
        />
      )}
      {dialogo === 'exito' && ultima && (
        <Modal titulo={ultima.referencia ? `Venta ${ultima.referencia} guardada en este equipo` : `Venta N° ${ultima.numero} registrada`} alCerrar={() => { setDialogo(null); setImprimirComandas(false); enfocar(); }}>
          <div className="formulario">
            {ultima.pedido !== null && (
              <div className="pedido-grande">
                <span className="tenue">Pedido</span>
                <strong>{textoPedido(ultima.pedido, ultima.pedidoSerie)}</strong>
              </div>
            )}
            {ultima.condicion === 'credito' ? (
              <div className="cobro-vuelto">
                <span>Queda a crédito{ultima.vencimiento ? `, vence el ${fechaDia(ultima.vencimiento)}` : ''}</span>
                <strong>{formatearPesos(ultima.saldo ?? 0)}</strong>
              </div>
            ) : (
              <div className="cobro-vuelto">
                <span>Vuelto</span>
                <strong>{formatearPesos(ultima.pagos.reduce((t, p) => t + (p.vuelto ?? 0), 0))}</strong>
              </div>
            )}
            <p className="tenue chico">
              Total {formatearPesos(ultima.totales.total)}{ultima.propina ? ` · propina ${formatearPesos(ultima.propina)}` : ''}{ultima.garantias?.length ? ` · garantía de envases ${formatearPesos(ultima.garantias.reduce((t, g) => t + g.total, 0))}` : ''}{ultima.redondeo ? ` · redondeo ${formatearPesos(ultima.redondeo)}` : ''}.{' '}
              {ultima.documento
                ? ultima.documento.folio
                  ? `${nombreDocumento(ultima.documento.tipoDte, ultima.documento.folio)} emitida.`
                  : 'El documento quedó por emitir: API_SII no respondió y se reintentará solo.'
                : ultima.referencia
                ? 'Venta sin conexión: sube sola al volver, y ahí recibe su número. El comprobante lleva este código.'
                : 'Comprobante interno: la empresa todavía no emite documentos electrónicos.'}
            </p>
            {ultima.referencia && ultima.comandas.length > 0 && (
              <div className="aviso aviso-practica" role="status">La pantalla de cocina no recibe este pedido: imprime las comandas y entrégalas.</div>
            )}
            <div className="acciones">
              {ultima.documento?.folio ? (
                <button className="boton secundario" onClick={() => abrirPdf(ultima.documento!.id)}>Imprimir {ultima.documento.tipoDte === 33 ? 'factura' : 'boleta'}</button>
              ) : (
                <button className="boton secundario" onClick={() => window.print()}>Imprimir comprobante</button>
              )}
              {ultima.comandas.length > 0 && (
                <button
                  className={`boton ${ultima.referencia ? 'primario' : 'secundario'}`}
                  autoFocus={!!ultima.referencia}
                  onClick={() => {
                    setImprimirComandas(true);
                    setTimeout(() => {
                      window.print();
                      setImprimirComandas(false);
                      if (ultima.referencia) void comandasImpresas(ultima.id);
                    }, 50);
                  }}
                >
                  Imprimir comandas
                </button>
              )}
              <button className="boton primario" autoFocus={!(ultima.referencia && ultima.comandas.length)} onClick={() => { setDialogo(null); enfocar(); }}>Nueva venta</button>
            </div>
          </div>
          {imprimirComandas ? (
            <ImpresionComandas comandas={ultima.comandas.map((c) => ({ ...c, pedido: ultima.pedido ?? ultima.numero, pedidoSerie: ultima.pedidoSerie, creadaEn: ultima.creadaEn }))} />
          ) : (
            <Comprobante venta={ultima} empresa={nombreEmpresa} />
          )}
        </Modal>
      )}
      {dialogo === 'cliente' && (
        <SelectorCliente
          titulo="Cliente de la factura"
          paraFacturar
          alElegir={(c) => { setCliente(c); setTipoDocumento('factura'); setDialogo(null); enfocar(); }}
          alCerrar={() => { setDialogo(null); enfocar(); }}
        />
      )}
      {dialogo === 'cliente-venta' && (
        <SelectorCliente
          titulo={tipoDocumento === 'factura' ? 'Cliente de la factura' : 'Cliente de la venta'}
          paraFacturar={tipoDocumento === 'factura'}
          alElegir={(c) => { setCliente(c); setDialogo(null); enfocar(); }}
          alCerrar={() => { setDialogo(null); enfocar(); }}
        />
      )}
      {dialogo === 'cotizar' && (
        <GuardarCotizacion
          total={preciarCarrito(lineas, datosPrecios, 'unitario').totales.total}
          totalVenta={totales.total}
          cuerpo={{ cajaId: estado.caja.id, tipoDocumento, lineas: cuerpoLineas().map(({ productoId, cantidad, descuentoPorcentaje }) => ({ productoId, cantidad, descuentoPorcentaje })), ...(cliente ? { clienteId: cliente.id } : {}) }}
          alCerrar={() => { setDialogo(null); enfocar(); }}
          alGuardar={(c) => { setCotizada(c); limpiarCarrito(); setDialogo('cotizada'); }}
        />
      )}
      {dialogo === 'cotizada' && cotizada && (
        <Modal titulo={`Cotización N° ${cotizada.numero} guardada`} alCerrar={() => { setDialogo(null); enfocar(); }}>
          <div className="formulario">
            <div className="cobro-total"><span>Total</span><strong>{formatearPesos(cotizada.totales.total)}</strong></div>
            <p className="tenue chico">
              {cotizada.cliente ? `Para ${cotizada.cliente.razonSocial}. ` : ''}Vigente hasta el {fechaDia(cotizada.validaHasta)}. Para venderla, usa "Vender cotización" con el N° {cotizada.numero}.
            </p>
            <div className="acciones">
              <button className="boton secundario" onClick={() => abrirCotizacion(cotizada.id)}>Imprimir o guardar PDF</button>
              <button className="boton primario" onClick={() => { setDialogo(null); enfocar(); }}>Listo</button>
            </div>
          </div>
        </Modal>
      )}
      {dialogo === 'cotizaciones' && <BuscarCotizacion alElegir={cargarCotizacion} alCerrar={() => { setDialogo(null); enfocar(); }} />}
      {dialogo === 'devolucion' && (
        <Devolucion cajaId={estado.caja.id} alCerrar={() => { setDialogo(null); enfocar(); }} alTerminar={() => { setDialogo(null); alRefrescar(); enfocar(); }} />
      )}
      {dialogo === 'envases' && (
        <DevolverEnvases cajaId={estado.caja.id} envases={catalogo.productos.filter((p) => p.esEnvase)} alCerrar={() => { setDialogo(null); enfocar(); }} alTerminar={() => { setDialogo(null); alRefrescar(); enfocar(); }} />
      )}
      {dialogo === 'movimiento' && <MovimientoCaja turnoId={turno.id} alCerrar={() => setDialogo(null)} alTerminar={() => { setDialogo(null); avisar('Movimiento de caja registrado'); alRefrescar(); }} />}
      {dialogo === 'cerrar' && <CerrarTurno turnoId={turno.id} alCerrar={() => setDialogo(null)} alTerminar={() => { setDialogo(null); alRefrescar(); }} />}
    </div>
  );
}

function DialogoNumero({ titulo, inicial, ayuda, validar, alAceptar, alCerrar }: {
  titulo: string;
  inicial: string;
  ayuda?: string;
  validar(n: number): string;
  alAceptar(n: number): void;
  alCerrar(): void;
}) {
  const [valor, setValor] = useState(inicial);
  const [error, setError] = useState('');
  const aceptar = (e: FormEvent) => {
    e.preventDefault();
    const n = parsearCantidad(valor);
    const problema = n === null ? 'Escribe un número' : validar(n);
    if (problema) return setError(problema);
    alAceptar(n!);
    alCerrar();
  };
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={aceptar}>
        <input className="grande" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} onFocus={(e) => e.target.select()} aria-label={titulo} />
        {ayuda && <p className="tenue chico">{ayuda}</p>}
        {error && <div className="aviso aviso-error">{error}</div>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario">Aceptar</button>
        </div>
      </form>
    </Modal>
  );
}
