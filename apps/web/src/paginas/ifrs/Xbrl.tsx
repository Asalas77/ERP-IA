import { useQuery } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { descargarDesdeApi } from '../impuestos/comun';
import Modal from '../../componentes/Modal';
import type { ConceptoXbrl } from './tipos';

export const AVISO_XBRL = 'XBRL con la taxonomía IFRS completa: valida con el destinatario; la CMF y los bancos pueden exigir su propia extensión.';

/** Descarga el documento de instancia XBRL de los estados IFRS al `hasta` (con o sin el año anterior). */
export function descargarXbrl(hasta: string, comparativo: boolean, rut: string | undefined) {
  const nombre = `estados-ifrs-${(rut ?? 'empresa').replace(/[^0-9kK-]/g, '')}-${hasta}.xbrl`;
  return descargarDesdeApi('/ifrs/xbrl', { hasta, comparativo: comparativo ? 'si' : 'no' }, nombre);
}

/** El mapeo de cada línea de los estados a su concepto de la taxonomía IFRS (o a una extensión erpia:). */
export function DialogoConceptosXbrl({ alCerrar }: { alCerrar(): void }) {
  const consulta = useQuery({
    queryKey: ['ifrs', 'xbrl', 'conceptos'],
    queryFn: async () => (await api.get<ConceptoXbrl[]>('/ifrs/xbrl/conceptos')).data,
    staleTime: 5 * 60_000,
  });
  const conceptos = consulta.data ?? [];
  const extensiones = conceptos.filter((c) => c.extension).length;
  return (
    <Modal titulo="Conceptos XBRL" alCerrar={alCerrar} ancho>
      <div className="formulario">
        <p className="tenue chico">
          Cada línea de los estados IFRS se exporta con su concepto de la taxonomía IFRS completa (prefijo <code>ifrs-full:</code>). Las que no tienen un concepto claro salen
          como extensión <code>erpia:</code>.
        </p>
        <Aviso tipo="practica">{AVISO_XBRL}</Aviso>
        {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
        {consulta.isLoading && <p className="tenue">Cargando…</p>}
        {consulta.data && (
          <>
            {extensiones > 0 && <p className="chico">{extensiones === 1 ? '1 línea usa' : `${extensiones} líneas usan`} un concepto de extensión.</p>}
            <div className="tabla-desplazable tabla-depreciacion-alta">
              <table className="tabla compacta">
                <thead><tr><th scope="col">Línea</th><th scope="col">Concepto</th><th scope="col">Período</th></tr></thead>
                <tbody>
                  {conceptos.length === 0 && <tr><td colSpan={3} className="tenue centrado">Sin conceptos.</td></tr>}
                  {conceptos.map((c) => (
                    <tr key={c.linea}>
                      <td>{c.nombre}<div className="tenue chico">{c.linea}</div></td>
                      <td><code>{c.concepto}</code>{c.extension && <> <span className="insignia practica">Extensión</span></>}</td>
                      <td>{c.tipo === 'instante' ? 'Instante' : 'Duración'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cerrar</button>
        </div>
      </div>
    </Modal>
  );
}
