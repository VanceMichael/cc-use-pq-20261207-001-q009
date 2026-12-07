import { createHash, timingSafeEqual } from 'node:crypto';
import type { Principal } from '../foundation/model.js';
import { parsePrincipal } from '../foundation/permissions.js';
import { fields, object, requireRule } from '../foundation/validation.js';

interface AccessKey {
  digest: Buffer;
  principal: Principal;
}

const tokenShape = /^[A-Za-z0-9_-]{32,128}$/;

function digest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export class Accounts {
  private readonly keys: AccessKey[];

  constructor(input: unknown) {
    requireRule(Array.isArray(input) && input.length > 0 && input.length <= 1000,
      'account_config', '账号设置必须含 1 至 1000 个条目', 500);
    const digests = new Set<string>();
    this.keys = input.map((item) => {
      const row = object(item);
      fields(row, ['token', 'principal']);
      requireRule(typeof row.token === 'string' && tokenShape.test(row.token), 'account_token',
        '账号令牌须为 32 至 128 位随机字母、数字、连字符或下划线', 500);
      const hash = digest(row.token);
      const fingerprint = hash.toString('hex');
      requireRule(!digests.has(fingerprint), 'duplicate_token', '账号令牌不可重复', 500);
      digests.add(fingerprint);
      return { digest: hash, principal: parsePrincipal(row.principal) };
    });
  }

  authenticate(header: string | undefined): Principal {
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(header ?? '');
    requireRule(match, 'authentication_required', '请提供有效的访问凭据', 401);
    const hash = digest(match[1]);
    let principal: Principal | undefined;
    for (const key of this.keys) {
      if (timingSafeEqual(key.digest, hash)) {
        principal = key.principal;
      }
    }
    requireRule(principal, 'invalid_credential', '无法识别访问凭据', 401);
    return principal;
  }
}
