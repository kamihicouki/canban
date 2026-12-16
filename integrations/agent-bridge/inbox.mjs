import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const pageSize = 20;

export function openInbox(dataDirectory) {
  const directory = join(dataDirectory, 'agent-bridge');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || (dir.mode & 0o077)) throw new Error('inbox requires a private directory');

  const file = join(directory, 'inbox.sqlite');
  try {
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('inbox requires a private database');

  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        reply_to TEXT REFERENCES messages(id),
        request_id TEXT NOT NULL,
        UNIQUE (sender, request_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS messages_inbox ON messages(recipient, seq);
    `);
    const received = db.prepare('SELECT seq, sender FROM messages WHERE id = ? AND recipient = ?');
    const page = db.prepare(`
      SELECT id, sender, body, created_at AS createdAt, reply_to AS replyTo
      FROM messages WHERE recipient = ? AND seq < ? ORDER BY seq DESC LIMIT ?
    `);
    const insert = db.prepare(`
      INSERT INTO messages (id, sender, recipient, body, created_at, reply_to, request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (sender, request_id) DO NOTHING
    `);
    const byRequest = db.prepare(`
      SELECT id, recipient, body, created_at AS createdAt, reply_to AS replyTo
      FROM messages WHERE sender = ? AND request_id = ?
    `);
    return {
      list(recipient, beforeMessageId) {
        const cursor = beforeMessageId && received.get(beforeMessageId, recipient);
        if (beforeMessageId && !cursor) return null;
        const rows = page.all(recipient, cursor?.seq ?? Number.MAX_SAFE_INTEGER, pageSize + 1);
        const messages = rows.slice(0, pageSize);
        return { messages, nextBeforeMessageId: rows.length > pageSize ? messages.at(-1).id : null };
      },
      senderOf(recipient, messageId) {
        return received.get(messageId, recipient)?.sender;
      },
      put({ sender, recipient, body, requestId, replyTo = null }) {
        // The unique constraint makes simultaneous retries share one persisted receipt.
        insert.run(randomUUID(), sender, recipient, body, new Date().toISOString(), replyTo, requestId);
        const saved = byRequest.get(sender, requestId);
        if (saved.recipient !== recipient || saved.body !== body || saved.replyTo !== replyTo) return null;
        return { id: saved.id, createdAt: saved.createdAt };
      },
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
