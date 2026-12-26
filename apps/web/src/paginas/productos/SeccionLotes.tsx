import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, fechaDia } from '../../formato';
import type { ProductoDetalle } from '../../tipos';
import { aCampo, textoVencimiento, type LotesProducto } from '../inventario/tipos';
import Modal from '../../componentes/Modal';

type Sucursal = LotesProducto['sucursales'][number];
type Dialogo = { tipo: 'asignar'; sucursal: Sucursal } | { tipo: 'quitar'; sucursal: Sucursal; lote: Sucursal['lotes'][number] };

/** Lotes del producto en cada sucursal, y lo que está sin lote. Un pack no la muestra: sus lotes están en el producto base. */
export default function SeccionLotes({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const visible = !!producto.controlLotes && producto.tipo !== 'pack';
  const consulta = useQuery({
    queryKey: ['lotes', 'producto', producto.id],
    queryFn: async () => (await api.get<LotesProducto>('/inventario/lotes', { params: { productoId: producto.id } })).data,
    enabled: visible,
  });
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  if (!visible) return null;
  const editable = puede('stock.ajustar');
  const u = producto.unidad;
  // Una sucursal sin nada no dice nada.
  const sucursales = consulta.data?.sucursales.filter((s) => s.stock !== 0 || s.lotes.length) ?? [];

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-titulo-relleno">
        <h2>Lotes</h2>
        <p className="tenue chico">Al vender sale primero lo que está sin lote y después lo que vence antes; lo vencido, al final.</p>
      </div>
      {consulta.error ? (
        <div className="tarjeta-titulo-relleno"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>
      ) : !consulta.data ? (
        <p className="cargando tenue">Cargando…</p>
      ) : sucursales.length === 0 ? (
        <p className="vacio tenue">Sin stock todavía. Los lotes se indican al ingresar, comprar, recibir o producir.</p>
      ) : (
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Lote</th><th scope="col">Vence</th><th scope="col" className="numero">Cantidad</th>{editable && <th scope="col"><span className="visualmente-oculto">Acciones</span></th>}</tr></thead>
            {sucursales.map((s) => (
              <tbody key={s.id}>
                <tr className="fila-sucursal"><th scope="rowgroup" colSpan={2}>{s.nombre}</th><th role="cell" className="numero">{cantidad(s.stock, u)}</th>{editable && <td />}</tr>
                {s.sinLote > 0 && (
                  <tr>
                    <td className="tenue" colSpan={2}>Sin lote</td>
                    <td className="numero">{s.sinLote.toLocaleString('es-CL')}</td>
                    {editable && <td className="numero"><button type="button" className="boton secundario chico" aria-label={`Asignar un lote a lo que hay sin lote en ${s.nombre}`} onClick={() => setDialogo({ tipo: 'asignar', sucursal: s })}>Asignar lote</button></td>}
                  </tr>
                )}
                {s.lotes.map((l) => (
                  <tr key={l.id}>
                    <td>{editable ? <Link to={`/inventario/lotes/${l.id}`}>{l.codigo}</Link> : l.codigo}</td>
                    <td>
                      {l.vencimiento ? (
                        <>{fechaDia(l.vencimiento)}<div className={`chico ${l.dias! < 0 ? 'texto-peligro' : 'tenue'}`}>{textoVencimiento(l.dias!)}</div></>
                      ) : (
                        <span className="tenue">No vence</span>
                      )}
                    </td>
                    <td className="numero">{l.cantidad.toLocaleString('es-CL')}</td>
                    {editable && <td className="numero"><button type="button" className="boton fantasma chico" aria-label={`Quitar mercadería del lote ${l.codigo} en ${s.nombre}`} onClick={() => setDialogo({ tipo: 'quitar', sucursal: s, lote: l })}>Quitar del lote</button></td>}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {dialogo && <DialogoLote key={dialogo.tipo} producto={producto} dialogo={dialogo} alCerrar={() => setDialogo(null)} />}
    </section>
  );
}

/** Rotular lo que está sin lote, o devolver parte de un lote a «sin lote». El stock no cambia. */
function DialogoLote({ producto, dialogo, alCerrar }: { producto: ProductoDetalle; dialogo: Dialogo; alCerrar(): void }) {
  const qc = useQueryClient();
  const asignar = dialogo.tipo === 'asignar';
  const maximo = asignar ? dialogo.sucursal.sinLote : dialogo.lote.cantidad;
  const [codigo, setCodigo] = useState('');
  const [vencimiento, setVencimiento] = useState('');
  const [texto, setTexto] = useState(aCampo(maximo));
  const [motivo, setMotivo] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = parsearCantidad(texto);
    if (n === null || n <= 0 || n > maximo) return setErrores({ cantidad: `Escribe una cantidad entre 0 y ${aCampo(maximo)}` });
    setErrores({});
    setError('');
    setOcupado(true);
    try {
      if (dialogo.tipo === 'asignar') {
        await api.post('/inventario/lotes/asignar', { productoId: producto.id, sucursalId: dialogo.sucursal.id, codigo, ...(vencimiento ? { vencimiento } : {}), cantidad: n, motivo });
      } else await api.post('/inventario/lotes/quitar', { loteId: dialogo.lote.id, sucursalId: dialogo.sucursal.id, cantidad: n, motivo });
      await qc.invalidateQueries({ queryKey: ['lotes'] });
      alCerrar();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={dialogo.tipo === 'asignar' ? `Asignar lote en ${dialogo.sucursal.nombre}` : `Quitar del lote ${dialogo.lote.codigo}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue">{asignar ? 'El stock no cambia: solo se indica a qué lote pertenece.' : 'El stock no cambia: la cantidad queda sin lote.'}</p>
        {asignar && (
          <div className="rejilla-2">
            <Campo etiqueta="Código del lote" required maxLength={40} valor={codigo} alCambiar={setCodigo} error={errores.codigo} />
            <Campo etiqueta="Vence" type="date" valor={vencimiento} alCambiar={setVencimiento} error={errores.vencimiento} ayuda="Opcional" />
          </div>
        )}
        <Campo etiqueta="Cantidad" inputMode="decimal" required valor={texto} alCambiar={setTexto} error={errores.cantidad} ayuda={`Hasta ${cantidad(maximo, producto.unidad)}`} />
        <Campo etiqueta="Motivo" required maxLength={200} valor={motivo} alCambiar={setMotivo} error={errores.motivo} placeholder={asignar ? 'Revisión de bodega' : 'Se anotó en el lote equivocado'} />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{asignar ? 'Asignar lote' : 'Quitar del lote'}</button>
        </div>
      </form>
    </Modal>
  );
}
