import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConsoleShell } from './App.js';

const queryClient = new QueryClient();
const rootEl = document.getElementById('root');

if (rootEl !== null) {
  createRoot(rootEl).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ConsoleShell live />
      </QueryClientProvider>
    </StrictMode>,
  );
}
