import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, mensajeError } from '../../api';
import { useAuth } from '../../auth';
import { Aviso } from '../../componentes/Campos';
import GraficoReporte from '../medida/GraficoReporte';
import TablaReporte from '../medida/TablaReporte';
import { darFormato, enlaceReporte, textoOperador } from '../medida/tipos';
import Texto from '../../componentes/Texto';
import type { Parte, Propuesta } from './tipos';

/** Una respuesta: su texto, lo que consultó y lo que propone, en el orden en que llegó. */
export default function Partes({ partes }: { partes: Parte[] }) {
  return partes.map((p, i) => {
    if (p.tipo === 'texto') return <Texto key={i}>{p.texto}</Texto>;
    if (p.tipo === 'aviso') return <Aviso key={i} tipo="practica">{p.texto}</Aviso>;
    if (p.tipo === 'reporte') return <Reporte key={i} {...p} />;
    return <TarjetaPropuesta key={i} propuesta={p} />;
  });
}

function Reporte({ titulo, definicion, resultado: r }: Extract<Parte, { tipo: 'reporte' }>) {
  const { puede } = useAuth();
  return (
    <section className="tarjeta asistente-reporte">
      <div className="asistente-reporte-titulo">
        <h3>{titulo}</h3>
        {puede('reportes.disenar') && <Link className="chico" to={enlaceReporte(definicion, titulo.slice(0, 80))}>Abrir como reporte</Link>}
      </div>
      {r.filas.length ? (
        <>
          <GraficoReporte definicion={definicion} resultado={r} />
          <div className="asistente-tabla"><TablaReporte titulo={titulo} resultado={r} /></div>
          {r.truncado && <p className="tenue chico">Se muestran las primeras {r.filas.length} filas. El total las cuenta todas.</p>}
        </>
      ) : (
        <p className="tenue">No hay datos que mostrar.</p>
      )}
    </section>
  );
}

const FRECUENCIAS = { hora: 'cada hora', dia: 'todos los días', semana: 'los lunes' };

function TarjetaPropuesta({ propuesta: p }: { propuesta: Propuesta }) {
  const { puede } = useAuth();
  if (p.clase === 'reporte') {
    return (
      <Guardable titulo={`Guardar el reporte «${p.nombre}»`} accion="Guardar reporte" listo={<>Reporte guardado. <Link to={`/reportes/medida/${p.id}`}>Abrirlo</Link></>}
        guardar={() => api.post('/reportes/medida', { id: p.id, nombre: p.nombre, descripcion: p.descripcion, definicion: p.definicion, compartido: false, origen: 'asistente' })}
        otra={<Link className="boton secundario chico" to={enlaceReporte(p.definicion, p.nombre)}>Verlo antes</Link>}>
        {p.descripcion}
      </Guardable>
    );
  }
  if (p.clase === 'alerta') {
    const { nombre, medida, operador, umbral, frecuencia, hora } = p;
    return (
      <Guardable titulo={`Crear la alerta «${nombre}»`} accion="Crear alerta" listo={<>Alerta creada. <Link to={`/reportes/medida/${p.reporteId}`}>Ver su reporte</Link></>}
        guardar={async () => {
          await api.post('/reportes/medida', { id: p.reporteId, nombre, definicion: p.definicion, compartido: false, origen: 'asistente' });
          await api.post('/alertas', { id: p.id, reporteId: p.reporteId, nombre, medida, operador, umbral, frecuencia, hora });
        }}>
        Te avisa cuando «{p.medidaNombre}» sea {textoOperador(operador)} {darFormato(umbral, p.medidaTipo)}{p.definicion.dimensiones.length > 0 && ' en alguna fila del reporte'}. Se revisa {FRECUENCIAS[frecuencia]}{frecuencia !== 'hora' && ` a las ${String(hora).padStart(2, '0')}:00`}.
      </Guardable>
    );
  }
  if (p.clase === 'promocion') {
    return (
      <Tarjeta titulo={`Promoción «${p.nombre}»`} acciones={puede('precios.editar') && <Link className="boton primario chico" to={`/precios/promociones/nueva?${new URLSearchParams({ productos: p.productos.map((x) => x.id).join(','), nombre: p.nombre })}`}>Preparar promoción</Link>}>
        Para {p.productos.map((x) => x.nombre).join(', ')}. Tú eliges el descuento y las fechas.
      </Tarjeta>
    );
  }
  return (
    <Tarjeta titulo={`Traer mercadería a ${p.sucursal.nombre}`} acciones={puede('stock.trasladar') && <Link className="boton primario chico" to={`/inventario/traslados?${new URLSearchParams({ vista: 'sugerencias', destinoId: p.sucursal.id })}`}>Ver qué conviene traer</Link>}>
      Calcula qué le falta y desde qué sucursal traerlo. Tú confirmas las cantidades.
    </Tarjeta>
  );
}

function Tarjeta({ titulo, children, acciones }: { titulo: string; children?: ReactNode; acciones: ReactNode }) {
  return (
    <section className="tarjeta asistente-propuesta">
      <h3>{titulo}</h3>
      {children && <p className="tenue">{children}</p>}
      {acciones && <div className="acciones">{acciones}</div>}
    </section>
  );
}

/** Una propuesta que se guarda aquí mismo, con las rutas y los permisos de siempre. */
function Guardable({ titulo, accion, listo, guardar, otra, children }: { titulo: string; accion: string; listo: ReactNode; guardar(): Promise<unknown>; otra?: ReactNode; children?: ReactNode }) {
  const qc = useQueryClient();
  const { puede } = useAuth();
  const [paso, setPaso] = useState<'nada' | 'guardando' | 'listo'>('nada');
  const [error, setError] = useState('');
  const ejecutar = async () => {
    setError('');
    setPaso('guardando');
    try {
      await guardar();
      setPaso('listo');
    } catch (e) {
      setError(mensajeError(e));
      setPaso('nada');
    }
    void qc.invalidateQueries({ queryKey: ['medida', 'lista'] });
    void qc.invalidateQueries({ queryKey: ['alertas'] });
  };
  return (
    <Tarjeta titulo={titulo} acciones={puede('reportes.disenar') && paso !== 'listo' && <>{otra}<button type="button" className="boton primario chico" disabled={paso === 'guardando'} onClick={ejecutar}>{paso === 'guardando' ? 'Guardando…' : accion}</button></>}>
      {children}
      {paso === 'listo' && <span role="status" className="asistente-listo">{listo}</span>}
      {error && <span role="alert" className="texto-peligro asistente-listo">{error}</span>}
    </Tarjeta>
  );
}
