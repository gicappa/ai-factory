// Avvia l'app su una porta libera per i test di accettazione.
// I test parlano con l'app solo via HTTP, come farebbe un client vero.
import { createApp } from '../../src/app.mjs';

export async function startApp() {
  const server = createApp();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise(r => server.close(r)),
  };
}
