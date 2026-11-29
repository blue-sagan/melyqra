import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import CheckoutPage from './pages/CheckoutPage.tsx'
import { AuthProvider } from './lib/auth.tsx'
import { registerServiceWorker } from './lib/pwa'
import { ErrorBoundary } from './lib/ErrorBoundary'
import { installErrorTracking } from './lib/telemetry'

installErrorTracking()

// The hosted checkout renders on its own: it may live inside a merchant's
// iframe, so it skips the dashboard auth provider and the service worker.
const isCheckout = window.location.pathname.startsWith('/checkout/')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {isCheckout ? <CheckoutPage /> : <AuthProvider><App /></AuthProvider>}
    </ErrorBoundary>
  </StrictMode>,
)

if (!isCheckout) registerServiceWorker()
