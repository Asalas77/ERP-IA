# Verificar un webhook de ERP-IA en Python 3, sin dependencias.
# Prueba: python verificar_firma.py  (usa el vector de prueba de la guía)
import hashlib
import hmac
import re
import time

VENTANA_SEGUNDOS = 300


def verificar_webhook(secreto: str, encabezados: dict, cuerpo_crudo: bytes, ahora: int | None = None) -> bool:
    """encabezados en minúscula; cuerpo_crudo tal como llegó, antes de parsear el JSON."""
    ahora = int(time.time()) if ahora is None else ahora
    timestamp = encabezados.get("x-integracion-timestamp", "")
    recibida = encabezados.get("x-integracion-firma", "")
    if not re.fullmatch(r"\d{1,12}", timestamp) or abs(ahora - int(timestamp)) > VENTANA_SEGUNDOS:
        return False
    mac = hmac.new(secreto.encode(), timestamp.encode() + b"." + cuerpo_crudo, hashlib.sha256)
    return hmac.compare_digest("v1=" + mac.hexdigest(), recibida)


if __name__ == "__main__":
    cuerpo = (
        b'{"id":"evt_ejemplo_1","evento":"cliente.guardado","empresa":{"rut":"76.123.456-0"},'
        b'"creadoEn":"2025-12-10T21:33:20.000Z","datos":{"rut":"12.345.678-5","razonSocial":"Comercial Ejemplo SpA"}}'
    )
    encabezados = {
        "x-integracion-timestamp": "1765400000",
        "x-integracion-firma": "v1=d44e6fcf87b218c511e8138e4b1e21c9df47a1ab4f9dc1d6a678d4b167845733",
    }
    ok = verificar_webhook("whsec_ejemplo_no_usar", encabezados, cuerpo, ahora=1765400000)
    print("Firma válida" if ok else "Firma inválida")
    raise SystemExit(0 if ok else 1)
