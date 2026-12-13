import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { BOX_PHASES } from './box-state.mjs';

export const BOX_RECORD_VERSION = 1;
export class BoxRecordError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BoxRecordError';
    this.uncertainCustody = true;
  }
}

export function boxRecordPath(dir, provider, name) {
  if (!provider || !name) throw new BoxRecordError('Box identity is missing');
  const digest = createHash('sha256').update(`${provider}\0${name}`).digest('hex');
  return join(dir, `box-${digest}.json`);
}

function validate(record, provider, name) {
  if (!record || typeof record !== 'object' || Array.isArray(record))
    throw new BoxRecordError('Box record is unreadable; keep its box and slot');
  if (record.version !== BOX_RECORD_VERSION)
    throw new BoxRecordError('Box record version is unsupported; keep its box and slot');
  if (record.provider !== provider || record.name !== name || !record.dispatchId)
    throw new BoxRecordError('Box record identity differs; keep its box and slot');
  if (!BOX_PHASES.includes(record.phase) || !['running', 'parked', 'ended'].includes(record.want))
    throw new BoxRecordError('Box record state is invalid; keep its box and slot');
  if (typeof record.mayWork !== 'boolean')
    throw new BoxRecordError('Box work custody is unknown; keep its box and slot');
  return record;
}

export async function readBoxRecord(dir, provider, name) {
  let bytes;
  try {
    bytes = await readFile(boxRecordPath(dir, provider, name), 'utf8');
  } catch (error) {
    throw new BoxRecordError(
      `Box record cannot be read; keep its box and slot (${error.code ?? 'I/O'})`,
    );
  }
  try {
    return validate(JSON.parse(bytes), provider, name);
  } catch (error) {
    if (error instanceof BoxRecordError) throw error;
    throw new BoxRecordError('Box record JSON is invalid; keep its box and slot');
  }
}

export async function writeBoxRecord(dir, record, { afterSavedWrite } = {}) {
  validate(record, record?.provider, record?.name);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = boxRecordPath(dir, record.provider, record.name);
  const temporary = `${target}.${randomUUID()}.tmp`;
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    await file.writeFile(`${JSON.stringify(record)}\n`);
    await file.sync();
    await file.close();
    file = null;
    await rename(temporary, target);
    // Directory fsync is available on Unix; Windows does not permit opening it.
    try {
      const directory = await open(dir, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      if (process.platform !== 'win32') throw error;
    }
    await afterSavedWrite?.(structuredClone(record));
  } catch (error) {
    await file?.close();
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return target;
}

export async function listBoxRecordFiles(dir) {
  try {
    return (await readdir(dir)).filter((file) => /^box-[a-f0-9]{64}\.json$/.test(file));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
