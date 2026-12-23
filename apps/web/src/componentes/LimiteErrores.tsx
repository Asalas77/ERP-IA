import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Vite cambia el nombre de los archivos en cada versión: una pestaña abierta antes de actualizar pide uno que ya no existe. */
const esVersionVieja = (e: Error) => /dynamically imported module|Importing a module script failed|error loading dynamically/i.test(e.message);
const RECARGADA = 'erpia.recargada-por-version';

interface Props {
  children: ReactNode;
  /** Al cambiar (por ejemplo, la ruta), se vuelve a intentar. */
  clave?: string;
}

/** Si una página falla al dibujarse, muestra un aviso en su lugar en vez de dejar toda la app en blanco. */
export class LimiteErrores extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Una sola recarga automática por minuto: si el archivo de verdad falta, no queda recargando sin fin.
    const ultima = Number(sessionStorage.getItem(RECARGADA) ?? 0);
    if (esVersionVieja(error) && Date.now() - ultima > 60_000) {
      sessionStorage.setItem(RECARGADA, String(Date.now()));
      window.location.reload();
      return;
    }
    console.error('Una página falló', error, info.componentStack);
  }

  componentDidUpdate(previas: Props) {
    if (this.state.error && previas.clave !== this.props.clave) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const vieja = esVersionVieja(error);
    return (
      <div className="pagina limite-errores" role="alert">
        <h1>{vieja ? 'Hay una versión nueva de ERP-IA' : 'Esta página tuvo un problema'}</h1>
        <p className="tenue">
          {vieja ? 'Recarga la página para seguir trabajando con ella.' : 'Lo que ya guardaste está a salvo. Recarga la página; si vuelve a pasar, avisa a soporte con el texto de abajo.'}
        </p>
        {!vieja && <pre className="limite-detalle">{error.message}</pre>}
        <div className="acciones">
          <button type="button" className="boton primario" onClick={() => window.location.reload()}>Recargar</button>
          <a className="boton secundario" href="/">Ir al inicio</a>
        </div>
      </div>
    );
  }
}
