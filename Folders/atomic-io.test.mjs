// 2026-12-30 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {readJsonWithBackup, writeFileAtomic} from './atomic-io.mjs';
import {CatalogStore, folderOperation, migrateSeeds} from '../Shared-Projects/catalog.mjs';
import {FolderStore} from './store.mjs';
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link import('./atomic-io.test.mjs')}
 */
const makeTemp = async context => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-atomic-'));
	context.after(() => fs.rm(dir, {force: true, recursive: true}));
	return dir;
};
test('t01', async context => {
	const dir = await makeTemp(context);
	const file = path.join(dir, 'state.json');
	let synced = 0;
	let renames = 0;
	const proxyFs = {
		mkdir: fs.mkdir,
		open: async (p, flags) => {
			const fh = await fs.open(p, flags);
			return {close: () => fh.close(), sync: async () => {synced += 1; await fh.sync();}, writeFile: d => fh.writeFile(d)};
		},
		readFile: fs.readFile,
		rename: async (src, dst) => {
			renames += 1;
			if (1 === renames) {
				const err = Error('busy');
				err.code = 'EBUSY';
				throw err;
			}
			await fs.rename(src, dst);
		},
		rm: fs.rm
	};
	await writeFileAtomic(file, '{"a":1}\n', {fs: proxyFs, retryMs: 1});
	assert.equal(1, synced);
	assert.equal(2, renames);
	await writeFileAtomic(file, '{"a":2}\n', {backup: true, fs: proxyFs, retryMs: 1});
	assert.equal('{"a":1}\n', await fs.readFile(file + '.bak', 'utf8'));
	assert.equal('{"a":2}\n', await fs.readFile(file, 'utf8'));
});
test('t02', async context => {
	const dir = await makeTemp(context);
	const file = path.join(dir, 'data.json');
	await writeFileAtomic(file, '{"ok":1}\n');
	await writeFileAtomic(file, '{"ok":2}\n', {backup: true});
	await fs.writeFile(file, Buffer.alloc(64, 0));
	await writeFileAtomic(file, '{"ok":3}\n', {backup: true});
	assert.equal('{"ok":1}\n', await fs.readFile(file + '.bak', 'utf8'));
});
test('t03', async context => {
	const dir = await makeTemp(context);
	const file = path.join(dir, 'ui-folders.json');
	const store = new FolderStore(file);
	await store.load();
	await store.operate({id: 'f1', name: 'Work', parentId: null, type: 'create'});
	await store.operate({id: 'f2', name: 'Side', parentId: null, type: 'create'});
	await fs.writeFile(file, Buffer.alloc(64, 0));
	const recovered = await readJsonWithBackup(file);
	assert.equal(1, recovered.revision);
	const reopened = new FolderStore(file);
	const loaded = await reopened.load();
	assert.equal(1, loaded.revision);
	const operated = await reopened.operate({id: 'f3', name: 'Next', parentId: null, type: 'create'});
	assert.equal(2, operated.revision);
	assert.equal(false, (await fs.readFile(file, 'utf8')).includes('\u0000'));
	await fs.writeFile(file, '{');
	await assert.rejects(() => reopened.operate({id: 'f4', name: 'Fail', parentId: null, type: 'create'}), SyntaxError);
});
test('t04', async context => {
	const dir = await makeTemp(context);
	const file = path.join(dir, 'catalog.json');
	const initial = migrateSeeds([
		{id: 'C1', projects: {'p1': {id: 'p1', name: 'Alpha', rootPaths: ['C:\\work\\alpha']}}, order: ['p1'], folders: {schemaVersion: 1, revision: 0, folders: [], projectFolderMap: {}, collapsedFolderIds: []}},
		{id: 'C2', projects: {}, order: [], folders: {schemaVersion: 1, revision: 0, folders: [], projectFolderMap: {}, collapsedFolderIds: []}}
	]);
	const store = new CatalogStore(file);
	await store.write(initial, false);
	await store.load([]);
	await store.transact(state => {
		folderOperation(state, 'C1', {id: 'f1', name: 'Work', parentId: null, type: 'create'});
	});
	await fs.writeFile(file, Buffer.alloc(64, 0));
	const reopened = new CatalogStore(file);
	const loaded = await reopened.load([]);
	assert.equal(1, loaded.revision);
	const {state} = await reopened.transact(draft => {
		folderOperation(draft, 'C1', {id: 'f2', name: 'AfterCrash', parentId: null, type: 'create'});
	});
	assert.equal(2, state.revision);
	assert.equal('AfterCrash', state.folders[0].name);
	await fs.writeFile(file, '{');
	await assert.rejects(() => reopened.transact(() => {}), SyntaxError);
});