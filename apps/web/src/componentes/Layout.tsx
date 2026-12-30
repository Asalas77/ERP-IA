import { Fragment, type KeyboardEvent as TeclaReact, type RefObject, Suspense, useEffect, useRef, useState } from 'react';
import { useIsFetching } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth';
import { nombreRubro, plural } from '../formato';
import { cuantasPorSubir } from '../sin-conexion/cola';
import Franja from '../sin-conexion/Franja';
import { hayCorte } from '../sin-conexion/red';
import Buscador from './Buscador';
import { useConfirmar } from './Confirmar';
import ErroresCarga from './ErroresCarga';
import { usePorDecidir } from '../paginas/aprobaciones/consultas';
import { seccionDeAyuda } from '../paginas/ayuda/secciones';
import AvisoSegundoFactor from './AvisoSegundoFactor';
import { IconoAyuda, IconoEstrella, IconoFlecha, IconoLupa, IconoMenu } from './Iconos';
import { LimiteErrores } from './LimiteErrores';
import { type Area, areaDe, buscarPaginas, type ItemMenu, MENU, useMenu } from './menu';
import Notificaciones from './Notificaciones';
import { useListaPersistente } from './persistente';

/**
 * Un ítem que también se marca en sus subpáginas ("Productos", "Bancos y cuentas") no se marca cuando la página tiene
 * su propio ítem más específico (Categorías, Flujo de caja, Cheques…).
 */
const esOtraSeccion = (item: string, ruta: string) =>
  MENU.some((g) => g.items.some((o) => o.a !== item && o.a.startsWith(`${item}/`) && (ruta === o.a || ruta.startsWith(`${o.a}/`))));
const esActual = (it: ItemMenu, ruta: string) =>
  ruta === it.a || (it.exacto === false && ruta.startsWith(`${it.a}/`) && !esOtraSeccion(it.a, ruta));

/** La página del menú a la que pertenece una ruta: «/cobranza/clientes/:id» es de «/cobranza». */
const seccionDe = (ruta: string) =>
  MENU.flatMap((g) => g.items.map((it) => it.a)).filter((a) => a !== '/' && ruta.startsWith(`${a}/`)).sort((x, y) => y.length - x.length)[0] ?? '/';

/** Grupos del menú que parten abiertos la primera vez. */
const ABIERTOS = ['Ventas', 'Inventario'];

/** Menú lateral: grupos plegables y páginas fijadas arriba. Este navegador recuerda ambas cosas por persona. */
function MenuLateral({ usuarioId }: { usuarioId: string }) {
  const { pathname } = useLocation();
  const grupos = useMenu();
  const porDecidir = usePorDecidir();
  const [abiertos, setAbiertos] = useListaPersistente<string>(`erpia.menu.abiertos.${usuarioId}`, ABIERTOS);
  const [fijados, setFijados] = useListaPersistente<string>(`erpia.menu.fijados.${usuarioId}`, []);
  const [todo, setTodo] = useListaPersistente<string>(`erpia.menu.todo.${usuarioId}`, []);
  const alternar = (lista: string[], valor: string) => (lista.includes(valor) ? lista.filter((x) => x !== valor) : [...lista, valor]);

  const navegar = useNavigate();
  const [texto, setTexto] = useState('');
  const buscando = texto.trim() !== '';
  const encontradas = buscarPaginas(grupos, texto);
  const resultados = useRef<HTMLUListElement>(null);
  useEffect(() => setTexto(''), [pathname]);
  /** Enter abre la primera; las flechas pasan del campo a la lista y vuelven. */
  const teclas = (e: TeclaReact) => {
    const enlaces = [...(resultados.current?.querySelectorAll<HTMLElement>('.menu-item') ?? [])];
    const actual = enlaces.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape' && buscando) {
      e.stopPropagation();
      setTexto('');
      campo.current?.focus();
    } else if (e.key === 'Enter' && actual < 0 && e.target === campo.current && encontradas[0]) {
      e.preventDefault();
      // Si ya se está en esa página la ruta no cambia: igual se limpia.
      setTexto('');
      navegar(encontradas[0].it.a);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && enlaces.length) {
      e.preventDefault();
      const destino = actual + (e.key === 'ArrowDown' ? 1 : -1);
      if (destino < 0) campo.current?.focus();
      else enlaces[Math.min(destino, enlaces.length - 1)].focus();
    }
  };
  const campo = useRef<HTMLInputElement>(null);

  // Al llegar a una página (por la búsqueda, un enlace o el menú) se abre su grupo; después se puede volver a plegar.
  const actual = grupos.find((g) => g.items.some((it) => esActual(it, pathname)))?.grupo;
  useEffect(() => {
    if (actual && !abiertos.includes(actual)) setAbiertos([...abiertos, actual]);
    // Solo al cambiar de grupo: si dependiera de `abiertos`, no se podría plegar el de la página actual.
  }, [actual]);

  // La página actual queda a la vista aunque su grupo esté más abajo.
  const nav = useRef<HTMLElement>(null);
  const grupoAbierto = !actual || abiertos.includes(actual);
  useEffect(() => {
    const marcada = nav.current?.querySelector('.menu-item.active');
    if (!nav.current || !marcada) return;
    const caja = nav.current.getBoundingClientRect();
    const { top, bottom } = marcada.getBoundingClientRect();
    if (top < caja.top || bottom > caja.bottom) nav.current.scrollTop += top - caja.top - caja.height / 2;
  }, [pathname, grupoAbierto, buscando]);

  const item = (it: ItemMenu, area: Area, grupo?: string) => {
    const fijo = fijados.includes(it.a);
    return (
      <li key={it.a} className="menu-fila" data-area={area}>
        <NavLink to={it.a} end={it.exacto ?? true} className={() => `menu-item${esActual(it, pathname) ? ' active' : ''}`}>
          {it.icono}
          <span>
            {it.texto}
            {grupo && <small>{grupo}</small>}
          </span>
          {it.aprobaciones && porDecidir > 0 && <span className="menu-cuenta">{porDecidir > 99 ? '99+' : porDecidir}<span className="visualmente-oculto"> por aprobar</span></span>}
        </NavLink>
        {it.a !== '/' && (
          <button
            type="button" className={`menu-fijar${fijo ? ' fijo' : ''}`} aria-pressed={fijo} title={fijo ? 'Quitar de tus favoritos' : 'Dejar arriba, en tus favoritos'}
            aria-label={`${it.texto}: ${fijo ? 'quitar de favoritos' : 'dejar en favoritos'}`} onClick={() => setFijados(alternar(fijados, it.a))}
          >
            <IconoEstrella tam={14} fill={fijo ? 'currentColor' : 'none'} />
          </button>
        )}
      </li>
    );
  };
  // Lo poco común en el rubro queda aparte: se ve al pedirlo, al estar en esa página y siempre en la búsqueda.
  const apartadas = grupos.flatMap((g) => g.items).filter((it) => it.aparte).length;
  const aLaVista = grupos.map((g) => ({ ...g, items: g.items.filter((it) => !it.aparte || todo.length > 0 || esActual(it, pathname)) })).filter((g) => g.items.length > 0);
  // En el orden en que se fijaron; una página sin permiso en esta empresa no se muestra, pero se recuerda.
  const favoritos = fijados.flatMap((a) => grupos.flatMap((g) => g.items.map((it) => ({ it, area: g.area }))).find(({ it }) => it.a === a) ?? []);

  return (
    <>
      <div className="menu-buscar" onKeyDown={teclas}>
        <IconoLupa tam={16} />
        <input
          ref={campo} type="search" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Buscar en el menú" aria-label="Buscar en el menú" aria-controls="menu-paginas"
          autoComplete="off" spellCheck={false} maxLength={40}
        />
        <span className="visualmente-oculto" role="status">{buscando ? plural(encontradas.length, 'página encontrada', 'páginas encontradas') : ''}</span>
      </div>
      <nav aria-label="Páginas" id="menu-paginas" ref={nav} onKeyDown={buscando ? teclas : undefined}>
        {buscando && (
          encontradas.length > 0 ? (
            <ul className="menu-resultados" ref={resultados}>{encontradas.map((x) => item(x.it, x.area, x.grupo))}</ul>
          ) : (
            <p className="menu-nada">Ninguna página calza con «{texto.trim()}». Para productos, clientes o documentos usa Buscar, arriba.</p>
          )
        )}
        {!buscando && aLaVista.map((g) => {
          const id = `menu-grupo-${grupos.findIndex((x) => x.grupo === g.grupo)}`;
          const abierto = !g.grupo || abiertos.includes(g.grupo);
          return (
            <Fragment key={g.grupo ?? 'principal'}>
              <div className="menu-grupo" data-area={g.area}>
                {g.grupo && (
                  <button type="button" className="menu-titulo" aria-expanded={abierto} aria-controls={id} onClick={() => setAbiertos(alternar(abiertos, g.grupo!))}>
                    <span className="menu-punto" aria-hidden="true" />
                    <span>{g.grupo}</span>
                    <IconoFlecha tam={14} />
                  </button>
                )}
                <ul id={id} hidden={!abierto}>{g.items.map((it) => item(it, g.area))}</ul>
              </div>
              {!g.grupo && favoritos.length > 0 && (
                <div className="menu-grupo">
                  <div className="menu-titulo">Favoritos</div>
                  <ul>{favoritos.map(({ it, area }) => item(it, area))}</ul>
                </div>
              )}
            </Fragment>
          );
        })}
        {!buscando && apartadas > 0 && (
          <button type="button" className="menu-apartadas" onClick={() => setTodo(todo.length ? [] : ['si'])}>
            {todo.length ? 'Ocultar lo poco usado en tu rubro' : `Mostrar ${plural(apartadas, 'página más', 'páginas más')}`}
          </button>
        )}
      </nav>
    </>
  );
}

/** El título de la pestaña sigue al de la página: con varias abiertas, se distinguen. */
function useTituloPestana(main: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!main.current) return;
    const nodo = main.current;
    const poner = () => {
      const titulo = nodo.querySelector('h1')?.textContent?.trim();
      document.title = titulo ? `${titulo} · ERP-IA` : 'ERP-IA';
    };
    const vigia = new MutationObserver(poner);
    vigia.observe(nodo, { childList: true, subtree: true, characterData: true });
    poner();
    return () => {
      vigia.disconnect();
      document.title = 'ERP-IA';
    };
  }, [main]);
}

/** Línea fina mientras llegan datos por primera vez: así «cargando» no se confunde con «no hay nada». */
function LineaCarga() {
  const pendientes = useIsFetching({ predicate: (q) => q.state.data === undefined });
  return pendientes > 0 ? <div className="linea-carga" role="progressbar" aria-label="Cargando datos" /> : null;
}

export default function Layout() {
  const { yo, cambiarEmpresa, cerrarSesion, cerrarTodasLasSesiones } = useAuth();
  const [menuAbierto, setMenuAbierto] = useState(false);
  const ubicacion = useLocation();
  const navegar = useNavigate();
  const contenido = useRef<HTMLElement>(null);
  useTituloPestana(contenido);
  useEffect(() => setMenuAbierto(false), [ubicacion.pathname]);
  useEffect(() => {
    if (!menuAbierto) return;
    const tecla = (e: KeyboardEvent) => e.key === 'Escape' && setMenuAbierto(false);
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [menuAbierto]);
  const { confirmar } = useConfirmar();
  if (!yo) return null;

  /** Con ventas por subir, salir las deja esperando en este equipo: se avisa antes. */
  const alSalir = async (salir: () => unknown) => {
    const n = await cuantasPorSubir();
    const detalle = [
      n > 0 && `Este equipo tiene ${plural(n, 'venta')} por subir. Quedan guardadas aquí y suben cuando alguien vuelva a entrar.`,
      hayCorte() && 'No hay conexión: no podrás volver a entrar hasta que vuelva.',
    ].filter(Boolean).join(' ');
    if (!detalle || (await confirmar({ titulo: '¿Cerrar la sesión?', detalle, accion: 'Cerrar sesión', peligro: true }))) await salir();
  };

  const alCambiarEmpresa = async (id: string) => {
    // Lo que está abierto por su id (una compra, un cliente) es de la empresa anterior: se vuelve a su sección.
    if (/[0-9a-f]{8}-[0-9a-f]{4}-/.test(ubicacion.pathname)) navegar(seccionDe(ubicacion.pathname));
    await cambiarEmpresa(id);
  };
  const empresa = yo.empresa;
  const enPractica = empresa.ambienteSii === 'certificacion';

  return (
    <div className={`marco${menuAbierto ? ' menu-abierto' : ''}`} data-area={areaDe(ubicacion.pathname)}>
      <aside className="lateral" aria-label="Menú principal">
        <Link to="/" className="marca">
          <span className="marca-logo" aria-hidden="true">E</span>
          <span>ERP-IA</span>
        </Link>
        <MenuLateral usuarioId={yo.usuario.id} />
        <div className="lateral-pie">
          <div className="lateral-empresa" title={empresa.razonSocial}>
            <strong>{empresa.nombreFantasia || empresa.razonSocial}</strong>
            <small>{nombreRubro(empresa.rubro)}</small>
          </div>
        </div>
      </aside>

      <div className="principal">
        <header className="barra">
          <button className="boton fantasma solo-movil" onClick={() => setMenuAbierto((v) => !v)} aria-label="Abrir el menú" aria-expanded={menuAbierto}>
            <IconoMenu />
          </button>
          {yo.empresas.length > 1 ? (
            <label className="selector-empresa">
              <span className="visualmente-oculto">Empresa</span>
              <select value={empresa.id} onChange={(e) => void alCambiarEmpresa(e.target.value)}>
                {yo.empresas.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombreFantasia || e.razonSocial}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="barra-empresa">{empresa.nombreFantasia || empresa.razonSocial}</span>
          )}
          {enPractica && (
            <span className="insignia practica" title="La empresa está en puesta en marcha: los documentos no tienen validez tributaria">
              <span className="practica-modo">Modo&nbsp;</span>práctica
            </span>
          )}
          <Buscador />
          <div className="espaciador" />
          <Link to={`/ayuda/${seccionDeAyuda(ubicacion.pathname)}`} className="boton fantasma barra-ayuda" title="Cómo se usa esta parte">
            <IconoAyuda />
            <span className="solo-escritorio">Ayuda</span>
            <span className="visualmente-oculto"> sobre esta parte</span>
          </Link>
          <Notificaciones />
          {yo.invitacionesPendientes > 0 && (
            <Link to="/invitaciones" className="insignia aviso-invitaciones" title="Otras empresas te invitaron a trabajar con ellas">
              {yo.invitacionesPendientes === 1 ? '1 invitación' : `${yo.invitacionesPendientes} invitaciones`}
            </Link>
          )}
          <details className="menu-usuario">
            <summary>
              <span className="avatar" aria-hidden="true">{yo.usuario.nombre.slice(0, 1).toUpperCase()}</span>
              <span className="solo-escritorio">
                {yo.usuario.nombre} <span className="tenue">· {yo.rol.nombre}</span>
              </span>
            </summary>
            {/* Al elegir un enlace se cierra el menú (un <details> no se cierra solo al navegar). */}
            <div className="menu-usuario-panel" onClick={(e) => (e.target as HTMLElement).closest('a') && e.currentTarget.closest('details')?.removeAttribute('open')}>
              <div className="tenue chico">{yo.usuario.email}</div>
              <Link to="/mi-cuenta" className="boton fantasma">Mi cuenta y contraseña</Link>
              <Link to="/nueva-empresa" className="boton fantasma">Crear otra empresa</Link>
              {yo.invitacionesPendientes > 0 && <Link to="/invitaciones" className="boton fantasma">Invitaciones ({yo.invitacionesPendientes})</Link>}
              <button className="boton secundario" onClick={() => void alSalir(cerrarSesion)}>Cerrar sesión</button>
              <button className="boton fantasma" onClick={() => void alSalir(cerrarTodasLasSesiones)}>Cerrar sesión en todos los dispositivos</button>
            </div>
          </details>
        </header>
        <Franja />
        <AvisoSegundoFactor />
        <LineaCarga />
        <ErroresCarga />
        <main className="contenido" ref={contenido}>
          <LimiteErrores clave={ubicacion.pathname}>
            <Suspense fallback={<div className="pagina"><p className="tenue" role="status">Cargando…</p></div>}>
              <Outlet />
            </Suspense>
          </LimiteErrores>
        </main>
      </div>
      {menuAbierto && <button className="velo" aria-label="Cerrar el menú" onClick={() => setMenuAbierto(false)} />}
    </div>
  );
}
