import { ChangeEvent, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { aBase64, api, mensajeError } from '../api';
import { useAuth } from '../auth';
import { fechaHora } from '../formato';
import { Aviso } from './Campos';
import { useConfirmar } from './Confirmar';

interface Adjunto {
  id: string;
  nombre: string;
  tipo: string;
  tamano: number;
  subidoPor: string;
  creadoEn: string;
}

/** Con qué permiso se agregan y quitan archivos en cada registro: los mismos que revisa la API. */
const EDITAR = {
  contrato: 'contratos.gestionar', compra: 'compras.editar', orden_compra: 'compras.editar', proveedor: 'compras.editar', cliente: 'clientes.editar',
  pedido: 'pedidos.crear', orden_servicio: 'servicio.gestionar', asiento: 'contabilidad.asientos', activo: 'activos.gestionar',
};
const ACEPTA = '.pdf,.jpg,.jpeg,.png,.webp,.xlsx,.docx,.xml,.csv,.txt';
const MAX_BYTES = 10 * 1024 * 1024;

const peso = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
const seVe = (tipo: string) => tipo === 'application/pdf' || tipo.startsWith('image/');

/** Archivos de un registro: la factura escaneada, el contrato, la foto de la guía. */
export default function Adjuntos({ entidad, id }: { entidad: keyof typeof EDITAR; id: string }) {
  const { puede } = useAuth();
  const { confirmar } = useConfirmar();
  const qc = useQueryClient();
  const clave = ['adjuntos', entidad, id];
  const lista = useQuery({ queryKey: clave, queryFn: async () => (await api.get<Adjunto[]>('/adjuntos', { params: { entidad, entidadId: id } })).data });
  const selector = useRef<HTMLInputElement>(null);
  const [subiendo, setSubiendo] = useState('');
  const [errores, setErrores] = useState<string[]>([]);
  const editable = puede(EDITAR[entidad]);

  const subir = async (e: ChangeEvent<HTMLInputElement>) => {
    const archivos = Array.from(e.target.files ?? []);
    e.target.value = '';
    const fallas: string[] = [];
    setErrores([]);
    // De a uno: si uno falla, los demás igual se suben.
    for (const a of archivos) {
      setSubiendo(a.name);
      try {
        if (!a.size || a.size > MAX_BYTES) {
          fallas.push(`${a.name}: ${a.size ? 'pesa más de 10 MB' : 'está vacío'}`);
          continue;
        }
        await api.post('/adjuntos', { entidad, entidadId: id, nombre: a.name, archivoBase64: await aBase64(a) });
      } catch (err) {
        fallas.push(`${a.name}: ${mensajeError(err)}`);
      }
    }
    setSubiendo('');
    setErrores(fallas);
    await qc.invalidateQueries({ queryKey: clave });
  };

  const abrir = async (a: Adjunto) => {
    setErrores([]);
    // La ventana se abre antes de pedir el archivo: después, el navegador la bloquea.
    const ventana = seVe(a.tipo) ? window.open('', '_blank') : null;
    try {
      const { data } = await api.get<Blob>(`/adjuntos/${a.id}/archivo`, { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      if (ventana) ventana.location.href = url;
      else {
        const enlace = document.createElement('a');
        enlace.href = url;
        enlace.download = a.nombre;
        enlace.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      ventana?.close();
      setErrores([`${a.nombre}: no se pudo abrir. Actualiza la página e inténtalo de nuevo.`]);
    }
  };

  const quitar = async (a: Adjunto) => {
    if (!(await confirmar({ titulo: `¿Eliminar «${a.nombre}»?`, detalle: 'El archivo se borra y no se puede recuperar.', accion: 'Eliminar archivo', peligro: true }))) return;
    setErrores([]);
    try {
      await api.delete(`/adjuntos/${a.id}`);
    } catch (err) {
      setErrores([`${a.nombre}: ${mensajeError(err)}`]);
    }
    await qc.invalidateQueries({ queryKey: clave });
  };

  // Quien ve el registro pero no sus archivos (o no hay ninguno y no puede agregar) no necesita la sección.
  if (!editable && !lista.data?.length) return null;
  return (
    <section className="tarjeta no-imprimir adjuntos">
      <div className="adjuntos-encabezado">
        <h2>Archivos</h2>
        {editable && (
          <>
            <input ref={selector} type="file" multiple accept={ACEPTA} hidden aria-label="Elegir archivos" onChange={subir} />
            <button type="button" className="boton secundario chico" disabled={!!subiendo} onClick={() => selector.current?.click()}>{subiendo ? 'Subiendo…' : 'Agregar archivos'}</button>
          </>
        )}
      </div>
      {subiendo && <p className="tenue chico" role="status">Subiendo {subiendo}…</p>}
      {errores.map((x) => <Aviso key={x} tipo="error">{x}</Aviso>)}
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}
      {lista.data?.length === 0 && <p className="tenue chico">Guarda aquí la factura escaneada, el contrato o la guía. PDF, imágenes, Excel, Word, XML, CSV o TXT de hasta 10 MB.</p>}
      {!!lista.data?.length && (
        <ul className="lista-simple">
          {lista.data.map((a) => (
            <li key={a.id}>
              <div className="adjunto-datos">
                <button type="button" className="enlace-boton" onClick={() => abrir(a)}>{a.nombre}</button>
                <div className="tenue chico">{peso(a.tamano)} · {a.subidoPor} · {fechaHora(a.creadoEn)}</div>
              </div>
              {editable && <button type="button" className="boton fantasma chico" aria-label={`Eliminar ${a.nombre}`} onClick={() => quitar(a)}>Eliminar</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
