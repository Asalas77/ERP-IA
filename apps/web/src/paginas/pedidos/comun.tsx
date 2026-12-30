import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { formatearPesos } from '@erpia/dominio';
import { abrirPdf, api, mensajeError } from '../../api';
import { ESTADOS_DOCUMENTO, nombreDocumento, rutVisible } from '../../formato';
import type { Cliente, Producto } from '../../tipos';
import type { DocumentoBreve, PrecioLinea, Totales as TTotales } from './tipos';

/** Todo lo que cambia al vender, despachar o facturar a una empresa. */
export async function refrescarVenta(qc: QueryClient) {
  const claves = ['pedidos', 'pedido', 'despachos', 'despacho', 'por-facturar', 'libro-guias', 'documentos', 'cobranza', 'clientes', 'productos', 'producto', 'lotes', 'cotizacion', 'cotizaciones', 'series'];
  await Promise.all(claves.map((clave) => qc.invalidateQueries({ queryKey: [clave] })));
}

/** Lo que trae un 409 además del mensaje. */
export const datosError = <T,>(e: unknown) => (e as AxiosError<{ codigo?: string } & Partial<T>>)?.response?.data;

/** 2.5 -> "2,5": una cantidad para escribirla en un campo. */
export const aCampo = (n: number) => String(n).replace('.', ',');

/** Folio y estado de una guía o factura, con su PDF. */
export function DocumentoTributario({ documento, interno }: { documento: DocumentoBreve | null; interno: string }) {
  const [error, setError] = useState('');
  if (!documento) return <span>{interno}</span>;
  const estado = ESTADOS_DOCUMENTO[documento.estado];
  return (
    <div>
      {nombreDocumento(documento.tipoDte, documento.folio)}{' '}
      {documento.folio ? (
        <button type="button" className="boton fantasma chico" onClick={() => abrirPdf(documento.id).then(() => setError(''), (e) => setError(mensajeError(e, 'No pudimos abrir el PDF')))}>PDF</button>
      ) : (
        <span className={`insignia ${estado?.tono ?? 'neutra'}`}>{estado?.texto ?? documento.estado}</span>
      )}
      {documento.error && documento.estado === 'por_emitir' && <div className="chico texto-peligro">{documento.error}</div>}
      {error && <div className="chico texto-peligro" role="alert">{error}</div>}
    </div>
  );
}

/** Precio de una línea y, si no es el de góndola, por qué. */
export function Precio({ linea: l }: { linea: PrecioLinea }) {
  const rebajado = l.precioBase !== null && l.precioBase !== l.precioUnitario;
  return (
    <>
      {formatearPesos(l.precioUnitario)}
      {rebajado && <div className="tenue chico">Góndola {formatearPesos(l.precioBase!)}</div>}
      {l.contrato ? <div className="chico precio-origen">Contrato N° {l.contrato.numero}</div> : l.promocion ? <div className="chico precio-origen">{l.promocion.nombre}</div> : l.lista && <div className="chico precio-origen">{l.lista.nombre}</div>}
    </>
  );
}

export function Totales({ totales: t }: { totales: Omit<TTotales, 'descuento'> & { descuento?: number } }) {
  return (
    <dl className="totales">
      {!!t.descuento && <><dt>Descuentos</dt><dd>-{formatearPesos(t.descuento)}</dd></>}
      <dt>Neto</dt><dd>{formatearPesos(t.neto)}</dd>
      {t.exento > 0 && <><dt>Exento</dt><dd>{formatearPesos(t.exento)}</dd></>}
      <dt>IVA</dt><dd>{formatearPesos(t.iva)}</dd>
      {!!t.impuestoAdicional && <><dt>Impuesto adicional (ILA)</dt><dd>{formatearPesos(t.impuestoAdicional)}</dd></>}
      <dt><strong>Total</strong></dt><dd><strong>{formatearPesos(t.total)}</strong></dd>
    </dl>
  );
}

/**
 * Campo que busca mientras se escribe y se maneja con el teclado: flechas para moverse y Enter para elegir. Con un lector,
 * el Enter que manda al final busca de inmediato; las lecturas se atienden de a una y en orden.
 */
function Buscador<T extends { id: string }>({ etiqueta, marcador, ayuda, buscar, exacto, opcion, alElegir, campo }: {
  etiqueta: string;
  marcador: string;
  ayuda?: string;
  buscar(texto: string): Promise<T[]>;
  exacto?(item: T, texto: string): boolean;
  opcion(item: T): React.ReactNode;
  /** Devuelve un mensaje si no corresponde. `texto` es lo que se escribió. */
  alElegir(item: T, texto: string): string | null;
  campo?: RefObject<HTMLInputElement>;
}) {
  const id = useId();
  const propio = useRef<HTMLInputElement>(null);
  const entrada = campo ?? propio;
  const [texto, setTexto] = useState('');
  const [hallados, setHallados] = useState<{ texto: string; items: T[] } | null>(null);
  const [activa, setActiva] = useState(0);
  const [aviso, setAviso] = useState('');
  const cola = useRef<Promise<void>>(Promise.resolve());
  const buscarRef = useRef(buscar);
  useEffect(() => {
    buscarRef.current = buscar;
  });

  useEffect(() => {
    const t = texto.trim();
    if (t.length < 2) return;
    let vigente = true;
    const espera = setTimeout(() => {
      buscarRef.current(t).then(
        (items) => {
          if (!vigente) return;
          setHallados({ texto: t, items });
          setActiva(0);
          setAviso(items.length ? '' : 'Sin resultados');
        },
        (e) => vigente && setAviso(mensajeError(e)),
      );
    }, 250);
    return () => {
      vigente = false;
      clearTimeout(espera);
    };
  }, [texto]);

  const elegir = (item: T, escrito: string) => {
    setTexto('');
    setHallados(null);
    setAviso(alElegir(item, escrito) ?? '');
    entrada.current?.focus();
  };
  const enter = () => {
    const t = texto.trim();
    if (hallados?.items.length && (!t || t === hallados.texto)) return elegir(hallados.items.find((x) => exacto?.(x, t)) ?? hallados.items[activa], hallados.texto);
    if (!t) return;
    setTexto('');
    setHallados(null);
    cola.current = cola.current
      .then(async () => {
        const items = await buscarRef.current(t);
        const unico = items.find((x) => exacto?.(x, t)) ?? (items.length === 1 ? items[0] : null);
        if (unico) return elegir(unico, t);
        setHallados({ texto: t, items });
        setActiva(0);
        setAviso(items.length ? 'Hay varios: elige uno con las flechas' : `No encontramos «${t}»`);
      })
      .catch((e) => setAviso(mensajeError(e)));
  };
  const items = hallados?.items ?? [];

  return (
    <div className="campo selector-producto">
      <label htmlFor={id}>{etiqueta}</label>
      <input
        id={id}
        ref={entrada}
        type="search"
        role="combobox"
        aria-expanded={items.length > 0}
        aria-controls={`${id}-lista`}
        aria-activedescendant={items.length ? `${id}-${activa}` : undefined}
        aria-describedby={`${id}-ayuda`}
        autoComplete="off"
        placeholder={marcador}
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          setAviso('');
          if (e.target.value.trim().length < 2) setHallados(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            enter();
          } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) {
            e.preventDefault();
            setActiva((activa + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
          } else if (e.key === 'Escape' && hallados) {
            e.stopPropagation();
            setHallados(null);
          }
        }}
      />
      {items.length > 0 && (
        <ul className="resultados" role="listbox" id={`${id}-lista`} aria-label={etiqueta}>
          {items.map((x, i) => (
            <li key={x.id} id={`${id}-${i}`} role="option" aria-selected={i === activa} className={i === activa ? 'activa' : ''}>
              <button type="button" tabIndex={-1} onClick={() => elegir(x, hallados!.texto)}>{opcion(x)}</button>
            </li>
          ))}
        </ul>
      )}
      <small id={`${id}-ayuda`} role="status" className="campo-ayuda">{aviso || ayuda}</small>
    </div>
  );
}

/** Busca un cliente chileno por nombre o RUT. */
export function BuscadorCliente({ alElegir, campo }: { alElegir(c: Cliente): void; campo?: RefObject<HTMLInputElement> }) {
  return (
    <Buscador<Cliente>
      etiqueta="Cliente"
      marcador="Nombre o RUT"
      campo={campo}
      buscar={async (buscar) => (await api.get<Cliente[]>('/clientes', { params: { buscar } })).data.filter((c) => !c.extranjero && c.activo !== false).slice(0, 8)}
      opcion={(c) => <>{c.razonSocial} <span className="tenue chico">{rutVisible(c.rut)}</span></>}
      alElegir={(c) => {
        alElegir(c);
        return null;
      }}
    />
  );
}

/** «12*pan» o «12*7801234567890»: la cantidad antes del asterisco. */
const separar = (texto: string) => {
  const r = /^(\d+(?:[.,]\d{1,3})?)\s*\*\s*(.+)$/.exec(texto);
  return r ? { n: Number(r[1].replace(',', '.')), codigo: r[2] } : { n: 1, codigo: texto };
};

/** Busca un producto por nombre o código, o lo lee con el lector. */
export function BuscadorProducto({ sucursalId, alElegir, campo }: { sucursalId: string; alElegir(p: Producto, n: number): string | null; campo?: RefObject<HTMLInputElement> }) {
  return (
    <Buscador<Producto>
      etiqueta="Agregar producto"
      marcador="Escanea un código o escribe un nombre"
      ayuda="Enter agrega una unidad; con «12*» antes del nombre o del código, agrega doce."
      campo={campo}
      buscar={async (texto) =>
        (await api.get<{ datos: Producto[] }>('/productos', { params: { buscar: separar(texto).codigo, limite: 8, sucursalId: sucursalId || undefined } })).data.datos.filter((p) => p.activo)}
      exacto={(p, texto) => p.codigosBarra.includes(separar(texto).codigo) || p.sku.toLowerCase() === separar(texto).codigo.toLowerCase()}
      opcion={(p) => <>{p.nombre} <span className="tenue chico">{p.sku} · {formatearPesos(p.precio)}</span></>}
      alElegir={(p, texto) => alElegir(p, separar(texto).n)}
    />
  );
}
