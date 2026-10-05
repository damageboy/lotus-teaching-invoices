import { describe, expect, it, vi } from 'vitest';
import type { DriveApi, DriveListPage } from '../../src/lib/drive/api.js';
import { DriveFolderService, type DriveLocation } from '../../src/lib/drive/folders.js';
import type { DriveFileRecord } from '../../src/lib/drive/types.js';
import { memoryFolder } from './memoryDriveApi.js';

function folder(
  id: string,
  name: string,
  overrides: Partial<DriveFileRecord> = {}
): DriveFileRecord {
  const { bytes: _bytes, ...record } = memoryFolder(id, name, ['root'], overrides);
  return record;
}

/** Folder inside Shared Drive `drive-1`. */
function sharedFolder(id: string, name: string, overrides: Partial<DriveFileRecord> = {}) {
  return folder(id, name, { driveId: 'drive-1', ownedByMe: false, ...overrides });
}

function service(overrides: Partial<DriveApi> = {}): DriveFolderService {
  const unsupported = async (): Promise<never> => {
    throw new Error('unexpected Drive API call');
  };
  return new DriveFolderService({
    listSharedDrives: unsupported,
    listFiles: unsupported,
    getFile: unsupported,
    downloadFile: unsupported,
    generateFileIds: unsupported,
    createFolder: unsupported,
    createFile: unsupported,
    updateFile: unsupported,
    patchMetadata: unsupported,
    ...overrides,
  });
}

/** listFiles mock returning each page once, in order. */
function pages(...results: DriveListPage<DriveFileRecord>[]) {
  const listFiles = vi.fn<DriveApi['listFiles']>();
  for (const result of results) listFiles.mockResolvedValueOnce(result);
  return listFiles;
}

/** getFile mock resolving by ID. */
function files(...records: DriveFileRecord[]) {
  return vi.fn<DriveApi['getFile']>(async ({ fileId }) => {
    const record = records.find(({ id }) => id === fileId);
    if (record == null) throw new Error(`unexpected file ID: ${fileId}`);
    return record;
  });
}

const myDrive: DriveLocation = { kind: 'myDrive', id: 'root', name: 'My Drive', driveId: null };

function sharedDrive(id = 'drive-1', name = 'Team Drive'): DriveLocation {
  return { kind: 'sharedDrive', id, name, driveId: id };
}

const canonicalRoot = folder('canonical-root-1', 'My Drive label', { parents: [] });
const getRoot = () => vi.fn<DriveApi['getFile']>().mockResolvedValue(canonicalRoot);

describe('DriveFolderService.listLocations', () => {
  it('returns My Drive plus every paged Shared Drive and deduplicates IDs', async () => {
    const listSharedDrives = vi
      .fn<DriveApi['listSharedDrives']>()
      .mockResolvedValueOnce({
        items: [
          { id: 'drive-2', name: 'Second' },
          { id: 'drive-1', name: 'First' },
        ],
        nextPageToken: 'next-1',
      })
      .mockResolvedValueOnce({
        items: [
          { id: 'drive-1', name: 'Duplicate label is ignored' },
          { id: 'drive-3', name: 'Third' },
        ],
        nextPageToken: null,
      });

    await expect(service({ listSharedDrives }).listLocations()).resolves.toEqual([
      myDrive,
      sharedDrive('drive-2', 'Second'),
      sharedDrive('drive-1', 'First'),
      sharedDrive('drive-3', 'Third'),
    ]);
  });

  it.each([
    ['blank page token', [], '   '],
    ['repeated page token', [], 'next-1'],
    ['record without ID', [{ id: '', name: 'No ID' }], null],
    ['record without name', [{ id: 'drive-1', name: '' }], null],
  ])('rejects a Shared Drive %s', async (_label, items, nextPageToken) => {
    const listSharedDrives = vi
      .fn<DriveApi['listSharedDrives']>()
      .mockResolvedValueOnce({ items, nextPageToken: 'next-1' })
      .mockResolvedValue({ items, nextPageToken });

    await expect(service({ listSharedDrives }).listLocations()).rejects.toMatchObject({
      code: 'invalidResponse',
    });
  });
});

describe('DriveFolderService.listChildren', () => {
  it('scopes the Drive query to the Shared Drive and escapes the parent ID', async () => {
    const parentId = "folder-'\\one";
    const listed = sharedFolder('child-1', 'Child', { parents: [parentId] });
    const listFiles = pages({ items: [listed], nextPageToken: 'next-1' });

    await expect(service({ listFiles }).listChildren(sharedDrive(), parentId)).resolves.toEqual({
      folders: [listed],
      nextPageToken: 'next-1',
    });
    expect(listFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        corpora: 'drive',
        driveId: 'drive-1',
        query: expect.stringContaining("'folder-\\'\\\\one' in parents"),
      })
    );
  });

  it('resolves the My Drive root alias to its canonical ID as parent authority', async () => {
    const listed = folder('child-1', 'Child', { parents: ['canonical-root-1'] });
    const listFiles = pages({ items: [listed], nextPageToken: null });

    await expect(
      service({ getFile: getRoot(), listFiles }).listChildren(myDrive, 'root')
    ).resolves.toEqual({ folders: [listed], nextPageToken: null });
  });

  it.each<[string, Partial<DriveFileRecord>]>([
    ['still identified by the root alias', { id: 'root' }],
    ['from a Shared Drive', { driveId: 'drive-1' }],
    ['not owned by the user', { ownedByMe: false }],
    ['not a folder', { mimeType: 'application/pdf' }],
    ['trashed', { trashed: true }],
    ['not the actual root', { parents: ['another-parent'] }],
  ])('rejects a %s My Drive root resolution before listing', async (_label, overrides) => {
    const getFile = vi.fn<DriveApi['getFile']>().mockResolvedValue({
      ...canonicalRoot,
      ...overrides,
    });
    const listFiles = vi.fn<DriveApi['listFiles']>();

    await expect(
      service({ getFile, listFiles }).listChildren(myDrive, 'root')
    ).rejects.toMatchObject({ code: 'invalidResponse' });
    expect(listFiles).not.toHaveBeenCalled();
  });

  it('deduplicates folder IDs within a page', async () => {
    const first = folder('child-1', 'First label', { parents: ['folder-1'] });
    const listFiles = pages({
      items: [first, folder('child-1', 'Second label', { parents: ['folder-1'] })],
      nextPageToken: null,
    });

    await expect(service({ listFiles }).listChildren(myDrive, 'folder-1')).resolves.toEqual({
      folders: [first],
      nextPageToken: null,
    });
  });

  it.each([
    ['blank input token', '   ', null],
    ['blank response token', undefined, '   '],
    ['repeated response token', 'page-2', 'page-2'],
  ])('rejects a %s', async (_label, pageToken, nextPageToken) => {
    const listFiles = pages({ items: [], nextPageToken });

    await expect(
      service({ listFiles }).listChildren(myDrive, 'folder-1', pageToken)
    ).rejects.toMatchObject({ code: 'invalidResponse' });
  });

  it.each<[string, DriveLocation, Partial<DriveFileRecord>]>([
    ['a non-folder MIME type', sharedDrive(), { mimeType: 'application/pdf' }],
    ['a trashed folder', sharedDrive(), { trashed: true }],
    ['a folder outside the requested parent', sharedDrive(), { parents: ['other-parent'] }],
    ['a Shared Drive folder from another drive', sharedDrive(), { driveId: 'drive-2' }],
    ['a My Drive child claiming a Shared Drive identity', myDrive, { ownedByMe: true }],
  ])('rejects %s returned by a child query', async (_label, location, overrides) => {
    const listFiles = pages({
      items: [sharedFolder('child-1', 'Child', { parents: ['parent-1'], ...overrides })],
      nextPageToken: null,
    });

    await expect(service({ listFiles }).listChildren(location, 'parent-1')).rejects.toMatchObject({
      code: 'invalidResponse',
      fileId: 'child-1',
    });
  });
});

describe('DriveFolderService.createChild', () => {
  it('creates and validates a Shared Drive child with Shared Drive support', async () => {
    const created = sharedFolder('created-1', 'Final', { parents: ['parent-1'] });
    const createFolder = vi.fn<DriveApi['createFolder']>().mockResolvedValue(created);

    await expect(
      service({ createFolder }).createChild(sharedDrive(), 'parent-1', 'Final')
    ).resolves.toEqual(created);
    expect(createFolder).toHaveBeenCalledWith({
      name: 'Final',
      parentId: 'parent-1',
      supportsAllDrives: true,
    });
  });

  it('resolves the My Drive root alias and creates against its canonical ID', async () => {
    const created = folder('created-1', 'Invoices', { parents: ['canonical-root-1'] });
    const createFolder = vi.fn<DriveApi['createFolder']>().mockResolvedValue(created);

    await service({ getFile: getRoot(), createFolder }).createChild(myDrive, 'root', 'Invoices');

    expect(createFolder).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'canonical-root-1' })
    );
  });

  it.each<[string, Partial<DriveFileRecord>]>([
    ['wrong name', { name: 'Not Final' }],
    ['wrong parent', { parents: ['other-parent'] }],
    ['wrong MIME type', { mimeType: 'application/pdf' }],
    ['trashed result', { trashed: true }],
  ])('rejects a created child with the %s', async (_label, overrides) => {
    const createFolder = vi
      .fn<DriveApi['createFolder']>()
      .mockResolvedValue(folder('created-1', 'Final', { parents: ['folder-1'], ...overrides }));

    await expect(
      service({ createFolder }).createChild(myDrive, 'folder-1', 'Final')
    ).rejects.toMatchObject({ code: 'invalidResponse', fileId: 'created-1' });
  });
});

describe('DriveFolderService.stageRoot', () => {
  const root = folder('root-1', 'Invoices');
  const final = folder('final-1', 'Final', { parents: ['root-1'] });

  it('stages the fresh root and the one existing Final folder across pages', async () => {
    const freshRoot = folder('root-1', 'Fresh Invoice Label', { parents: ['parent-1'] });
    const listFiles = pages(
      { items: [folder('drafts-1', 'Drafts', { parents: ['root-1'] })], nextPageToken: 'page-2' },
      { items: [final], nextPageToken: null }
    );
    const createFolder = vi.fn<DriveApi['createFolder']>();

    await expect(
      service({ listFiles, getFile: files(freshRoot, final), createFolder }).stageRoot(
        folder('root-1', 'Stale Invoice Label', { parents: ['parent-1'] })
      )
    ).resolves.toEqual({
      root: { folderId: 'root-1', driveId: null, folderName: 'Fresh Invoice Label' },
      rootFile: freshRoot,
      finalFolder: final,
    });
    expect(createFolder).not.toHaveBeenCalled();
  });

  it('creates Final only when none exists and exact-GETs the created folder', async () => {
    const sharedRoot = sharedFolder('root-1', 'Invoices', { parents: ['drive-1'] });
    const created = sharedFolder('final-created', 'Final', { parents: ['root-1'] });
    const exactFinal = { ...created, version: '2' };
    const listFiles = pages(
      { items: [], nextPageToken: null },
      { items: [created], nextPageToken: null }
    );
    const createFolder = vi.fn<DriveApi['createFolder']>().mockResolvedValue(created);

    await expect(
      service({ getFile: files(sharedRoot, exactFinal), listFiles, createFolder }).stageRoot(
        sharedRoot
      )
    ).resolves.toEqual({
      root: { folderId: 'root-1', driveId: 'drive-1', folderName: 'Invoices' },
      rootFile: sharedRoot,
      finalFolder: exactFinal,
    });
    expect(createFolder).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Final', parentId: 'root-1' })
    );
  });

  it('blocks a concurrent distinct Final folder discovered after creation', async () => {
    const created = folder('final-created', 'Final', { parents: ['root-1'] });
    const racer = folder('final-racer', 'Final', { parents: ['root-1'] });
    const listFiles = pages(
      { items: [], nextPageToken: null },
      { items: [created], nextPageToken: 'post-page-2' },
      { items: [racer], nextPageToken: null }
    );
    const createFolder = vi.fn<DriveApi['createFolder']>().mockResolvedValue(created);

    await expect(
      service({ getFile: files(root, created), listFiles, createFolder }).stageRoot(root)
    ).rejects.toMatchObject({
      code: 'duplicateFinalFolder',
      fileIds: ['final-created', 'final-racer'],
    });
  });

  it('rejects creation when the created Final is not visible after full re-enumeration', async () => {
    const created = folder('final-created', 'Final', { parents: ['root-1'] });
    const listFiles = pages(
      { items: [], nextPageToken: null },
      { items: [folder('drafts-1', 'Drafts', { parents: ['root-1'] })], nextPageToken: 'p-2' },
      { items: [], nextPageToken: null }
    );
    const createFolder = vi.fn<DriveApi['createFolder']>().mockResolvedValue(created);

    await expect(
      service({ getFile: files(root, created), listFiles, createFolder }).stageRoot(root)
    ).rejects.toMatchObject({ code: 'conflict', fileId: 'final-created' });
  });

  it('blocks two distinct direct Final folders across pages without creating one', async () => {
    const listFiles = pages(
      { items: [folder('f1', 'Final', { parents: ['root-1'] })], nextPageToken: 'page-2' },
      { items: [folder('f2', 'Final', { parents: ['root-1'] })], nextPageToken: null }
    );
    const createFolder = vi.fn<DriveApi['createFolder']>();

    await expect(
      service({ listFiles, getFile: files(root), createFolder }).stageRoot(root)
    ).rejects.toMatchObject({ code: 'duplicateFinalFolder', fileIds: ['f1', 'f2'] });
    expect(createFolder).not.toHaveBeenCalled();
  });

  it('deduplicates the same Final ID repeated across pages', async () => {
    const listFiles = pages(
      { items: [final], nextPageToken: 'page-2' },
      { items: [final], nextPageToken: null }
    );

    await expect(
      service({ listFiles, getFile: files(root, final) }).stageRoot(root)
    ).resolves.toMatchObject({ finalFolder: { id: 'final-1' } });
  });

  it('rejects a repeated child page token while enumerating Final folders', async () => {
    const listFiles = pages(
      { items: [], nextPageToken: 'page-2' },
      { items: [], nextPageToken: 'page-2' }
    );

    await expect(
      service({ listFiles, getFile: files(root) }).stageRoot(root)
    ).rejects.toMatchObject({ code: 'invalidResponse' });
  });

  it.each<[string, Partial<DriveFileRecord>, string]>([
    [
      'without canListChildren',
      { capabilities: { ...root.capabilities, canListChildren: false } },
      'permission',
    ],
    [
      'without canAddChildren',
      { capabilities: { ...root.capabilities, canAddChildren: false } },
      'permission',
    ],
    ['with a changed ID', { id: 'different-root' }, 'invalidResponse'],
    ['with a changed drive identity', { driveId: 'drive-2' }, 'invalidResponse'],
    ['with a non-folder MIME type', { mimeType: 'application/pdf' }, 'invalidResponse'],
    ['with a trashed state', { trashed: true }, 'invalidResponse'],
  ])('rejects a fresh root %s', async (_label, overrides, code) => {
    const selected = sharedFolder('root-1', 'Invoices', { parents: ['drive-1'] });
    const getFile = vi.fn<DriveApi['getFile']>().mockResolvedValue({ ...selected, ...overrides });

    await expect(service({ getFile }).stageRoot(selected)).rejects.toMatchObject({ code });
  });

  it.each<[string, Partial<DriveFileRecord>, string]>([
    [
      'lacks canListChildren',
      { capabilities: { ...final.capabilities, canListChildren: false } },
      'permission',
    ],
    [
      'lacks canAddChildren',
      { capabilities: { ...final.capabilities, canAddChildren: false } },
      'permission',
    ],
    ['lacks canEdit', { capabilities: { ...final.capabilities, canEdit: false } }, 'permission'],
    ['was renamed', { name: 'Moved Final' }, 'invalidResponse'],
    ['was moved', { parents: ['other-root'] }, 'invalidResponse'],
    ['changed drive identity', { driveId: 'drive-2' }, 'invalidResponse'],
    ['was trashed', { trashed: true }, 'invalidResponse'],
  ])('rejects an exact Final folder that %s', async (_label, overrides, code) => {
    const sharedRoot = sharedFolder('root-1', 'Invoices', { parents: ['drive-1'] });
    const listedFinal = sharedFolder('final-1', 'Final', { parents: ['root-1'] });
    const listFiles = vi
      .fn<DriveApi['listFiles']>()
      .mockResolvedValue({ items: [listedFinal], nextPageToken: null });

    await expect(
      service({
        getFile: files(sharedRoot, { ...listedFinal, ...overrides }),
        listFiles,
      }).stageRoot(sharedRoot)
    ).rejects.toMatchObject({ code, fileId: 'final-1' });
  });
});
