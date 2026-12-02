import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import './styles.css';

export function mountApp(container: HTMLElement) {
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
  return root;
}

/* v8 ignore start */
const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (rootElement) {
  mountApp(rootElement);
}
/* v8 ignore stop */
