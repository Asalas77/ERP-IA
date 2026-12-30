import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { aBase64, api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { CLAVE_MARCA, type Marca, useMarca } from '../../componentes/Marca';
import { achicarImagen } from '../../imagenes';

const MAX_LOGO = 1024 * 1024;

/** Configuración › Empresa: el logo, el pie y el contacto que llevan los documentos y los correos. */
export default function MarcaEmpresa({ editable }: { editable: boolean }) {
  const { marca, logo, lista, error, reintentar } = useMarca();
  const { hash } = useLocation();
  const cargada = !!marca;
  useEffect(() => {
    if (hash === '#marca' && cargada) document.getElementById('marca')?.scrollIntoView();
  }, [hash, cargada]);
  return (
    <section className="tarjeta" id="marca">
      <h2>Marca y documentos</h2>
      <p className="tenue">Salen en tus cotizaciones, órdenes de compra, órdenes de servicio y estados de cuenta, impresos o por correo. Las boletas y facturas electrónicas tienen su propio formato.</p>
      {error && !marca && <Aviso tipo="error">{mensajeError(error)} <button type="button" className="enlace-boton" onClick={() => void reintentar()}>Reintentar</button></Aviso>}
      {!error && !marca && <p className="tenue" role="status">Cargando…</p>}
      {marca && (
        <>
          <Logo hay={!!marca.logo} imagen={logo} cargando={!lista} editable={editable} />
          <Datos marca={marca} editable={editable} />
        </>
      )}
    </section>
  );
}

function Logo({ hay, imagen, cargando, editable }: { hay: boolean; imagen: string | undefined; cargando: boolean; editable: boolean }) {
  const qc = useQueryClient();
  const selector = useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');

  const hacer = async (accion: () => Promise<unknown>) => {
    setOcupado(true);
    setError('');
    try {
      await accion();
      await qc.invalidateQueries({ queryKey: CLAVE_MARCA });
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  const elegir = async (e: ChangeEvent<HTMLInputElement>) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    let chica: File;
    try {
      chica = await achicarImagen(archivo, 'image/png');
      // Una foto pesa mucho en PNG.
      if (chica.size > MAX_LOGO) chica = await achicarImagen(archivo, 'image/jpeg');
    } catch {
      return setError('Este equipo no pudo abrir esa imagen. Prueba con una PNG o JPG.');
    }
    await hacer(async () => api.put('/empresa/marca/logo', { archivoBase64: await aBase64(chica) }));
  };

  return (
    <div className="marca-logotipo">
      <div className={`marca-vista${hay ? '' : ' tenue'}`}>{imagen ? <img src={imagen} alt="Logo de la empresa" /> : !hay ? 'Sin logo' : cargando ? 'Cargando…' : 'No se pudo mostrar'}</div>
      <div>
        {error && <Aviso tipo="error">{error}</Aviso>}
        {editable && (
          <div className="acciones-linea">
            <button type="button" className="boton secundario" disabled={ocupado} onClick={() => selector.current?.click()}>{ocupado ? 'Guardando…' : hay ? 'Cambiar logo' : 'Subir logo'}</button>
            {hay && <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void hacer(() => api.delete('/empresa/marca/logo'))}>Quitar</button>}
            <input ref={selector} type="file" accept="image/*" aria-label="Elegir el logo" hidden onChange={elegir} />
          </div>
        )}
        {editable && <p className="tenue chico">PNG o JPG. Se ve mejor con fondo blanco; la app lo achica sola.</p>}
      </div>
    </div>
  );
}

function Datos({ marca, editable }: { marca: Marca; editable: boolean }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ pie: marca.pie ?? '', correoRespuesta: marca.correoRespuesta ?? '', telefono: marca.telefono ?? '', sitio: marca.sitio ?? '' });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const claves = Object.keys(f) as (keyof typeof f)[];
  const cambios = Object.fromEntries(claves.filter((k) => f[k].trim() !== (marca[k] ?? '')).map((k) => [k, f[k].trim() || null]));
  const hayCambios = Object.keys(cambios).length > 0;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setMensaje(null);
    setOcupado(true);
    try {
      await api.patch('/empresa/marca', cambios);
      await qc.invalidateQueries({ queryKey: CLAVE_MARCA });
      setMensaje({ tipo: 'exito', texto: 'Cambios guardados' });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err, 'No pudimos guardar los cambios') });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <form onSubmit={guardar}>
      <fieldset disabled={!editable} className="sin-borde">
        <div className="rejilla-2">
          <Campo etiqueta="Correo de respuesta" type="email" maxLength={200} valor={f.correoRespuesta} alCambiar={(correoRespuesta) => setF({ ...f, correoRespuesta })} error={errores.correoRespuesta} ayuda="Ahí llega lo que respondan tus clientes y proveedores." />
          <Campo etiqueta="Teléfono" type="tel" maxLength={40} valor={f.telefono} alCambiar={(telefono) => setF({ ...f, telefono })} error={errores.telefono} />
          <Campo etiqueta="Sitio web" inputMode="url" maxLength={200} valor={f.sitio} alCambiar={(sitio) => setF({ ...f, sitio })} error={errores.sitio} placeholder="www.tuempresa.cl" />
        </div>
        <div className="campo">
          <label htmlFor="marca-pie">Pie de los documentos</label>
          <textarea id="marca-pie" rows={3} maxLength={500} value={f.pie} onChange={(e) => setF({ ...f, pie: e.target.value })} placeholder="Datos para transferir, horario de atención o condiciones" aria-invalid={errores.pie ? true : undefined} aria-describedby="marca-pie-ayuda" />
          <small id="marca-pie-ayuda" className={errores.pie ? 'campo-error' : 'campo-ayuda'}>{errores.pie || `Va al final de cada hoja. ${f.pie.length} de 500 letras.`}</small>
        </div>
        {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
        {editable && <div className="acciones"><button className="boton primario" disabled={ocupado || !hayCambios}>{ocupado ? 'Guardando…' : hayCambios ? 'Guardar' : 'Sin cambios'}</button></div>}
      </fieldset>
    </form>
  );
}
