import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { type Confirmacion, useConfirmar } from '../../componentes/Confirmar';
import { fechaDia, fechaHora, plural, rutVisible } from '../../formato';
import { AprobacionDeFicha, AvisoPorAprobar, EnEspera } from '../aprobaciones/piezas';
import { type Aprobacion, enCurso, porAprobarDe } from '../aprobaciones/tipos';
import { nombreCompra } from '../compras/tipos';
import { ESTADOS_NOMINA, type NominaDetalle } from './tipos';

/** Una nómina de pago: revisarla, aprobarla (crea los pagos) y descargar el archivo para el banco. */
export default function Nomina() {
  const { id } = useParams();
  const { puede } = useAuth();
  const qc = useQueryClient();
  const { confirmar } = useConfirmar();
  const consulta = useQuery({ queryKey: ['tesoreria', 'nomina', id], queryFn: async () => (await api.get<NominaDetalle>(`/nominas/${id}`)).data });
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [porAprobar, setPorAprobar] = useState<Aprobacion | null>(null);
  const n = consulta.data;

  if (consulta.error) return <div className="pagina"><Aviso tipo="error">{mensajeError(consulta.error)}</Aviso></div>;
  if (!n) return <div className="pagina tenue">Cargando…</div>;
  const e = ESTADOS_NOMINA[n.estado] ?? { texto: n.estado, tono: 'neutra' as const };
  // La ficha trae su solicitud; si no, la que se acaba de pedir.
  const espera = n.estado === 'borrador' && (enCurso(n.aprobacion) || (!n.aprobacion && !!porAprobar));
  const sinDatos = n.lineas.filter((l) => l.sinDatosBancarios);
  const proveedores = new Set(n.lineas.map((l) => l.proveedor.id)).size;

  const accion = async (ruta: 'aprobar' | 'anular', aviso: Confirmacion) => {
    if (!(await confirmar(aviso))) return;
    setError('');
    setOcupado(true);
    try {
      const { data } = await api.post(`/nominas/${n.id}/${ruta}`);
      setPorAprobar(porAprobarDe(data));
      await qc.invalidateQueries({ queryKey: ['aprobaciones'] });
      await qc.invalidateQueries({ queryKey: ['tesoreria'] });
      await qc.invalidateQueries({ queryKey: ['cuentas-por-pagar'] });
      await qc.invalidateQueries({ queryKey: ['pagos-proveedores'] });
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setOcupado(false);
    }
  };

  const descargar = async () => {
    setError('');
    try {
      const res = await api.get(`/nominas/${n.id}/archivo`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nomina-${n.numero}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(mensajeError(err, 'No pudimos descargar el archivo'));
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <p className="miga"><Link to="/tesoreria">Tesorería</Link><Link to="/tesoreria/nominas">Nóminas</Link></p>
          <h1>Nómina N° {n.numero} <span className={`insignia ${e.tono}`}>{espera ? 'Por aprobar' : e.texto}</span></h1>
          <p className="tenue">
            {plural(n.lineas.length, 'factura', 'facturas')} de {plural(proveedores, 'proveedor', 'proveedores')} · desde {n.cuentaTesoreria?.nombre ?? '—'}
          </p>
          <p className="tenue chico">
            Creada{n.creadaPor ? ` por ${n.creadaPor}` : ''} el {fechaHora(n.creadaEn)}
            {n.aprobadaEn ? ` · Aprobada${n.aprobadaPor ? ` por ${n.aprobadaPor}` : ''} el ${fechaHora(n.aprobadaEn)}` : ''}
          </p>
        </div>
        <div className="acciones-linea">
          {n.estado === 'borrador' && puede('pagos.crear') && (
            <button className="boton secundario" onClick={() => accion('anular', { titulo: `¿Anular la nómina N° ${n.numero}?`, detalle: 'Las facturas siguen por pagar.', accion: 'Anular nómina', peligro: true })} disabled={ocupado}>Anular</button>
          )}
          {n.estado === 'borrador' && !espera && puede('nominas.aprobar') && (
            <button className="boton primario" onClick={() => accion('aprobar', { titulo: `¿Aprobar la nómina N° ${n.numero}?`, detalle: `Se registrará un pago por transferencia a cada proveedor, por ${formatearPesos(n.total)} en total.`, accion: 'Aprobar nómina' })} disabled={ocupado}>Aprobar</button>
          )}
          {n.estado !== 'anulada' && <button className="boton secundario" onClick={descargar}>Descargar archivo</button>}
        </div>
      </header>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {n.aprobacion ? <AprobacionDeFicha aprobacion={n.aprobacion} /> : porAprobar ? <AvisoPorAprobar aprobacion={porAprobar} /> : n.estado === 'borrador' && <EnEspera tipo="nomina_pago" titulo="Esperando aprobación" documentoId={n.id} />}
      {n.estado === 'borrador' && !espera && !puede('nominas.aprobar') && <Aviso tipo="info">Falta que la apruebe alguien con permiso para aprobar nóminas.</Aviso>}
      {sinDatos.length > 0 && n.estado !== 'anulada' && (
        <Aviso tipo="practica">
          {plural(new Set(sinDatos.map((l) => l.proveedor.id)).size, 'proveedor no tiene', 'proveedores no tienen')} sus datos bancarios completos: en el archivo saldrán sin cuenta. Complétalos en <Link to="/proveedores">Proveedores</Link>.
        </Aviso>
      )}

      <section className="tarjeta sin-relleno">
        <table className="tabla">
          <thead><tr><th scope="col">Proveedor</th><th scope="col">Documento</th><th scope="col">Vence</th><th scope="col" className="numero">Monto</th><th /></tr></thead>
          <tbody>
            {n.lineas.map((l) => (
              <tr key={l.compraId}>
                <td>
                  {l.proveedor.razonSocial}
                  <div className="tenue chico">{rutVisible(l.proveedor.rut)}</div>
                </td>
                <td><Link to={`/compras/${l.compraId}`}>{l.compra ? nombreCompra(l.compra.tipo, l.compra.folio) : 'Ver documento'}</Link></td>
                <td>{l.compra?.fechaVencimiento ? fechaDia(l.compra.fechaVencimiento) : '—'}</td>
                <td className="numero">{formatearPesos(l.monto)}</td>
                <td>
                  {l.sinDatosBancarios && <span className="insignia practica">Sin datos bancarios</span>}
                  {l.pagoProveedorId && <span className="insignia exito">Pagado</span>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th scope="row" colSpan={3}>Total</th><th role="cell" className="numero">{formatearPesos(n.total)}</th><th /></tr></tfoot>
        </table>
      </section>
      <p className="tenue chico">El archivo es un CSV genérico con RUT, nombre, banco, tipo y número de cuenta, monto, correo y glosa. Revisa en tu banco cómo cargar una nómina de transferencias.</p>
    </div>
  );
}
