import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/** El QR como SVG: nítido a cualquier tamaño y sin depender de un servicio externo. */
export default function Qr({ texto, etiqueta }: {
  texto: string;
  /** Qué lee un lector de pantalla. Sin ella, el mismo texto del código: si lleva un secreto, hay que indicarla. */
  etiqueta?: string;
}) {
  const { lado, camino } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(texto);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { lado: n + 8, camino: d };
  }, [texto]);
  return (
    <svg viewBox={`0 0 ${lado} ${lado}`} role="img" aria-label={etiqueta ?? `Código QR de ${texto}`} shapeRendering="crispEdges">
      <path fill="#fff" d={`M0 0h${lado}v${lado}H0z`} />
      <path fill="#000" d={camino} />
    </svg>
  );
}
