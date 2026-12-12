import { buildApp } from './app.js';
import { env } from './env.js';
import { startDailyPass } from './tasks.js';

const app = await buildApp();
await app.listen({ port: env.PORT, host: '127.0.0.1' }); // nginx in front; never exposed directly
startDailyPass(app.log);
