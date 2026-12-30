import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import type { ProductoDetalle } from '../../tipos';

interface Fila {
  productoId: string;
  nombre: string;
  ambosSentidos: boolean;
}

/** Qué ofrecer cuando no alcanza el stock, en orden de preferencia. */
export default function SeccionAlternativos({ producto }: { producto: ProductoDetalle }) {
  const { puede } = useAuth();
  const visible = puede('productos.editar') && producto.tipo !== 'servicio';
  const consulta = useQuery({
    queryKey: ['alternativos', producto.id],
    queryFn: async () => {
      const { data } = await api.get<{ alternativos: { producto: { id: string; nombre: string }; ambosSentidos: boolean }[] }>(`/productos/${producto.id}/alternativos`);
      return data.alternativos.map((a) => ({ productoId: a.producto.id, nombre: a.producto.nombre, ambosSentidos: a.ambosSentidos }));
    },
    enabled: visible,
  });
  if (!visible) return null;
  return (
    <section className="tarjeta">
      <h2>Alternativos</h2>
      {!consulta.data ? <EstadoConsulta consulta={consulta} /> : <Formulario producto={producto} inicial={consulta.data} />}
    </section>
  );
}

function Formulario({ producto, inicial }: { producto: ProductoDetalle; inicial: Fila[] }) {
  const qc = useQueryClient();
  const [filas, setFilas] = useState(inicial);
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const mover = (i: number, d: number) =>
    setFilas((fs) => {
      const n = [...fs];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });
  const guardar = async () => {
    setOcupado(true);
    setMensaje(null);
    try {
      await api.put(`/productos/${producto.id}/alternativos`, { alternativos: filas.map((f) => ({ productoId: f.productoId, ambosSentidos: f.ambosSentidos })) });
      await qc.invalidateQueries({ queryKey: ['alternativos'] });
      setMensaje({ tipo: 'exito', texto: 'Guardado' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  return (
    <div className="formulario">
      {filas.length === 0 && <p className="tenue">Sin alternativos.</p>}
      <ol className="lista-simple">
        {filas.map((f, i) => (
          <li key={f.productoId}>
            <span>{f.nombre}</span>
            <span className="acciones-linea">
              <label className="casilla chico"><input type="checkbox" checked={f.ambosSentidos} onChange={(e) => setFilas((fs) => fs.map((x, j) => (j === i ? { ...x, ambosSentidos: e.target.checked } : x)))} /> En ambos sentidos</label>
              <button type="button" className="boton fantasma chico" aria-label={`Subir ${f.nombre}`} disabled={i === 0} onClick={() => mover(i, -1)}>↑</button>
              <button type="button" className="boton fantasma chico" aria-label={`Bajar ${f.nombre}`} disabled={i === filas.length - 1} onClick={() => mover(i, 1)}>↓</button>
              <button type="button" className="boton fantasma chico" onClick={() => setFilas((fs) => fs.filter((_, j) => j !== i))}>Quitar</button>
            </span>
          </li>
        ))}
      </ol>
      <SelectorProducto
        etiqueta="Agregar alternativo" valor={null} tipos={['simple', 'pesable', 'pack'] as ProductoDetalle['tipo'][]} excluirId={producto.id}
        alCambiar={(p) => { if (p && !filas.some((f) => f.productoId === p.id)) setFilas((fs) => [...fs, { productoId: p.id, nombre: p.nombre, ambosSentidos: false }]); }}
      />
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button type="button" className="boton primario" disabled={ocupado} onClick={guardar}>{ocupado ? 'Guardando…' : 'Guardar alternativos'}</button></div>
    </div>
  );
}
