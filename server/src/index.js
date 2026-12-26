import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = await createApp(config);
const port = await app.start();
console.log(`Krikbuzz Live on http://localhost:${port} (llm: ${config.llmProviders.map((p) => p.model).join(', ') || 'off'})`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.stop();
    process.exit(0);
  });
}
