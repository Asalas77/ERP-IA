import { type FormEvent, useState } from 'react';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { TIPOS_UBICACION, type TipoUbicacion, type Ubicacion } from './ubicaciones-tipos';

export default function FormUbicacion({ sucursalId, ubicacion, alCerrar, alGuardar }: { sucursalId: string; ubicacion?: Ubicacion; alCerrar(): void; alGuardar(): Promise<void> }) {
  const [f, setF] = useState({
    codigo: ubicacion?.codigo ?? '', zona: ubicacion?.zona ?? '', descripcion: ubicacion?.descripcion ?? '', orden: ubicacion ? String(ubicacion.orden) : '', tipo: ubicacion?.tipo ?? ('venta' as TipoUbicacion),
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setError('');
    setOcupado(true);
    const cuerpo = { codigo: f.codigo.trim().toUpperCase(), zona: f.zona.trim() || null, descripcion: f.descripcion.trim() || null, tipo: f.tipo, ...(f.orden ? { orden: Number(f.orden) } : {}) };
    try {
      if (ubicacion) await api.patch(`/ubicaciones/${ubicacion.id}`, cuerpo);
      else await api.post('/ubicaciones', { sucursalId, ...cuerpo });
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
      setOcupado(false);
    }
  };
  return (
    <form className="formulario" onSubmit={enviar}>
      <Campo etiqueta="Código" required maxLength={20} valor={f.codigo} alCambiar={(v) => setF({ ...f, codigo: v.toUpperCase() })} error={errores.codigo} placeholder="A-01-1" />
      <Campo etiqueta="Zona (opcional)" maxLength={40} valor={f.zona} alCambiar={(zona) => setF({ ...f, zona })} error={errores.zona} />
      <Campo etiqueta="Descripción (opcional)" maxLength={100} valor={f.descripcion} alCambiar={(descripcion) => setF({ ...f, descripcion })} error={errores.descripcion} />
      <Campo etiqueta="Orden de recorrido (opcional)" inputMode="numeric" valor={f.orden} alCambiar={(v) => setF({ ...f, orden: v.replace(/\D/g, '') })} error={errores.orden} />
      <label className="campo">
        <span>Tipo</span>
        <select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as TipoUbicacion })}>
          {Object.entries(TIPOS_UBICACION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}
