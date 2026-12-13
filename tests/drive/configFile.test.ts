import { describe, expect, it } from 'vitest';
import {
  DRIVE_CONFIG_MIME_TYPE,
  DRIVE_CONFIG_NAME,
  DRIVE_CONFIG_PROPERTY,
  DriveConfigRepository,
  type DriveConfigSnapshot,
} from '../../src/lib/drive/configFile.js';
import { serializeConfigYaml, validateConfig } from '../../src/lib/config/schema.js';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';
import {
  MemoryDriveApi,
  memoryFile,
  memoryFolder,
  type MemoryDriveFile,
} from './memoryDriveApi.js';

const ROOT_ID = 'invoice-root';
const CONFIG_ID = 'config-file';

const config = appConfig({
  calendarId: 'calendar@example.test',
  calendarName: 'Teaching',
  studios: { Studio: studio({ fullName: 'Studio GmbH' }) },
  invoiceSequenceByYear: { '2026': 8 },
});

function folder(id = ROOT_ID, driveId: string | null = null): MemoryDriveFile {
  return memoryFolder(id, 'Invoices', [], { driveId, ownedByMe: driveId === null });
}

function file(
  overrides: Partial<MemoryDriveFile> = {},
  body = serializeConfigYaml(config)
): MemoryDriveFile {
  const bytes = new TextEncoder().encode(body);
  return memoryFile({
    id: CONFIG_ID,
    name: DRIVE_CONFIG_NAME,
    mimeType: DRIVE_CONFIG_MIME_TYPE,
    parents: [ROOT_ID],
    size: String(bytes.byteLength),
    properties: { ...DRIVE_CONFIG_PROPERTY },
    bytes,
    ...overrides,
  });
}

function snapshot(configFile = file()): DriveConfigSnapshot {
  return { file: configFile, config: structuredClone(config) };
}

function repository(...files: MemoryDriveFile[]) {
  const api = new MemoryDriveApi(files);
  return { api, repo: new DriveConfigRepository(api) };
}

describe('DriveConfigRepository', () => {
  it('loads one exact configuration file by ID without Drive-wide discovery', async () => {
    const { api, repo } = repository(
      folder(),
      file(),
      folder('other-root'),
      file({ id: 'config-2', parents: ['other-root'] })
    );

    await expect(repo.loadByFileId(CONFIG_ID)).resolves.toMatchObject({
      file: { id: CONFIG_ID, parents: [ROOT_ID] },
      config,
    });
    expect(api.listRequests()).toEqual([]);
  });

  it.each<[string, Partial<MemoryDriveFile>, string | undefined, string]>([
    ['wrong name', { name: 'config.yaml' }, undefined, 'invalidResponse'],
    ['wrong MIME type', { mimeType: 'text/yaml' }, undefined, 'invalidResponse'],
    ['wrong marker', { properties: {} }, undefined, 'invalidResponse'],
    ['trashed', { trashed: true }, undefined, 'notFound'],
    ['missing ETag', { etag: null }, undefined, 'invalidResponse'],
    ['no parent', { parents: [] }, undefined, 'corrupt'],
    ['multiple parents', { parents: [ROOT_ID, 'other'] }, undefined, 'corrupt'],
    ['invalid YAML', {}, 'not: [valid', 'corrupt'],
  ])('rejects direct lookup with %s', async (_label, overrides, body, code) => {
    const { api, repo } = repository(folder(), file(overrides, body));

    await expect(repo.loadByFileId(CONFIG_ID)).rejects.toMatchObject({ code, fileId: CONFIG_ID });
    expect(api.listRequests()).toEqual([]);
  });

  it('rejects a Drive response for a different file ID', async () => {
    const { api, repo } = repository(folder(), file());
    const different = file({ id: 'different' });
    api.downloadFile = async () => ({ file: different, bytes: different.bytes });

    await expect(repo.loadByFileId(CONFIG_ID)).rejects.toMatchObject({
      code: 'invalidResponse',
      fileId: CONFIG_ID,
    });
  });

  it('lists every recovery candidate across pages in stable order', async () => {
    const api = new MemoryDriveApi([folder(), file({ id: 'config-b' }), file({ id: 'config-a' })], {
      maxPageSize: 1,
    });

    await expect(new DriveConfigRepository(api).discoverCandidates()).resolves.toMatchObject([
      { id: 'config-a' },
      { id: 'config-b' },
    ]);
  });

  it('limits selected-folder inspection to direct children', async () => {
    const { repo } = repository(
      folder(),
      folder('other-root'),
      file({ id: 'selected-config' }),
      file({ id: 'other-config', parents: ['other-root'] })
    );

    await expect(repo.listDirectChildren(ROOT_ID)).resolves.toMatchObject([
      { id: 'selected-config' },
    ]);
  });

  it.each([
    ['My Drive', null],
    ['a Shared Drive', 'shared-drive'],
  ])('loads one exact unified YAML file in %s', async (_label, driveId) => {
    const { repo } = repository(
      folder(ROOT_ID, driveId),
      file({ driveId, ownedByMe: driveId === null })
    );

    await expect(repo.loadByFileId(CONFIG_ID)).resolves.toMatchObject({
      file: { id: CONFIG_ID, parents: [ROOT_ID], driveId },
      config,
    });
  });

  it('ignores wrong names, MIME types, and markers', async () => {
    const { repo } = repository(
      folder(),
      file({ id: 'wrong-name', name: 'config.yaml' }),
      file({ id: 'wrong-mime', mimeType: 'text/yaml' }),
      file({ id: 'wrong-marker', properties: {} })
    );

    await expect(repo.discoverCandidates()).resolves.toEqual([]);
  });

  it('creates one YAML file under the selected root', async () => {
    const api = new MemoryDriveApi([folder()], { generatedIds: [CONFIG_ID] });

    await expect(new DriveConfigRepository(api).create(ROOT_ID, config)).resolves.toMatchObject({
      file: { id: CONFIG_ID, parents: [ROOT_ID] },
      config,
    });
    expect(api.file(CONFIG_ID)).toMatchObject({
      name: DRIVE_CONFIG_NAME,
      mimeType: DRIVE_CONFIG_MIME_TYPE,
      properties: DRIVE_CONFIG_PROPERTY,
    });
  });

  it('replaces content in place and preserves the file identity', async () => {
    const { api, repo } = repository(folder(), file());
    const next = { ...config, teacher: teacher({ name: 'Changed' }) };

    const result = await repo.replace(snapshot(), next);

    expect(result.file).toMatchObject({ id: CONFIG_ID, parents: [ROOT_ID] });
    expect(result.config.teacher.name).toBe('Changed');
    expect(api.file(CONFIG_ID)).toMatchObject({ version: '2', parents: [ROOT_ID] });
  });

  it('keeps a pending invoice through settings saves and prevents moving its root', async () => {
    const { api, repo } = repository(folder(), folder('target-root'), file());
    const pending = {
      'studio:2026-08': {
        fileId: 'pdf-8',
        operationId: 'operation-8',
        sequence: 8,
        expiresAt: Date.now() + 60_000,
      },
    };
    const reserved = await repo.replace(snapshot(), config, pending);
    const saved = await repo.replace(reserved, { ...config, calendarName: 'Changed' });
    expect(saved.config).not.toHaveProperty('pendingInvoices');
    expect(saved.pendingInvoices).toEqual(pending);
    await expect(repo.move(saved, 'target-root')).rejects.toMatchObject({ code: 'conflict' });
    expect(api.file(CONFIG_ID).parents).toEqual([ROOT_ID]);

    await repo.replace(saved, saved.config, {});
    expect(new TextDecoder().decode(api.file(CONFIG_ID).bytes)).not.toContain('pendingInvoices');
  });

  it.each([
    ['missing file ID', { operationId: 'op', sequence: 8, expiresAt: 0 }],
    ['sequence above the counter', { fileId: 'pdf', operationId: 'op', sequence: 9, expiresAt: 0 }],
  ])('rejects a pending invoice with %s', async (_, claim) => {
    const yaml = `${serializeConfigYaml(config)}\npendingInvoices:\n  studio:2026-08: ${JSON.stringify(claim)}`;
    const { repo } = repository(folder(), file({}, yaml));
    await expect(repo.loadByFileId(CONFIG_ID)).rejects.toMatchObject({ code: 'corrupt' });
  });

  it('preserves a typed stale-ETag conflict', async () => {
    const { repo } = repository(folder(), file({ etag: '"current"' }));

    await expect(repo.replace(snapshot(file({ etag: '"stale"' })), config)).rejects.toMatchObject({
      code: 'conflict',
      status: 412,
      fileId: CONFIG_ID,
    });
  });

  it('moves the same file ID without changing YAML content', async () => {
    const { repo } = repository(folder(), folder('target-root'), file());

    const result = await repo.move(snapshot(), 'target-root');

    expect(result.file).toMatchObject({ id: CONFIG_ID, parents: ['target-root'] });
    expect(result.config).toEqual(validateConfig(config));
  });
});
