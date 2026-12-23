import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.use(express.json());

// Gracefully stub Netlify serverless functions used by admin.js so calls fail
// cleanly with JSON instead of returning HTML 404 pages.
app.post('/.netlify/functions/send-push', (_req, res) => {
  res.status(501).json({ error: 'Push broadcast function is not configured in this environment.' });
});

app.post('/.netlify/functions/create-coach', (_req, res) => {
  res.status(501).json({ error: 'Coach creation function is not configured in this environment.' });
});

// Prevent exposing server, config, or SQL migration files via static serving.
const BLOCKED_FILES = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
]);

app.use((req, res, next) => {
  const lowerPath = req.path.toLowerCase();
  if (lowerPath.endsWith('.sql') || BLOCKED_FILES.has(lowerPath)) {
    return res.status(404).send('Not found');
  }
  next();
});

app.use(
  express.static(__dirname, {
    extensions: ['html'],
    dotfiles: 'deny',
  })
);

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`TFA Yomphakathi server running at http://${HOST}:${PORT}`);
});
