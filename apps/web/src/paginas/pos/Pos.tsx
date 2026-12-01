import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { calcularTotales, formatearPesos, leerEtiquetaBalanza, parsearCantidad, unidadAdmiteDecimales } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { nombreDocumento, cantidad as textoCantidad } from '../../formato';
import type { Categoria, Cliente, Producto, Sucursal } from '../../tipos';
import { AbrirTurno, CerrarTurno, MovimientoCaja } from './Caja';
import { useCatalogoPos } from './catalogo';
import Cobro from './Cobro';
import Comprobante from './Comprobante';
import Devolucion from './Devolucion';
import Modal from './Modal';
import SelectorCliente from './SelectorCliente';
import type { EstadoCaja, LineaCarrito, PagoCarrito, VentaEnEspera, VentaRegistrada } from './tipos';

const CLAVE_CAJA = 'erpia.caja';
const redondear3 = (n: number) => Math.round(n * 1000) / 1000;

/** Punto de venta en modo rápido: lector de códigos primero, cobro con redondeo y caja con cierre ciego. */
export default function Pos() {
  const { yo, puede } = useAuth();
  const qc = useQueryClient();
  const [cajaId, setCajaId] = useState(() => localStorage.getItem(CLAVE_CAJA) ?? '');
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const cajas = (sucursales.data ?? []).filter((s) => s.activa).flatMap((s) => s.cajas.filter((c) => c.activa).map((c) => ({ ...c, sucursal: s.nombre })));
  const valida = cajas.some((c) => c.id === cajaId);
  const estado = useQuery({
    queryKey: ['pos-caja', cajaId],
    queryFn: async () => (await api.get<EstadoCaja>(`/cajas/${cajaId}/turno`)).data,
    enabled: valida,
  });

  const elegir = (id: string) => {
    localStorage.setItem(CLAVE_CAJA, id);
    setCajaId(id);
  };
  const refrescar = () => qc.invalidateQueries({ queryKey: ['pos-caja', cajaId] });

  if (!yo) return null;
  if (sucursales.isLoading || (valida && estado.isLoading)) return <div className="pantalla-carga">Cargando…</div>;

  if (!valida) {
    return (
      <div className="pos-fondo">
        <div className="tarjeta pos-centro">
          <h2>¿En qué caja vas a vender?</h2>
          <p className="tenue">Este equipo recordará la caja elegida.</p>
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

  const datos = estado.data!;
  if (!datos.turno) {
    return (
      <div className="pos-fondo">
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

type Pendiente = { producto: Producto; cantidad: number; paso: 'alcohol' | 'envase' };
type Dialogo = null | 'cobro' | 'cantidad' | 'descuento' | 'espera' | 'movimiento' | 'cerrar' | 'exito' | 'cliente' | 'devolucion';

function Venta({ estado, alCambiarCaja, alRefrescar }: { estado: EstadoCaja; alCambiarCaja(): void; alRefrescar(): void }) {
  const { yo, puede } = useAuth();
  const catalogo = useCatalogoPos();
  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const claveEspera = `erpia.espera.${estado.caja.id}`;
  const buscador = useRef<HTMLInputElement>(null);

  const [lineas, setLineas] = useState<LineaCarrito[]>([]);
  const [seleccion, setSeleccion] = useState(-1);
  const [texto, setTexto] = useState('');
  const [aviso, setAviso] = useState('');
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [pendiente, setPendiente] = useState<Pendiente | null>(null);
  const [edadVerificada, setEdadVerificada] = useState(false);
  const [categoria, setCategoria] = useState('');
  const [tipoDocumento, setTipoDocumento] = useState<'boleta' | 'factura'>('boleta');
  const [cliente, setCliente] = useState<Cliente | null>(null);
  // El id de la venta se genera una vez: si el envío falla y se reintenta, la API no la duplica.
  const [ventaId, setVentaId] = useState(() => crypto.randomUUID());
  const [enviando, setEnviando] = useState(false);
  const [errorCobro, setErrorCobro] = useState('');
  const [ultima, setUltima] = useState<VentaRegistrada | null>(null);
  const [enEspera, setEnEspera] = useState<VentaEnEspera[]>(() => JSON.parse(localStorage.getItem(claveEspera) ?? '[]'));

  const turno = estado.turno!;
  const totales = useMemo(
    () =>
      calcularTotales(
        lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.producto.precio, descuentoPorcentaje: l.descuentoPorcentaje, exento: l.producto.exento })),
        tipoDocumento,
      ),
    [lineas, tipoDocumento],
  );
  const resultados = texto.trim().length >= 2 ? catalogo.buscar(texto) : [];
  const grilla = useMemo(
    () => catalogo.productos.filter((p) => !categoria || p.categoria?.id === categoria).slice(0, 30),
    [catalogo.productos, categoria],
  );

  const enfocar = () => setTimeout(() => buscador.current?.focus(), 0);
  const avisar = (mensaje: string) => {
    setAviso(mensaje);
    setTimeout(() => setAviso((a) => (a === mensaje ? '' : a)), 3000);
  };

  const meter = useCallback((producto: Producto, cantidad: number) => {
    setLineas((actuales) => {
      const i = actuales.findIndex((l) => l.producto.id === producto.id && l.descuentoPorcentaje === 0 && !unidadAdmiteDecimales(producto.unidad));
      if (i >= 0) {
        const copia = [...actuales];
        copia[i] = { ...copia[i], cantidad: copia[i].cantidad + cantidad };
        setSeleccion(i);
        return copia;
      }
      setSeleccion(actuales.length);
      return [...actuales, { uid: crypto.randomUUID(), producto, cantidad, descuentoPorcentaje: 0 }];
    });
  }, []);

  /** Agrega un producto pasando por el aviso de edad y la pregunta del envase retornable. */
  const agregar = (producto: Producto, cantidad = 1, desde: 'inicio' | 'alcohol' = 'inicio') => {
    if (!producto.activo) return avisar(`${producto.nombre} está inactivo`);
    if (desde === 'inicio' && producto.esAlcohol && !edadVerificada) {
      setPendiente({ producto, cantidad, paso: 'alcohol' });
      return;
    }
    if (producto.envaseId && catalogo.porId.get(producto.envaseId)) {
      setPendiente({ producto, cantidad, paso: 'envase' });
      return;
    }
    meter(producto, cantidad);
    enfocar();
  };

  const buscarYAgregar = (e: FormEvent) => {
    e.preventDefault();
    let termino = texto.trim();
    if (!termino) return;
    let cantidad = 1;
    const multiplicado = /^(\d+(?:[.,]\d+)?)\*(.+)$/.exec(termino);
    if (multiplicado) {
      cantidad = parsearCantidad(multiplicado[1]) ?? 1;
      termino = multiplicado[2].trim();
    }
    setTexto('');
    const etiqueta = leerEtiquetaBalanza(termino, estado.configuracion.formatoBalanza);
    if (etiqueta) {
      const p = catalogo.porCodigo.get(etiqueta.codigoProducto.toLowerCase());
      if (!p) return avisar(`No hay un producto con el código de balanza ${etiqueta.codigoProducto}`);
      return agregar(p, estado.configuracion.formatoBalanza === 'peso' ? etiqueta.valor : redondear3(etiqueta.valor / p.precio));
    }
    const exacto = catalogo.porCodigo.get(termino.toLowerCase());
    if (exacto) return agregar(exacto, cantidad);
    const encontrados = catalogo.buscar(termino, 2);
    if (encontrados.length >= 1) return agregar(encontrados[0], cantidad);
    avisar(`No encontramos "${termino}"`);
  };

  const quitar = (i: number) => {
    setLineas((ls) => ls.filter((_, j) => j !== i));
    setSeleccion((s) => Math.min(s, lineas.length - 2));
  };

  const dejarEnEspera = () => {
    if (!lineas.length) return;
    const nuevas = [...enEspera, { id: crypto.randomUUID(), creada: new Date().toISOString(), lineas }];
    setEnEspera(nuevas);
    localStorage.setItem(claveEspera, JSON.stringify(nuevas));
    setLineas([]);
    setSeleccion(-1);
    setEdadVerificada(false);
    avisar('Venta dejada en espera (F9 para recuperarla)');
  };

  const recuperar = (v: VentaEnEspera) => {
    let nuevas = enEspera.filter((x) => x.id !== v.id);
    if (lineas.length) nuevas = [...nuevas, { id: crypto.randomUUID(), creada: new Date().toISOString(), lineas }];
    setEnEspera(nuevas);
    localStorage.setItem(claveEspera, JSON.stringify(nuevas));
    setLineas(v.lineas);
    setSeleccion(v.lineas.length - 1);
    setDialogo(null);
    enfocar();
  };

  const confirmarVenta = async (pagos: PagoCarrito[]) => {
    setEnviando(true);
    setErrorCobro('');
    try {
      const { data } = await api.post<VentaRegistrada>('/ventas', {
        id: ventaId,
        cajaId: estado.caja.id,
        lineas: lineas.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad, descuentoPorcentaje: l.descuentoPorcentaje })),
        pagos,
        tipoDocumento,
        ...(cliente ? { clienteId: cliente.id } : {}),
      });
      setUltima(data);
      setLineas([]);
      setSeleccion(-1);
      setEdadVerificada(false);
      setVentaId(crypto.randomUUID());
      setTipoDocumento('boleta');
      setCliente(null);
      setDialogo('exito');
      alRefrescar();
    } catch (err) {
      setErrorCobro(mensajeError(err, 'No pudimos registrar la venta. Revisa la conexión e inténtalo de nuevo: no se cobrará dos veces.'));
    } finally {
      setEnviando(false);
    }
  };

  // Atajos de teclado del POS (solo con el carrito en pantalla, sin diálogos abiertos).
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (dialogo || pendiente) return;
      const atajos: Record<string, () => void> = {
        F2: () => buscador.current?.focus(),
        F4: () => seleccion >= 0 && setDialogo('cantidad'),
        F6: () => seleccion >= 0 && puede('descuentos.aplicar') && setDialogo('descuento'),
        F8: dejarEnEspera,
        F9: () => enEspera.length && setDialogo('espera'),
        F10: () => (tipoDocumento === 'factura' ? (setTipoDocumento('boleta'), setCliente(null)) : setDialogo('cliente')),
        F12: () => lineas.length && (setErrorCobro(''), setDialogo('cobro')),
        Delete: () => seleccion >= 0 && quitar(seleccion),
        ArrowUp: () => setSeleccion((s) => Math.max(s - 1, 0)),
        ArrowDown: () => setSeleccion((s) => Math.min(s + 1, lineas.length - 1)),
      };
      const accion = atajos[e.key];
      if (!accion) return;
      if (e.key === 'Delete' && texto) return;
      e.preventDefault();
      accion();
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  });

  const lineaSeleccionada = seleccion >= 0 ? lineas[seleccion] : undefined;
  const nombreEmpresa = yo?.empresa.nombreFantasia || yo?.empresa.razonSocial || '';

  return (
    <div className="pos">
      <header className="pos-barra">
        <Link to="/" className="marca"><span className="marca-logo">E</span><span className="solo-escritorio">ERP-IA</span></Link>
        <div className="pos-caja">
          <strong>{estado.caja.nombre}</strong>
          <span className="tenue chico">{estado.caja.sucursal.nombre} · turno de {turno.abiertoPor} · {turno.ventas} ventas</span>
        </div>
        {yo?.empresa.ambienteSii === 'certificacion' && <span className="insignia practica">Modo práctica</span>}
        <div className="espaciador" />
        {puede('devoluciones.crear') && <button className="boton fantasma chico" onClick={() => setDialogo('devolucion')}>Devolución</button>}
        <button className="boton fantasma chico" onClick={() => setDialogo('movimiento')}>Ingreso / retiro</button>
        {puede('caja.cerrar') && <button className="boton fantasma chico" onClick={() => setDialogo('cerrar')}>Cerrar turno</button>}
        <button className="boton fantasma chico" onClick={alCambiarCaja}>Cambiar caja</button>
      </header>

      <main className="pos-cuerpo">
        <section className="pos-venta">
          <form className="pos-buscador" onSubmit={buscarYAgregar}>
            <input
              ref={buscador}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              placeholder="Escanea o escribe un producto (3*código para varios)"
              aria-label="Buscar o escanear producto"
              autoFocus
              autoComplete="off"
            />
            {resultados.length > 0 && (
              <ul className="pos-resultados" role="listbox">
                {resultados.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => { setTexto(''); agregar(p); }}>
                      <span>{p.nombre} <span className="tenue chico">{p.sku}</span></span>
                      <strong>{formatearPesos(p.precio)}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>
          {aviso && <div className="aviso aviso-info pos-aviso" role="status">{aviso}</div>}
          {catalogo.error && <div className="aviso aviso-error">No pudimos cargar el catálogo: {mensajeError(catalogo.error)}</div>}

          <div className="pos-carrito">
            {lineas.length === 0 ? (
              <div className="vacio tenue">
                <strong>Carrito vacío</strong>
                <span>Escanea un código o elige un producto de la derecha.</span>
                {enEspera.length > 0 && <button className="boton secundario chico" onClick={() => setDialogo('espera')}>{enEspera.length} en espera (F9)</button>}
              </div>
            ) : (
              <table className="tabla pos-tabla">
                <thead>
                  <tr><th>Producto</th><th className="numero">Cantidad</th><th className="numero">Precio</th><th className="numero">Total</th><th /></tr>
                </thead>
                <tbody>
                  {lineas.map((l, i) => (
                    <tr key={l.uid} className={i === seleccion ? 'seleccionada' : ''} onClick={() => setSeleccion(i)}>
                      <td>
                        {l.producto.nombre}
                        {l.descuentoPorcentaje > 0 && <span className="insignia exito">-{l.descuentoPorcentaje} %</span>}
                      </td>
                      <td className="numero">{textoCantidad(l.cantidad, l.producto.unidad)}</td>
                      <td className="numero">{formatearPesos(l.producto.precio)}</td>
                      <td className="numero"><strong>{formatearPesos(totales.lineas[i]?.total ?? 0)}</strong></td>
                      <td className="numero">
                        <button className="boton fantasma chico" aria-label={`Quitar ${l.producto.nombre}`} onClick={(e) => { e.stopPropagation(); quitar(i); }}>×</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <aside className="pos-lateral">
          <div className="pos-totales">
            {yo?.empresa.facturacionActiva && (
              <div className="segmentos" role="radiogroup" aria-label="Documento">
                <button type="button" role="radio" aria-checked={tipoDocumento === 'boleta'} className={tipoDocumento === 'boleta' ? 'activo' : ''} onClick={() => { setTipoDocumento('boleta'); setCliente(null); }}>
                  Boleta
                </button>
                <button type="button" role="radio" aria-checked={tipoDocumento === 'factura'} className={tipoDocumento === 'factura' ? 'activo' : ''} onClick={() => setDialogo('cliente')}>
                  Factura <span className="tenue">F10</span>
                </button>
              </div>
            )}
            {tipoDocumento === 'factura' && cliente && (
              <div className="fila chico"><span>{cliente.razonSocial}</span><button className="boton fantasma chico" onClick={() => setDialogo('cliente')}>Cambiar</button></div>
            )}
            {totales.descuento > 0 && <div className="fila"><span>Descuentos</span><span>-{formatearPesos(totales.descuento)}</span></div>}
            <div className="fila tenue"><span>Neto</span><span>{formatearPesos(totales.neto)}</span></div>
            <div className="fila tenue"><span>IVA</span><span>{formatearPesos(totales.iva)}</span></div>
            <div className="pos-total"><span>Total</span><strong>{formatearPesos(totales.total)}</strong></div>
            <button className="boton primario pos-cobrar" disabled={!lineas.length} onClick={() => { setErrorCobro(''); setDialogo('cobro'); }}>
              Cobrar <span className="tecla">F12</span>
            </button>
          </div>
          <div className="pos-categorias">
            <button className={!categoria ? 'activo' : ''} onClick={() => setCategoria('')}>Todos</button>
            {categorias.data?.filter((c) => c.activa && c.productos > 0).map((c) => (
              <button key={c.id} className={categoria === c.id ? 'activo' : ''} onClick={() => setCategoria(c.id)}>{c.nombre}</button>
            ))}
          </div>
          <div className="pos-grilla">
            {grilla.map((p) => (
              <button key={p.id} className="pos-producto" onClick={() => agregar(p)}>
                <span>{p.nombre}</span>
                <strong>{formatearPesos(p.precio)}{p.tipo === 'pesable' ? `/${p.unidad.toLowerCase()}` : ''}</strong>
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
                No, cobrar envase ({formatearPesos(catalogo.porId.get(pendiente.producto.envaseId!)!.precio)})
              </button>
              <button className="boton primario" onClick={() => { const p = pendiente; setPendiente(null); meter(p.producto, p.cantidad); enfocar(); }}>Sí, trae envase</button>
            </div>
          </div>
        </Modal>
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
          ayuda={`Tu tope es ${estado.configuracion.topeDescuento} %${puede('descuentos.sobre_tope') ? ', pero puedes superarlo' : ''}.`}
          validar={(n) =>
            n < 0 || n > 100 ? 'Entre 0 y 100' : n > estado.configuracion.topeDescuento && !puede('descuentos.sobre_tope') ? `Supera el tope de ${estado.configuracion.topeDescuento} %: pídelo a un encargado` : ''
          }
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
                  {new Date(v.creada).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })} · {v.lineas.length} productos ·{' '}
                  {formatearPesos(calcularTotales(v.lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.producto.precio, descuentoPorcentaje: l.descuentoPorcentaje }))).total)}
                </span>
                <button className="boton primario chico" onClick={() => recuperar(v)}>Recuperar</button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
      {dialogo === 'cobro' && (
        <Cobro total={totales.total} enviando={enviando} error={errorCobro} alConfirmar={confirmarVenta} alCerrar={() => { setDialogo(null); enfocar(); }} />
      )}
      {dialogo === 'exito' && ultima && (
        <Modal titulo={`Venta N° ${ultima.numero} registrada`} alCerrar={() => { setDialogo(null); enfocar(); }}>
          <div className="formulario">
            <div className="cobro-vuelto">
              <span>Vuelto</span>
              <strong>{formatearPesos(ultima.pagos.reduce((t, p) => t + (p.vuelto ?? 0), 0))}</strong>
            </div>
            <p className="tenue chico">
              Total {formatearPesos(ultima.totales.total)}{ultima.redondeo ? ` · redondeo ${formatearPesos(ultima.redondeo)}` : ''}.{' '}
              {ultima.documento
                ? ultima.documento.folio
                  ? `${nombreDocumento(ultima.documento.tipoDte, ultima.documento.folio)} emitida.`
                  : 'El documento quedó por emitir: API_SII no respondió y se reintentará solo.'
                : 'Comprobante interno: la empresa todavía no emite documentos electrónicos.'}
            </p>
            <div className="acciones">
              {ultima.documento?.folio ? (
                <button className="boton secundario" onClick={() => abrirPdf(ultima.documento!.id)}>Imprimir {ultima.documento.tipoDte === 33 ? 'factura' : 'boleta'}</button>
              ) : (
                <button className="boton secundario" onClick={() => window.print()}>Imprimir comprobante</button>
              )}
              <button className="boton primario" onClick={() => { setDialogo(null); enfocar(); }}>Nueva venta</button>
            </div>
          </div>
          <Comprobante venta={ultima} empresa={nombreEmpresa} />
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
      {dialogo === 'devolucion' && (
        <Devolucion cajaId={estado.caja.id} alCerrar={() => { setDialogo(null); enfocar(); }} alTerminar={() => { setDialogo(null); alRefrescar(); enfocar(); }} />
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
