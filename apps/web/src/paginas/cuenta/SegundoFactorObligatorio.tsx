import { useState } from 'react';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import { useVentasPorSubir } from '../../sin-conexion/cola';
import PanelMarca from '../PanelMarca';
import ActivarSegundoFactor from './ActivarSegundoFactor';

/** Venció el plazo para activar el segundo factor que exige su rol: hasta hacerlo, la API no atiende nada más. */
export default function SegundoFactorObligatorio({ alActivar, alTerminar }: { alActivar(): void; alTerminar(): Promise<void> }) {
  const { yo, cerrarSesion } = useAuth();
  const { ventas } = useVentasPorSubir(yo?.empresa.id);
  const [activo, setActivo] = useState(false);
  const [entrando, setEntrando] = useState(false);
  return (
    <div className="pagina-acceso">
      <PanelMarca />
      <div className="acceso-formulario">
        <div className="tarjeta acceso-tarjeta">
          <h1>{activo ? 'Segundo factor activado' : 'Activa el segundo factor'}</h1>
          {!activo && (
            <p className="tenue">
              Tu rol en {yo?.empresa.nombreFantasia || yo?.empresa.razonSocial} exige entrar con tu contraseña y un código de tu celular, y ya venció el plazo para activarlo. Son dos minutos.
            </p>
          )}
          {ventas.length > 0 && <Aviso>Este equipo tiene {plural(ventas.length, 'venta')} por subir. {ventas.length === 1 ? 'Sigue guardada y sube' : 'Siguen guardadas y suben'} cuando termines.</Aviso>}
          {entrando && <p className="tenue" role="status">Entrando…</p>}
          <div hidden={entrando}>
            <ActivarSegundoFactor
              alActivar={() => {
                setActivo(true);
                alActivar();
              }}
              alTerminar={() => {
                setEntrando(true);
                void alTerminar().finally(() => setEntrando(false));
              }}
            />
          </div>
          {!activo && <p className="tenue centrado"><button type="button" className="enlace-boton" onClick={cerrarSesion}>Salir</button></p>}
        </div>
      </div>
    </div>
  );
}
