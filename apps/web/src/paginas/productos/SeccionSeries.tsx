import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { cantidad, plural } from '../../formato';
import type { ProductoDetalle } from '../../tipos';
import EntradaSeries from '../inventario/EntradaSeries';
import Modal from '../../componentes/Modal';

interface Resumen {
  sucursal: { id: string; nombre: string };
  stock: number;
  disponibles: number;
  sinNumero: number;
}

/** Cuántas unidades de cada sucursal tienen su número de serie, y cuáles faltan por anotar. */
export default function SeccionSeries({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const visible = !!producto.controlSeries && producto.tipo !== 'pack' && (puede('stock.ajustar') || puede('ventas.crear'));
  const consulta = useQuery({
    // El stock entra en la clave: al ingresar mercadería, el resumen se vuelve a pedir.
    queryKey: ['series', 'resumen', producto.id, producto.stock],
    queryFn: async () => (await api.get<Resumen[]>('/inventario/series/resumen', { params: { productoId: producto.id } })).data,
    enabled: visible,
  });
  const [ingresando, setIngresando] = useState<Resumen | null>(null);
  if (!visible) return null;
  const sucursales = consulta.data?.filter((s) => s.stock !== 0 || s.disponibles) ?? [];

  return (
    <section className="tarjeta sin-relleno">
      <div className="tarjeta-titulo-relleno">
        <h2>Números de serie</h2>
        <p className="tenue chico">
          Al vender se pide el número de cada unidad. <Link to={`/inventario/series?productoId=${producto.id}`}>Ver todos los números</Link>
        </p>
      </div>
      {consulta.error ? (
        <div className="tarjeta-titulo-relleno"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>
      ) : !consulta.data ? (
        <p className="cargando tenue">Cargando…</p>
      ) : sucursales.length === 0 ? (
        <p className="vacio tenue">Sin stock todavía. Ingresa la mercadería y después anota sus números.</p>
      ) : (
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Sucursal</th><th scope="col" className="numero">Stock</th><th scope="col" className="numero">Con número</th><th scope="col">Por anotar</th></tr></thead>
            <tbody>
              {sucursales.map((s) => (
                <tr key={s.sucursal.id}>
                  <td>{s.sucursal.nombre}</td>
                  <td className="numero">{cantidad(s.stock, producto.unidad)}</td>
                  <td className="numero">{s.disponibles}</td>
                  <td>
                    {s.sinNumero > 0 && (puede('stock.ajustar') ? <button type="button" className="boton secundario chico" onClick={() => setIngresando(s)}>Anotar {plural(s.sinNumero, 'número')}</button> : s.sinNumero)}
                    {s.sinNumero === 0 && <span className="tenue">Ninguno</span>}
                    {s.sinNumero < 0 && (
                      <span className="texto-peligro chico">
                        Sobran {plural(-s.sinNumero, 'número')}: <Link to={`/inventario/series?productoId=${producto.id}&sucursalId=${s.sucursal.id}&estado=disponible`}>da de baja o cambia de sucursal</Link> los que ya no están
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ingresando && <Ingresar producto={producto} donde={ingresando} alCerrar={() => setIngresando(null)} />}
    </section>
  );
}

function Ingresar({ producto, donde, alCerrar }: { producto: ProductoDetalle; donde: Resumen; alCerrar(): void }) {
  const qc = useQueryClient();
  const [numeros, setNumeros] = useState<string[]>([]);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setOcupado(true);
    try {
      await api.post('/inventario/series', { productoId: producto.id, sucursalId: donde.sucursal.id, numeros, nota: nota || undefined });
      await qc.invalidateQueries({ queryKey: ['series'] });
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={`Números de serie en ${donde.sucursal.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        <p className="tenue">Escanéalos uno tras otro, o pega la lista del proveedor. El stock no cambia.</p>
        <EntradaSeries valor={numeros} alCambiar={setNumeros} maximo={donde.sinNumero} />
        <Campo etiqueta="De dónde vienen" maxLength={200} valor={nota} alCambiar={setNota} placeholder="Factura 1234 del proveedor" ayuda="Opcional" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado || !numeros.length}>{numeros.length ? `Guardar ${plural(numeros.length, 'número')}` : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
