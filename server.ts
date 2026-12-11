import { app } from './server/app.ts';

async function startServer() {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
    throw new Error('Production requests must be handled by the Vercel serverless API functions.');
  }

  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);

  const requestedPort = process.env.PORT ? Number(process.env.PORT) : 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }
  const server = app.listen(requestedPort, '0.0.0.0', () => {
    const address = server.address();
    const port =
      typeof address === 'object' && address !== null ? address.port : requestedPort;
    console.log(`Development server listening on port ${port}.`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
