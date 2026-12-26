import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, erroresDeCampos, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { useConfirmar } from '../../componentes/Confirmar';
import { IconoMas } from '../../componentes/Iconos';
import Modal from '../../componentes/Modal';
import { normalizar, textoCuenta, useCuentas } from './comun';
import { AUXILIARES, nombreTipoCuenta, TIPOS_CUENTA, type Cuenta, type TipoAuxiliar, type TipoCuenta } from './tipos';

type Edicion = { cuenta: Cuenta } | { padre: Cuenta | null };

/** Plan de cuentas en árbol: grupos (no imputables) y cuentas de detalle, que son las que reciben movimientos. */
export default function Cuentas() {
  const { puede } = useAuth();
  const editable = puede('contabilidad.configurar');
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const [todas, setTodas] = useState(false);
  const [texto, setTexto] = useState('');
  const [buscar, setBuscar] = useState('');
  const [editando, setEditando] = useState<Edicion | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(normalizar(texto.trim())), 200);
    return () => clearTimeout(espera);
  }, [texto]);
  const cuentas = useCuentas(todas);

  // Al buscar se muestran las cuentas que coinciden y sus grupos, para no perder el contexto del árbol.
  const visibles = useMemo(() => {
    const lista = cuentas.data ?? [];
    if (!buscar) return lista;
    const porId = new Map(lista.map((c) => [c.id, c]));
    const mostrar = new Set<string>();
    for (const c of lista) {
      if (!c.codigo.startsWith(buscar) && !normalizar(c.nombre).includes(buscar)) continue;
      let actual: Cuenta | undefined = c;
      while (actual && !mostrar.has(actual.id)) {
        mostrar.add(actual.id);
        actual = actual.padreId ? porId.get(actual.padreId) : undefined;
      }
    }
    return lista.filter((c) => mostrar.has(c.id));
  }, [cuentas.data, buscar]);

  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['contabilidad', 'cuentas'] });
  };
  const alternar = async (c: Cuenta) => {
    if (c.activa) {
      const seguir = await confirmar({ titulo: `¿Desactivar ${textoCuenta(c)}?`, detalle: 'No se podrá usar en asientos nuevos; sus movimientos se mantienen.', accion: 'Desactivar cuenta', peligro: true });
      if (!seguir) return;
    }
    setError('');
    try {
      await api.patch(`/contabilidad/cuentas/${c.id}`, { activa: !c.activa });
      await refrescar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link></p>
          <h1>Plan de cuentas</h1>
          <p className="tenue">Los grupos ordenan el plan; solo las cuentas de detalle (imputables) reciben movimientos.</p>
        </div>
        {editable && <button className="boton primario" onClick={() => setEditando({ padre: null })}><IconoMas tam={16} /> Nueva cuenta</button>}
      </header>
      {(error || cuentas.error) && <Aviso tipo="error">{error || mensajeError(cuentas.error)}</Aviso>}

      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por código o nombre…" aria-label="Buscar cuentas" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label className="casilla"><input type="checkbox" checked={todas} onChange={(e) => setTodas(e.target.checked)} /> <span>Incluir inactivas</span></label>
      </section>

      <section className="tarjeta sin-relleno">
        {cuentas.data && visibles.length === 0 ? (
          <p className="vacio tenue">{buscar ? 'Ninguna cuenta coincide.' : 'El plan de cuentas está vacío.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta arbol-cuentas">
              <thead>
                <tr><th scope="col">Cuenta</th><th scope="col" className="solo-escritorio">Tipo</th><th /></tr>
              </thead>
              <tbody>
                {visibles.map((c) => (
                  <tr key={c.id} className={`${c.imputable ? 'cuenta-detalle' : 'cuenta-grupo'}${c.activa ? '' : ' inactiva'}`}>
                    <td style={{ paddingLeft: 16 + Math.max(c.nivel - 1, 0) * 20 }}>
                      <span className="codigo-cuenta">{c.codigo}</span> {c.imputable ? c.nombre : <strong>{c.nombre}</strong>}
                      {!c.activa && <> <span className="insignia neutra">Inactiva</span></>}
                      {c.exigeAuxiliar && <> <span className="insignia neutra">Por {AUXILIARES[c.exigeAuxiliar].toLowerCase()}</span></>}
                      {c.exigeCentroCosto && <> <span className="insignia neutra">Con centro de costo</span></>}
                    </td>
                    <td className="solo-escritorio tenue">{nombreTipoCuenta(c.tipo)}</td>
                    <td className="numero">
                      <div className="acciones-fila">
                        {c.imputable && <Link to={`/contabilidad/mayor?cuentaId=${c.id}`} className="boton fantasma chico" aria-label={`Mayor de ${textoCuenta(c)}`}>Mayor</Link>}
                        {editable && !c.imputable && c.activa && (
                          <button className="boton fantasma chico" onClick={() => setEditando({ padre: c })} aria-label={`Agregar una cuenta en ${textoCuenta(c)}`}>+ Cuenta</button>
                        )}
                        {editable && <button className="boton fantasma chico" onClick={() => setEditando({ cuenta: c })} aria-label={`Editar ${textoCuenta(c)}`}>Editar</button>}
                        {editable && (
                          <button className="boton fantasma chico" onClick={() => alternar(c)} aria-label={`${c.activa ? 'Desactivar' : 'Activar'} ${textoCuenta(c)}`}>
                            {c.activa ? 'Desactivar' : 'Activar'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editando && (
        <FormCuenta
          edicion={editando}
          grupos={(cuentas.data ?? []).filter((c) => !c.imputable && c.activa)}
          alCerrar={() => setEditando(null)}
          alGuardar={async () => { setEditando(null); await refrescar(); }}
        />
      )}
    </div>
  );
}

/** Siguiente código libre bajo un grupo: '1.1.01' con hijas '1.1.01.001' y '1.1.01.002' → '1.1.01.003'. */
function codigoSugerido(padre: Cuenta | null, todas: Cuenta[]): string {
  if (!padre) return '';
  const hijas = todas.filter((c) => c.padreId === padre.id).map((c) => c.codigo);
  if (!hijas.length) return `${padre.codigo}.`;
  const ultima = hijas.sort().at(-1)!;
  const partes = ultima.split('.');
  const fin = partes.pop()!;
  if (!/^\d+$/.test(fin)) return `${padre.codigo}.`;
  return [...partes, String(Number(fin) + 1).padStart(fin.length, '0')].join('.');
}

function FormCuenta({ edicion, grupos, alCerrar, alGuardar }: { edicion: Edicion; grupos: Cuenta[]; alCerrar(): void; alGuardar(): Promise<void> }) {
  const todas = useCuentas(true).data ?? grupos;
  const cuenta = 'cuenta' in edicion ? edicion.cuenta : null;
  const padreInicial = 'padre' in edicion ? edicion.padre : null;
  const [f, setF] = useState({
    codigo: cuenta?.codigo ?? codigoSugerido(padreInicial, todas),
    nombre: cuenta?.nombre ?? '',
    tipo: (cuenta?.tipo ?? padreInicial?.tipo ?? 'activo') as TipoCuenta,
    padreId: cuenta?.padreId ?? padreInicial?.id ?? '',
    imputable: cuenta?.imputable ?? true,
    exigeAuxiliar: (cuenta?.exigeAuxiliar ?? '') as TipoAuxiliar | '',
    exigeCentroCosto: cuenta?.exigeCentroCosto ?? false,
  });
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const cambiar = (p: Partial<typeof f>) => setF({ ...f, ...p });

  const elegirPadre = (padreId: string) => {
    const padre = grupos.find((g) => g.id === padreId) ?? null;
    cambiar({ padreId, ...(padre ? { tipo: padre.tipo, codigo: codigoSugerido(padre, todas) } : {}) });
  };

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setErrores({});
    setError('');
    setEnviando(true);
    try {
      if (cuenta) {
        await api.patch(`/contabilidad/cuentas/${cuenta.id}`, {
          nombre: f.nombre.trim(),
          ...(cuenta.conMovimientos || f.codigo.trim() === cuenta.codigo ? {} : { codigo: f.codigo.trim() }),
          exigeAuxiliar: f.exigeAuxiliar || null,
          exigeCentroCosto: f.exigeCentroCosto,
        });
      } else {
        await api.post('/contabilidad/cuentas', {
          codigo: f.codigo.trim(),
          nombre: f.nombre.trim(),
          tipo: f.tipo,
          padreId: f.padreId || undefined,
          imputable: f.imputable,
          exigeAuxiliar: f.imputable && f.exigeAuxiliar ? f.exigeAuxiliar : undefined,
          exigeCentroCosto: f.imputable ? f.exigeCentroCosto : undefined,
        });
      }
      await alGuardar();
    } catch (err) {
      setErrores(erroresDeCampos(err));
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  const padre = grupos.find((g) => g.id === f.padreId);
  return (
    <Modal titulo={cuenta ? `Editar ${textoCuenta(cuenta)}` : 'Nueva cuenta'} alCerrar={alCerrar}>
      <form className="formulario" onSubmit={guardar}>
        {!cuenta && (
          <label className="campo">
            <span className="etiqueta">Dentro del grupo</span>
            <select value={f.padreId} onChange={(e) => elegirPadre(e.target.value)}>
              <option value="">Ninguno (primer nivel)</option>
              {grupos.map((g) => <option key={g.id} value={g.id}>{' '.repeat(Math.max(g.nivel - 1, 0) * 3)}{g.codigo} {g.nombre}</option>)}
            </select>
          </label>
        )}
        <div className="rejilla-2">
          <Campo
            etiqueta="Código"
            valor={f.codigo}
            alCambiar={(codigo) => cambiar({ codigo })}
            required
            maxLength={20}
            pattern="[0-9A-Za-z.]+"
            placeholder="1.1.01.001"
            disabled={!!cuenta?.conMovimientos}
            error={errores.codigo}
            ayuda={cuenta?.conMovimientos ? 'Tiene movimientos: el código ya no se puede cambiar.' : padre ? `Empieza con ${padre.codigo}.` : undefined}
          />
          {cuenta ? (
            <div className="campo"><span className="etiqueta">Tipo</span><strong className="valor-fijo">{nombreTipoCuenta(f.tipo)}</strong></div>
          ) : (
            <label className="campo">
              <span className="etiqueta">Tipo</span>
              <select value={f.tipo} onChange={(e) => cambiar({ tipo: e.target.value as TipoCuenta })} disabled={!!padre}>
                {TIPOS_CUENTA.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
              </select>
              {padre && <small className="campo-ayuda">El mismo de su grupo.</small>}
            </label>
          )}
        </div>
        <Campo etiqueta="Nombre" valor={f.nombre} alCambiar={(nombre) => cambiar({ nombre })} required minLength={2} maxLength={100} error={errores.nombre} />
        {cuenta ? (
          <p className="tenue chico">{cuenta.imputable ? 'Cuenta de detalle: recibe movimientos.' : 'Grupo: ordena el plan y no recibe movimientos.'}</p>
        ) : (
          <label className="casilla">
            <input type="checkbox" checked={f.imputable} onChange={(e) => cambiar({ imputable: e.target.checked })} />
            <span>Recibe movimientos<small className="tenue"> (desmárcalo si es un grupo que agrupa otras cuentas)</small></span>
          </label>
        )}
        {f.imputable && (
          <div className="rejilla-2">
            <label className="campo">
              <span className="etiqueta">Detalle por auxiliar</span>
              <select value={f.exigeAuxiliar} onChange={(e) => cambiar({ exigeAuxiliar: e.target.value as TipoAuxiliar | '' })}>
                <option value="">No</option>
                <option value="cliente">Por cliente</option>
                <option value="proveedor">Por proveedor</option>
                <option value="banco">Por banco</option>
              </select>
              <small className="campo-ayuda">Cada línea deberá indicar a quién corresponde.</small>
            </label>
            <label className="casilla">
              <input type="checkbox" checked={f.exigeCentroCosto} onChange={(e) => cambiar({ exigeCentroCosto: e.target.checked })} />
              <span>Exige centro de costo</span>
            </label>
          </div>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{cuenta ? 'Guardar' : 'Crear cuenta'}</button>
        </div>
      </form>
    </Modal>
  );
}
