import { FormEvent, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { IconoMas } from '../../componentes/Iconos';
import { fechaDia, fechaHora, plural, rutVisible } from '../../formato';
import { hoy, nombreCompra, type Compra, type CuentasPorPagar } from '../compras/tipos';
import Modal from '../../componentes/Modal';
import { SelectorCuentaTesoreria } from './comun';
import { ESTADOS_NOMINA, type Nomina } from './tipos';

/** Nóminas de pago: varias facturas de proveedores pagadas de una vez por transferencia, con su archivo para el banco. */
export default function Nominas() {
  const { puede } = useAuth();
  const navegar = useNavigate();
  const qc = useQueryClient();
  const [creando, setCreando] = useState(false);
  const lista = useQuery({ queryKey: ['tesoreria', 'nominas'], queryFn: async () => (await api.get<{ datos: Nomina[] }>('/nominas')).data.datos });

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link></p>
          <h1>Nóminas de pago</h1>
          <p className="tenue">Junta las facturas de proveedores que vas a pagar, haz que alguien la apruebe y descarga el archivo para cargarlo en el banco.</p>
        </div>
        {puede('pagos.crear') && <button className="boton primario" onClick={() => setCreando(true)}><IconoMas tam={16} /> Nueva nómina</button>}
      </header>
      {lista.error && <Aviso tipo="error">{mensajeError(lista.error)}</Aviso>}

      <section className="tarjeta sin-relleno">
        {lista.data && lista.data.length === 0 ? (
          <p className="vacio tenue">Todavía no hay nóminas.</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Nómina</th><th scope="col">Cuenta</th><th scope="col" className="numero">Total</th><th scope="col">Estado</th></tr></thead>
            <tbody>
              {lista.data?.map((n) => {
                const e = ESTADOS_NOMINA[n.estado] ?? { texto: n.estado, tono: 'neutra' as const };
                return (
                  <tr key={n.id} className="fila-enlace" onClick={() => navegar(`/tesoreria/nominas/${n.id}`)}>
                    <td>
                      <Link to={`/tesoreria/nominas/${n.id}`} onClick={(ev) => ev.stopPropagation()}><strong>N° {n.numero}</strong></Link>
                      <div className="tenue chico">{fechaHora(n.creadaEn)}{n.creadaPor ? ` · ${n.creadaPor}` : ''}</div>
                    </td>
                    <td>{n.cuentaTesoreria?.nombre ?? '—'}</td>
                    <td className="numero">{formatearPesos(n.total)}</td>
                    <td><span className={`insignia ${e.tono}`}>{e.texto}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {creando && (
        <NuevaNomina
          alCerrar={() => setCreando(false)}
          alCrear={async (id) => {
            await qc.invalidateQueries({ queryKey: ['tesoreria', 'nominas'] });
            navegar(`/tesoreria/nominas/${id}`);
          }}
        />
      )}
    </div>
  );
}

type CompraConProveedor = Compra & { proveedorNombre: string; proveedorRut: string | null };

function NuevaNomina({ alCerrar, alCrear }: { alCerrar(): void; alCrear(id: string): Promise<void> }) {
  // Las compras por pagar se traen por proveedor, igual que en Cuentas por pagar.
  const pendientes = useQuery({
    queryKey: ['cuentas-por-pagar', 'nomina'],
    queryFn: async () => {
      const resumen = (await api.get<CuentasPorPagar>('/cuentas-por-pagar')).data;
      const porProveedor = await Promise.all(
        resumen.proveedores.filter((p) => p.saldo > 0).map(async (p) => {
          const compras = (await api.get<Compra[]>(`/cuentas-por-pagar/${p.proveedor.id}`)).data;
          return compras.filter((c) => (c.saldo ?? 0) > 0).map((c) => ({ ...c, proveedorNombre: p.proveedor.razonSocial, proveedorRut: p.proveedor.rut }));
        }),
      );
      return porProveedor.flat().sort((a, b) => (a.fechaVencimiento ?? a.fechaEmision).localeCompare(b.fechaVencimiento ?? b.fechaEmision));
    },
  });
  const [cuentaId, setCuentaId] = useState('');
  const [elegidas, setElegidas] = useState<Set<string>>(new Set());
  const [soloVencidas, setSoloVencidas] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const visibles = useMemo<CompraConProveedor[]>(
    () => (pendientes.data ?? []).filter((c) => !soloVencidas || (c.fechaVencimiento ?? c.fechaEmision) <= hoy()),
    [pendientes.data, soloVencidas],
  );
  const total = (pendientes.data ?? []).filter((c) => elegidas.has(c.id)).reduce((t, c) => t + (c.saldo ?? 0), 0);
  const alternar = (id: string) => {
    const s = new Set(elegidas);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setElegidas(s);
  };

  const crear = async (e: FormEvent) => {
    e.preventDefault();
    if (!elegidas.size) return setError('Elige al menos una factura');
    setError('');
    setEnviando(true);
    try {
      const { data } = await api.post<{ id: string }>('/nominas', { cuentaTesoreriaId: cuentaId, compraIds: [...elegidas] });
      await alCrear(data.id);
    } catch (err) {
      setError(mensajeError(err));
      setEnviando(false);
    }
  };

  return (
    <Modal titulo="Nueva nómina de pago" alCerrar={alCerrar} ancho>
      <form className="formulario" onSubmit={crear}>
        <SelectorCuentaTesoreria etiqueta="Se paga desde" valor={cuentaId} alCambiar={setCuentaId} />
        <label className="casilla">
          <input type="checkbox" checked={soloVencidas} onChange={(e) => setSoloVencidas(e.target.checked)} />
          Mostrar solo las vencidas o que vencen hoy
        </label>
        {pendientes.error && <Aviso tipo="error">{mensajeError(pendientes.error)}</Aviso>}
        {pendientes.isLoading ? (
          <p className="tenue">Buscando facturas por pagar…</p>
        ) : visibles.length === 0 ? (
          <p className="vacio tenue">No hay facturas por pagar.</p>
        ) : (
          <div className="tabla-desplazable lista-nomina">
            <table className="tabla compacta">
              <thead><tr><th /><th scope="col">Proveedor</th><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Saldo</th></tr></thead>
              <tbody>
                {visibles.map((c) => (
                  <tr key={c.id}>
                    <td><input type="checkbox" aria-label={`Incluir ${nombreCompra(c.tipo, c.folio)} de ${c.proveedorNombre}`} checked={elegidas.has(c.id)} onChange={() => alternar(c.id)} /></td>
                    <td>{c.proveedorNombre}<div className="tenue chico">{rutVisible(c.proveedorRut)}</div></td>
                    <td>{nombreCompra(c.tipo, c.folio)}</td>
                    <td className={(c.fechaVencimiento ?? '') < hoy() ? 'texto-peligro' : undefined}>{c.fechaVencimiento ? fechaDia(c.fechaVencimiento) : '—'}</td>
                    <td className="numero">{formatearPesos(c.saldo ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <div className="acciones">
          <span className="tenue espaciador">{plural(elegidas.size, 'factura elegida', 'facturas elegidas')}</span>
          <button type="button" className="boton secundario" onClick={alCerrar}>Cancelar</button>
          <button className="boton primario" disabled={enviando || !elegidas.size}>Crear nómina por {formatearPesos(total)}</button>
        </div>
      </form>
    </Modal>
  );
}
