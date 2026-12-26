import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso, Campo } from '../../componentes/Campos';
import { leerDecimal } from '../../formato';
import { leerMonto, nombrePeriodo, type BaseVacaciones, type DetalleVacaciones as TipoDetalleVacaciones, type TrabajadorVacaciones } from './tipos';
import { monto, textoDecimal } from './AjustesPiezas';

/* ---------------------------------------------------------------- vacaciones */

const nombreMes = (periodo: string) => {
  const [a, m] = periodo.split('-').map(Number);
  return nombrePeriodo(a, m).toLowerCase();
};

export function DetalleVacaciones({ periodo, detalle, editable, alCambiar }: { periodo: string; detalle: TipoDetalleVacaciones; editable: boolean; alCambiar(): Promise<void> }) {
  const [cargando, setCargando] = useState(false);
  const trabajadores = detalle.trabajadores ?? [];
  return (
    <>
      <p className="tenue chico">
        Hasta la integración con RRHH (C6), la base se ingresa a mano: los días de vacaciones pendientes de cada trabajador y su remuneración diaria, o un monto total.
      </p>
      {!detalle.periodoBase ? (
        <p className="vacio tenue">No hay base de vacaciones cargada.</p>
      ) : (
        <>
          <p className="chico">Base de {nombreMes(detalle.periodoBase)}{detalle.nota ? ` · ${detalle.nota}` : ''}</p>
          {trabajadores.length > 0 ? (
            <div className="tabla-desplazable">
              <table className="tabla compacta tabla-ajuste">
                <thead><tr><th scope="col">Trabajador</th><th scope="col" className="numero">Días pendientes</th><th scope="col" className="numero">Remuneración diaria</th><th scope="col" className="numero">Provisión</th></tr></thead>
                <tbody>
                  {trabajadores.map((t, i) => (
                    <tr key={`${t.nombre}-${i}`}>
                      <td>{t.nombre}</td>
                      <td className="numero">{t.diasPendientes.toLocaleString('es-CL')}</td>
                      <td className="numero">{monto(t.remuneracionDiaria)}</td>
                      <td className="numero">{monto(t.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="chico">Monto total: <strong>{monto(detalle.montoTotal)}</strong></p>
          )}
        </>
      )}
      {editable && !cargando && (
        <div><button type="button" className="boton secundario chico" onClick={() => setCargando(true)}>
          {detalle.periodoBase === periodo ? 'Editar' : 'Cargar'} la base de {nombreMes(periodo)}
        </button></div>
      )}
      {cargando && <FormVacaciones periodo={periodo} alCerrar={() => setCargando(false)} alListo={alCambiar} />}
    </>
  );
}

interface FilaTrabajador {
  nombre: string;
  dias: string;
  diaria: string;
}

const filaVacia = (): FilaTrabajador => ({ nombre: '', dias: '', diaria: '' });

function FormVacaciones({ periodo, alCerrar, alListo }: { periodo: string; alCerrar(): void; alListo(): Promise<void> }) {
  const qc = useQueryClient();
  const consulta = useQuery({
    queryKey: ['contabilidad', 'ajustes-vacaciones', periodo],
    queryFn: async () => (await api.get<BaseVacaciones>(`/contabilidad/ajustes/vacaciones/${periodo}`)).data,
  });
  const [modo, setModo] = useState<'detalle' | 'total'>('detalle');
  const [filas, setFilas] = useState<FilaTrabajador[]>([filaVacia()]);
  const [total, setTotal] = useState('');
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  // Parte de la base del período; si no tiene, de la última anterior, para no tipear todo de nuevo.
  useEffect(() => {
    const b = consulta.data?.base ?? consulta.data?.usada;
    if (!b) return;
    if (b.trabajadores?.length) {
      setModo('detalle');
      setFilas(b.trabajadores.map((t) => ({ nombre: t.nombre, dias: textoDecimal(t.diasPendientes), diaria: String(t.remuneracionDiaria) })));
    } else if (b.montoTotal !== null) {
      setModo('total');
      setTotal(String(b.montoTotal));
    }
    setNota(b.nota ?? '');
  }, [consulta.data]);

  const cambiarFila = (i: number, p: Partial<FilaTrabajador>) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, ...p } : f)));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    let cuerpo: { trabajadores?: TrabajadorVacaciones[]; montoTotal?: number; nota?: string };
    if (modo === 'detalle') {
      const usadas = filas.filter((f) => f.nombre.trim() || f.dias.trim() || f.diaria.trim());
      if (!usadas.length) return setError('Agrega al menos un trabajador');
      const trabajadores: TrabajadorVacaciones[] = [];
      for (const f of usadas) {
        const diasPendientes = leerDecimal(f.dias);
        const remuneracionDiaria = leerMonto(f.diaria);
        if (!f.nombre.trim()) return setError('Cada trabajador necesita un nombre');
        if (!Number.isFinite(diasPendientes) || diasPendientes < 0) return setError(`${f.nombre}: revisa los días pendientes`);
        if (!Number.isFinite(remuneracionDiaria) || remuneracionDiaria < 0) return setError(`${f.nombre}: revisa la remuneración diaria`);
        trabajadores.push({ nombre: f.nombre.trim(), diasPendientes, remuneracionDiaria });
      }
      cuerpo = { trabajadores };
    } else {
      const montoTotal = leerMonto(total);
      if (!Number.isFinite(montoTotal) || montoTotal < 0) return setError('Escribe un monto total válido');
      cuerpo = { montoTotal };
    }
    if (nota.trim()) cuerpo.nota = nota.trim();
    setError('');
    setEnviando(true);
    try {
      await api.put(`/contabilidad/ajustes/vacaciones/${periodo}`, cuerpo);
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'ajustes-vacaciones'] });
      await alListo();
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  const totalDetalle = filas.reduce((s, f) => {
    const d = leerDecimal(f.dias);
    const r = leerMonto(f.diaria);
    return s + (Number.isFinite(d) && Number.isFinite(r) ? Math.round(d * r) : 0);
  }, 0);
  const desdeAnterior = !consulta.data?.base && consulta.data?.usada;

  return (
    <form className="formulario tarjeta" onSubmit={enviar}>
      <h3>Base de vacaciones de {nombreMes(periodo)}</h3>
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {consulta.isLoading && <p className="tenue">Cargando…</p>}
      {desdeAnterior && <p className="tenue chico">Se parte de la base de {nombreMes(consulta.data!.usada!.periodo)}: actualiza los días y remuneraciones.</p>}
      <div className="segmentos" role="radiogroup" aria-label="Forma de la base">
        <button type="button" role="radio" aria-checked={modo === 'detalle'} className={modo === 'detalle' ? 'activo' : ''} onClick={() => setModo('detalle')}>Por trabajador</button>
        <button type="button" role="radio" aria-checked={modo === 'total'} className={modo === 'total' ? 'activo' : ''} onClick={() => setModo('total')}>Monto total</button>
      </div>
      {modo === 'detalle' ? (
        <>
          {filas.map((f, i) => (
            <div key={i} className="trabajador-base">
              <Campo etiqueta="Trabajador" valor={f.nombre} alCambiar={(nombre) => cambiarFila(i, { nombre })} maxLength={120} />
              <Campo etiqueta="Días pendientes" valor={f.dias} alCambiar={(dias) => cambiarFila(i, { dias })} inputMode="decimal" />
              <Campo etiqueta="Remuneración diaria ($)" valor={f.diaria} alCambiar={(diaria) => cambiarFila(i, { diaria })} inputMode="numeric" />
              <button type="button" className="boton fantasma chico" onClick={() => setFilas((fs) => (fs.length > 1 ? fs.filter((_, j) => j !== i) : [filaVacia()]))} aria-label={`Quitar la fila ${i + 1}`}>
                Quitar
              </button>
            </div>
          ))}
          <div className="acciones-linea">
            <button type="button" className="boton secundario chico" onClick={() => setFilas((fs) => [...fs, filaVacia()])}>Agregar trabajador</button>
            <span className="tenue chico">Provisión: {monto(totalDetalle)}</span>
          </div>
        </>
      ) : (
        <Campo etiqueta="Monto total de la provisión ($)" valor={total} alCambiar={setTotal} inputMode="numeric" required />
      )}
      <Campo etiqueta="Nota" valor={nota} alCambiar={setNota} maxLength={300} placeholder="Ej.: según planilla de vacaciones de RR. HH." />
      {error && <Aviso tipo="error">{error}</Aviso>}
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
        <button className="boton primario" disabled={enviando || consulta.isLoading}>{enviando ? 'Guardando…' : 'Guardar la base'}</button>
      </div>
    </form>
  );
}
