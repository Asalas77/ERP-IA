import { useEffect, useRef } from 'react';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { BotonCopiar } from '../integraciones/comun';

/** Los códigos de respaldo recién creados. Se ven una sola vez: viven solo en esta pantalla, no se guardan en el equipo. */
export default function CodigosRespaldo({ codigos, textoBoton = 'Ya los guardé', alTerminar }: { codigos: string[]; textoBoton?: string; alTerminar(): void }) {
  const { yo } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const cuenta = yo?.usuario.email ?? '';
  const descargar = () => {
    const texto = ['ERP-IA: códigos de respaldo', cuenta, '', 'Cada uno sirve una sola vez, si no tienes tu celular a mano.', '', ...codigos, ''].join('\r\n');
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'codigos-de-respaldo-erp-ia.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div ref={ref} tabIndex={-1} role="group" aria-labelledby="titulo-respaldos" className="formulario codigos-respaldo">
      <h3 id="titulo-respaldos">Guarda tus códigos de respaldo</h3>
      <p>Con uno de estos códigos entras si no tienes tu celular. Cada uno sirve una sola vez.</p>
      <div className="imprimible">
        <div className="solo-impresion">
          <strong>ERP-IA: códigos de respaldo</strong>
          <div>{cuenta}</div>
          <p>Cada uno sirve una sola vez, si no tienes tu celular a mano.</p>
        </div>
        <ol className="lista-respaldos">{codigos.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      </div>
      <div className="acciones-tarjeta">
        <BotonCopiar valor={codigos.join('\n')} texto="Copiar todos" />
        <button type="button" className="boton secundario chico" onClick={descargar}>Descargar</button>
        <button type="button" className="boton secundario chico" onClick={() => window.print()}>Imprimir</button>
      </div>
      <Aviso tipo="practica">Guárdalos ahora, en un lugar seguro y fuera de este equipo: no se vuelven a mostrar.</Aviso>
      <div className="acciones"><button type="button" className="boton primario" onClick={alTerminar}>{textoBoton}</button></div>
    </div>
  );
}
