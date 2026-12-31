import '@fontsource-variable/bricolage-grotesque/wght.css';
import './presentacion.css';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import botilleriaLocal from '../../ilustraciones/local-botilleria.svg';
import ferreteriaLocal from '../../ilustraciones/local-ferreteria.svg';
import minimarketLocal from '../../ilustraciones/local-minimarket.svg';
import restauranteLocal from '../../ilustraciones/local-restaurante.svg';
import { mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { DEMO_DUENA, DEMO_HABILITADA } from '../../demo';
import { useRegistroAbierto } from '../../opciones';
import type { Rubro } from '../../tipos';
import botilleria from './botilleria.webp';
import ferreteria from './ferreteria.webp';
import inicio from './inicio.webp';
import minimarket from './minimarket.webp';
import restaurante from './restaurante.webp';

/** Número de WhatsApp para consultas, solo dígitos y con código de país. Sin él, el botón no aparece. */
const WHATSAPP = String(import.meta.env.VITE_WHATSAPP ?? '').replace(/\D/g, '');
const ENLACE_WHATSAPP = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent('Hola, quiero saber más de ERP-IA para mi negocio')}`;

interface Local {
  rubro: Rubro;
  nombre: string;
  dibujo: string;
  titulo: string;
  puntos: string[];
  captura: string;
  /** Qué muestra la captura. */
  alt: string;
}

const LOCALES: Local[] = [
  {
    rubro: 'minimarket', nombre: 'Minimarket', dibujo: minimarketLocal, captura: minimarket,
    titulo: 'Escaneas, cobras y pasa el que sigue',
    puntos: [
      'Lector de códigos y etiquetas de balanza para el pan y la fiambrería.',
      'Promociones 3x2 o por horario que la caja aplica sola.',
      'Avisos de lo que se está acabando y de lo que va a vencer.',
    ],
    alt: 'Caja de un minimarket con cinco productos, una promoción aplicada y el total',
  },
  {
    rubro: 'botilleria', nombre: 'Botillería', dibujo: botilleriaLocal, captura: botilleria,
    titulo: 'El envase y la edad, sin que nadie lo olvide',
    puntos: [
      'La caja pregunta si traen el envase y, si no, lo cobra.',
      'Recuerda verificar la edad antes de vender alcohol.',
      'El ILA se calcula en cada venta, y el pack descuenta sus unidades.',
    ],
    alt: 'Caja de una botillería que pregunta si el cliente trae el envase retornable',
  },
  {
    rubro: 'ferreteria', nombre: 'Ferretería', dibujo: ferreteriaLocal, captura: ferreteria,
    titulo: 'Vendes por metro y sabes en qué pasillo está',
    puntos: [
      'Venta por metro, kilo o unidad, con el stock y la ubicación a la vista.',
      'Cotizaciones que respetan su precio cuando el cliente vuelve.',
      'Pedidos de empresas con guía de despacho y factura.',
    ],
    alt: 'Caja de una ferretería con el pasillo de cada producto y la opción de guardar como cotización',
  },
  {
    rubro: 'restaurante', nombre: 'Restaurante', dibujo: restauranteLocal, captura: restaurante,
    titulo: 'Cobras en la caja y la cocina ya lo sabe',
    puntos: [
      'Pedidos en la pantalla de cocina o bar, con color según la espera.',
      'Opciones por plato, notas para la cocina y propina al cobrar.',
      'Recetas que descuentan los insumos y muestran cuánto deja cada plato.',
    ],
    alt: 'Pantalla de cocina con seis pedidos: uno atrasado en rojo, uno en amarillo y cuatro recientes en verde',
  },
];

const DIA = [
  { hora: '09:00', titulo: 'Abres el turno', texto: 'Cuentas el fondo de la caja y empiezas a vender.' },
  { hora: '11:30', titulo: 'Llega el camión', texto: 'Recibes contra la orden de compra. El stock sube con lo que de verdad llegó.' },
  { hora: '14:10', titulo: 'Se corta internet', texto: 'La caja sigue vendiendo y sube las ventas cuando vuelve la conexión.', nota: 'Por ahora, para locales que aún no emiten boletas electrónicas.' },
  { hora: '18:45', titulo: 'Piden un descuento grande', texto: 'Lo autorizas con tu PIN en la misma caja. Queda anotado quién lo pidió y quién lo aprobó.' },
  { hora: '22:00', titulo: 'Cierras la caja', texto: 'Cuentas, ves la diferencia y las ventas del día quedan contabilizadas.' },
  { hora: 'Día 1', titulo: 'El F29 ya tiene propuesta', texto: 'Cada línea muestra los documentos que la forman. La revisas con tu contador y la presentas en el SII.' },
];

const PREGUNTAS = [
  { p: '¿Tengo que instalar algo?', r: 'No. Se usa desde el navegador, en computador, tablet o teléfono.' },
  { p: '¿Puedo traer mis productos desde Excel?', r: 'Sí. Subes tu planilla, o la lista de un proveedor, y revisas cómo se leyó antes de guardar.' },
  { p: '¿Qué necesito para emitir boletas y facturas electrónicas?', r: 'El certificado digital de quien firma por la empresa y los folios (CAF) que entrega el SII. Mientras los consigues, usas todo en modo práctica.' },
  { p: '¿ERP-IA presenta mis impuestos?', r: 'No. Prepara la propuesta con sus respaldos; tú o tu contador la presentan en sii.cl.' },
  { p: '¿Mi cajero puede ver las ganancias?', r: 'Solo si tú quieres. Cada persona entra con su cuenta y su rol, y eliges qué puede ver y hacer.' },
];

function Botones({ rubro }: { rubro?: Rubro }) {
  const { iniciarSesion } = useAuth();
  const navegar = useNavigate();
  const registroAbierto = useRegistroAbierto();
  const [entrando, setEntrando] = useState(false);
  const [error, setError] = useState('');
  const probar = async () => {
    setEntrando(true);
    setError('');
    try {
      await iniciarSesion(DEMO_DUENA.email, DEMO_DUENA.password);
      navegar('/');
    } catch (e) {
      setError(mensajeError(e, 'No pudimos abrir la demo. Inténtalo de nuevo.'));
      setEntrando(false);
    }
  };
  const crear = rubro ? `/registro?rubro=${rubro}` : '/registro';
  return (
    <div className="pres-acciones">
      <div className="pres-botones">
        {DEMO_HABILITADA && <button type="button" className="pres-boton principal" disabled={entrando} onClick={() => void probar()}>{entrando ? 'Abriendo la demo…' : 'Probar la demo'}</button>}
        {registroAbierto !== false && <Link className={`pres-boton${DEMO_HABILITADA ? '' : ' principal'}`} to={crear}>Crear mi empresa</Link>}
        {registroAbierto === false && !DEMO_HABILITADA && <Link className="pres-boton principal" to="/login">Entrar</Link>}
        {WHATSAPP && <a className="pres-boton" href={ENLACE_WHATSAPP} target="_blank" rel="noreferrer">Conversemos por WhatsApp</a>}
      </div>
      {DEMO_HABILITADA && <p className="pres-nota" role={error ? 'alert' : undefined}>{error || 'La demo trae un año de datos ficticios. Es compartida: no escribas datos reales.'}</p>}
    </div>
  );
}

/** Página pública de presentación: una calle con los cuatro rubros, donde cada local enciende lo que hace por él. */
export default function Presentacion() {
  const [elegido, setElegido] = useState(0);
  const local = LOCALES[elegido];
  const pestanas = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    document.title = 'ERP-IA: caja, stock y contabilidad para tu negocio';
    return () => {
      document.title = 'ERP-IA';
    };
  }, []);

  const teclas = (e: KeyboardEvent) => {
    const paso = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!paso) return;
    e.preventDefault();
    const i = (elegido + paso + LOCALES.length) % LOCALES.length;
    setElegido(i);
    pestanas.current[i]?.focus();
  };

  return (
    <div className="pres">
      <header className="pres-barra">
        <span className="pres-marca"><span aria-hidden="true">E</span>ERP-IA</span>
        <nav aria-label="Cuenta">
          <Link to="/login">Iniciar sesión</Link>
        </nav>
      </header>

      <main>
        <section className="pres-portada">
          <h1>La caja, el stock y el F29 de tu local, en un solo lugar</h1>
          <p>El sistema para minimarkets, botillerías, ferreterías y restaurantes de Chile. Tú vendes, compras y cobras; la contabilidad se arma sola.</p>
          <Botones rubro={local.rubro} />
        </section>

        <section className="pres-calle" aria-labelledby="pres-rubros">
          <h2 id="pres-rubros">¿Cuál es tu local?</h2>
          <div className="pres-locales" role="tablist" aria-labelledby="pres-rubros" onKeyDown={teclas}>
            {LOCALES.map((l, i) => (
              <button
                key={l.rubro} ref={(n) => { pestanas.current[i] = n; }} type="button" role="tab" id={`pres-tab-${l.rubro}`} aria-selected={i === elegido} aria-controls="pres-panel"
                tabIndex={i === elegido ? 0 : -1} onClick={() => setElegido(i)}
              >
                <img src={l.dibujo} alt="" width={480} height={200} />
                <span>{l.nombre}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="pres-rubro" id="pres-panel" role="tabpanel" aria-labelledby={`pres-tab-${local.rubro}`}>
          <div>
            <h2>{local.titulo}</h2>
            <ul>{local.puntos.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
          <img key={local.rubro} src={local.captura} alt={local.alt} width={1400} height={875} />
        </section>

        <section className="pres-dia" aria-labelledby="pres-dia">
          <h2 id="pres-dia">Un día con ERP-IA</h2>
          <ol>
            {DIA.map((d) => (
              <li key={d.hora}>
                <div>
                  <strong className="pres-hora">{d.hora}</strong>
                  <h3>{d.titulo}</h3>
                  <p>{d.texto}{d.nota && <small>{d.nota}</small>}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="pres-dueno">
          <div>
            <h2>¿Cómo va el negocio? Está en la primera pantalla</h2>
            <p>La plata disponible, lo que vendiste, cuánto te deja y el IVA que se viene. Abajo, lo urgente primero.</p>
          </div>
          <img src={inicio} alt="Pantalla de inicio con caja disponible, ventas, margen, IVA estimado y alertas" width={1400} height={875} loading="lazy" />
        </section>

        <section className="pres-contador">
          <h2>Tu contador entra con su propia cuenta</h2>
          <div>
            <p>Encuentra el mes hecho, no una caja con boletas. Y si lleva varias empresas, las ve juntas en una bandeja.</p>
            <ul>
              <li>Libros de compras y ventas, F29, F22 y DJ 1879</li>
              <li>Conciliación con la cartola del banco</li>
              <li>Cierre de mes con lista de verificación</li>
              <li>Estados financieros, activo fijo y presupuesto</li>
            </ul>
          </div>
        </section>

        <section className="pres-preguntas" aria-labelledby="pres-preguntas">
          <h2 id="pres-preguntas">Antes de partir</h2>
          <div>
            {PREGUNTAS.map(({ p, r }) => (
              <details key={p}>
                <summary>{p}</summary>
                <p>{r}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="pres-final">
          <h2>Abre hoy, en modo práctica</h2>
          <p>Carga unos productos y haz tu primera venta de prueba. Nada tiene validez tributaria hasta que tú lo actives.</p>
          <Botones rubro={local.rubro} />
          <img src={local.dibujo} alt="" width={480} height={200} />
        </section>
      </main>

      <footer className="pres-pie">
        <span>ERP-IA · Para negocios de Chile</span>
        <Link to="/login">Iniciar sesión</Link>
      </footer>
    </div>
  );
}
