import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { fechaDia } from '../../formato';
import { SelectorCuenta } from '../contabilidad/comun';
import { leerMonto, type CuentaCorta } from '../contabilidad/tipos';
import Modal from '../../componentes/Modal';
import { AdvertenciasIfrs, monto, NIVELES_VALOR_RAZONABLE, nombreTipoInversion, TIPOS_INVERSION } from './comun';
import type { Inversion, InversionResumen } from './tipos';

/**
 * Inversiones a valor razonable (NIIF 13 y 9; secciones 11 y 12): acciones, fondos mutuos, depósitos y bonos que ya
 * están registrados al costo en una cuenta de activo. Cada valorización lleva la diferencia al libro IFRS, contra
 * resultado o contra otros resultados integrales.
 */
export default function Inversiones() {
  const { puede } = useAuth();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const editable = puede('contabilidad.ajustes');
  const [nueva, setNueva] = useState(false);
  const [verVendidas, setVerVendidas] = useState(false);
  const consulta = useQuery({
    queryKey: ['ifrs', 'inversiones'],
    queryFn: async () => (await api.get<InversionResumen[]>('/inversiones')).data,
  });
  const todas = consulta.data ?? [];
  const lista = todas.filter((i) => verVendidas || i.estado === 'vigente');

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/contabilidad">Contabilidad</Link><Link to="/contabilidad/notas">Notas</Link></p>
          <h1>Inversiones a valor razonable</h1>
          <p className="tenue">
            Las inversiones se registran al costo con su compra; aquí se valorizan a valor razonable en el libro IFRS. La jerarquía (nivel 1, 2 o 3) sale en la nota de valor razonable.
          </p>
        </div>
        {editable && (
          <div className="acciones-linea">
            <button className="boton primario" onClick={() => setNueva(true)}>Nueva inversión</button>
          </div>
        )}
      </header>

      <AdvertenciasIfrs nota="La valorización a valor razonable y su clasificación (resultado u otros resultados integrales) son una propuesta: revísalas con tu contador." />
      {consulta.error && <Aviso tipo="error">{mensajeError(consulta.error)}</Aviso>}

      {consulta.data && todas.some((i) => i.estado === 'vendida') && (
        <section className="tarjeta filtros">
          <label className="casilla">
            <input type="checkbox" checked={verVendidas} onChange={(e) => setVerVendidas(e.target.checked)} />
            <span>Mostrar vendidas</span>
          </label>
        </section>
      )}

      <section className="tarjeta sin-relleno">
        {!consulta.data ? (
          <p className="cargando tenue">{consulta.isLoading ? 'Cargando…' : ''}</p>
        ) : lista.length === 0 ? (
          <p className="vacio tenue">{todas.length ? 'No hay inversiones vigentes.' : 'Aún no hay inversiones a valor razonable.'}</p>
        ) : (
          <div className="tabla-desplazable sin-marco">
            <table className="tabla compacta">
              <thead>
                <tr>
                  <th scope="col">Inversión</th><th scope="col">Cuenta</th><th scope="col">Cambios en</th><th scope="col">Nivel</th><th scope="col" className="numero">Costo</th><th scope="col" className="numero">Valor libros</th>
                  <th scope="col" className="numero">Último valor razonable</th><th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((i) => (
                  <tr key={i.id} className={`fila-enlace${i.estado === 'vendida' ? ' inactiva' : ''}`} onClick={() => navegar(`/contabilidad/inversiones/${i.id}`)}>
                    <td>
                      <Link to={`/contabilidad/inversiones/${i.id}`} onClick={(e) => e.stopPropagation()}>{i.nombre}</Link>
                      <div className="tenue chico">{nombreTipoInversion(i.tipo)}</div>
                    </td>
                    <td><span className="codigo-cuenta">{i.cuenta.codigo}</span> {i.cuenta.nombre}</td>
                    <td>{i.cambiosEn === 'ori' ? 'Otros resultados integrales' : 'Resultado'}</td>
                    <td>Nivel {i.nivel}</td>
                    <td className="numero">{monto(i.costo)}</td>
                    <td className="numero">{monto(i.valorLibros)}</td>
                    <td className="numero">
                      {i.ultimaValorizacion ? <>{monto(i.ultimaValorizacion.valorRazonable)}<div className="tenue chico">{fechaDia(i.ultimaValorizacion.fecha)}</div></> : <span className="tenue">Sin valorizar</span>}
                    </td>
                    <td><span className={`insignia ${i.estado === 'vigente' ? 'exito' : 'neutra'}`}>{i.estado === 'vigente' ? 'Vigente' : 'Vendida'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {nueva && (
        <DialogoNuevaInversion
          alCerrar={() => setNueva(false)}
          alListo={async (i) => {
            await qc.invalidateQueries({ queryKey: ['ifrs', 'inversiones'] });
            navegar(`/contabilidad/inversiones/${i.id}`);
          }}
        />
      )}
    </div>
  );
}

function DialogoNuevaInversion({ alCerrar, alListo }: { alCerrar(): void; alListo(i: Inversion): Promise<void> }) {
  const [nombre, setNombre] = useState('');
  const [tipo, setTipo] = useState<InversionResumen['tipo']>('fondo_mutuo');
  const [cuenta, setCuenta] = useState<CuentaCorta | null>(null);
  const [cambiosEn, setCambiosEn] = useState<InversionResumen['cambiosEn']>('resultado');
  const [nivel, setNivel] = useState<1 | 2 | 3>(1);
  const [tecnica, setTecnica] = useState('');
  const [costo, setCosto] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const cambiarTipo = (t: InversionResumen['tipo']) => {
    setTipo(t);
    if (t !== 'acciones') setCambiosEn('resultado');
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const nCosto = costo.trim() ? leerMonto(costo) : null;
    if (nombre.trim().length < 2) return setError('Escribe el nombre de la inversión');
    if (!cuenta) return setError('Elige la cuenta de activo donde está registrada al costo');
    if (nCosto !== null && (!Number.isFinite(nCosto) || nCosto < 0)) return setError('El costo debe ser un monto en pesos, o vacío');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<Inversion>('/inversiones', {
        nombre: nombre.trim(),
        tipo,
        cuentaId: cuenta.id,
        cambiosEn,
        nivel,
        tecnica: tecnica.trim() || null,
        costo: nCosto,
      });
      await alListo(data);
      alCerrar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva inversión a valor razonable" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={enviar}>
        <div className="rejilla-2">
          <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required minLength={2} maxLength={150} placeholder="Ej.: Fondo mutuo money market serie A" />
          <div className="campo">
            <label htmlFor="inversion-tipo">Tipo</label>
            <select id="inversion-tipo" value={tipo} onChange={(e) => cambiarTipo(e.target.value as InversionResumen['tipo'])}>
              {TIPOS_INVERSION.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
            </select>
          </div>
          <SelectorCuenta etiqueta="Cuenta de activo (al costo)" valor={cuenta} alCambiar={setCuenta} admite={(c) => c.tipo === 'activo'} requerido />
          <Campo
            etiqueta="Costo ($, opcional)"
            valor={costo}
            alCambiar={setCosto}
            inputMode="numeric"
            ayuda="Si la cuenta tiene una sola inversión, el costo es su saldo IFRS. Con varias inversiones en la misma cuenta es obligatorio."
          />
          <div className="campo">
            <label htmlFor="inversion-cambios">Cambios de valor en</label>
            <select id="inversion-cambios" value={cambiosEn} onChange={(e) => setCambiosEn(e.target.value as InversionResumen['cambiosEn'])}>
              <option value="resultado">Resultado (ingresos o costos financieros)</option>
              <option value="ori" disabled={tipo !== 'acciones'}>Otros resultados integrales (solo acciones)</option>
            </select>
          </div>
          <div className="campo">
            <label htmlFor="inversion-nivel">Nivel de la jerarquía</label>
            <select id="inversion-nivel" value={nivel} onChange={(e) => setNivel(Number(e.target.value) as 1 | 2 | 3)}>
              {NIVELES_VALOR_RAZONABLE.map((n) => <option key={n.valor} value={n.valor}>{n.texto}</option>)}
            </select>
            <small className="campo-ayuda">{NIVELES_VALOR_RAZONABLE.find((n) => n.valor === nivel)?.ayuda}</small>
          </div>
        </div>
        <Campo etiqueta="Técnica de valoración" valor={tecnica} alCambiar={setTecnica} maxLength={300} placeholder="Ej.: valor cuota publicado por la administradora" />
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{enviando ? 'Guardando…' : 'Crear inversión'}</button>
        </div>
      </form>
    </Modal>
  );
}
