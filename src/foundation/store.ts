import { DatabaseSync } from 'node:sqlite';
import { startingState } from './model.js';
import type { Change, Command, Decision, State } from './model.js';
import { requireRule, stableJson } from './validation.js';

interface StoredCommand {
  signature: string;
  receipt: string;
}

interface StoredChange {
  receipt: string;
}

export interface Receipt extends Change {
  sequence: number;
}

export interface JournalPage {
  entries: Receipt[];
  next: number | null;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS account_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS command_journal (
        sequence INTEGER PRIMARY KEY,
        command_id TEXT NOT NULL UNIQUE,
        signature TEXT NOT NULL,
        receipt TEXT NOT NULL,
        scope TEXT NOT NULL,
        kind TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS journal_scope_order ON command_journal(scope, sequence);
    `);
    this.db.prepare(
      'INSERT OR IGNORE INTO account_state(singleton, payload) VALUES (1, ?)'
    ).run(JSON.stringify(startingState()));
  }

  close(): void {
    this.db.close();
  }

  snapshot(): State {
    const row = this.db.prepare('SELECT payload FROM account_state WHERE singleton = 1').get();
    requireRule(row && typeof row.payload === 'string', 'missing_snapshot', '运行数据库缺少初始状态', 500);
    return JSON.parse(row.payload) as State;
  }

  execute(command: Command, decide: (state: State) => Decision): Receipt {
    const signature = stableJson({
      actor: command.actor,
      kind: command.kind,
      data: command.data
    });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const stored = this.db.prepare(
        'SELECT signature, receipt FROM command_journal WHERE command_id = ?'
      ).get(command.id) as StoredCommand | undefined;
      if (stored) {
        requireRule(stored.signature === signature, 'command_conflict', '该办理单号已用于另一项操作');
        this.db.exec('COMMIT');
        return JSON.parse(stored.receipt) as Receipt;
      }

      const state = this.snapshot();
      requireRule(command.minute >= state.minute, 'clock_regressed', '办理时间早于最近一次生效操作');
      state.minute = command.minute;
      const decision = decide(state);
      const row = this.db.prepare('SELECT coalesce(max(sequence), 0) + 1 AS next FROM command_journal').get();
      requireRule(row && typeof row.next === 'number', 'journal_error', '无法分配办理序号', 500);
      const receipt: Receipt = {
        sequence: row.next,
        commandId: command.id,
        kind: command.kind,
        minute: command.minute,
        actor: command.actor.id,
        scope: command.actor.scope,
        target: decision.target,
        result: decision.value
      };
      this.db.prepare('UPDATE account_state SET payload = ? WHERE singleton = 1').run(JSON.stringify(state));
      this.db.prepare(`
        INSERT INTO command_journal(sequence, command_id, signature, receipt, scope, kind)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(receipt.sequence, command.id, signature, JSON.stringify(receipt), receipt.scope, receipt.kind);
      this.db.exec('COMMIT');
      return receipt;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  journal(after: number, limit: number, scope?: string, kind?: string): JournalPage {
    const conditions = ['sequence > ?'];
    const args: Array<number | string> = [after];
    if (scope !== undefined) {
      conditions.push('scope = ?');
      args.push(scope);
    }
    if (kind !== undefined) {
      conditions.push('kind = ?');
      args.push(kind);
    }
    args.push(limit + 1);
    const rows = this.db.prepare(`
      SELECT receipt FROM command_journal WHERE ${conditions.join(' AND ')}
      ORDER BY sequence LIMIT ?
    `).all(...args) as unknown as StoredChange[];
    const entries = rows.slice(0, limit).map((row) => JSON.parse(row.receipt) as Receipt);
    return {
      entries,
      next: rows.length > limit ? entries.at(-1)!.sequence : null
    };
  }
}
