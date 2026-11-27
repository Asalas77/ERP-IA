/** Separa miles con puntos, como se escribe en Chile: "1234567" -> "1.234.567". Recibe solo dígitos. */
export function agruparMiles(digitos: string): string {
  return digitos.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
