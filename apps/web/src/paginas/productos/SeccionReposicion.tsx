import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parsearCantidad, parsearMonto } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import type { ProductoDetalle } from '../../tipos';
import { SelectorProveedor } from '../compras/SelectorProveedor';

interface Fila {
  proveedor: { id: string; razonSocial: string; plazoDias: number | null };
  preferido: boolean;
  plazoDias: number | null;
  compraMinima: number | null;
  multiplo: number | null;
  costoPactado: number | null;
}
interface Reposicion {
  proveedores: Fila[];
}
interface Escrita {
  proveedorId: string;
  razonSocial: string;
  preferido: boolean;
  plazoDias: string;
  plazoGeneral: number | null;
  compraMinima: string;
  multiplo: string;
  costoPactado: string;
}

const texto = (n: number | null) => (n === null ? '' : String(n).replace('.', ','));

/** A quién se le compra, cuánto demora y en qué cantidades. */
export default function SeccionReposicion({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const visible = puede('compras.editar') && producto.tipo !== 'servicio' && producto.tipo !== 'pack';
  const consulta = useQuery({
    queryKey: ['reposicion', producto.id],
    queryFn: async () => (await api.get<Reposicion>(`/productos/${producto.id}/reposicion`)).data,
    enabled: visible,
  });
  if (!visible) return null;
  return (
    <section className="tarjeta">
      <h2>Reposición</h2>
      {!consulta.data ? <EstadoConsulta consulta={consulta} /> : <Formulario producto={producto} inicial={consulta.data.proveedores} />}
    </section>
  );
}

function Formulario({ producto, inicial }: { producto: ProductoDetalle; inicial: Fila[] }) {
  const qc = useQueryClient();
  const [filas, setFilas] = useState<Escrita[]>(() => inicial.map((f) => ({ proveedorId: f.proveedor.id, razonSocial: f.proveedor.razonSocial, plazoGeneral: f.proveedor.plazoDias, preferido: f.preferido, plazoDias: texto(f.plazoDias), compraMinima: texto(f.compraMinima), multiplo: texto(f.multiplo), costoPactado: texto(f.costoPactado) })));
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const editar = (i: number, c: Partial<Escrita>) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, ...c } : f)));
  const numero = (t: string, leer = parsearCantidad) => (t.trim() ? leer(t) : null);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setMensaje(null);
    const malo = filas.find((f) => [f.plazoDias, f.compraMinima, f.multiplo].some((t) => t.trim() && parsearCantidad(t) === null) || (f.costoPactado.trim() && parsearMonto(f.costoPactado) === null));
    if (malo) return setMensaje({ tipo: 'error', texto: `Revisa los números de ${malo.razonSocial}` });
    setOcupado(true);
    try {
      await api.put(`/productos/${producto.id}/reposicion`, {
        proveedores: filas.map((f) => ({ proveedorId: f.proveedorId, preferido: f.preferido, plazoDias: numero(f.plazoDias), compraMinima: numero(f.compraMinima), multiplo: numero(f.multiplo), costoPactado: f.costoPactado.trim() ? parsearMonto(f.costoPactado) : null })),
      });
      await qc.invalidateQueries({ queryKey: ['reposicion', producto.id] });
      void qc.invalidateQueries({ queryKey: ['compras-sugeridas'] });
      setMensaje({ tipo: 'exito', texto: 'Guardado' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  const campos = [['plazoDias', 'Demora (días)'], ['compraMinima', 'Compra mínima'], ['multiplo', 'Múltiplo'], ['costoPactado', 'Costo pactado']] as const;
  return (
    <form className="formulario" onSubmit={guardar}>
      {filas.length === 0 && <p className="tenue">Sin proveedores definidos. Las compras sugeridas usan el de la última compra.</p>}
      {filas.map((f, i) => (
        <fieldset key={f.proveedorId}>
          <legend>{f.razonSocial}{f.plazoGeneral !== null && <span className="tenue chico"> · demora general {f.plazoGeneral} días</span>}</legend>
          <div className="rejilla-2">
            {campos.map(([c, nombre]) => (
              <label key={c} className="campo"><span>{nombre}</span><input inputMode="decimal" value={f[c]} onChange={(e) => editar(i, { [c]: e.target.value })} /></label>
            ))}
          </div>
          <label className="casilla"><input type="radio" name="preferido" checked={f.preferido} onChange={() => setFilas((fs) => fs.map((x, j) => ({ ...x, preferido: j === i })))} /> Proveedor preferido</label>
          <button type="button" className="boton fantasma chico" onClick={() => setFilas((fs) => fs.filter((_, j) => j !== i))}>Quitar</button>
        </fieldset>
      ))}
      <SelectorProveedor
        valor={null}
        alCambiar={(p) => {
          if (p && !filas.some((f) => f.proveedorId === p.id)) setFilas((fs) => [...fs, { proveedorId: p.id, razonSocial: p.razonSocial, plazoGeneral: null, preferido: !fs.length, plazoDias: '', compraMinima: '', multiplo: '', costoPactado: '' }]);
        }}
      />
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar reposición'}</button></div>
    </form>
  );
}
