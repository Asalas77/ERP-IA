import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parsearCantidad } from '@erpia/dominio';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { useConfirmar } from '../../componentes/Confirmar';
import Modal from '../../componentes/Modal';
import { SelectorProducto } from '../../componentes/SelectorProducto';
import { fechaDia } from '../../formato';
import { useAccesoSucursales, useSucursales } from '../../sucursales';
import type { Categoria, TipoProducto } from '../../tipos';

interface Pronostico {
  id: string;
  nombre: string;
  producto: { id: string; nombre: string } | null;
  categoria: { id: string; nombre: string } | null;
  sucursal: { id: string; nombre: string } | null;
  desde: string;
  hasta: string;
  tipo: 'porcentaje' | 'cantidad';
  valor: number;
}

export default function Pronosticos() {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({
    queryKey: ['pronosticos'],
    queryFn: async () => {
      const { data } = await api.get<Pronostico[] | { datos: Pronostico[] }>('/pronosticos');
      return Array.isArray(data) ? data : data.datos;
    },
  });
  const [editando, setEditando] = useState<Pronostico | 'nuevo' | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['pronosticos'] });
    void qc.invalidateQueries({ queryKey: ['compras-sugeridas'] });
  };
  const hacer = async (f: () => Promise<unknown>) => {
    setError('');
    setOcupado(true);
    try {
      await f();
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const borrar = async (p: Pronostico) => {
    if (await confirmar({ titulo: '¿Eliminar este pronóstico?', detalle: 'Las compras sugeridas vuelven a la venta normal.', accion: 'Eliminar', peligro: true })) await hacer(() => api.delete(`/pronosticos/${p.id}`));
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Pronósticos</h1>
          <p className="tenue">Cuánto esperas vender en fechas especiales. Si hay varios que calzan, manda el más específico; no se suman.</p>
        </div>
        <button type="button" className="boton primario" onClick={() => setEditando('nuevo')}>Nuevo pronóstico</button>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {!consulta.data ? (
        <EstadoConsulta consulta={consulta} />
      ) : consulta.data.length === 0 ? (
        <p className="vacio tenue">Sin pronósticos. Crea uno, por ejemplo «Fiestas Patrias +80 %».</p>
      ) : (
        <section className="tarjeta sin-relleno">
          <div className="tabla-ancha">
            <table className="tabla">
              <thead><tr><th scope="col">Nombre</th><th scope="col">Para</th><th scope="col">Fechas</th><th scope="col" className="numero">Venta esperada</th><th scope="col"><span className="visualmente-oculto">Acciones</span></th></tr></thead>
              <tbody>
                {consulta.data.map((p) => (
                  <tr key={p.id}>
                    <td>{p.nombre}</td>
                    <td>{p.producto?.nombre ?? `Categoría ${p.categoria?.nombre ?? ''}`}<div className="tenue chico">{p.sucursal?.nombre ?? 'Todas las sucursales'}</div></td>
                    <td className="chico">{fechaDia(p.desde)} al {fechaDia(p.hasta)}</td>
                    <td className="numero">{p.tipo === 'porcentaje' ? `${p.valor > 0 ? '+' : ''}${p.valor.toLocaleString('es-CL')} %` : p.valor.toLocaleString('es-CL')}</td>
                    <td className="acciones-linea">
                      <button type="button" className="boton fantasma chico" onClick={() => setEditando(p)}>Editar</button>
                      <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => hacer(() => api.post(`/pronosticos/${p.id}/copiar`, {}))}>Copiar al año siguiente</button>
                      <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={() => borrar(p)}>Eliminar</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {editando && <Formulario pronostico={editando === 'nuevo' ? undefined : editando} alCerrar={() => setEditando(null)} alGuardar={async () => { await refrescar(); setEditando(null); }} />}
    </div>
  );
}

function Formulario({ pronostico: p, alCerrar, alGuardar }: { pronostico?: Pronostico; alCerrar(): void; alGuardar(): Promise<void> }) {
  const sucursales = useSucursales();
  const { limitado } = useAccesoSucursales();
  const categorias = useQuery({ queryKey: ['categorias'], queryFn: async () => (await api.get<Categoria[]>('/categorias')).data });
  const [de, setDe] = useState<'producto' | 'categoria'>(p?.categoria ? 'categoria' : 'producto');
  const [producto, setProducto] = useState<{ id: string; nombre: string } | null>(p?.producto ?? null);
  const [categoriaId, setCategoriaId] = useState(p?.categoria?.id ?? '');
  const [sucursalId, setSucursalId] = useState(p?.sucursal?.id ?? '');
  const [nombre, setNombre] = useState(p?.nombre ?? '');
  const [desde, setDesde] = useState(p?.desde ?? '');
  const [hasta, setHasta] = useState(p?.hasta ?? '');
  const [forma, setForma] = useState<Pronostico['tipo']>(p?.tipo ?? 'porcentaje');
  const [valor, setValor] = useState(String(p?.valor ?? '').replace('.', ','));
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const n = valor.trim().startsWith('-') ? -(parsearCantidad(valor.trim().slice(1)) ?? NaN) : parsearCantidad(valor);
    if (de === 'producto' ? !producto : !categoriaId) return setError('Elige el producto o la categoría');
    if (n === null || Number.isNaN(n)) return setError('Escribe la cantidad o el porcentaje');
    if (limitado && !sucursalId) return setError('Elige la sucursal');
    setError('');
    setErrores({});
    setOcupado(true);
    const cuerpo = {
      nombre: nombre.trim(), productoId: de === 'producto' ? producto!.id : null, categoriaId: de === 'categoria' ? categoriaId : null, sucursalId: sucursalId || null, desde, hasta,
      tipo: forma, valor: n,
    };
    try {
      if (p) await api.patch(`/pronosticos/${p.id}`, cuerpo);
      else await api.post('/pronosticos', cuerpo);
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={p ? 'Editar pronóstico' : 'Nuevo pronóstico'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <Campo etiqueta="Nombre" required maxLength={80} valor={nombre} alCambiar={setNombre} placeholder="Fiestas Patrias" />
        <label className="campo"><span>Para</span>
          <select value={de} onChange={(e) => { setDe(e.target.value as typeof de); if (e.target.value === 'categoria') setForma('porcentaje'); }}><option value="producto">Un producto</option><option value="categoria">Una categoría</option></select>
        </label>
        {de === 'producto' ? (
          <SelectorProducto etiqueta="Producto" valor={producto} alCambiar={setProducto} tipos={['simple', 'pesable'] as TipoProducto[]} />
        ) : (
          <label className="campo"><span>Categoría</span>
            <select value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)}><option value="">Elige una</option>{categorias.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select>
          </label>
        )}
        <label className="campo"><span>Sucursal</span>
          <select value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
            <option value="">{limitado ? 'Elige una' : 'Todas las sucursales'}</option>
            {sucursales.data?.filter((s) => s.activa).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
        <div className="rejilla-2">
          <Campo etiqueta="Desde" type="date" required valor={desde} alCambiar={setDesde} error={errores.desde} />
          <Campo etiqueta="Hasta" type="date" required min={desde} valor={hasta} alCambiar={setHasta} error={errores.hasta} />
          <label className="campo"><span>Cómo</span>
            <select value={forma} onChange={(e) => setForma(e.target.value as typeof forma)}><option value="porcentaje">Porcentaje sobre lo normal</option>{de === 'producto' && <option value="cantidad">Cantidad fija en el período</option>}</select>
          </label>
          <Campo etiqueta={forma === 'porcentaje' ? 'Porcentaje (80 = +80 %)' : 'Cantidad'} inputMode="decimal" required valor={valor} alCambiar={setValor} error={errores.valor} />
        </div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}
