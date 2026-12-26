import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { plural } from '../../formato';
import { normalizar } from './comun';
import {
  ESTADOS_EEFF,
  nombreSeccion,
  nombreTipoCuenta,
  type CuentaMapeo,
  type EstadoEeff,
  type LineaAsignada,
  type LineaEeff,
  type RespuestaMapeo,
} from './tipos';

type Filtro = '' | 'situacion' | 'resultados';

/** Las líneas de un estado, agrupadas por sección y en orden, sin las calculadas (que no reciben cuentas). */
function agruparLineas(lineas: LineaEeff[], estado: EstadoEeff) {
  const propias = lineas.filter((l) => l.estado === estado && !l.calculada).sort((a, b) => a.orden - b.orden);
  const secciones: { seccion: string; lineas: LineaEeff[] }[] = [];
  for (const l of propias) {
    const ultima = secciones[secciones.length - 1];
    if (ultima && ultima.seccion === l.seccion) ultima.lineas.push(l);
    else secciones.push({ seccion: l.seccion, lineas: [l] });
  }
  return secciones;
}

/**
 * Mapeo de las cuentas a las líneas de los estados financieros. Cada cuenta tiene una línea por defecto según su
 * código; aquí se puede llevar a otra, y volver a la por defecto.
 */
export default function Mapeo() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const editable = puede('contabilidad.politicas');
  const consulta = useQuery({
    queryKey: ['contabilidad', 'mapeo-eeff'],
    queryFn: async () => (await api.get<RespuestaMapeo>('/contabilidad/mapeo-eeff')).data,
  });
  const [texto, setTexto] = useState('');
  const [filtro, setFiltro] = useState<Filtro>('');
  const [soloPersonalizadas, setSoloPersonalizadas] = useState(false);
  const [guardando, setGuardando] = useState<string | null>(null);
  const [error, setError] = useState('');
  const d = consulta.data;

  const grupos = useMemo(() => {
    const r = {} as Record<EstadoEeff, ReturnType<typeof agruparLineas>>;
    for (const e of ESTADOS_EEFF) r[e.valor] = agruparLineas(d?.lineas ?? [], e.valor);
    return r;
  }, [d]);
  const nombreLinea = useMemo(() => new Map((d?.lineas ?? []).map((l) => [`${l.estado}:${l.codigo}`, l.nombre])), [d]);

  const cuentas = useMemo(() => {
    const q = normalizar(texto.trim());
    return (d?.cuentas ?? []).filter((c) => {
      if (filtro === 'situacion' && !c.situacion) return false;
      if (filtro === 'resultados' && !c.funcion && !c.naturaleza) return false;
      if (soloPersonalizadas && !c.situacion?.personalizada && !c.funcion?.personalizada && !c.naturaleza?.personalizada) return false;
      return !q || c.codigo.startsWith(q) || normalizar(c.nombre).includes(q);
    });
  }, [d, texto, filtro, soloPersonalizadas]);

  const guardar = async (c: CuentaMapeo, estado: EstadoEeff, linea: string | null) => {
    const campo = ESTADOS_EEFF.find((e) => e.valor === estado)!.campo;
    setError('');
    setGuardando(`${c.id}:${estado}`);
    try {
      await api.put(`/contabilidad/mapeo-eeff/${c.id}`, { [campo]: linea });
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'mapeo-eeff'] });
      await qc.invalidateQueries({ queryKey: ['contabilidad', 'estados'] });
    } catch (e) {
      setError(`${c.codigo} ${c.nombre}: ${mensajeError(e)}`);
    } finally {
      setGuardando(null);
    }
  };

  const columnas = ESTADOS_EEFF.filter((e) => filtro === '' || (filtro === 'situacion' ? e.valor === 'situacion' : e.valor !== 'situacion'));

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado">
        <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/estados">Estados financieros</Link></p>
        <h1>Mapeo a estados financieros</h1>
        <p className="tenue">
          En qué línea de cada estado aparece cada cuenta. Las cuentas nuevas toman una línea por defecto según su código; cámbiala solo si tu contador lo indica.
        </p>
      </header>

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por código o nombre…" aria-label="Buscar cuentas" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <select aria-label="Estado financiero" value={filtro} onChange={(e) => setFiltro(e.target.value as Filtro)}>
          <option value="">Todos los estados</option>
          <option value="situacion">Situación financiera</option>
          <option value="resultados">Estado de resultados</option>
        </select>
        <label className="casilla">
          <input type="checkbox" checked={soloPersonalizadas} onChange={(e) => setSoloPersonalizadas(e.target.checked)} />
          <span>Solo personalizadas</span>
        </label>
      </section>

      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}
      {error && <Aviso tipo="error">{error}</Aviso>}
      {!editable && d && <p className="tenue chico">Solo quien tiene el permiso de políticas contables puede cambiar el mapeo.</p>}

      <section className="tarjeta sin-relleno">
        {!d ? (
          <p className="cargando tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
        ) : cuentas.length === 0 ? (
          <p className="vacio tenue">{d.cuentas.length ? 'Ninguna cuenta coincide con los filtros.' : 'No hay cuentas imputables.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta tabla-mapeo">
              <thead>
                <tr>
                  <th scope="col">Cuenta</th>
                  <th scope="col" className="numero">Saldo IFRS</th>
                  {columnas.map((e) => <th scope="col" key={e.valor}>{e.texto}</th>)}
                </tr>
              </thead>
              <tbody>
                {cuentas.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="codigo-cuenta">{c.codigo}</span> {c.nombre}
                      <div className="tenue chico">{nombreTipoCuenta(c.tipo)}</div>
                    </td>
                    <td className="numero">{formatearPesos(c.saldoIfrs)}</td>
                    {columnas.map((e) => (
                      <td key={e.valor} className="celda-mapeo">
                        <CeldaLinea
                          cuenta={c}
                          estado={e.valor}
                          textoEstado={e.texto}
                          asignada={c[e.valor]}
                          grupos={grupos[e.valor]}
                          nombre={(codigo) => nombreLinea.get(`${e.valor}:${codigo}`) ?? codigo}
                          editable={editable}
                          ocupado={guardando === `${c.id}:${e.valor}`}
                          alCambiar={(linea) => guardar(c, e.valor, linea)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {d && <p className="tenue chico">{plural(cuentas.length, 'cuenta', 'cuentas')} de {d.cuentas.length}.</p>}
    </div>
  );
}

function CeldaLinea({
  cuenta,
  estado,
  textoEstado,
  asignada,
  grupos,
  nombre,
  editable,
  ocupado,
  alCambiar,
}: {
  cuenta: CuentaMapeo;
  estado: EstadoEeff;
  textoEstado: string;
  asignada: LineaAsignada | null;
  grupos: { seccion: string; lineas: LineaEeff[] }[];
  nombre(codigo: string): string;
  editable: boolean;
  ocupado: boolean;
  alCambiar(linea: string | null): void;
}) {
  if (!asignada) return <span className="tenue">—</span>;
  const etiqueta = `${textoEstado}: ${cuenta.codigo} ${cuenta.nombre}`;
  return (
    <div className="linea-mapeo">
      {editable ? (
        <select
          aria-label={etiqueta}
          value={asignada.linea}
          disabled={ocupado}
          onChange={(e) => e.target.value !== asignada.linea && alCambiar(e.target.value)}
          data-estado={estado}
        >
          {grupos.map((g) => (
            <optgroup key={g.seccion} label={nombreSeccion(g.seccion)}>
              {g.lineas.map((l) => <option key={l.codigo} value={l.codigo}>{l.nombre}</option>)}
            </optgroup>
          ))}
        </select>
      ) : (
        <span>{nombre(asignada.linea)}</span>
      )}
      <div className="chico">
        {asignada.personalizada ? (
          <>
            <span className="insignia practica">Personalizada</span>
            {editable && (
              <button type="button" className="boton fantasma chico" onClick={() => alCambiar(null)} disabled={ocupado} aria-label={`Volver a la línea por defecto en ${etiqueta}`}>
                Usar la por defecto
              </button>
            )}
          </>
        ) : (
          <span className="tenue">Por defecto</span>
        )}
        {ocupado && <span className="tenue"> · guardando…</span>}
      </div>
    </div>
  );
}
