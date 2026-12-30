// 2026-10-15 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Implement sidebar project folder hierarchy (Folders), context menus, compact panel styling (CSS), and background CDP injection daemon (UI)":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/6
import {randomUUID} from 'node:crypto';
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
import {readJsonWithBackup, writeFileAtomic} from './atomic-io.mjs';
/**
 * @used-by {@link FolderStore#load}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').migrateSeeds}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')} (readSeeds)
 * @used-by {@link import('./store.test.mjs')}
 * @used-by {@link import('./store.test.mjs')} (sample)
 */
export const emptyState = () => ({
	schemaVersion: 1,
	revision: 0,
	folders: [],
	projectFolderMap: {},
	collapsedFolderIds: []
});
/**
 * @used-by {@link validate}
 */
const sameName = name => name.normalize('NFKC').toLocaleLowerCase('en-US');
/**
 * @used-by {@link FolderStore#load}
 * @used-by {@link FolderStore#operate}
 * @used-by {@link applyOperation}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').migrateSeeds}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').validateCatalog}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')}
 * @used-by {@link import('./store.test.mjs')}
 */
export function validate(state) {
	if (
		1 !== state?.schemaVersion ||
		!Number.isSafeInteger(state.revision) ||
		0 > state.revision ||
		!Array.isArray(state.folders) ||
		!state.projectFolderMap ||
		Array.isArray(state.projectFolderMap) ||
		'object' !== typeof state.projectFolderMap ||
		!Array.isArray(state.collapsedFolderIds)
	) {
		throw Error('Invalid ui-folders.json format');
	}
	const ids = new Map();
	const names = new Set();
	for (const folder of state.folders) {
		if (
			'string' !== typeof folder.id ||
			!folder.id ||
			ids.has(folder.id) ||
			'string' !== typeof folder.name ||
			!folder.name.trim() ||
			160 < folder.name.length ||
			(null !== folder.parentId && 'string' !== typeof folder.parentId)
		) {
			throw Error('Invalid folder');
		}
		const key = JSON.stringify([folder.parentId, sameName(folder.name.trim())]);
		if (names.has(key)) {
			throw Error('A folder with this name already exists in this location');
		}
		ids.set(folder.id, folder);
		names.add(key);
	}
	for (const folder of state.folders) {
		const visited = new Set([folder.id]);
		let id = folder.parentId;
		while (null !== id) {
			if (!ids.has(id)) {
				throw Error('Parent folder not found');
			}
			if (visited.has(id)) {
				throw Error('Cannot move a folder into itself or its subfolder');
			}
			visited.add(id);
			id = ids.get(id).parentId;
		}
	}
	for (const [key, id] of Object.entries(state.projectFolderMap)) {
		if (!key || 'string' !== typeof id || !ids.has(id)) {
			throw Error('Invalid project binding');
		}
	}
	if (state.collapsedFolderIds.some(id => !ids.has(id))) {
		throw Error('Invalid collapsed folder state');
	}
	return state;
}
/**
 * @used-by {@link FolderStore#operate}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').folderOperation}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')}
 * @used-by {@link import('./store.test.mjs')}
 * @used-by {@link import('./store.test.mjs')} (sample)
 */
export function applyOperation(previous, operation) {
	const state = structuredClone(validate(previous));
	const folder = () => {
		const r = state.folders.find(f => f.id === operation.id);
		if (!r) {
			throw Error('Folder has already been deleted');
		}
		return r;
	};
	switch (operation.type) {
		case 'create':
			state.folders.push({
				id: operation.id ?? randomUUID(),
				name: String(operation.name ?? '').trim(),
				parentId: operation.parentId ?? null
			});
			break;
		case 'rename':
			folder().name = String(operation.name ?? '').trim();
			break;
		case 'edit': {
			const f = folder();
			f.name = String(operation.name ?? '').trim();
			f.parentId = operation.parentId ?? null;
			break;
		}
		case 'move':
			folder().parentId = operation.parentId ?? null;
			break;
		case 'remove': {
			const value = folder();
			state.folders = state.folders
				.filter(f => f.id !== value.id)
				.map(f => f.parentId === value.id ? {...f, parentId: value.parentId} : f);
			for (const [key, id] of Object.entries(state.projectFolderMap)) {
				if (id === value.id) {
					if (null === value.parentId) {
						delete state.projectFolderMap[key];
					}
					else {
						state.projectFolderMap[key] = value.parentId;
					}
				}
			}
			state.collapsedFolderIds = state.collapsedFolderIds.filter(id => id !== value.id);
			break;
		}
		case 'assign':
			if ('string' !== typeof operation.projectKey || !operation.projectKey || 700 < operation.projectKey.length) {
				throw Error('Project is not specified');
			}
			if (null == operation.folderId) {
				delete state.projectFolderMap[operation.projectKey];
			}
			else {
				state.projectFolderMap[operation.projectKey] = operation.folderId;
			}
			break;
		case 'collapse': {
			folder();
			const ids = new Set(state.collapsedFolderIds);
			operation.collapsed ? ids.add(operation.id) : ids.delete(operation.id);
			state.collapsedFolderIds = [...ids];
			break;
		}
		default:
			throw Error('Unknown folder operation');
	}
	state.revision++;
	return validate(state);
}
export class FolderStore {
	/**
	 * @used-by {@link import('./atomic-io.test.mjs')}
	 * @used-by {@link import('./store.test.mjs')}
	 */
	constructor(file) {
		this.file = file;
		this.state = null;
		this.queue = Promise.resolve();
	}
	/**
	 * @used-by {@link FolderStore#reload}
	 * @used-by {@link import('./atomic-io.test.mjs')}
	 * @used-by {@link import('./store.test.mjs')}
	 */
	async load() {
		try {
			// 2026-12-30
			// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
			// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
			this.state = await readJsonWithBackup(this.file, {heal: true, validator: validate});
		}
		catch (error) {
			if ('ENOENT' !== error.code) {
				throw error;
			}
			this.state = emptyState();
			await this.write(this.state, false);
		}
		return structuredClone(this.state);
	}
	/**
	 * @used-by {@link FolderStore#load}
	 * @used-by {@link FolderStore#operate}
	 * @used-by {@link import('./atomic-io.test.mjs')}
	 */
	async write(state, backup = true) {
		// 2026-12-30
		// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
		// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
		const backupContent = backup && this.state ? JSON.stringify(this.state, null, 2) + '\n' : null;
		await writeFileAtomic(this.file, JSON.stringify(state, null, 2) + '\n', {backup: Boolean(backupContent), backupContent});
	}
	/**
	 * @used-by {@link import('./atomic-io.test.mjs')}
	 * @used-by {@link import('./store.test.mjs')}
	 */
	operate(operation) {
		const r = this.queue.then(async () => {
			// 2026-12-30
			// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
			// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
			const latest = await readJsonWithBackup(this.file, {validator: validate});
			const next = applyOperation(latest, operation);
			this.state = latest;
			await this.write(next);
			this.state = next;
			return structuredClone(next);
		});
		this.queue = r.catch(() => {});
		return r;
	}
	/**
	 * @used-by {@link import('./store.test.mjs')}
	 */
	reload() {
		const r = this.queue.then(() => this.load());
		this.queue = r.catch(() => {});
		return r;
	}
}
