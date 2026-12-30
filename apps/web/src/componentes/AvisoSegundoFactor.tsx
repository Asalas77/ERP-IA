import { Link, useLocation } from 'react-router';
import { fecha } from '../formato';
import { useSegundoFactor } from '../segundoFactor';

/** Su rol exige el segundo factor y todavía no lo activa: hasta cuándo puede seguir así. */
export default function AvisoSegundoFactor() {
  const { pathname } = useLocation();
  const e = useSegundoFactor().data;
  // En Mi cuenta lo dice la misma sección donde se activa.
  if (!e?.exigido || e.activo || !e.venceGracia || pathname === '/mi-cuenta') return null;
  return (
    <div className="franja-conexion no-imprimir" role="status">
      <span><strong>Activa el segundo factor antes del {fecha(e.venceGracia)}.</strong> Tu rol lo exige: después no podrás usar la app hasta hacerlo.</span>
      <Link to="/mi-cuenta#seguridad" className="boton secundario chico">Activar</Link>
    </div>
  );
}
