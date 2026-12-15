import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { ConfirmProvider } from './context/ConfirmContext.jsx';
import { ThemeProvider } from './context/ThemeContext.jsx';
import { PreferencesProvider } from './context/PreferencesContext.jsx';
import { APP_NAME, APP_TAGLINE } from './utils/branding.js';
// PWA (M14): مانیفست/theme-color بر اساس مسیر (پرسنل vs پرتال) + ثبت SW با
// گیت‌های دکترین (بیلد پروداکشن، زمینهٔ امن، غیر Electron) — جزئیات در pwa.js.
import { registerServiceWorker, watchRouting } from './pwa.js';
import './styles/fonts.css';
import './styles/theme.css';
import './styles/print.css';

document.title = `${APP_NAME} — ${APP_TAGLINE}`;

// اینجا بالاتر از روترهاست؛ watchRouting خودش pushState/replaceState را
// می‌پوشاند (+ popstate) و در هر تغییر مسیر لینک‌های PWA را تازه می‌کند.
watchRouting();
window.addEventListener('load', registerServiceWorker);

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider>
      <PreferencesProvider>
        <BrowserRouter>
          <ToastProvider>
            <ConfirmProvider>
              <AuthProvider>
                <App />
              </AuthProvider>
            </ConfirmProvider>
          </ToastProvider>
        </BrowserRouter>
      </PreferencesProvider>
    </ThemeProvider>
  </React.StrictMode>
);
