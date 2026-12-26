import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { resumenPromocion } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { Paginacion } from './Paginacion';
import { cuandoCorre, type PromoResumen } from './tipos';

const ESTADOS = [
  { valor: 'vigentes', texto: 'Vigentes', vacio: 'No hay promociones corriendo. Crea una, como «3x2» o «Lunes 20 %», y la caja la aplica sola.' },
  { valor: 'programadas', texto: 'Programadas', vacio: 'No hay promociones por empezar.' },
  { valor: 'terminadas', texto: 'Terminadas', vacio: 'Todavía no termina ninguna. Aquí podrás ver si convinieron y repetirlas.' },
  { valor: 'inactivas', texto: 'Inactivas', vacio: 'No hay promociones desactivadas.' },
];
const POR_PAGINA = 50;

export default function Promociones() {
  const navegar = useNavigate();
  const [parametros, setParametros] = useSearchParams();
  const estado = ESTADOS.find((e) => e.valor === parametros.get('estado')) ?? ESTADOS[0];
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [desde, setDesde] = useState(0);
  useEffect(() => {
    const espera = setTimeout(() => { setBuscar(texto.trim()); setDesde(0); }, 300);
    return () => clearTimeout(espera);
  }, [texto]);
  const promociones = useQuery({
    queryKey: ['precios', 'promociones', estado.valor, buscar, desde],
    queryFn: async () => (await api.get<{ datos: PromoResumen[]; total: number }>('/precios/promociones', { params: { estado: estado.valor, buscar: buscar || undefined, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });
  const datos = promociones.data?.datos;
  const incluye = (p: PromoResumen) =>
    p.alcance === 'todo' ? 'Todos los productos' : `${p.incluye.nombres.join(', ')}${p.incluye.total > p.incluye.nombres.length ? ` y ${p.incluye.total - p.incluye.nombres.length} más` : ''}`;

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Promociones</h1>
          <p className="tenue">La caja las aplica sola y le muestra al cliente cuánto ahorra. En cada producto queda la que más le conviene.</p>
        </div>
        <Link to="/precios/promociones/nueva" className="boton primario"><IconoMas tam={16} /> Nueva promoción</Link>
      </header>
      <section className="tarjeta filtros">
        <input type="search" aria-label="Buscar promociones por nombre" placeholder="Buscar por nombre…" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <div className="segmentos" role="radiogroup" aria-label="Estado">
          {ESTADOS.map((e) => (
            <button key={e.valor} type="button" role="radio" aria-checked={e === estado} className={e === estado ? 'activo' : ''} onClick={() => { setDesde(0); setParametros({ estado: e.valor }, { replace: true }); }}>
              {e.texto}
            </button>
          ))}
        </div>
      </section>
      {promociones.error && <Aviso tipo="error">{mensajeError(promociones.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {promociones.isLoading && <p className="cargando tenue">Cargando…</p>}
        {datos?.length === 0 && <p className="vacio tenue">{buscar ? 'No hay promociones que coincidan.' : estado.vacio}</p>}
        {!!datos?.length && (
          <div className="tabla-desplazable">
            <table className="tabla">
              <caption className="visualmente-oculto">Promociones {estado.texto.toLowerCase()}</caption>
              <thead><tr><th scope="col">Promoción</th><th scope="col">Rebaja</th><th scope="col">Productos</th><th scope="col">Cuándo</th></tr></thead>
              <tbody>
                {datos.map((p) => (
                  <tr key={p.id} className="fila-enlace" onClick={() => navegar(`/precios/promociones/${p.id}`)}>
                    <td><Link to={`/precios/promociones/${p.id}`} onClick={(e) => e.stopPropagation()}><strong>{p.nombre}</strong></Link></td>
                    <td>{resumenPromocion(p)}</td>
                    <td>{incluye(p)}</td>
                    <td className="chico">{cuandoCorre(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <Paginacion desde={desde} porPagina={POR_PAGINA} total={promociones.data?.total ?? 0} alCambiar={setDesde} />
    </div>
  );
}
