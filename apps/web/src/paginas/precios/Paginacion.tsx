export function Paginacion({ desde, porPagina, total, alCambiar }: { desde: number; porPagina: number; total: number; alCambiar(desde: number): void }) {
  if (total <= porPagina) return null;
  return (
    <div className="paginacion">
      <span className="tenue">{desde + 1}–{Math.min(desde + porPagina, total)} de {total.toLocaleString('es-CL')}</span>
      <button type="button" className="boton secundario chico" disabled={desde === 0} onClick={() => alCambiar(Math.max(desde - porPagina, 0))}>Anterior</button>
      <button type="button" className="boton secundario chico" disabled={desde + porPagina >= total} onClick={() => alCambiar(desde + porPagina)}>Siguiente</button>
    </div>
  );
}
