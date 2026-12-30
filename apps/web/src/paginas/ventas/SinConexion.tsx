import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { formatearPesos } from '@erpia/dominio';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import { BotonRelacionados } from '../../componentes/Relacionados';
import { fechaHora } from '../../formato';

const POR_PAGINA = 50;

interface VentaSinConexion {
  id: string;
  referencia: string;
  numero: number;
  total: number;
  totalServidor: number | null;
  creadaEn: string;
  recibidaEn: string;
  caja: string | null;
  sucursal: string;
  vendedor: string;
  subidaPor: string;
  motivos: string[];
  productos: string;
  lineas: number;
  revisadaEn: string | null;
  revisadaPor: string | null;
}

const explicar = (v: VentaSinConexion, motivo: string): string => {
  const enSistema = formatearPesos(v.totalServidor ?? 0);
  return (
    {
      precio_distinto: `Se cobró con otro precio: en el sistema serían ${enSistema}.`,
      exencion_distinta: 'El producto cambió entre afecto y exento de IVA: la venta quedó como se cobró.',
      producto_inactivo: 'Tiene un producto que está inactivo.',
      descuento: 'Lleva un descuento que quien vendió no podía hacer sin autorización.',
      vendedor_sin_acceso: `${v.vendedor} ya no puede vender en esta empresa.`,
      subida_por_otro: `La subió ${v.subidaPor}, con la sesión que estaba abierta en el equipo.`,
      caja_no_habilitada: 'La caja ya no tiene permitido vender sin conexión.',
      hora_corregida: 'La hora del equipo no calzaba con el turno: se ajustó.',
      demora: 'Tardó más de un día en subir.',
      turno_cerrado: 'Llegó con el turno ya cerrado: se corrigieron su cuadre y su contabilidad.',
      periodo_cerrado: 'El mes contable de la venta ya estaba cerrado: su asiento quedó con la fecha en que llegó.',
      modificadores: 'Una opción del plato ya no se ofrece, o faltaba elegir una obligatoria.',
      series: 'Un número de serie no calza: faltaba, ya se había vendido o está dado de baja. Anota el correcto.',
      contrato_excedido: 'Se vendió a precio de contrato más de lo que quedaba en él.',
      repetida_distinta: `Llegó dos veces con datos distintos (la segunda, por ${enSistema}). Vale la primera.`,
    }[motivo] ?? motivo
  );
};

/** Ventas que una caja hizo sin conexión y subió después; primero, las que no calzan con lo que tiene el sistema. */
export default function SinConexion() {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const [porRevisar, setPorRevisar] = useState(true);
  const [desde, setDesde] = useState(0);
  const lista = useQuery({
    queryKey: ['ventas-sin-conexion', porRevisar, desde],
    queryFn: async () => (await api.get<{ datos: VentaSinConexion[]; total: number }>('/ventas/sin-conexion', { params: { porRevisar, limite: POR_PAGINA, desde } })).data,
    placeholderData: keepPreviousData,
  });
  const revisar = useMutation({
    mutationFn: (id: string) => api.post(`/ventas/${id}/revisada`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ventas-sin-conexion'] }),
  });
  const total = lista.data?.total ?? 0;
  const ver = (soloPorRevisar: boolean) => {
    setPorRevisar(soloPorRevisar);
    setDesde(0);
  };

  return (
    <div className="pagina">
      <header className="pagina-encabezado">
        <h1>Ventas sin conexión</h1>
        <p className="tenue">Las que hizo una caja mientras no había internet. Se registran con lo que se cobró; aquí ves las que no calzan con lo que tiene el sistema.</p>
      </header>
      <div className="segmentos" role="radiogroup" aria-label="Qué ventas ver">
        <button type="button" role="radio" aria-checked={porRevisar} className={porRevisar ? 'activo' : ''} onClick={() => ver(true)}>Por revisar</button>
        <button type="button" role="radio" aria-checked={!porRevisar} className={porRevisar ? '' : 'activo'} onClick={() => ver(false)}>Todas</button>
      </div>
      {(lista.error || revisar.error) && <Aviso tipo="error">{mensajeError(lista.error ?? revisar.error)}</Aviso>}
      <section className="tarjeta sin-relleno">
        {lista.data && total === 0 ? (
          <p className="vacio tenue">{porRevisar ? 'No hay ventas por revisar.' : 'Ninguna caja ha vendido sin conexión.'}</p>
        ) : (
          <table className="tabla">
            <thead>
              <tr><th scope="col">Venta</th><th scope="col">Qué revisar</th><th scope="col" className="numero">Total</th><th /></tr>
            </thead>
            <tbody>
              {lista.data?.datos.map((v) => (
                <tr key={v.id}>
                  <td>
                    <strong>N° {v.numero}</strong> <span className="tenue chico">{v.referencia}</span>
                    <div className="tenue chico">{fechaHora(v.creadaEn)} · {v.caja ?? v.sucursal} · {v.vendedor}</div>
                    <div className="tenue chico">{v.productos}{v.lineas > 3 ? ` y ${v.lineas - 3} más` : ''}</div>
                    <div className="tenue chico">Subió el {fechaHora(v.recibidaEn)}</div>
                  </td>
                  <td>
                    {v.motivos.length ? v.motivos.map((m) => <div key={m} className="chico">{explicar(v, m)}{m === 'series' && !v.revisadaEn && puede('ventas.crear') && <> <Link to={`/inventario/series?venta=${v.numero}`}>Anotar números</Link></>}</div>) : <span className="insignia exito">Sin diferencias</span>}
                    {v.revisadaEn && <div className="tenue chico">Revisada por {v.revisadaPor} el {fechaHora(v.revisadaEn)}</div>}
                  </td>
                  <td className="numero">{formatearPesos(v.total)}</td>
                  <td className="numero">
                    <BotonRelacionados tipo="venta" id={v.id} />
                    {v.motivos.length > 0 && !v.revisadaEn && puede('ventas.anular') && (
                      <button className="boton secundario chico" disabled={revisar.isPending} onClick={() => revisar.mutate(v.id)}>Marcar revisada</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {total > POR_PAGINA && (
        <div className="paginacion">
          <button className="boton secundario chico" disabled={desde === 0} onClick={() => setDesde(desde - POR_PAGINA)}>Anteriores</button>
          <span className="tenue chico">{desde + 1}–{Math.min(desde + POR_PAGINA, total)} de {total}</span>
          <button className="boton secundario chico" disabled={desde + POR_PAGINA >= total} onClick={() => setDesde(desde + POR_PAGINA)}>Siguientes</button>
        </div>
      )}
    </div>
  );
}
