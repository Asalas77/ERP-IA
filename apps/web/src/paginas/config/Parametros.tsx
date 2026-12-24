import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type ClaveParametro, CLAVES_PARAMETROS, errorParametro, PARAMETROS, PARAMETROS_INICIALES } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { plural } from '../../formato';
import { useParametros } from '../../parametros';

const escribir = (n: number) => n.toLocaleString('es-CL', { useGrouping: false });
const leer = (t: string) => (t.trim() ? Number(t.trim().replace(',', '.')) : NaN);
const GRUPOS = [...new Set(CLAVES_PARAMETROS.map((c) => PARAMETROS[c].grupo))];

/** Topes, plazos y tolerancias que usa todo el sistema. Las tasas de impuestos están en Impuestos › Configuración. */
export default function ConfigParametros() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const actuales = useParametros();
  // Solo lo que se está cambiando: lo demás sigue a lo guardado.
  const [cambios, setCambios] = useState<Partial<Record<ClaveParametro, string>>>({});
  const [errores, setErrores] = useState<Partial<Record<ClaveParametro, string>>>({});
  const [mensaje, setMensaje] = useState<{ tipo: 'exito' | 'error'; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const editable = puede('configuracion.editar');
  const pendientes = (Object.keys(cambios) as ClaveParametro[]).filter((c) => leer(cambios[c]!) !== actuales[c]);

  const cambiar = (clave: ClaveParametro, texto: string) => {
    setCambios((x) => ({ ...x, [clave]: texto }));
    setErrores((x) => ({ ...x, [clave]: undefined }));
    setMensaje(null);
  };
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    const malos = Object.fromEntries(pendientes.map((c) => [c, errorParametro(c, leer(cambios[c]!))]).filter(([, m]) => m));
    setErrores(malos);
    if (Object.keys(malos).length) return setMensaje({ tipo: 'error', texto: 'Revisa los valores marcados' });
    setMensaje(null);
    setEnviando(true);
    try {
      await api.put('/parametros', { valores: Object.fromEntries(pendientes.map((c) => [c, leer(cambios[c]!)])) });
      await qc.invalidateQueries();
      setCambios({});
      setMensaje({ tipo: 'exito', texto: 'Cambios guardados. Valen desde ahora' });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Parámetros</h1>
        <p className="tenue">Los plazos, topes y tolerancias con que trabaja tu empresa. Las tasas de impuestos se cambian en Impuestos › Configuración.</p>
      </header>
      <form className="formulario" onSubmit={guardar}>
        {GRUPOS.map((grupo) => (
          <section className="tarjeta" key={grupo}>
            <h2>{grupo}</h2>
            <div className="rejilla-2">
              {CLAVES_PARAMETROS.filter((c) => PARAMETROS[c].grupo === grupo).map((c) => {
                const p = PARAMETROS[c];
                const valor = cambios[c] ?? escribir(actuales[c]);
                const distinto = leer(valor) !== PARAMETROS_INICIALES[c];
                return (
                  <Campo
                    key={c}
                    etiqueta={`${p.nombre} (${p.unidad})`}
                    inputMode={p.decimales ? 'decimal' : 'numeric'}
                    valor={valor}
                    alCambiar={(v) => cambiar(c, v)}
                    error={errores[c]}
                    ayuda={`${p.ayuda}.${distinto ? ` Valor inicial: ${escribir(p.inicial)}.` : ''}`}
                    disabled={!editable}
                    required
                  />
                );
              })}
            </div>
          </section>
        ))}
        {mensaje && <Aviso tipo={mensaje.tipo}>{mensaje.texto}</Aviso>}
        {editable && (
          <div className="acciones">
            {pendientes.length > 0 && <button type="button" className="boton secundario" onClick={() => { setCambios({}); setErrores({}); setMensaje(null); }}>Descartar</button>}
            <button className="boton primario" disabled={enviando || !pendientes.length}>
              {enviando ? 'Guardando…' : pendientes.length ? `Guardar ${plural(pendientes.length, 'cambio', 'cambios')}` : 'Sin cambios'}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
