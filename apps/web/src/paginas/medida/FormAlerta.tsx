import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import Modal from '../../componentes/Modal';
import { textoOperador, type Alerta, type ConjuntoCatalogo, type ReporteGuardado } from './tipos';

const OPERADORES = ['mayor', 'mayor_igual', 'menor', 'menor_igual'] as const;

/** «Avísame cuando…»: crea una alerta sobre un reporte guardado, o cambia una que ya existe. */
export default function FormAlerta({ reporteId, alerta, alCerrar }: { reporteId: string; alerta?: Alerta; alCerrar(guardada?: boolean): void }) {
  const qc = useQueryClient();
  const { yo } = useAuth();
  const reporte = useQuery({ queryKey: ['medida', 'reporte', reporteId], queryFn: async () => (await api.get<ReporteGuardado>(`/reportes/medida/${reporteId}`)).data });
  const catalogo = useQuery({ queryKey: ['medida', 'catalogo'], queryFn: async () => (await api.get<ConjuntoCatalogo[]>('/reportes/medida/catalogo')).data });
  const [id] = useState(() => alerta?.id ?? crypto.randomUUID());
  const [f, setF] = useState({
    nombre: alerta?.nombre ?? '', medida: alerta?.medida ?? '', operador: alerta?.operador ?? 'mayor', umbral: alerta ? String(alerta.umbral) : '', frecuencia: alerta?.frecuencia ?? 'dia', hora: alerta?.hora ?? 8,
    porCorreo: alerta?.porCorreo ?? false,
  });
  const [error, setError] = useState<unknown>(null);
  const [enviando, setEnviando] = useState(false);
  const d = reporte.data?.definicion;
  const medidas = catalogo.data?.find((c) => c.clave === d?.conjunto)?.medidas.filter((m) => d?.medidas.includes(m.clave)) ?? [];
  const medida = medidas.find((m) => m.clave === f.medida) ?? medidas[0];
  const campos = erroresDeCampos(error);
  const fallaCarga = reporte.error ?? catalogo.error;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!medida) return;
    setError(null);
    setEnviando(true);
    const cuerpo = { ...f, nombre: f.nombre.trim() || `${medida.nombre}: ${textoOperador(f.operador)} ${f.umbral}`, medida: medida.clave, umbral: Number(f.umbral) };
    try {
      if (alerta) await api.put(`/alertas/${id}`, cuerpo);
      else await api.post('/alertas', { ...cuerpo, id, reporteId });
      await Promise.all([qc.invalidateQueries({ queryKey: ['alertas'] }), qc.invalidateQueries({ queryKey: ['medida', 'reporte', reporteId] }), qc.invalidateQueries({ queryKey: ['medida', 'lista'] })]);
      alCerrar(true);
    } catch (err) {
      setError(err);
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={alerta ? 'Cambiar la alerta' : 'Avísame cuando…'} alCerrar={() => alCerrar()}>
      {fallaCarga && <Aviso tipo="error">{mensajeError(fallaCarga)}</Aviso>}
      {!fallaCarga && !medida && (reporte.isLoading || catalogo.isLoading ? <p className="tenue">Cargando…</p> : <Aviso tipo="error">Este reporte no mide nada que puedas vigilar.</Aviso>)}
      {medida && d && (
        <form className="formulario" onSubmit={guardar}>
          <p className="tenue chico">
            {d.dimensiones.length ? 'Te avisamos si alguna fila del reporte lo cumple, y te decimos cuál.' : 'Se compara el total del reporte.'} Avisa una vez, y otra solo si deja de cumplirse y vuelve a pasar.
          </p>
          <label className="campo">
            <span>Qué vigilar</span>
            <select value={medida.clave} onChange={(e) => setF({ ...f, medida: e.target.value })}>{medidas.map((m) => <option key={m.clave} value={m.clave}>{m.nombre}</option>)}</select>
          </label>
          <div className="rejilla-2">
            <label className="campo">
              <span>Cuando sea</span>
              <select value={f.operador} onChange={(e) => setF({ ...f, operador: e.target.value as Alerta['operador'] })}>{OPERADORES.map((o) => <option key={o} value={o}>{textoOperador(o)}</option>)}</select>
            </label>
            <Campo etiqueta={medida.tipo === 'pesos' ? 'Pesos' : medida.tipo === 'porcentaje' ? 'Por ciento' : 'Cantidad'} type="number" step="any" required valor={f.umbral} alCambiar={(umbral) => setF({ ...f, umbral })} error={campos.umbral} />
          </div>
          <div className="rejilla-2">
            <label className="campo">
              <span>Revisar</span>
              <select value={f.frecuencia} onChange={(e) => setF({ ...f, frecuencia: e.target.value as Alerta['frecuencia'] })}>
                <option value="hora">Cada hora</option>
                <option value="dia">Todos los días</option>
                <option value="semana">Los lunes</option>
              </select>
            </label>
            {f.frecuencia !== 'hora' && (
              <label className="campo">
                <span>A las</span>
                <select value={f.hora} onChange={(e) => setF({ ...f, hora: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select>
              </label>
            )}
          </div>
          <Campo etiqueta="Nombre (opcional)" valor={f.nombre} alCambiar={(nombre) => setF({ ...f, nombre })} maxLength={80} error={campos.nombre} placeholder="Ej.: Margen muy bajo" />
          {yo?.correoDisponible && (
            <label className="casilla">
              <input type="checkbox" checked={f.porCorreo} onChange={(e) => setF({ ...f, porCorreo: e.target.checked })} />
              {/* Una alerta le llega a quien la creó, y solo esa persona la ve y la cambia. */}
              <span>Avisarme también por correo<small className="tenue"> (a {yo.usuario.email})</small></span>
            </label>
          )}
          {!!error && <Aviso tipo="error">{mensajeError(error)}</Aviso>}
          <div className="acciones">
            <button type="button" className="boton secundario" onClick={() => alCerrar()}>Cancelar</button>
            <button type="submit" className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : alerta ? 'Guardar cambios' : 'Crear alerta'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
