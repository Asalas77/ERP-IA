import { type FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { parsearCantidad } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { EstadoConsulta } from '../../componentes/Cargando';
import { fechaDia } from '../../formato';
import { useSucursales } from '../../sucursales';
import { BuscadorProducto } from '../pedidos/comun';
import { ESTADOS_SOLICITUD, type ProductoCorto, type SolicitudCompra } from './abastecimiento';

interface Fila {
  clave: string;
  producto: ProductoCorto | null;
  descripcion: string;
  cantidad: string;
}

/** Pedir lo que falta (desde el celular) y la bandeja de quien compra. */
export default function Solicitudes() {
  const { puede } = useAuth();
  const [estado, setEstado] = useState('');
  const [abierto, setAbierto] = useState(false);
  const consulta = useQuery({
    queryKey: ['solicitudes-compra', estado],
    queryFn: async () => (await api.get<{ datos: SolicitudCompra[]; total: number }>('/solicitudes-compra', { params: { estado: estado || undefined, limite: 200 } })).data,
  });
  const pide = puede('compras.solicitar');
  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Solicitudes de compra</h1>
          <p className="tenue">Avisa lo que falta; quien compra lo cotiza o lo pide.</p>
        </div>
        {pide && !abierto && <button type="button" className="boton primario" onClick={() => setAbierto(true)}>Pedir algo</button>}
      </header>
      {abierto && <Formulario alCerrar={() => setAbierto(false)} />}
      <section className="tarjeta filtros">
        <select aria-label="Estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_SOLICITUD).map(([k, v]) => <option key={k} value={k}>{v.texto}</option>)}
        </select>
      </section>
      <section className="tarjeta sin-relleno">
        {!consulta.data ? <EstadoConsulta consulta={consulta} /> : consulta.data.datos.length === 0 ? (
          <p className="vacio tenue">No hay solicitudes. Cuando falte algo, presiona «Pedir algo».</p>
        ) : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th scope="col">Solicitud</th><th scope="col">Pide</th><th scope="col">Para cuándo</th><th scope="col">Estado</th></tr></thead>
              <tbody>
                {consulta.data.datos.map((s) => {
                  const e = ESTADOS_SOLICITUD[s.estado] ?? { texto: s.estado, tono: 'neutra' as const };
                  return (
                    <tr key={s.id}>
                      <td><Link to={`/solicitudes-compra/${s.id}`}>N° {s.numero}</Link><div className="tenue chico">{s.lineas.map((l) => l.descripcion).slice(0, 3).join(', ')}</div></td>
                      <td>{s.solicitante.nombre}<div className="tenue chico">{s.sucursal.nombre}</div></td>
                      <td>{s.para ? fechaDia(s.para) : '—'}</td>
                      <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Formulario({ alCerrar }: { alCerrar(): void }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const sucursales = useSucursales();
  const activas = sucursales.data?.filter((s) => s.activa) ?? [];
  const [sucursal, setSucursal] = useState('');
  const [para, setPara] = useState('');
  const [motivo, setMotivo] = useState('');
  const [filas, setFilas] = useState<Fila[]>([]);
  const [libre, setLibre] = useState('');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const sucursalId = sucursal || activas[0]?.id || '';
  const agregarLibre = () => {
    if (!libre.trim()) return;
    setFilas((f) => [...f, { clave: crypto.randomUUID(), producto: null, descripcion: libre.trim(), cantidad: '1' }]);
    setLibre('');
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!filas.length) return setError('Agrega al menos una cosa');
    const lineas = filas.map((f) => ({ ...(f.producto ? { productoId: f.producto.id } : { descripcion: f.descripcion }), cantidad: parsearCantidad(f.cantidad) }));
    if (lineas.some((l) => !(l.cantidad! > 0))) return setError('Revisa las cantidades');
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post<SolicitudCompra>('/solicitudes-compra', { sucursalId, para: para || null, motivo: motivo.trim() || null, lineas });
      await qc.invalidateQueries({ queryKey: ['solicitudes-compra'] });
      alCerrar();
      // Si tiene regla de aprobación, su ficha la muestra.
      navegar(`/solicitudes-compra/${data.id}`);
    } catch (err) {
      setError(mensajeError(err));
      setOcupado(false);
    }
  };

  return (
    <form className="tarjeta formulario" onSubmit={enviar}>
      <h2>Pedir algo</h2>
      <div className="rejilla-2">
        <label className="campo">
          <span className="etiqueta">Sucursal</span>
          <select value={sucursalId} onChange={(e) => setSucursal(e.target.value)}>
            {activas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        </label>
        <Campo etiqueta="Para cuándo (opcional)" type="date" valor={para} alCambiar={setPara} />
      </div>
      <BuscadorProducto
        sucursalId={sucursalId}
        alElegir={(p, n) => {
          setFilas((f) => [...f, { clave: crypto.randomUUID(), producto: p, descripcion: p.nombre, cantidad: String(n).replace('.', ',') }]);
          return `Se agregó ${p.nombre}`;
        }}
      />
      <Campo
        etiqueta="¿No está en la lista? Escríbelo" maxLength={200} valor={libre} alCambiar={setLibre}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); agregarLibre(); } }}
      />
      <button type="button" className="boton secundario chico" onClick={agregarLibre} disabled={!libre.trim()}>Agregar lo escrito</button>
      <ul className="lista-simple">
        {filas.map((f) => (
          <li key={f.clave}>
            <span>{f.descripcion}{!f.producto && <small className="tenue linea-dialogo">Fuera del catálogo</small>}</span>
            <span className="acciones-linea">
              <input className="corto" inputMode="decimal" aria-label={`Cantidad de ${f.descripcion}`} value={f.cantidad} onChange={(e) => setFilas((x) => x.map((y) => (y.clave === f.clave ? { ...y, cantidad: e.target.value } : y)))} />
              <button type="button" className="boton fantasma chico" aria-label={`Quitar ${f.descripcion}`} onClick={() => setFilas((x) => x.filter((y) => y.clave !== f.clave))}>Quitar</button>
            </span>
          </li>
        ))}
      </ul>
      <Campo etiqueta="Motivo (opcional)" maxLength={500} valor={motivo} alCambiar={setMotivo} />
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Enviando…' : 'Enviar solicitud'}</button>
      </div>
    </form>
  );
}
