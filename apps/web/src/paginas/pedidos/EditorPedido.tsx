import AvisoAlternativos from '../../componentes/AvisoAlternativos';
import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { formatearPesos, parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { type AvisoFicha, FichaRecargada, JUNTADA, useGuardarFicha } from '../../componentes/EdicionSimultanea';
import FormCliente, { EditarCliente } from '../../componentes/FormCliente';
import { cantidad, rutVisible } from '../../formato';
import { useSucursales } from '../../sucursales';
import type { Cliente } from '../../tipos';
import Modal from '../../componentes/Modal';
import SelectorDireccion from '../../componentes/SelectorDireccion';
import { aCampo, BuscadorCliente, BuscadorProducto, Precio, refrescarVenta, Totales } from './comun';
import { camposPedido, cuerpoDe } from './comparar';
import { useConfirmarPedido, yaNoEsBorrador } from './confirmarPedido';
import type { LineaCalculada, PedidoDetalle, Totales as TTotales } from './tipos';

type ClienteElegido = Pick<Cliente, 'id' | 'rut' | 'razonSocial' | 'facturable' | 'direccion' | 'comuna'> & { limiteCredito?: number; saldoAFavor?: number };

interface Linea {
  clave: string;
  producto: { id: string; nombre: string; sku: string; unidad: string };
  cantidad: string;
  descuento: string;
}

const leerCantidad = (l: Linea) => {
  const n = parsearCantidad(l.cantidad);
  if (n === null || n <= 0) return null;
  return l.producto.unidad === 'UN' && !Number.isInteger(n) ? null : n;
};
const leerDescuento = (l: Linea) => {
  if (!l.descuento.trim()) return 0;
  const n = Number(l.descuento.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

/** Un valor que espera a que se deje de escribir. */
function useReposado<T>(valor: T, ms = 250): T {
  const [reposado, setReposado] = useState(valor);
  useEffect(() => {
    const espera = setTimeout(() => setReposado(valor), ms);
    return () => clearTimeout(espera);
  }, [valor, ms]);
  return reposado;
}

/** Escribe un pedido nuevo o cambia un borrador. Precios, totales y existencias se ven al momento. */
export default function EditorPedido({ pedido, aviso, alRehacer }: {
  pedido?: PedidoDetalle;
  /** Por qué se volvió a armar con lo guardado: otra persona lo cambió. */
  aviso?: AvisoFicha | null;
  /** Vuelve a pedir el pedido y arma otra vez el editor. */
  alRehacer?(por: AvisoFicha): Promise<void>;
}) {
  const navegar = useNavigate();
  const qc = useQueryClient();
  const { puede } = useAuth();
  const confirmarPedido = useConfirmarPedido();
  const guardarFicha = useGuardarFicha();
  // El pedido tal como se cargó en el editor, o como lo dejó el último guardado.
  const [abierto, setAbierto] = useState(pedido);
  // El aviso de que se volvió a armar con lo guardado: se quita al guardar, para que no reaparezca.
  const [recien, setRecien] = useState(aviso ?? null);
  // Si la confirmación falla después de crear el borrador, se pasa a su página con el motivo a la vista.
  const heredado = (useLocation().state as { error?: string } | null)?.error ?? '';
  useEffect(() => {
    if (heredado) navegar('.', { replace: true, state: null });
  }, [heredado, navegar]);
  // El mismo id en cada intento: repetir una petición que no respondió no crea otro pedido.
  const [idNuevo] = useState(() => crypto.randomUUID());
  const [cliente, setCliente] = useState<ClienteElegido | null>(pedido?.cliente ?? null);
  const [completando, setCompletando] = useState<'nuevo' | 'datos' | null>(null);
  const [sucursalElegida, setSucursal] = useState(pedido?.sucursalId ?? '');
  const [datos, setDatos] = useState({
    condicion: pedido?.condicion ?? 'credito', fechaEntrega: pedido?.fechaEntrega ?? '', ordenCliente: pedido?.ordenCliente ?? '', nota: pedido?.nota ?? '',
    direccion: pedido?.entrega.direccion ?? '', comuna: pedido?.entrega.comuna ?? '', ciudad: pedido?.entrega.ciudad ?? '',
  });
  const [lineas, setLineas] = useState<Linea[]>(
    () => pedido?.lineas.map((l) => ({
      clave: String(l.linea), producto: { id: l.productoId, nombre: l.descripcion, sku: l.sku, unidad: l.unidad }, cantidad: aCampo(l.cantidad), descuento: l.descuentoPorcentaje ? aCampo(l.descuentoPorcentaje) : '',
    })) ?? [],
  );
  const [cambiado, setCambiado] = useState(!pedido);
  const [error, setError] = useState(heredado);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const campoProducto = useRef<HTMLInputElement>(null);
  const campoCliente = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!pedido) campoCliente.current?.focus();
  }, [pedido]);

  const sucursales = useSucursales();
  const activas = sucursales.data?.filter((s) => s.activa || s.id === sucursalElegida) ?? [];
  const sucursalId = sucursalElegida || activas[0]?.id || '';

  const listas = lineas.map((l) => ({ productoId: l.producto.id, cantidad: leerCantidad(l), descuentoPorcentaje: leerDescuento(l) }));
  const validas = listas.length > 0 && listas.every((l) => l.cantidad !== null && l.descuentoPorcentaje !== null);
  const pedidoId = pedido?.id;
  const consulta = useReposado(cliente && sucursalId && validas ? JSON.stringify({ sucursalId, clienteId: cliente.id, pedidoId, lineas: listas }) : '');
  const calculo = useQuery({
    queryKey: ['pedido-calculo', consulta],
    queryFn: async () => (await api.post<{ lineas: LineaCalculada[]; totales: TTotales }>('/pedidos/calcular', JSON.parse(consulta))).data,
    enabled: consulta !== '',
    placeholderData: keepPreviousData,
    gcTime: 60_000,
    retry: false,
  });
  // Mientras llega el cálculo nuevo se ve el anterior, si esa línea sigue siendo del mismo producto.
  const calculada = (i: number) => {
    const c = calculo.data?.lineas[i];
    return c?.productoId === lineas[i].producto.id ? c : undefined;
  };
  const cortas = lineas.filter((_, i) => (calculada(i)?.falta ?? 0) > 0).length;
  const alDia = !calculo.isPlaceholderData && !calculo.isFetching;

  const cambiarDatos = (cambios: Partial<typeof datos>) => {
    setDatos((d) => ({ ...d, ...cambios }));
    setCambiado(true);
  };
  const cambiar = (fn: (ls: Linea[]) => Linea[]) => {
    setLineas(fn);
    setCambiado(true);
  };
  const editar = (clave: string, cambios: Partial<Linea>) => cambiar((ls) => ls.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)));
  const elegirCliente = (c: ClienteElegido) => {
    setCliente(c);
    setCambiado(true);
    setCompletando(null);
    // Sin crédito ni saldo a favor, el pedido parte al contado: a crédito no se podría confirmar.
    if (c.limiteCredito === 0 && !c.saldoAFavor) cambiarDatos({ condicion: 'contado' });
    setTimeout(() => campoProducto.current?.focus());
  };

  /** null: otra persona lo había cambiado, y este editor ya no sirve para seguir o todavía no se guarda nada. */
  const guardar = async (paraConfirmar: boolean): Promise<PedidoDetalle | null> => {
    if (abierto && !cambiado) return abierto;
    const cuerpo = {
      sucursalId, clienteId: cliente!.id, condicion: datos.condicion, fechaEntrega: datos.fechaEntrega || null, ordenCliente: datos.ordenCliente, nota: datos.nota,
      entrega: { direccion: datos.direccion, comuna: datos.comuna, ciudad: datos.ciudad }, lineas: listas,
    };
    if (!abierto) return (await api.post<PedidoDetalle>('/pedidos', { id: idNuevo, ...cuerpo })).data;
    const r = await guardarFicha<PedidoDetalle>({
      que: 'este pedido', metodo: 'put', ruta: `/pedidos/${abierto.id}`, cuerpo, abierta: abierto, completo: cuerpoDe, impedimento: yaNoEsBorrador,
      campos: camposPedido({
        cliente: { id: cliente!.id, nombre: cliente!.razonSocial }, sucursal: { id: sucursalId, nombre: sucursales.data?.find((s) => s.id === sucursalId)?.nombre }, condicion: datos.condicion,
        fechaEntrega: datos.fechaEntrega, ordenCliente: datos.ordenCliente, nota: datos.nota, entrega: { direccion: datos.direccion, comuna: datos.comuna, ciudad: datos.ciudad },
        lineas: lineas.map((l) => ({ nombre: l.producto.nombre, unidad: l.producto.unidad, cantidad: leerCantidad(l), descuento: leerDescuento(l) })),
      }),
    });
    if (r.fin === 'guardada' && !r.encima) {
      setAbierto(r.datos);
      setCambiado(false);
      setRecien(null);
      return r.datos;
    }
    if (r.fin === 'descartada') await alRehacer?.(r.aviso);
    // Quedó con cambios de los dos: nadie lo ha visto entero, así que no se confirma en el mismo paso.
    if (r.fin === 'guardada') await alRehacer?.(paraConfirmar ? { ...JUNTADA, texto: `${JUNTADA.texto} Todavía no se confirma: revísalo y presiona «Confirmar pedido».` } : JUNTADA);
    return null;
  };
  const ejecutar = async (confirmar: boolean) => {
    if (!cliente) return setError('Elige el cliente');
    if (!lineas.length) return setError('Agrega al menos un producto');
    const mala = lineas.find((l) => leerCantidad(l) === null || leerDescuento(l) === null);
    if (mala) return setError(`Revisa la cantidad y el descuento de ${mala.producto.nombre}`);
    setError('');
    setErrores({});
    setOcupado(true);
    let guardado: PedidoDetalle | null = null;
    const mostrar = async (p: PedidoDetalle, mensaje = '') => {
      qc.setQueryData(['pedido', p.id], p);
      await refrescarVenta(qc);
      if (!pedido) return navegar(`/pedidos/${p.id}`, { replace: true, state: { error: mensaje } });
      setCambiado(false);
      setError(mensaje);
    };
    try {
      guardado = await guardar(confirmar);
      if (!guardado) return;
      if (!confirmar) return await mostrar(guardado);
      const r = await confirmarPedido(guardado);
      if (r.fin === 'guardada') await mostrar(r.datos);
      // Otra persona lo cambió: no se confirma. Uno recién creado se abre en su página, que ya muestra lo nuevo.
      else if (!pedido) navegar(`/pedidos/${guardado.id}`, { replace: true });
      else if (r.fin === 'descartada') await alRehacer?.(r.aviso);
    } catch (e) {
      if (guardado) await mostrar(guardado, mensajeError(e));
      else {
        setError(mensajeError(e));
        setErrores(erroresDeCampos(e));
      }
    } finally {
      setOcupado(false);
    }
  };

  return (
    <>
      {recien && <FichaRecargada aviso={recien} />}
      <section className="tarjeta">
        <div className="rejilla-2">
          {cliente ? (
            <div className="campo">
              <span className="etiqueta">Cliente</span>
              <div className="elegido-linea">
                <span><strong>{cliente.razonSocial}</strong> <span className="tenue chico">{rutVisible(cliente.rut)}</span></span>
                <button type="button" className="boton fantasma chico" onClick={() => { setCliente(null); setTimeout(() => campoCliente.current?.focus()); }}>Cambiar</button>
              </div>
              {!cliente.facturable && (
                <small className="campo-error">
                  Le faltan datos para facturar.{' '}
                  {puede('clientes.editar') && <button type="button" className="boton fantasma chico" onClick={() => setCompletando('datos')}>Completar</button>}
                </small>
              )}
            </div>
          ) : (
            <div>
              <BuscadorCliente alElegir={elegirCliente} campo={campoCliente} />
              {puede('clientes.editar') && <button type="button" className="boton fantasma chico" onClick={() => setCompletando('nuevo')}>Cliente nuevo</button>}
            </div>
          )}
          <div className="campo">
            <label htmlFor="sucursal-pedido">Sale de</label>
            <select id="sucursal-pedido" value={sucursalId} onChange={(e) => { setSucursal(e.target.value); setCambiado(true); }}>
              {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </div>
        </div>
        <div className="rejilla-3">
          <div className="campo">
            <label htmlFor="condicion-pedido">Forma de pago</label>
            <select id="condicion-pedido" value={datos.condicion} onChange={(e) => cambiarDatos({ condicion: e.target.value as 'contado' | 'credito' })}>
              <option value="credito">Crédito</option>
              <option value="contado">Contado</option>
            </select>
          </div>
          <Campo etiqueta="Fecha de entrega (opcional)" type="date" valor={datos.fechaEntrega} alCambiar={(v) => cambiarDatos({ fechaEntrega: v })} error={errores.fechaEntrega} />
          <Campo etiqueta="Orden de compra del cliente (opcional)" maxLength={18} valor={datos.ordenCliente} alCambiar={(v) => cambiarDatos({ ordenCliente: v })} error={errores.ordenCliente} />
        </div>
        <details open={Boolean(datos.direccion || datos.nota)}>
          <summary>Entregar en otra dirección o agregar una nota</summary>
          {cliente && <SelectorDireccion clienteId={cliente.id} direccion={datos.direccion} alElegir={cambiarDatos} />}
          <div className="rejilla-3">
            <Campo etiqueta="Dirección de entrega" maxLength={70} placeholder={cliente?.direccion ?? ''} valor={datos.direccion} alCambiar={(v) => cambiarDatos({ direccion: v })} />
            <Campo etiqueta="Comuna" maxLength={20} placeholder={cliente?.comuna ?? ''} valor={datos.comuna} alCambiar={(v) => cambiarDatos({ comuna: v })} />
            <Campo etiqueta="Ciudad" maxLength={20} valor={datos.ciudad} alCambiar={(v) => cambiarDatos({ ciudad: v })} />
          </div>
          <Campo etiqueta="Nota" maxLength={500} valor={datos.nota} alCambiar={(v) => cambiarDatos({ nota: v })} />
        </details>
      </section>

      <section className="tarjeta sin-relleno">
        <div className="tarjeta-titulo-relleno">
          <h2>Productos</h2>
          <BuscadorProducto
            sucursalId={sucursalId}
            campo={campoProducto}
            alElegir={(p, n) => {
              if (p.unidad === 'UN' && !Number.isInteger(n)) return `${p.nombre} se vende por unidades`;
              cambiar((ls) =>
                ls.some((l) => l.producto.id === p.id)
                  ? ls.map((l, i) => (i === ls.findIndex((x) => x.producto.id === p.id) ? { ...l, cantidad: aCampo(Math.round(((parsearCantidad(l.cantidad) ?? 0) + n) * 1000) / 1000) } : l))
                  : [...ls, { clave: crypto.randomUUID(), producto: { id: p.id, nombre: p.nombre, sku: p.sku, unidad: p.unidad }, cantidad: aCampo(n), descuento: '' }],
              );
              return `Se agregó ${cantidad(n, p.unidad)} de ${p.nombre}`;
            }}
          />
        </div>
        {lineas.length === 0 ? (
          <p className="vacio tenue">Todavía no hay productos en el pedido.</p>
        ) : (
          <div className="tabla-ancha">
            <table className="tabla">
              <thead>
                <tr><th scope="col">Producto</th><th scope="col" className="numero">Disponible</th><th scope="col" className="numero">Cantidad</th><th scope="col" className="numero">Precio</th><th scope="col" className="numero">Desc. %</th><th scope="col" className="numero">Total</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr>
              </thead>
              <tbody>
                {lineas.map((l, i) => {
                  const c = calculada(i);
                  const enter = (e: React.KeyboardEvent) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    campoProducto.current?.focus();
                  };
                  return (
                    <tr key={l.clave}>
                      <td>
                        {l.producto.nombre}
                        <div className="tenue chico">{l.producto.sku}</div>
                        {c?.bajoCosto && <div className="chico texto-peligro">Se vende bajo el costo</div>}
                        {!!c?.falta && (
                          <AvisoAlternativos
                            productoId={l.producto.id} sucursalId={sucursalId} clienteId={cliente?.id}
                            alElegir={(a) => cambiar((ls) => (ls.some((x) => x.producto.id === a.producto.id) ? ls : [...ls, { clave: crypto.randomUUID(), producto: { id: a.producto.id, nombre: a.producto.nombre, sku: a.producto.sku, unidad: a.producto.unidad as Linea['producto']['unidad'] }, cantidad: l.cantidad, descuento: '' }]))}
                          />
                        )}
                      </td>
                      <td className="numero">
                        {c ? (c.disponible === null ? '—' : cantidad(c.disponible, l.producto.unidad)) : ''}
                        {!!c?.comprometido && <div className="tenue chico">{aCampo(c.comprometido)} en otros pedidos</div>}
                        {!!c?.falta && <div className="chico texto-peligro">Faltan {aCampo(c.falta)}</div>}
                      </td>
                      <td className="numero">
                        <input
                          className="corto" inputMode="decimal" aria-label={`Cantidad de ${l.producto.nombre}`} aria-invalid={leerCantidad(l) === null || undefined} value={l.cantidad}
                          onFocus={(e) => e.target.select()} onChange={(e) => editar(l.clave, { cantidad: e.target.value })} onKeyDown={enter}
                        />
                      </td>
                      <td className="numero">{c && <Precio linea={c} />}</td>
                      <td className="numero">
                        <input
                          className="corto" inputMode="decimal" aria-label={`Descuento de ${l.producto.nombre}, en porcentaje`} aria-invalid={leerDescuento(l) === null || undefined} placeholder="0" value={l.descuento}
                          onFocus={(e) => e.target.select()} onChange={(e) => editar(l.clave, { descuento: e.target.value })} onKeyDown={enter}
                        />
                      </td>
                      <td className="numero">{c && formatearPesos(c.total)}</td>
                      <td className="numero"><button type="button" className="boton fantasma chico" aria-label={`Quitar ${l.producto.nombre}`} onClick={() => cambiar((ls) => ls.filter((x) => x.clave !== l.clave))}>Quitar</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {lineas.length > 0 && !cliente && <p className="vacio tenue">Elige el cliente para ver sus precios.</p>}
        {lineas.length > 0 && cliente && calculo.data && (
          <div className={alDia ? '' : 'calculando'} aria-busy={!alDia}><Totales totales={calculo.data.totales} /></div>
        )}
      </section>

      {calculo.error && consulta && <Aviso tipo="error">{mensajeError(calculo.error)}</Aviso>}
      {cortas > 0 && <Aviso tipo="practica">{cortas === 1 ? 'De un producto no hay' : `De ${cortas} productos no hay`} suficiente disponible. Puedes confirmar igual y entregar por partes.</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        {cambiado && <button type="button" className="boton secundario" disabled={ocupado} onClick={() => ejecutar(false)}>Guardar borrador</button>}
        <button type="button" className="boton primario" disabled={ocupado} onClick={() => ejecutar(true)}>{ocupado ? 'Guardando…' : 'Confirmar pedido'}</button>
      </div>

      {completando && (
        <Modal titulo={completando === 'nuevo' ? 'Cliente nuevo' : 'Datos para facturar'} alCerrar={() => setCompletando(null)} ancho>
          {completando === 'datos' ? <EditarCliente id={cliente!.id} paraFacturar alGuardar={elegirCliente} alCancelar={() => setCompletando(null)} /> : <FormCliente paraFacturar alGuardar={elegirCliente} alCancelar={() => setCompletando(null)} />}
        </Modal>
      )}
    </>
  );
}
