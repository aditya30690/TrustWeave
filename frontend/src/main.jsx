import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import { AuthProvider } from './auth/AuthContext.jsx';
import AppRoutes from './AppRoutes.jsx';
import { ErrorBoundary } from './features/ErrorBoundary.jsx';
import { applyDeviceProfile } from './utils/deviceProfile.js';

applyDeviceProfile(); // lighter visual effects on low-power devices (adds the tw-lite class)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      {/* Last-resort boundary for anything outside a page (for example the sign-in state provider). */}
      <ErrorBoundary name="App">
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </ErrorBoundary>
    </BrowserRouter>
  </StrictMode>,
);
