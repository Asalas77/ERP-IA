import { type ChangeEvent, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aBase64, api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import Foto from '../../componentes/Foto';
import { achicarImagen } from '../../imagenes';

/** La foto del producto en su ficha: se guarda al elegirla. */
export default function FotoProducto({ id, foto, editable }: { id: string; foto: string | null | undefined; editable: boolean }) {
  const qc = useQueryClient();
  const selector = useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  if (!foto && !editable) return null;

  const hacer = async (accion: () => Promise<unknown>) => {
    setOcupado(true);
    setError('');
    try {
      await accion();
      for (const clave of [['producto', id], ['productos'], ['pos-catalogo'], ['mesas', 'carta']]) await qc.invalidateQueries({ queryKey: clave });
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
      chica = await achicarImagen(archivo);
    } catch {
      return setError('Este equipo no pudo abrir esa imagen. Prueba con una JPG, PNG o WEBP.');
    }
    await hacer(async () => api.put(`/productos/${id}/foto`, { archivoBase64: await aBase64(chica) }));
  };

  return (
    <section className="tarjeta foto-producto">
      {foto ? <Foto id={foto} /> : <div className="foto-vacia tenue">Sin foto</div>}
      <div>
        <h2>Foto</h2>
        <p className="tenue">Se ve en la caja y en la carta que abren los clientes con el QR.</p>
        {error && <Aviso tipo="error">{error}</Aviso>}
        {editable && (
          <div className="acciones-linea">
            <button type="button" className="boton secundario" disabled={ocupado} onClick={() => selector.current?.click()}>{ocupado ? 'Guardando…' : foto ? 'Cambiar foto' : 'Subir foto'}</button>
            {foto && <button type="button" className="boton fantasma" disabled={ocupado} onClick={() => void hacer(() => api.delete(`/productos/${id}/foto`))}>Quitar</button>}
            <input ref={selector} type="file" accept="image/*" hidden onChange={elegir} />
          </div>
        )}
      </div>
    </section>
  );
}
