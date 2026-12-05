import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './server.ts';

// Bundled to api/index.js at build time (npm run build:api) and used as the Vercel Function.
let appPromise: ReturnType<typeof createApp> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    appPromise ??= createApp();
    const app = await appPromise;
    return (app as unknown as (a: IncomingMessage, b: ServerResponse) => void)(req, res);
  } catch (err) {
    appPromise = undefined;
    console.error('Function init failed:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Server failed to start' }));
  }
}
