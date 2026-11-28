import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Dev-only API routes: URL prefix -> handler module, run inside the Vite dev server. */
const API_ROUTES: Record<string, string> = {
  '/api/aqi': '/api/aqi.ts',
  '/api/plan': '/api/plan.ts',
};

/** The slice of the Vercel response API that the handlers use. */
interface DevResponse extends ServerResponse {
  status(code: number): DevResponse;
  json(data: unknown): DevResponse;
}

/** Copy values from .env files into process.env (OPENAQ_ and GEMINI_ keys always refresh). */
function applyEnvFiles(mode: string): void {
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, value] of Object.entries(env)) {
    if (
      process.env[key] === undefined ||
      key.startsWith('OPENAQ_') ||
      key.startsWith('GEMINI_')
    ) {
      process.env[key] = value;
    }
  }
}

function findHandlerModule(url: string): string | undefined {
  const prefix = Object.keys(API_ROUTES).find((route) => url.startsWith(route));
  return prefix ? API_ROUTES[prefix] : undefined;
}

function parseQuery(rawUrl: string): Record<string, string> {
  const query: Record<string, string> = {};
  new URL(rawUrl, 'http://localhost').searchParams.forEach((value, key) => {
    query[key] = value;
  });
  return query;
}

/** Read the request body as JSON. Throws SyntaxError when it is malformed. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw.trim() ? JSON.parse(raw) : {};
}

function toDevResponse(res: ServerResponse): DevResponse {
  const devRes: DevResponse = Object.assign(res, {
    status(code: number) {
      res.statusCode = code;
      return devRes;
    },
    json(data: unknown) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
      return devRes;
    },
  });
  return devRes;
}

function vayuDevApiPlugin(mode: string): Plugin {
  return {
    name: 'vayu-dev-api',
    configureServer(server) {
      applyEnvFiles(mode);

      server.middlewares.use(async (req, res, next) => {
        const url = req.url;
        const modulePath = url ? findHandlerModule(url) : undefined;
        if (!url || !modulePath) {
          return next();
        }

        try {
          // Re-read env files so key changes apply without restarting the dev server.
          applyEnvFiles(server.config.mode || mode);

          let body: unknown;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            if (!(err instanceof SyntaxError)) throw err;
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Malformed JSON body' }));
            return;
          }

          const { default: handler } = await server.ssrLoadModule(modulePath);
          await handler(
            Object.assign(req, { query: parseQuery(url), body }),
            toDevResponse(res),
          );
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  applyEnvFiles(mode);

  return {
    plugins: [react(), vayuDevApiPlugin(mode)],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
  };
});