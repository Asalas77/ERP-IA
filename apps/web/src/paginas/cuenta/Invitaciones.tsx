import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { fecha } from '../../formato';

interface MiInvitacion {
  id: string;
  empresa: string;
  rol: string;
  invitadoPor: string | null;
  creadoEn: string;
}

/** Invitaciones de otras empresas: no dan acceso hasta que la persona las acepta. */
export default function Invitaciones() {
  const { cambiarEmpresa } = useAuth();
  const qc = useQueryClient();
  const lista = useQuery({ queryKey: ['mis-invitaciones'], queryFn: async () => (await api.get<MiInvitacion[]>('/auth/invitaciones')).data });
  const [error, setError] = useState('');
  const [aceptada, setAceptada] = useState<{ empresa: string; tenantId: string } | null>(null);
  const [ocupado, setOcupado] = useState('');

  const responder = async (inv: MiInvitacion, aceptar: boolean) => {
    setError('');
    setAceptada(null);
    setOcupado(inv.id);
    try {
      const { data } = await api.post<{ tenantId: string }>(`/auth/invitaciones/${inv.id}/${aceptar ? 'aceptar' : 'rechazar'}`);
      if (aceptar) setAceptada({ empresa: inv.empresa, tenantId: data.tenantId });
      // La lista de empresas y el aviso del menú cambian.
      await Promise.all([qc.invalidateQueries({ queryKey: ['mis-invitaciones'] }), qc.invalidateQueries({ queryKey: ['yo'] })]);
    } catch (err) {
      setError(mensajeError(err));
      await qc.invalidateQueries({ queryKey: ['mis-invitaciones'] });
    } finally {
      setOcupado('');
    }
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Invitaciones</h1>
        <p className="tenue">Empresas que te invitaron a trabajar con ellas en ERP-IA. Si no reconoces una invitación, recházala.</p>
      </header>

      {error && <Aviso tipo="error">{error}</Aviso>}
      {aceptada && (
        <Aviso tipo="exito">
          Ya eres parte de {aceptada.empresa}.{' '}
          <button type="button" className="enlace-boton" onClick={() => cambiarEmpresa(aceptada.tenantId)}>Ir a {aceptada.empresa}</button>
        </Aviso>
      )}

      {lista.isLoading ? (
        <p className="tenue" role="status">Cargando…</p>
      ) : !lista.data?.length ? (
        <section className="tarjeta">
          <p className="tenue">No tienes invitaciones pendientes.</p>
        </section>
      ) : (
        <section className="tarjeta sin-relleno">
          <table className="tabla">
            <thead>
              <tr>
                <th scope="col">Empresa</th>
                <th scope="col">Rol</th>
                <th scope="col" className="solo-escritorio">Te invitó</th>
                <th scope="col" className="solo-escritorio">Fecha</th>
                <th scope="col"><span className="visualmente-oculto">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {lista.data.map((inv) => (
                <tr key={inv.id}>
                  <td><strong>{inv.empresa}</strong></td>
                  <td>{inv.rol}</td>
                  <td className="solo-escritorio">{inv.invitadoPor ?? '—'}</td>
                  <td className="solo-escritorio tenue">{fecha(inv.creadoEn)}</td>
                  <td>
                    <div className="acciones">
                      <button className="boton primario chico" disabled={ocupado === inv.id} onClick={() => responder(inv, true)}>Aceptar</button>
                      <button className="boton fantasma chico" disabled={ocupado === inv.id} onClick={() => responder(inv, false)}>Rechazar</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
