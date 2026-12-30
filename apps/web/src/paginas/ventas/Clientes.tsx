import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api } from '../../api';
import { useAuth } from '../../auth';
import Adjuntos from '../../componentes/Adjuntos';
import CamposPropios, { useCierreConCampos } from '../../componentes/CamposPropios';
import FormCliente, { EditarCliente } from '../../componentes/FormCliente';
import { IconoMas } from '../../componentes/Iconos';
import { rutVisible } from '../../formato';
import type { Cliente } from '../../tipos';
import PestanasFicha from '../contactos/Pestanas';

export default function Clientes() {
  const { puede } = useAuth();
  const editable = puede('clientes.editar') || puede('credito.autorizar');
  const verCobranza = puede('cobranza.ver');
  const qc = useQueryClient();
  // El buscador general llega con ?buscar=, también si esta página ya estaba abierta.
  const enDireccion = useSearchParams()[0].get('buscar') ?? '';
  const [texto, setTexto] = useState(enDireccion);
  const [buscar, setBuscar] = useState(enDireccion.trim());
  const [editando, setEditando] = useState<Cliente | 'nuevo' | null>(null);
  useEffect(() => setTexto(enDireccion), [enDireccion]);
  useEffect(() => {
    const espera = setTimeout(() => setBuscar(texto.trim()), 250);
    return () => clearTimeout(espera);
  }, [texto]);
  const { data } = useQuery({ queryKey: ['clientes', buscar], queryFn: async () => (await api.get<Cliente[]>('/clientes', { params: { buscar } })).data });
  const { campos, alGuardarFicha } = useCierreConCampos(() => setEditando(null));
  const listo = async () => {
    alGuardarFicha();
    await qc.invalidateQueries({ queryKey: ['clientes'] });
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado con-accion">
        <div>
          <h1>Clientes</h1>
          <p className="tenue">Para facturarle a un cliente se necesitan su giro, dirección y comuna.</p>
        </div>
        {puede('clientes.editar') && !editando && <button className="boton primario" onClick={() => setEditando('nuevo')}><IconoMas tam={16} /> Nuevo cliente</button>}
      </header>
      {editando && (
        <section className="tarjeta">
          <h2>{editando === 'nuevo' ? 'Nuevo cliente' : `Editar ${editando.razonSocial}`}</h2>
          {editando === 'nuevo' ? <FormCliente key="nuevo" alGuardar={listo} alCancelar={() => setEditando(null)} /> : (
            <PestanasFicha key={editando.id} de="clientes" id={editando.id} soloLectura={!puede('clientes.editar')}>
              <EditarCliente id={editando.id} alGuardar={listo} alCancelar={() => setEditando(null)} />
            </PestanasFicha>
          )}
        </section>
      )}
      {editando && editando !== 'nuevo' && <CamposPropios key={editando.id} entidad="cliente" id={editando.id} {...campos} />}
      {editando && editando !== 'nuevo' && <Adjuntos entidad="cliente" id={editando.id} />}
      <section className="tarjeta filtros">
        <input type="search" placeholder="Buscar por nombre o RUT…" aria-label="Buscar clientes" value={texto} onChange={(e) => setTexto(e.target.value)} />
      </section>
      <section className="tarjeta sin-relleno">
        {data && data.length === 0 ? (
          <p className="vacio tenue">{buscar ? 'No hay clientes que coincidan' : 'Todavía no hay clientes'}</p>
        ) : (
          <table className="tabla">
            <thead><tr><th scope="col">Cliente</th><th scope="col" className="solo-escritorio">Giro</th><th scope="col" className="solo-escritorio">Comuna</th><th scope="col">Factura</th><th scope="col" className="numero">Deuda</th><th /></tr></thead>
            <tbody>
              {data?.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.razonSocial}</strong> {c.bloqueado && <span className="insignia peligro" title={c.motivoBloqueo ?? undefined}>Bloqueado</span>}
                    {c.extranjero && <span className="insignia neutra">Extranjero</span>}
                    <div className="tenue chico">{c.extranjero ? [c.paisNombre ?? 'Extranjero', c.identificadorFiscal].filter(Boolean).join(' · ') : rutVisible(c.rut)}{c.limiteCredito ? ` · crédito hasta ${formatearPesos(c.limiteCredito)} a ${c.diasCredito ?? 30} días` : ''}</div>
                  </td>
                  <td className="solo-escritorio tenue">{c.giro ?? '—'}</td>
                  <td className="solo-escritorio tenue">{c.comuna ?? '—'}</td>
                  <td>{c.extranjero ? <span className="insignia neutra">Exportación</span> : c.facturable ? <span className="insignia exito">Lista</span> : <span className="insignia neutra">Faltan datos</span>}</td>
                  <td className="numero">
                    {/* Sin deuda también se entra a su cuenta: ahí se recibe un anticipo. */}
                    {verCobranza ? <Link to={`/cobranza/clientes/${c.id}`} aria-label={`Cuenta de ${c.razonSocial}`}>{c.deuda ? formatearPesos(c.deuda) : 'Ver cuenta'}</Link> : c.deuda ? formatearPesos(c.deuda) : <span className="tenue">—</span>}
                    {!!c.saldoAFavor && <div className="tenue chico">{formatearPesos(c.saldoAFavor)} a favor</div>}
                  </td>
                  <td className="numero">{editable && <button className="boton fantasma chico" onClick={() => setEditando(c)}>Editar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
