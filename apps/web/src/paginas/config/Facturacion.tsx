import { ChangeEvent, FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { aBase64, api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { NOMBRES_DTE, rutVisible } from '../../formato';

interface EstadoFacturacion {
  activa: boolean;
  rutVerificacion: 'verificado' | 'pendiente' | 'de_otra';
  ambienteSii: 'certificacion' | 'produccion';
  emisor: {
    rut: string;
    razonSocial: string;
    giro: string | null;
    direccion: string | null;
    comuna: string | null;
    ciudad: string | null;
    actecos: number[];
    correoIntercambio: string | null;
    resolucionNumero: number | null;
    resolucionFecha: string | null;
  };
  folios: { tipoDte: number; folioDesde: number; folioHasta: number; folioSiguiente: number; disponibles: number; vencido: boolean; agotado: boolean }[] | null;
  errorFolios: string | null;
}

type Mensaje = { tipo: 'exito' | 'error'; texto: string } | null;

/** Puesta en marcha tributaria: datos del emisor, conexión con API_SII, certificado digital y folios (CAF). */
export default function ConfigFacturacion() {
  const qc = useQueryClient();
  const estado = useQuery({ queryKey: ['facturacion'], queryFn: async () => (await api.get<EstadoFacturacion>('/facturacion')).data });
  const refrescar = () => Promise.all([qc.invalidateQueries({ queryKey: ['facturacion'] }), qc.invalidateQueries({ queryKey: ['yo'] })]);
  if (!estado.data) return <div className="pagina">{estado.error ? <Aviso tipo="error">{mensajeError(estado.error)}</Aviso> : <p className="tenue">Cargando…</p>}</div>;
  const e = estado.data;
  const datosCompletos = Boolean(e.emisor.giro && e.emisor.direccion && e.emisor.comuna && e.emisor.ciudad && e.emisor.actecos.length);

  return (
    <div className="pagina angosta">
      <header className="pagina-encabezado">
        <h1>Facturación electrónica</h1>
        <p className="tenue">Las boletas, facturas y notas de crédito las emite API_SII ante el SII. Sigue los pasos en orden.</p>
      </header>
      {e.ambienteSii === 'certificacion' && (
        <Aviso tipo="practica">
          <strong>Ambiente de certificación.</strong> Los documentos van al ambiente de pruebas del SII y no tienen validez tributaria. Se pasa a producción cuando el SII autoriza a la empresa.
        </Aviso>
      )}
      {e.rutVerificacion === 'de_otra' && (
        <Aviso tipo="error">
          <strong>El RUT {rutVisible(e.emisor.rut)} está verificado para otra cuenta.</strong> No puedes facturar con él. Si es un error, pide a quien administra ERP-IA que lo revise.
        </Aviso>
      )}
      <PasoDatos estado={e} alGuardar={refrescar} />
      <PasoConectar activa={e.activa} habilitado={datosCompletos && e.rutVerificacion !== 'de_otra'} alConectar={refrescar} />
      {e.activa && (
        <>
          <PasoCertificado />
          <PasoCaf estado={e} alSubir={refrescar} />
        </>
      )}
    </div>
  );
}

function PasoDatos({ estado, alGuardar }: { estado: EstadoFacturacion; alGuardar(): Promise<unknown> }) {
  const em = estado.emisor;
  const [f, setF] = useState({
    direccion: em.direccion ?? '',
    comuna: em.comuna ?? '',
    ciudad: em.ciudad ?? '',
    actecos: em.actecos.join(', '),
    correoIntercambio: em.correoIntercambio ?? '',
    resolucionNumero: em.resolucionNumero === null ? '' : String(em.resolucionNumero),
    resolucionFecha: em.resolucionFecha ?? '',
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<Mensaje>(null);

  const guardar = async (ev: FormEvent) => {
    ev.preventDefault();
    setErrores({});
    setMensaje(null);
    try {
      await api.put('/facturacion/datos', {
        direccion: f.direccion,
        comuna: f.comuna,
        ciudad: f.ciudad,
        actecos: f.actecos.split(/[\s,;]+/).filter(Boolean).map(Number),
        correoIntercambio: f.correoIntercambio || null,
        resolucionNumero: f.resolucionNumero ? Number(f.resolucionNumero) : null,
        resolucionFecha: f.resolucionFecha || null,
      });
      await alGuardar();
      setMensaje({ tipo: 'exito', texto: 'Datos guardados' });
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    }
  };

  return (
    <form className="tarjeta" onSubmit={guardar}>
      <h2>1. Datos del emisor</h2>
      <p className="tenue chico">
        {em.razonSocial} · {rutVisible(em.rut)} · giro: {em.giro || <strong>falta (edítalo en Empresa)</strong>}
      </p>
      <div className="rejilla-2">
        <Campo etiqueta="Dirección" required maxLength={70} valor={f.direccion} alCambiar={(direccion) => setF({ ...f, direccion })} error={errores.direccion} />
        <Campo etiqueta="Comuna" required maxLength={20} valor={f.comuna} alCambiar={(comuna) => setF({ ...f, comuna })} error={errores.comuna} />
        <Campo etiqueta="Ciudad" required maxLength={20} valor={f.ciudad} alCambiar={(ciudad) => setF({ ...f, ciudad })} error={errores.ciudad} />
        <Campo etiqueta="Actividades económicas (códigos)" required valor={f.actecos} alCambiar={(actecos) => setF({ ...f, actecos })} error={errores.actecos ?? errores['actecos.0']} ayuda="Separadas por coma, como aparecen en el SII (ej. 471100)" />
        <Campo etiqueta="Correo de intercambio" type="email" valor={f.correoIntercambio} alCambiar={(correoIntercambio) => setF({ ...f, correoIntercambio })} error={errores.correoIntercambio} ayuda="Donde los proveedores envían sus documentos" />
        <Campo etiqueta="N° de resolución del SII" inputMode="numeric" valor={f.resolucionNumero} alCambiar={(v) => setF({ ...f, resolucionNumero: v.replace(/\D/g, '') })} ayuda="En certificación suele ser 0" />
        <Campo etiqueta="Fecha de resolución" type="date" valor={f.resolucionFecha} alCambiar={(resolucionFecha) => setF({ ...f, resolucionFecha })} error={errores.resolucionFecha} />
      </div>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button className="boton primario">Guardar datos</button></div>
    </form>
  );
}

function PasoConectar({ activa, habilitado, alConectar }: { activa: boolean; habilitado: boolean; alConectar(): Promise<unknown> }) {
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const conectar = async () => {
    setOcupado(true);
    setMensaje(null);
    try {
      await api.post('/facturacion/conectar');
      await alConectar();
      setMensaje({ tipo: 'exito', texto: 'Empresa conectada con API_SII' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };
  return (
    <section className="tarjeta">
      <div className="tarjeta-encabezado">
        <div>
          <h2>2. Conectar con API_SII</h2>
          <p className="tenue chico">Crea la empresa en API_SII con estos datos y una clave propia, que se guarda cifrada.</p>
        </div>
        {activa ? <span className="insignia exito">Conectada</span> : <span className="insignia neutra">Sin conectar</span>}
      </div>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones">
        <button className={`boton ${activa ? 'secundario' : 'primario'}`} disabled={!habilitado || ocupado} onClick={conectar} title={habilitado ? undefined : 'Primero completa los datos del emisor'}>
          {ocupado ? 'Conectando…' : activa ? 'Actualizar datos en API_SII' : 'Conectar'}
        </button>
      </div>
    </section>
  );
}

function PasoCertificado() {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const subir = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!archivo) return;
    setMensaje(null);
    try {
      const r = await api.post<{ nombreFirmante: string; validoHasta: string }>('/facturacion/certificado', { archivoBase64: await aBase64(archivo), password });
      setPassword('');
      setMensaje({ tipo: 'exito', texto: `Certificado de ${r.data.nombreFirmante} cargado, válido hasta el ${new Date(r.data.validoHasta).toLocaleDateString('es-CL')}` });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    }
  };
  return (
    <form className="tarjeta" onSubmit={subir}>
      <h2>3. Certificado digital</h2>
      <p className="tenue chico">El archivo .pfx o .p12 del firmante autorizado. Pasa directo a API_SII, que lo guarda cifrado; ERP-IA no lo guarda.</p>
      <div className="rejilla-2">
        <div className="campo">
          <label htmlFor="pfx">Archivo del certificado</label>
          <input id="pfx" type="file" accept=".pfx,.p12" required onChange={(e: ChangeEvent<HTMLInputElement>) => setArchivo(e.target.files?.[0] ?? null)} />
        </div>
        <Campo etiqueta="Contraseña del certificado" type="password" autoComplete="off" required valor={password} alCambiar={setPassword} />
      </div>
      {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      <div className="acciones"><button className="boton primario" disabled={!archivo}>Subir certificado</button></div>
    </form>
  );
}

function PasoCaf({ estado, alSubir }: { estado: EstadoFacturacion; alSubir(): Promise<unknown> }) {
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  useEffect(() => setMensaje(null), [archivo]);
  const subir = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!archivo) return;
    try {
      const r = await api.post<{ tipoDte: number; folioDesde: number; folioHasta: number }>('/facturacion/caf', { archivoBase64: await aBase64(archivo) });
      setMensaje({ tipo: 'exito', texto: `Folios ${r.data.folioDesde} a ${r.data.folioHasta} de ${NOMBRES_DTE[r.data.tipoDte] ?? r.data.tipoDte} cargados` });
      await alSubir();
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    }
  };
  return (
    <section className="tarjeta">
      <h2>4. Folios (CAF)</h2>
      <p className="tenue chico">Descarga del SII un archivo de folios por cada tipo de documento (boleta, factura y nota de crédito) y súbelo aquí. Si vas a despachar con guía electrónica, carga también el de guías de despacho (tipo 52).</p>
      {estado.errorFolios && <Aviso tipo="error">No pudimos consultar los folios: {estado.errorFolios}</Aviso>}
      {estado.folios && estado.folios.length > 0 ? (
        <table className="tabla compacta">
          <thead><tr><th scope="col">Documento</th><th scope="col" className="numero">Rango</th><th scope="col" className="numero">Disponibles</th><th scope="col">Estado</th></tr></thead>
          <tbody>
            {estado.folios.map((f, i) => (
              <tr key={i}>
                <td>{NOMBRES_DTE[f.tipoDte] ?? f.tipoDte}</td>
                <td className="numero">{f.folioDesde}–{f.folioHasta}</td>
                <td className={`numero${f.disponibles < 20 ? ' texto-peligro' : ''}`}>{f.disponibles}</td>
                <td>{f.vencido ? 'Vencido' : f.agotado ? 'Agotado' : f.disponibles < 20 ? 'Por agotarse' : 'Vigente'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !estado.errorFolios && <p className="tenue">Todavía no hay folios cargados.</p>
      )}
      <form className="form-linea dos" onSubmit={subir}>
        <div className="campo">
          <label htmlFor="caf">Archivo CAF (.xml)</label>
          <input id="caf" type="file" accept=".xml" required onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} />
        </div>
        <button className="boton primario" disabled={!archivo}>Subir folios</button>
        {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
      </form>
    </section>
  );
}
