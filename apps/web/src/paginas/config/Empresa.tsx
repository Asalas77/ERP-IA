import { FormEvent, useEffect, useState } from 'react';
import { formatearPesos, parsearMonto } from '@erpia/dominio';
import { useLocation } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo, SelectorRubro } from '../../componentes/Campos';
import { fecha, rutVisible } from '../../formato';
import type { Empresa, Rubro } from '../../tipos';
import MarcaEmpresa from './MarcaEmpresa';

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
          <span className={`insignia ${empresa.rutVerificado ? 'exito' : 'neutra'}`}>{empresa.rutVerificado ? 'Verificado' : 'Sin verificar'}</span>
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

      {!empresa.rutVerificado && (
        <p className="tenue chico">El RUT se verifica automáticamente cuando el SII acepta tu primer documento electrónico. Mientras tanto, otra cuenta puede registrar el mismo RUT.</p>
      )}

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

      <MarcaEmpresa editable={editable} />
      <ReglasAutorizacion empresa={empresa} editable={editable} />
      <EnvasesRetornables empresa={empresa} editable={editable} />
    </div>
  );
}

interface EnvasesPendientes {
  datos: { productoId: string; nombre: string; cobrados: number; devueltos: number; pendientes: number; monto: number }[];
  monto: number;
}

/** Si los envases se venden con IVA o se cobran como garantía, y las garantías que aún tienen los clientes. */
function EnvasesRetornables({ empresa, editable }: { empresa: Empresa; editable: boolean }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const { hash } = useLocation();
  const [garantia, setGarantia] = useState(empresa.garantiaEnvases);
  const pendientes = useQuery({
    queryKey: ['envases', 'pendientes'],
    queryFn: async () => (await api.get<EnvasesPendientes>('/envases/pendientes')).data,
    enabled: puede('reportes.ver'),
  });
  const guardar = useMutation({
    mutationFn: async () => api.patch('/empresa', { garantiaEnvases: garantia }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['yo'] }),
  });
  useEffect(() => {
    if (hash === '#envases') document.getElementById('envases')?.scrollIntoView();
  }, [hash]);
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    guardar.mutate();
  };
  return (
    <form className="tarjeta" id="envases" onSubmit={enviar}>
      <h2>Envases retornables</h2>
      <p className="tenue">Qué hace la caja cuando el cliente no trae el envase de un producto retornable.</p>
      <fieldset disabled={!editable} className="sin-borde casillas">
        <label className="casilla"><input type="radio" name="envases" checked={!garantia} onChange={() => setGarantia(false)} /> <span>Lo vende como un producto<small className="tenue"> (con IVA y en la boleta; se devuelve desde su venta)</small></span></label>
        <label className="casilla"><input type="radio" name="envases" checked={garantia} onChange={() => setGarantia(true)} /> <span>Cobra una garantía<small className="tenue"> (sin IVA y fuera de la boleta; se devuelve en efectivo al traer el envase)</small></span></label>
      </fieldset>
      {garantia && !empresa.garantiaEnvases && (
        <Aviso tipo="practica">Confírmalo antes con tu contador. El reglamento del IVA (artículo 28) incluye las garantías en el precio, con IVA, salvo para los fabricantes de cervezas, jugos, aguas minerales y bebidas, o con autorización del SII.</Aviso>
      )}
      {!!pendientes.data?.datos.length && (
        <div className="tabla-ancha">
          <table className="tabla compacta">
            <thead><tr><th scope="col">Envase</th><th scope="col" className="numero">Cobrados</th><th scope="col" className="numero">Devueltos</th><th scope="col" className="numero">En clientes</th><th scope="col" className="numero">Garantía</th></tr></thead>
            <tbody>
              {pendientes.data.datos.map((x) => (
                <tr key={x.productoId}>
                  <td>{x.nombre}</td>
                  <td className="numero">{x.cobrados.toLocaleString('es-CL')}</td>
                  <td className="numero">{x.devueltos.toLocaleString('es-CL')}</td>
                  <td className="numero">{x.pendientes.toLocaleString('es-CL')}</td>
                  <td className="numero">{formatearPesos(x.monto)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {guardar.isSuccess && <Aviso tipo="exito">Guardado</Aviso>}
      {guardar.error && <Aviso tipo="error">{mensajeError(guardar.error)}</Aviso>}
      {editable && (
        <div className="acciones">
          <button className="boton primario" disabled={guardar.isPending || garantia === empresa.garantiaEnvases}>{guardar.isPending ? 'Guardando…' : 'Guardar'}</button>
        </div>
      )}
    </form>
  );
}

const texto = (n: number) => (n ? formatearPesos(n) : '0');

/** Hasta dónde llega quien no tiene el permiso, antes de pedir el PIN de un encargado. */
function ReglasAutorizacion({ empresa, editable }: { empresa: Empresa; editable: boolean }) {
  const qc = useQueryClient();
  const { hash } = useLocation();
  const [f, setF] = useState({
    tope: String(empresa.topeDescuento).replace('.', ','), retiro: texto(empresa.retiroSinAutorizacion), devolucion: texto(empresa.devolucionSinAutorizacion),
    compra: texto(empresa.compraSinAprobacion),
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const guardar = useMutation({
    mutationFn: async (cambios: Pick<Empresa, 'topeDescuento' | 'retiroSinAutorizacion' | 'devolucionSinAutorizacion' | 'compraSinAprobacion'>) => api.patch('/empresa', cambios),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['yo'] }),
  });
  useEffect(() => {
    if (hash === '#autorizacion') document.getElementById('autorizacion')?.scrollIntoView();
  }, [hash]);

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    guardar.reset();
    const tope = Number(f.tope.trim().replace(',', '.'));
    const retiro = parsearMonto(f.retiro);
    const devolucion = parsearMonto(f.devolucion);
    const compra = parsearMonto(f.compra);
    const monto = (n: number | null) => (n === null || n < 0 ? 'Escribe un monto en pesos, por ejemplo 20.000' : '');
    const fallas = {
      tope: f.tope.trim() === '' || !(tope >= 0 && tope <= 100) ? 'Entre 0 y 100' : '', retiro: monto(retiro), devolucion: monto(devolucion),
      compra: monto(compra),
    };
    setErrores(fallas);
    if (Object.values(fallas).some(Boolean)) return;
    guardar.mutate({ topeDescuento: tope, retiroSinAutorizacion: retiro!, devolucionSinAutorizacion: devolucion!, compraSinAprobacion: compra! });
  };

  return (
    <form className="tarjeta" id="autorizacion" onSubmit={enviar}>
      <h2>Reglas de autorización</h2>
      <p className="tenue">Hasta aquí llega quien no tiene el permiso en su rol. Si lo pasa, un encargado debe autorizarlo con su PIN o desde su sesión; una orden de compra queda por aprobar.</p>
      <fieldset disabled={!editable} className="sin-borde">
        <div className="rejilla-2">
          <Campo etiqueta="Descuento máximo (%)" inputMode="decimal" required valor={f.tope} alCambiar={(tope) => setF({ ...f, tope })} error={errores.tope} ayuda="Por línea de venta." />
          <Campo etiqueta="Retiros de caja sin autorización ($)" inputMode="numeric" required valor={f.retiro} alCambiar={(retiro) => setF({ ...f, retiro })} error={errores.retiro} ayuda="Suma de cada persona en el turno. Con 0, siempre se pide." />
          <Campo etiqueta="Devoluciones sin autorización ($)" inputMode="numeric" required valor={f.devolucion} alCambiar={(devolucion) => setF({ ...f, devolucion })} error={errores.devolucion} ayuda="Suma de cada persona en el día. Con 0, siempre se pide." />
          <Campo etiqueta="Órdenes de compra sin aprobación ($ netos)" inputMode="numeric" required valor={f.compra} alCambiar={(compra) => setF({ ...f, compra })} error={errores.compra} ayuda="Suma de cada persona en el día. Con 0, todas esperan aprobación." />
        </div>
      </fieldset>
      {guardar.isSuccess && <Aviso tipo="exito">Reglas guardadas</Aviso>}
      {guardar.error && <Aviso tipo="error">{mensajeError(guardar.error)}</Aviso>}
      {editable && (
        <div className="acciones">
          <button className="boton primario" disabled={guardar.isPending}>{guardar.isPending ? 'Guardando…' : 'Guardar reglas'}</button>
        </div>
      )}
    </form>
  );
}
