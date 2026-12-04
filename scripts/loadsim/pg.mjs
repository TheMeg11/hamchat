// Throw-away Postgres for the simulation (port 55433, postgres/sim). Ctrl-C / SIGTERM stops it.
import EmbeddedPostgres from 'embedded-postgres';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'hamchat-simpg-'));
const pg = new EmbeddedPostgres({databaseDir: dir, user: 'postgres', password: 'sim', port: 55433,
                                 persistent: false, onLog: () => {}, onError: console.error});
await pg.initialise(); await pg.start();
console.log('PG READY');
const stop = async () => { await pg.stop(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
setInterval(() => {}, 1 << 30);
