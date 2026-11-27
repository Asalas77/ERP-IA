import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo, SelectorRubro } from '../../componentes/Campos';
import { fecha, rutVisible } from '../../formato';
import type { Empresa, Rubro } from '../../tipos';

export default function ConfigEmpresa() {
  const { yo, puede } = useAuth();
  if (!yo) return null;
  // La key reinicia el formulario al cambiar de empresa.
  return <FormularioEmpresa key={yo.empresa.id} empresa={yo.empresa} editable={puede('configuracion.editar')} />;
}

function FormularioEmpresa({ empresa, editable }: { empresa: Empresa; editable: boolean }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    razonSocial: empresa.razonSocial,
    nombreFantasia: empresa.nombreFantasia ?? '',
    giro: empresa.giro ?? '',
    rubro: empresa.rubro as Rubro,
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setOcupado(true);
    setMensaje(null);
    setErrores({});
    try {
      await api.patch('/empresa', f);
      await qc.invalidateQueries({ queryKey: ['yo'] });
      setMensaje({ tipo: 'exito', texto: 'Cambios guardados' });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos guardar los cambios') });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <h1>Empresa</h1>
        <p className="tenue">Los datos tributarios que aparecerán en tus boletas y facturas.</p>
      </header>

      <section className="tarjeta datos-fijos">
        <div>
          <small className="tenue">RUT</small>
          <strong>{rutVisible(empresa.rut)}</strong>
        </div>
        <div>
          <small className="tenue">Documentos</small>
          {empresa.ambienteSii === 'certificacion' ? (
            <span className="insignia practica">Modo práctica</span>
          ) : (
            <span className="insignia exito">Con validez tributaria</span>
          )}
        </div>
        <div>
          <small className="tenue">Creada</small>
          <strong>{fecha(empresa.creadoEn)}</strong>
        </div>
      </section>

      <form className="tarjeta" onSubmit={guardar}>
        <fieldset disabled={!editable} className="sin-borde">
          <div className="rejilla-2">
            <Campo etiqueta="Razón social" required minLength={2} maxLength={100} valor={f.razonSocial} alCambiar={(razonSocial) => setF({ ...f, razonSocial })} error={errores.razonSocial} />
            <Campo etiqueta="Nombre de fantasía" maxLength={100} valor={f.nombreFantasia} alCambiar={(nombreFantasia) => setF({ ...f, nombreFantasia })} error={errores.nombreFantasia} />
            <Campo etiqueta="Giro" maxLength={80} valor={f.giro} alCambiar={(giro) => setF({ ...f, giro })} error={errores.giro} />
          </div>
          <SelectorRubro valor={f.rubro} alCambiar={(rubro) => setF({ ...f, rubro })} />
          <p className="tenue chico">El rubro define los valores iniciales del punto de venta. Cambiarlo no modifica las cajas existentes.</p>
        </fieldset>
        {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
        {editable ? (
          <div className="acciones">
            <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar cambios'}</button>
          </div>
        ) : (
          <p className="tenue chico">Solo quien puede editar la configuración cambia estos datos.</p>
        )}
      </form>
    </div>
  );
}
