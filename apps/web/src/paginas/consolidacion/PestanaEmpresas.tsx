import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, leerDecimalMoneda, rutVisible, textoTipoCambio } from '../../formato';
import { SelectorCuenta } from '../contabilidad/comun';
import { hoy, type Cuenta, type CuentaCorta } from '../contabilidad/tipos';
import { porcentaje, useEmpresasDisponibles } from './comun';
import { TIPOS_MIEMBRO, type CuerpoMiembro, type Grupo, type Miembro } from './tipos';

const MAXIMO_MIEMBROS = 20;

interface MiembroForm {
  clave: string;
  empresaId: string;
  nombre: string;
  rut: string;
  accesible: boolean;
  tipo: Miembro['tipo'];
  participacion: string;
  desde: string;
  cuenta: CuentaCorta | null;
  tipoCambio: string;
}

const aForm = (m: Miembro): MiembroForm => ({
  clave: m.id,
  empresaId: m.empresaId,
  nombre: m.nombre,
  rut: m.rut,
  accesible: m.accesible,
  tipo: m.tipo,
  participacion: String(m.participacion).replace('.', ','),
  desde: m.desde,
  cuenta: m.cuentaInversionId && m.cuentaInversion ? { id: m.cuentaInversionId, ...m.cuentaInversion } : null,
  tipoCambio: m.tipoCambioHistorico ? String(m.tipoCambioHistorico).replace('.', ',') : '',
});

const esActivo = (c: Cuenta) => c.tipo === 'activo';

/**
 * Las empresas del grupo: la matriz (la empresa activa) y sus filiales y asociadas, elegidas entre las empresas donde la
 * persona puede ver la consolidación. Se guarda la lista completa.
 */
export default function PestanaEmpresas({ grupo, gestionar }: { grupo: Grupo; gestionar: boolean }) {
  const qc = useQueryClient();
  const disponibles = useEmpresasDisponibles(gestionar);
  const [filas, setFilas] = useState<MiembroForm[]>(() => grupo.lista.map(aForm));
  const [cambiado, setCambiado] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState('');
  const [guardando, setGuardando] = useState(false);
  const enDolares = grupo.moneda !== 'CLP';

  const usadas = new Set(filas.map((f) => f.empresaId).filter(Boolean));
  const libres = (disponibles.data ?? []).filter((e) => !usadas.has(e.empresaId) && e.empresaId !== grupo.matriz.empresaId);

  const cambiar = (clave: string, p: Partial<MiembroForm>) => {
    setFilas((fs) => fs.map((f) => (f.clave === clave ? { ...f, ...p } : f)));
    setCambiado(true);
    setExito('');
  };
  const agregar = () => {
    setFilas((fs) => [
      ...fs,
      { clave: `nueva-${Date.now()}`, empresaId: '', nombre: '', rut: '', accesible: true, tipo: 'filial', participacion: '100', desde: hoy(), cuenta: null, tipoCambio: '' },
    ]);
    setCambiado(true);
    setExito('');
  };
  const quitar = (clave: string) => {
    setFilas((fs) => fs.filter((f) => f.clave !== clave));
    setCambiado(true);
    setExito('');
  };
  const descartar = () => {
    setFilas(grupo.lista.map(aForm));
    setCambiado(false);
    setError('');
  };

  /** Valida la lista y arma el cuerpo; devuelve un texto si hay un error. */
  const armar = (): CuerpoMiembro[] | string => {
    if (filas.length > MAXIMO_MIEMBROS) return `Un grupo admite hasta ${MAXIMO_MIEMBROS} empresas además de la matriz`;
    const cuerpo: CuerpoMiembro[] = [];
    for (const [i, f] of filas.entries()) {
      const quien = f.nombre || `la fila ${i + 1}`;
      if (!f.empresaId) return `Elige la empresa de la fila ${i + 1}`;
      const p = leerDecimalMoneda(f.participacion.replace('%', ''));
      if (!Number.isFinite(p) || p <= 0 || p > 100) return `La participación en ${quien} debe ser mayor que 0 y hasta 100 %`;
      if (f.tipo === 'filial' && p <= 50) return `${quien}: una filial debe tener más del 50 % (si es menos, es una asociada)`;
      if (f.tipo === 'asociada' && (p < 20 || p > 50)) return `${quien}: una asociada debe tener entre 20 % y 50 %`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.desde)) return `Indica desde cuándo ${quien} es parte del grupo`;
      let tipoCambioHistorico: number | null = null;
      if (enDolares && f.tipoCambio.trim()) {
        const tc = leerDecimalMoneda(f.tipoCambio);
        if (!Number.isFinite(tc) || tc <= 0) return `Revisa el tipo de cambio histórico de ${quien}`;
        tipoCambioHistorico = tc;
      }
      cuerpo.push({
        empresaId: f.empresaId,
        tipo: f.tipo,
        participacion: Math.round(p * 10_000) / 10_000,
        desde: f.desde,
        cuentaInversionId: f.cuenta?.id ?? null,
        tipoCambioHistorico: enDolares ? tipoCambioHistorico : null,
      });
    }
    return cuerpo;
  };

  const guardar = async () => {
    const cuerpo = armar();
    if (typeof cuerpo === 'string') return setError(cuerpo);
    setError('');
    setExito('');
    setGuardando(true);
    try {
      const { data } = await api.put<Grupo>(`/consolidacion/grupos/${grupo.id}/miembros`, cuerpo);
      if (data && Array.isArray(data.lista)) {
        qc.setQueryData(['consolidacion', 'grupo', grupo.id], data);
        setFilas(data.lista.map(aForm));
      }
      await qc.invalidateQueries({ queryKey: ['consolidacion'] });
      setCambiado(false);
      setExito('Se guardaron las empresas del grupo.');
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <>
      <Aviso tipo="info">
        Las filiales (más del 50 %) se suman línea a línea y su parte de otros dueños va a participaciones no controladoras. Las asociadas (20 % a 50 %) se
        valorizan por el método de la participación. La cuenta de inversión es la cuenta de activo de {grupo.matriz.nombre} donde está registrada la inversión
        en esa empresa: se elimina contra su patrimonio.
        {enDolares && ` El tipo de cambio histórico (pesos por ${grupo.moneda}) convierte el capital de esa empresa; si se deja vacío, se usa el de la fecha de ingreso.`}
      </Aviso>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {exito && <Aviso tipo="exito">{exito}</Aviso>}
      {disponibles.error && <Aviso tipo="error">No se pudieron cargar tus empresas: {mensajeError(disponibles.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        <div className="tabla-desplazable sin-marco">
          <table className="tabla compacta">
            <thead>
              <tr>
                <th scope="col">Empresa</th>
                <th scope="col">Tipo</th>
                <th scope="col" className="numero">Participación</th>
                <th scope="col">Desde</th>
                <th scope="col">Cuenta de inversión en la matriz</th>
                {enDolares && <th scope="col" className="numero">Tipo de cambio histórico</th>}
                {gestionar && <th scope="col"><span className="visualmente-oculto">Quitar</span></th>}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>{grupo.matriz.nombre}</strong> <span className="tenue chico">{rutVisible(grupo.matriz.rut)}</span>
                </td>
                <td><span className="insignia neutra">Matriz</span></td>
                <td className="numero">—</td>
                <td className="tenue">—</td>
                <td className="tenue">—</td>
                {enDolares && <td className="numero tenue">—</td>}
                {gestionar && <td />}
              </tr>
              {filas.map((f) =>
                gestionar ? (
                  <tr key={f.clave}>
                    <td>
                      {f.empresaId && f.nombre ? (
                        <>
                          <strong>{f.nombre}</strong> <span className="tenue chico">{rutVisible(f.rut)}</span>
                          {!f.accesible && <div><span className="insignia peligro">Sin acceso</span></div>}
                        </>
                      ) : (
                        <select
                          aria-label="Empresa"
                          value={f.empresaId}
                          onChange={(e) => {
                            const em = libres.find((x) => x.empresaId === e.target.value);
                            if (em) cambiar(f.clave, { empresaId: em.empresaId, nombre: em.nombre, rut: em.rut });
                          }}
                        >
                          <option value="">{disponibles.isLoading ? 'Cargando…' : libres.length ? 'Elige la empresa…' : 'No hay más empresas disponibles'}</option>
                          {libres.map((e) => <option key={e.empresaId} value={e.empresaId}>{e.nombre} · {rutVisible(e.rut)}</option>)}
                        </select>
                      )}
                    </td>
                    <td>
                      <select
                        aria-label={`Tipo de ${f.nombre || 'la empresa'}`}
                        value={f.tipo}
                        onChange={(e) => {
                          const tipo = e.target.value as Miembro['tipo'];
                          cambiar(f.clave, { tipo, participacion: tipo === 'asociada' && f.participacion === '100' ? '30' : f.participacion });
                        }}
                        title={TIPOS_MIEMBRO.find((t) => t.valor === f.tipo)?.ayuda}
                      >
                        {TIPOS_MIEMBRO.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
                      </select>
                    </td>
                    <td className="numero">
                      <input
                        aria-label={`Participación en ${f.nombre || 'la empresa'} (%)`}
                        inputMode="decimal"
                        className="numero"
                        size={7}
                        value={f.participacion}
                        onChange={(e) => cambiar(f.clave, { participacion: e.target.value })}
                      />{' '}
                      %
                    </td>
                    <td>
                      <input type="date" aria-label={`Desde cuándo ${f.nombre || 'la empresa'} es parte del grupo`} value={f.desde} max={hoy()} onChange={(e) => cambiar(f.clave, { desde: e.target.value })} />
                    </td>
                    <td>
                      <SelectorCuenta
                        etiqueta={`Cuenta de inversión en ${f.nombre || 'la empresa'}`}
                        ocultarEtiqueta
                        valor={f.cuenta}
                        alCambiar={(c) => cambiar(f.clave, { cuenta: c })}
                        admite={esActivo}
                      />
                    </td>
                    {enDolares && (
                      <td className="numero">
                        <input
                          aria-label={`Tipo de cambio histórico de ${f.nombre || 'la empresa'}`}
                          inputMode="decimal"
                          className="numero"
                          size={9}
                          placeholder="Opcional"
                          value={f.tipoCambio}
                          onChange={(e) => cambiar(f.clave, { tipoCambio: e.target.value })}
                        />
                      </td>
                    )}
                    <td>
                      <button type="button" className="boton fantasma chico" onClick={() => quitar(f.clave)} aria-label={`Quitar ${f.nombre || 'la fila'} del grupo`}>Quitar</button>
                    </td>
                  </tr>
                ) : (
                  <FilaLectura key={f.clave} f={f} enDolares={enDolares} />
                ),
              )}
            </tbody>
          </table>
        </div>
        {filas.length === 0 && <p className="vacio tenue">El grupo solo tiene a la matriz{gestionar ? ': agrega sus filiales y asociadas.' : '.'}</p>}
      </section>

      {gestionar && (
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={agregar} disabled={filas.length >= MAXIMO_MIEMBROS || guardando}>
            <IconoMas tam={16} /> Agregar empresa
          </button>
          <div className="espaciador" />
          {cambiado && <button type="button" className="boton fantasma" onClick={descartar} disabled={guardando}>Descartar cambios</button>}
          <button type="button" className="boton primario" onClick={guardar} disabled={!cambiado || guardando}>{guardando ? 'Guardando…' : 'Guardar las empresas'}</button>
        </div>
      )}
      {gestionar && (
        <p className="tenue chico">
          Solo aparecen las empresas donde tienes el permiso Ver consolidación. Si falta una, pide ese permiso en esa empresa.
        </p>
      )}
    </>
  );
}

function FilaLectura({ f, enDolares }: { f: MiembroForm; enDolares: boolean }) {
  const tc = f.tipoCambio ? leerDecimalMoneda(f.tipoCambio) : NaN;
  return (
    <tr>
      <td>
        <strong>{f.nombre}</strong> <span className="tenue chico">{rutVisible(f.rut)}</span>
        {!f.accesible && <div><span className="insignia peligro">Sin acceso</span></div>}
      </td>
      <td>{TIPOS_MIEMBRO.find((t) => t.valor === f.tipo)?.texto ?? f.tipo}</td>
      <td className="numero">{porcentaje(leerDecimalMoneda(f.participacion))}</td>
      <td>{fechaDia(f.desde)}</td>
      <td>{f.cuenta ? <><span className="codigo-cuenta">{f.cuenta.codigo}</span> {f.cuenta.nombre}</> : <span className="tenue">Sin cuenta</span>}</td>
      {enDolares && <td className="numero">{Number.isFinite(tc) ? textoTipoCambio(tc) : <span className="tenue">El de la fecha de ingreso</span>}</td>}
    </tr>
  );
}
