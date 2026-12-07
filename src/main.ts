import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from './foundation/store.js';
import { integer, requireRule, RuleError } from './foundation/validation.js';
import { CareService } from './service.js';
import { Accounts } from './transport/auth.js';
import { careServer } from './transport/http.js';

function configuration() {
  const accountFile = process.env.CARE_ACCOUNTS;
  const databaseFile = process.env.CARE_DATABASE;
  requireRule(accountFile && databaseFile, 'configuration',
    '请设置 CARE_ACCOUNTS 和 CARE_DATABASE', 500);
  requireRule(resolve(accountFile) !== resolve(databaseFile), 'configuration',
    '账号文件和运行数据库必须分别存储', 500);
  const rawPort = process.env.CARE_PORT ?? '8080';
  requireRule(/^\d+$/.test(rawPort), 'configuration', 'CARE_PORT 必须是端口号', 500);
  const port = integer(Number(rawPort), '服务端口', 1, 65535);
  const accounts = new Accounts(JSON.parse(readFileSync(accountFile, 'utf8')));
  return {
    accounts,
    databaseFile,
    host: process.env.CARE_HOST ?? '127.0.0.1',
    port
  };
}

function main() {
  const { accounts, databaseFile, host, port } = configuration();
  const store = new Store(databaseFile);
  const server = careServer({
    accounts,
    service: new CareService(store),
    clock: () => Math.floor(Date.now() / 60_000),
    log: (message) => process.stderr.write('办理服务异常 ' + message + '\n')
  });
  server.once('error', (error: NodeJS.ErrnoException) => {
    process.stderr.write('服务监听失败 ' + (error.code ?? error.name) + '\n');
    store.close();
    process.exitCode = 1;
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) {
      return;
    }
    stopping = true;
    server.close((error) => {
      store.close();
      if (error) {
        process.exitCode = 1;
      }
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  server.listen(port, host, () => process.stdout.write('托管服务正在监听 ' + host + ':' + port + '\n'));
}

try {
  main();
} catch (error) {
  const message = error instanceof RuleError ? error.message : '无法读取账号文件或打开运行数据库';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}
