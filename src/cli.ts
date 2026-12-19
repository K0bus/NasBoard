/**
 * Account administration from the server, e.g. to create the first admin:
 *   docker exec -it nasboard node dist/cli.js user:create alice
 * The password is read from the terminal without echo (or from stdin when it is not a TTY).
 */
import { createInterface } from 'node:readline';
import { AuditLog } from './auth/audit.js';
import { SessionStore } from './auth/sessions.js';
import { AccountError, type Role, UserStore } from './auth/users.js';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';

const USAGE = `Usage :
  node dist/cli.js user:list
  node dist/cli.js user:create <nom> [--role admin|viewer]   (admin par défaut)
  node dist/cli.js user:password <nom>                      (ferme ses sessions)
  node dist/cli.js user:enable <nom>`;

let pipedLines: Promise<string[]> | undefined;
let pipedIndex = 0;

/** Non-interactive use (`... | node dist/cli.js`): one line of stdin per question. */
async function nextPipedLine(): Promise<string> {
  pipedLines ??= (async () => {
    const lines: string[] = [];
    for await (const line of createInterface({ input: process.stdin })) lines.push(line);
    return lines;
  })();
  return (await pipedLines)[pipedIndex++] ?? '';
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    process.stdout.write(prompt);
    if (!input.isTTY) {
      process.stdout.write('\n');
      nextPipedLine().then(resolve, reject);
      return;
    }
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(false);
          input.pause();
          input.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          input.setRawMode(false);
          reject(new Error('annulé'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    input.on('data', onData);
  });
}

async function askNewPassword(): Promise<string> {
  const password = await readHidden('Mot de passe : ');
  const confirm = await readHidden('Confirmation : ');
  if (password !== confirm) throw new AccountError('La confirmation ne correspond pas.');
  return password;
}

async function main(argv: string[]): Promise<number> {
  const [command, name, ...rest] = argv;
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const users = new UserStore(db);
  const audit = new AuditLog(db);
  try {
    switch (command) {
      case 'user:list':
        for (const u of users.list()) {
          console.log(`${u.username}\t${u.role}${u.disabled ? '\tdésactivé' : ''}`);
        }
        return 0;
      case 'user:create': {
        if (!name) break;
        const roleArg = rest[rest.indexOf('--role') + 1];
        const role: Role = rest.includes('--role') ? (roleArg as Role) : 'admin';
        if (role !== 'admin' && role !== 'viewer') break;
        const created = await users.create(name, await askNewPassword(), role);
        audit.record('user.create', { username: 'cli', detail: `${created.username} (${role})` });
        console.log(`Compte « ${created.username} » créé (${role}).`);
        return 0;
      }
      case 'user:password': {
        const user = name ? users.credentials(name)?.user : undefined;
        if (!user) throw new AccountError('Utilisateur introuvable.');
        await users.setPassword(user.id, await askNewPassword());
        // Lifetimes do not matter to close sessions.
        new SessionStore(db, users, { ttlDays: 1, idleDays: 1 }).destroyForUser(user.id);
        audit.record('user.password', { username: 'cli', detail: user.username });
        console.log(`Mot de passe de « ${user.username} » changé ; ses sessions sont fermées.`);
        return 0;
      }
      case 'user:enable': {
        const user = name ? users.credentials(name)?.user : undefined;
        if (!user) throw new AccountError('Utilisateur introuvable.');
        users.setDisabled(user.id, false);
        audit.record('user.enable', { username: 'cli', detail: user.username });
        console.log(`Compte « ${user.username} » réactivé.`);
        return 0;
      }
    }
    console.error(USAGE);
    return 2;
  } catch (err) {
    if (err instanceof AccountError || (err instanceof Error && err.message === 'annulé')) {
      console.error(err.message);
      return 1;
    }
    throw err;
  } finally {
    db.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
