import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './estilos.css';
import './estilos-inventario.css';
import './estilos-pos.css';
import './estilos-compras.css';
import './estilos-contabilidad.css';
import './estilos-integraciones.css';
import './estilos-tesoreria.css';
import './estilos-impuestos.css';
import './estilos-reportes.css';
import './estilos-presupuestos.css';
import './estilos-produccion.css';
import './estilos-precios.css';
import './estilos-bodega.css';
import './estilos-pedidos.css';
import './estilos-medida.css';
import './estilos-asistente.css';
import './estilos-servicio.css';
import './estilos-navegacion.css';
import './estilos-color.css';
import './estilos-pos-color.css';
import './estilos-ayuda.css';
import './estilos-mesas.css';
import './estilos-correos.css';
import './estilos-aprobaciones.css';
import { alGuardarCambios } from './api';
import { ProveedorAuth } from './auth';
import App from './App';

const cliente = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

// Un cambio puede tocar cualquier otra página (una venta mueve stock, caja y contabilidad): lo que quedó en memoria de las
// que no están a la vista se vuelve a pedir al entrar. La página abierta refresca lo suyo, para no pisar lo que se escribe.
alGuardarCambios(() => void cliente.invalidateQueries({ type: 'inactive', refetchType: 'none' }));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={cliente}>
      <BrowserRouter>
        <ProveedorAuth>
          <App />
        </ProveedorAuth>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
