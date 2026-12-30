import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { useImprimirEtiquetas } from '../../componentes/EtiquetasUbicacion';
import Modal from '../../componentes/Modal';
import { plural } from '../../formato';
import type { Sucursal } from '../../tipos';
import { TIPOS_UBICACION, type TipoUbicacion, type Ubicacion } from '../inventario/ubicaciones-tipos';

/** En la tarjeta de la sucursal: activar ubicaciones, crearlas por rango e imprimir sus etiquetas. */
export default function UbicacionesSucursal({ sucursal }: { sucursal: Sucursal }) {
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const etiquetas = useImprimirEtiquetas();
  const [rango, setRango] = useState(false);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const cambiar = async () => {
    const usa = !sucursal.usaUbicaciones;
    const seguir = await confirmar({
      titulo: usa ? `¿Usar ubicaciones en ${sucursal.nombre}?` : `¿Dejar de usar ubicaciones en ${sucursal.nombre}?`,
      detalle: usa ? 'Podrás saber dónde está cada producto. Vender no cambia.' : 'No se pierde nada: si las vuelves a activar, siguen como estaban.',
      accion: usa ? 'Usar ubicaciones' : 'Dejar de usar',
    });
    if (!seguir) return;
    setError('');
    setOcupado(true);
    try {
      await api.patch(`/sucursales/${sucursal.id}`, { usaUbicaciones: usa });
      await qc.invalidateQueries({ queryKey: ['sucursales'] });
      if (usa) await ofrecerDesdeFichas();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };
  // Las fichas ya pueden tener escrito dónde está cada producto: se ofrece partir de eso.
  const ofrecerDesdeFichas = async () => {
    const ruta = '/ubicaciones/desde-textos';
    const { data } = await api.post<{ codigos: string[]; productos: number }>(ruta, { sucursalId: sucursal.id, soloVer: true });
    if (!data.codigos.length) return;
    const seguir = await confirmar({
      titulo: '¿Crear ubicaciones desde las fichas?',
      detalle: `Hay ${plural(data.productos, 'producto')} con una ubicación escrita. Se crearían ${plural(data.codigos.length, 'ubicación', 'ubicaciones')} y quedarían como habituales.`,
      accion: 'Crearlas',
    });
    if (!seguir) return;
    await api.post(ruta, { sucursalId: sucursal.id });
    await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
  };
  const imprimirTodas = async () => {
    setError('');
    try {
      const { data } = await api.get<{ datos: Ubicacion[] }>('/ubicaciones', { params: { sucursalId: sucursal.id, limite: 2000 } });
      const ids = data.datos.filter((u) => u.activa).map((u) => u.id);
      if (!ids.length) return setError('Todavía no hay ubicaciones que imprimir.');
      await etiquetas.imprimir(ids);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="acciones-linea">
      <button type="button" className="boton fantasma chico" disabled={ocupado} onClick={cambiar}>{sucursal.usaUbicaciones ? 'Dejar de usar ubicaciones' : 'Usar ubicaciones'}</button>
      {sucursal.usaUbicaciones && (
        <>
          <button type="button" className="boton secundario chico" onClick={() => setRango(true)}>Crear ubicaciones por rango</button>
          <button type="button" className="boton secundario chico" disabled={etiquetas.ocupado} onClick={imprimirTodas}>Imprimir etiquetas</button>
          <Link className="boton fantasma chico" to={`/inventario/ubicaciones?sucursalId=${sucursal.id}`}>Ver ubicaciones</Link>
        </>
      )}
      {(error || etiquetas.error) && <Aviso tipo="error">{error || etiquetas.error}</Aviso>}
      {rango && <Rango sucursal={sucursal} alCerrar={() => setRango(false)} />}
      {etiquetas.hoja}
    </div>
  );
}

interface VistaRango {
  total: number;
  existentes: number;
  codigos: string[];
}

function Rango({ sucursal, alCerrar }: { sucursal: Sucursal; alCerrar(): void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ desde: '', hasta: '', zona: '', tipo: 'venta' as TipoUbicacion });
  const [vista, setVista] = useState<VistaRango | null>(null);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (c: Partial<typeof f>) => {
    setF({ ...f, ...c });
    setVista(null);
  };
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setErrores({});
    setOcupado(true);
    const cuerpo = { sucursalId: sucursal.id, desde: f.desde.trim(), hasta: f.hasta.trim(), tipo: f.tipo, ...(f.zona.trim() ? { zona: f.zona.trim() } : {}) };
    try {
      if (!vista) {
        const { data } = await api.post<VistaRango>('/ubicaciones/rango', { ...cuerpo, soloVer: true });
        setVista(data);
      } else {
        await api.post('/ubicaciones/rango', cuerpo);
        await qc.invalidateQueries({ queryKey: ['ubicaciones'] });
        alCerrar();
      }
    } catch (err) {
      setError(mensajeError(err));
      setErrores(erroresDeCampos(err));
    } finally {
      setOcupado(false);
    }
  };
  return (
    <Modal titulo={`Crear ubicaciones en ${sucursal.nombre}`} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Desde" required maxLength={20} placeholder="A-01-1" valor={f.desde} alCambiar={(v) => cambiar({ desde: v.toUpperCase() })} error={errores.desde} />
          <Campo etiqueta="Hasta" required maxLength={20} placeholder="A-10-4" valor={f.hasta} alCambiar={(v) => cambiar({ hasta: v.toUpperCase() })} error={errores.hasta} />
          <Campo etiqueta="Zona (opcional)" maxLength={40} valor={f.zona} alCambiar={(zona) => cambiar({ zona })} error={errores.zona} />
          <label className="campo">
            <span>Tipo</span>
            <select value={f.tipo} onChange={(e) => cambiar({ tipo: e.target.value as TipoUbicacion })}>
              {Object.entries(TIPOS_UBICACION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        {vista && (
          <Aviso tipo="info">
            Se crearán {plural(vista.total, 'ubicación', 'ubicaciones')}: {vista.codigos.slice(0, 8).join(', ')}{vista.total > 8 ? ` … ${vista.codigos[vista.codigos.length - 1]}` : ''}{vista.existentes > 0 ? `. ${vista.existentes} ya existen y se dejan como están.` : ''}
          </Aviso>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={ocupado}>{ocupado ? 'Un momento…' : vista ? 'Crear' : 'Ver cómo quedan'}</button>
        </div>
      </form>
    </Modal>
  );
}
