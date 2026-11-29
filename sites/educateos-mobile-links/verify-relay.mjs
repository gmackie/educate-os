import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const dev = spawn('pnpm', ['exec', 'wrangler', 'dev', '--config', 'wrangler.jsonc', '--port', String(port), '--local-upstream', 'mobile.educateos.io', '--upstream-protocol', 'https'], { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'pipe'] });
let ready = false;
// Wrangler prints "Ready on" only after the local proxy is up. On the shared CI
// runners that line can take longer than a minute while other workerd suites run.
const START_TIMEOUT_MS = 180_000;
const output = [];
const remember = chunk => {
  output.push(String(chunk));
  const text = output.join('');
  if (text.length > 8000) output.splice(0, output.length, text.slice(-4000));
};
const runtimeOutput = () => {
  const text = output.join('').trim().slice(-1500);
  return text === '' ? '' : `\n${text}`;
};
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Relay test runtime did not start within ${START_TIMEOUT_MS / 1000}s${runtimeOutput()}`)), START_TIMEOUT_MS);
    const check = chunk => {
      remember(chunk);
      if (!ready && output.join('').includes('Ready on')) { ready = true; clearTimeout(timer); resolve(); }
    };
    dev.stdout.on('data', check);
    dev.stderr.on('data', check);
    dev.once('exit', code => { if (!ready) { clearTimeout(timer); reject(new Error(`Relay test runtime exited: ${code}${runtimeOutput()}`)); } });
  });
  const test = spawn(process.execPath, ['--experimental-transform-types', 'relay.integration.mjs'], { cwd: import.meta.dirname, env: { ...process.env, RELAY_TEST_ORIGIN: `http://127.0.0.1:${port}` }, stdio: 'inherit' });
  const code = await new Promise(resolve => test.once('exit', resolve));
  if (code !== 0) throw new Error('Relay integration failed');
} finally { dev.kill('SIGTERM'); }
