import { useEffect, useMemo, useRef, useState } from 'react';
import { LARGO_MINIMO_CLAVE } from '@erpia/dominio';
import { Link, Navigate, useParams } from 'react-router';
import { useAuth } from '../../auth';
import { useMenu } from '../../componentes/menu';
import Texto from '../../componentes/Texto';
import { plural } from '../../formato';
import { useParametros } from '../../parametros';
import caja from './caja.webp';
import cobro from './cobro.webp';
import cocina from './cocina.webp';
import inicio from './inicio.webp';
import manual from './manual.md?raw';
import menuImagen from './menu.webp';
import pedido from './pedido.webp';
import producto from './producto.webp';
import reglas from './reglas.webp';
import { SECCIONES } from './secciones';
import usuarios from './usuarios.webp';

const IMAGENES: Record<string, string> = { caja, cobro, cocina, inicio, menu: menuImagen, pedido, producto, reglas, usuarios };

interface Parte {
  titulo: string;
  texto: string;
}

const sinTildes = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** El texto de una sección separado por sus subtítulos; la primera parte es la introducción y va sin título. */
const partesDe = (texto: string): Parte[] =>
  texto.split(/^### /m).map((t, i) => (i ? { titulo: t.slice(0, t.indexOf('\n')).trim(), texto: t.slice(t.indexOf('\n')).trim() } : { titulo: '', texto: t.trim() })).filter((p) => p.texto);

/** Párrafos, listas y tablas, con las imágenes del manual en su lugar. */
function Contenido({ texto, destino }: { texto: string; destino(t: string): string | undefined }) {
  return (
    <>
      {texto.split(/^(!\[.*\]\(.*\))$/m).map((t, i) => {
        const [, alt, nombre] = /^!\[(.*)\]\((.*)\)$/.exec(t) ?? [];
        if (nombre) return <img key={i} src={IMAGENES[nombre]} alt={alt} className={`ayuda-imagen${nombre === 'cobro' || nombre === 'menu' ? ' chica' : ''}`} />;
        return t.trim() && <Texto key={i} destino={destino}>{t.trim()}</Texto>;
      })}
    </>
  );
}

/** El manual de uso dentro de la app: una sección a la vez, con búsqueda en todo el texto. /ayuda/:seccion */
export default function Ayuda() {
  const { seccion } = useParams();
  const { yo } = useAuth();
  const parametros = useParametros();
  const menu = useMenu();
  const [buscar, setBuscar] = useState('');
  const [imprimiendo, setImprimiendo] = useState(false);
  const contenido = useRef<HTMLDivElement>(null);
  const navegacion = useRef<HTMLElement>(null);

  const secciones = useMemo(() => {
    // Los plazos y topes que cada empresa cambia se muestran con su valor de verdad.
    const valores: Record<string, number> = { ...parametros, claveMinima: LARGO_MINIMO_CLAVE };
    const conValores = manual.replace(/\r\n/g, '\n').replace(/\{\{(\w+)\}\}/g, (todo, clave) => valores[clave]?.toLocaleString('es-CL') ?? todo);
    const textos = new Map(conValores.split(/^## /m).slice(1).map((t) => [t.slice(0, t.indexOf('\n')).trim(), t.slice(t.indexOf('\n'))]));
    return SECCIONES.filter((s) => s.id !== 'restaurante-y-cocina' || yo?.empresa.rubro === 'restaurante').map((s) => ({ ...s, partes: partesDe(textos.get(s.titulo) ?? '') }));
  }, [parametros, yo?.empresa.rubro]);

  // «Ventas › Punto de venta» abre esa página, si esta persona la tiene en su menú.
  const destino = useMemo(() => {
    const rutas = new Map<string, string>(menu.flatMap((g) => g.items.map((it) => [`${g.grupo} › ${it.texto}`, it.a] as const)));
    return (t: string) => rutas.get(t);
  }, [menu]);

  useEffect(() => {
    setBuscar('');
    // En el teléfono el índice es una fila que se desliza: la sección abierta queda a la vista.
    navegacion.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    window.scrollTo(0, 0);
  }, [seccion]);
  useEffect(() => {
    if (!imprimiendo) return;
    let vigente = true;
    // Las imágenes recién puestas tienen que estar cargadas, o salen en blanco.
    void Promise.all([...(contenido.current?.querySelectorAll('img') ?? [])].map((i) => i.decode().catch(() => undefined))).then(() => {
      if (!vigente) return;
      window.print();
      setImprimiendo(false);
    });
    return () => {
      vigente = false;
    };
  }, [imprimiendo]);

  const indice = secciones.findIndex((s) => s.id === seccion);
  if (indice < 0) return <Navigate to={`/ayuda/${SECCIONES[0].id}`} replace />;
  const actual = secciones[indice];
  const palabras = sinTildes(buscar).split(/\s+/).filter((p) => p.length > 1);
  const halladas = palabras.length
    ? secciones.flatMap((s) => s.partes.filter((p) => palabras.every((w) => sinTildes(`${s.titulo} ${p.titulo} ${p.texto}`).includes(w))).map((p) => ({ s, p })))
      // Primero lo que lo nombra en el título.
      .sort((a, b) => Number(palabras.every((w) => sinTildes(b.p.titulo).includes(w))) - Number(palabras.every((w) => sinTildes(a.p.titulo).includes(w))))
    : [];

  return (
    <div className="pagina pagina-ancha ayuda" data-area={actual.area}>
      <header className="pagina-encabezado con-accion no-imprimir">
        <div>
          <h1>Ayuda</h1>
          <p className="tenue">Cómo usar ERP-IA, paso a paso. Las imágenes muestran empresas de demostración.</p>
        </div>
        <button type="button" className="boton secundario" disabled={imprimiendo} onClick={() => setImprimiendo(true)}>{imprimiendo ? 'Preparando…' : 'Imprimir todo'}</button>
      </header>

      <div className="ayuda-cuerpo">
        <nav ref={navegacion} className="ayuda-indice no-imprimir" aria-label="Secciones de la ayuda">
          <input type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar en la ayuda" aria-label="Buscar en la ayuda" maxLength={60} />
          <ul>
            {secciones.map((s) => (
              <li key={s.id} data-area={s.area}>
                <Link to={`/ayuda/${s.id}`} aria-current={s.id === actual.id ? 'page' : undefined} onClick={() => setBuscar('')}>{s.titulo}</Link>
              </li>
            ))}
          </ul>
        </nav>

        <div ref={contenido} className="ayuda-contenido imprimible">
          {imprimiendo ? (
            secciones.map((s) => <Seccion key={s.id} titulo={s.titulo} partes={s.partes} destino={destino} />)
          ) : palabras.length ? (
            <section className="tarjeta">
              <h2 role="status">{halladas.length ? `${plural(halladas.length, 'resultado')} para «${buscar.trim()}»` : `Nada sobre «${buscar.trim()}»`}</h2>
              {!halladas.length && <p className="tenue">Prueba con otra palabra, o revisa las secciones.</p>}
              {halladas.map(({ s, p }) => (
                <details key={`${s.id}-${p.titulo}`} open={halladas.length === 1}>
                  <summary>{p.titulo || s.titulo} {p.titulo && <span className="tenue">· {s.titulo}</span>}</summary>
                  <Contenido texto={p.texto} destino={destino} />
                </details>
              ))}
            </section>
          ) : (
            <>
              <Seccion titulo={actual.titulo} partes={actual.partes} destino={destino} />
              <nav className="acciones ayuda-seguir no-imprimir" aria-label="Otras secciones">
                {secciones[indice - 1] && <Link className="boton secundario" to={`/ayuda/${secciones[indice - 1].id}`}>Anterior: {secciones[indice - 1].titulo}</Link>}
                {secciones[indice + 1] && <Link className="boton primario" to={`/ayuda/${secciones[indice + 1].id}`}>Sigue: {secciones[indice + 1].titulo}</Link>}
              </nav>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Seccion({ titulo, partes, destino }: { titulo: string; partes: Parte[]; destino(t: string): string | undefined }) {
  return (
    <section className="tarjeta ayuda-seccion">
      <h2>{titulo}</h2>
      {partes.map((p) => (
        <div key={p.titulo}>
          {p.titulo && <h3>{p.titulo}</h3>}
          <Contenido texto={p.texto} destino={destino} />
        </div>
      ))}
    </section>
  );
}
