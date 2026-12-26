import calle from '../ilustraciones/calle.svg';
import { IconoCheck } from '../componentes/Iconos';

/** Columna de presentación de las pantallas de acceso. */
export default function PanelMarca() {
  return (
    <section className="acceso-marca" aria-label="ERP-IA">
      <div className="marca grande">
        <span className="marca-logo" aria-hidden="true">E</span>
        <span>ERP-IA</span>
      </div>
      <h2>Vende con boleta desde el primer día.</h2>
      <p>El sistema para minimarkets, botillerías, ferreterías y restaurantes que crece con tu negocio.</p>
      <ul className="lista-beneficios">
        <li><IconoCheck tam={18} /> Punto de venta pensado para tu rubro</li>
        <li><IconoCheck tam={18} /> Boletas y facturas electrónicas del SII</li>
        <li><IconoCheck tam={18} /> Stock, caja y reportes sin planillas</li>
      </ul>
      <img className="acceso-ilustracion" src={calle} alt="" width={640} height={214} />
    </section>
  );
}
