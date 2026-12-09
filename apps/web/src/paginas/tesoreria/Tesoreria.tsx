import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso, Campo } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { plural } from '../../formato';
import type { Sucursal } from '../../tipos';
import { SelectorCuenta } from '../contabilidad/comun';
import type { CuentaCorta } from '../contabilidad/tipos';
import Modal from '../pos/Modal';
import { aEntero, useCuentasTesoreria } from './comun';
import { BANCOS, nombreBanco, nombreTipoCuenta, TIPOS_CUENTA_TESORERIA, type CuentaTesoreria, type TipoCuentaTesoreria } from './tipos';

/** Resumen de tesorería: una tarjeta por cuenta con sus saldos y lo que falta conciliar. */
export default function Tesoreria() {
  const { puede } = useAuth();
  const cuentas = useCuentasTesoreria();
  const [editando, setEditando] = useState<CuentaTesoreria | 'nueva' | null>(null);
  const qc = useQueryClient();

  return (
    <div className="pagina pagina-ancha">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Tesorería</h1>
          <p className="tenue">Bancos, caja chica e inversiones. El saldo contable sale de la contabilidad; el de cartola, del último extracto bancario importado.</p>
        </div>
        <div className="acciones-linea">
          <Link to="/tesoreria/flujo" className="boton secundario">Flujo de caja</Link>
          {puede('tesoreria.gestionar') && <button className="boton primario" onClick={() => setEditando('nueva')}><IconoMas tam={16} /> Nueva cuenta</button>}
        </div>
      </header>
      {cuentas.error && <Aviso tipo="error">{mensajeError(cuentas.error)}</Aviso>}
      {cuentas.isLoading && <p className="tenue">Cargando…</p>}
      {cuentas.data && cuentas.data.length === 0 && <p className="vacio tenue">Todavía no hay cuentas de tesorería.</p>}

      <div className="tarjetas-tesoreria">
        {cuentas.data?.map((c) => {
          const diferencia = c.saldoCartola !== null ? c.saldoCartola - c.saldoContable : 0;
          return (
            <article key={c.id} className={`tarjeta tarjeta-cuenta${c.activa ? '' : ' inactiva'}`}>
              <div className="tarjeta-encabezado">
                <div>
                  <h2>
                    {c.tipo === 'banco' ? <Link to={`/tesoreria/cuentas/${c.id}`}>{c.nombre}</Link> : c.nombre}
                    {!c.activa && <span className="insignia neutra">Inactiva</span>}
                  </h2>
                  <p className="tenue chico">
                    {nombreTipoCuenta(c.tipo)}{c.banco ? ` · ${nombreBanco(c.banco)}` : ''}{c.numero ? ` · N° ${c.numero}` : ''}
                  </p>
                  <p className="tenue chico"><span className="codigo-cuenta">{c.cuenta.codigo}</span> {c.cuenta.nombre}</p>
                </div>
                {puede('tesoreria.gestionar') && <button className="boton fantasma chico" onClick={() => setEditando(c)}>Editar</button>}
              </div>
              <dl className="saldos-cuenta">
                <dt>Saldo contable</dt>
                <dd className={c.saldoContable < 0 ? 'texto-peligro' : undefined}>{formatearPesos(c.saldoContable)}</dd>
                {c.tipo === 'banco' && (
                  <>
                    <dt>Saldo según cartola</dt>
                    <dd>{c.saldoCartola === null ? <span className="tenue">Sin cartola</span> : formatearPesos(c.saldoCartola)}</dd>
                  </>
                )}
                {c.tipo === 'caja_chica' && (
                  <>
                    <dt>Fondo</dt>
                    <dd>{formatearPesos(c.montoFondo ?? 0)}</dd>
                    <dt>Disponible</dt>
                    <dd><strong>{formatearPesos(c.disponible ?? 0)}</strong></dd>
                  </>
                )}
              </dl>
              {c.tipo === 'banco' && (
                <div className="pie-cuenta">
                  {c.pendientes > 0 ? (
                    <span className="insignia practica">{plural(c.pendientes, 'movimiento por conciliar', 'movimientos por conciliar')}</span>
                  ) : c.saldoCartola !== null ? (
                    <span className="insignia exito">Al día</span>
                  ) : null}
                  {diferencia !== 0 && <span className="tenue chico">Diferencia con la cartola: {formatearPesos(diferencia)}</span>}
                  <span className="espaciador" />
                  <Link to={`/tesoreria/cuentas/${c.id}`} className="boton secundario chico">Ver movimientos</Link>
                </div>
              )}
              {c.tipo === 'caja_chica' && (
                <div className="pie-cuenta">
                  <span className="espaciador" />
                  <Link to="/tesoreria/rendiciones" className="boton secundario chico">Rendiciones</Link>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {editando && (
        <FormCuenta
          cuenta={editando === 'nueva' ? undefined : editando}
          alCerrar={() => setEditando(null)}
          alGuardar={async () => {
            setEditando(null);
            await qc.invalidateQueries({ queryKey: ['tesoreria'] });
          }}
        />
      )}
    </div>
  );
}

function FormCuenta({ cuenta, alCerrar, alGuardar }: { cuenta?: CuentaTesoreria; alCerrar(): void; alGuardar(): Promise<void> }) {
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: async () => (await api.get<Sucursal[]>('/sucursales')).data });
  const [tipo, setTipo] = useState<TipoCuentaTesoreria>(cuenta?.tipo ?? 'banco');
  const [nombre, setNombre] = useState(cuenta?.nombre ?? '');
  const [banco, setBanco] = useState(cuenta?.banco ?? '');
  const [numero, setNumero] = useState(cuenta?.numero ?? '');
  const [cuentaContable, setCuentaContable] = useState<CuentaCorta | null>(cuenta?.cuenta ?? null);
  const [sucursalId, setSucursalId] = useState(cuenta?.sucursalId ?? '');
  const [fondo, setFondo] = useState(cuenta?.montoFondo ? String(cuenta.montoFondo) : '');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const conBanco = tipo === 'banco' || tipo === 'credito' || tipo === 'inversion';
  const fondoNuevo = aEntero(fondo);
  const aumento = tipo === 'caja_chica' ? fondoNuevo - (cuenta?.montoFondo ?? 0) : 0;

  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setEnviando(true);
    const datos = {
      tipo,
      nombre: nombre.trim(),
      banco: conBanco && banco ? banco : undefined,
      numero: conBanco && numero.trim() ? numero.trim() : undefined,
      cuentaId: cuentaContable?.id,
      sucursalId: sucursalId || undefined,
      montoFondo: tipo === 'caja_chica' ? fondoNuevo : undefined,
    };
    try {
      if (cuenta) await api.put(`/tesoreria/cuentas/${cuenta.id}`, datos);
      else await api.post('/tesoreria/cuentas', datos);
      await alGuardar();
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={cuenta ? `Editar ${cuenta.nombre}` : 'Nueva cuenta de tesorería'} alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={guardar}>
        <div className="rejilla-2">
          <label className="campo">
            <span className="etiqueta">Tipo</span>
            <select value={tipo} onChange={(e) => setTipo(e.target.value as TipoCuentaTesoreria)} disabled={!!cuenta}>
              {TIPOS_CUENTA_TESORERIA.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
            </select>
            <small className="campo-ayuda">{TIPOS_CUENTA_TESORERIA.find((t) => t.valor === tipo)?.ayuda}</small>
          </label>
          <Campo etiqueta="Nombre" valor={nombre} alCambiar={setNombre} required maxLength={60} placeholder={tipo === 'caja_chica' ? 'Caja chica oficina' : 'Banco principal'} />
          {conBanco && (
            <label className="campo">
              <span className="etiqueta">Banco</span>
              <select value={banco} onChange={(e) => setBanco(e.target.value)}>
                <option value="">Sin indicar</option>
                {Object.entries(BANCOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
          )}
          {conBanco && <Campo etiqueta="N° de cuenta (opcional)" valor={numero} alCambiar={setNumero} maxLength={30} />}
          {tipo === 'caja_chica' && (
            <Campo etiqueta="Monto del fondo" inputMode="numeric" valor={fondo} alCambiar={setFondo} required
              ayuda={aumento > 0 ? `Se registrará la salida de ${formatearPesos(aumento)} desde el banco para ${cuenta ? 'aumentar' : 'constituir'} el fondo.` : 'Lo que se entrega a la caja para gastos menores.'} />
          )}
          <label className="campo">
            <span className="etiqueta">Sucursal (opcional)</span>
            <select value={sucursalId} onChange={(e) => setSucursalId(e.target.value)}>
              <option value="">Toda la empresa</option>
              {sucursales.data?.filter((s) => s.activa).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
        </div>
        <SelectorCuenta etiqueta="Cuenta contable (opcional)" valor={cuentaContable} alCambiar={setCuentaContable} />
        {!cuentaContable && <p className="tenue chico">Si no eliges una, se usa la cuenta que corresponde al tipo según la determinación de cuentas.</p>}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando}>{cuenta ? 'Guardar cambios' : 'Crear cuenta'}</button>
        </div>
      </form>
    </Modal>
  );
}
