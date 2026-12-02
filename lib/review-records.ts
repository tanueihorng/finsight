import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.ts';

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
  return value as Record<string, unknown>;
}

export function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(`${label} must contain 1–${max} characters.`);
  return value.trim();
}

export function reviewToday(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function records(folder: string, filename: string) {
  const dir = path.join(DATA_DIR, folder), file = path.join(dir, filename);
  return {
    read(): unknown {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw new Error('The saved review data could not be read. Restore it before saving.');
      }
    },
    write(value: unknown) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}
