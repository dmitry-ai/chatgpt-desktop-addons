// 2026-12-30 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
const RETRYABLE_RENAME_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link renameWithRetry}
 */
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link readJsonWithBackup}
 */
const parseStrictJson = (raw, file) => {
	if (0 === raw.length || raw.includes('\u0000')) {
		throw Error(`JSON file is empty or NUL-corrupted: ${file}`);
	}
	return JSON.parse(raw.replace(/^\uFEFF/, ''));
};
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link import('../Shared-Projects/catalog.mjs').CatalogStore#load}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').CatalogStore#transact}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')}
 * @used-by {@link import('./atomic-io.test.mjs')}
 * @used-by {@link import('./store.mjs').FolderStore#load}
 * @used-by {@link import('./store.mjs').FolderStore#operate}
 * @used-by {@link import('./store.mjs')}
 */
export async function readJsonWithBackup(file, {fs: fileSystem = fs, heal = false, validator = null} = {}) {
	const raw = await fileSystem.readFile(file, 'utf8');
	let r;
	if (0 < raw.length && !raw.includes('\u0000')) {
		const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
		r = validator ? validator(parsed) : parsed;
	}
	else {
		let bakRaw;
		try {
			bakRaw = await fileSystem.readFile(file + '.bak', 'utf8');
			const parsed = parseStrictJson(bakRaw, file + '.bak');
			r = validator ? validator(parsed) : parsed;
		}
		catch {
			throw Error(`JSON file is empty or NUL-corrupted: ${file}`);
		}
		if (heal) {
			await writeFileAtomic(file, bakRaw, {backup: false, fs: fileSystem});
		}
	}
	return r;
}
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link writeFileAtomic}
 */
export async function renameWithRetry(fileSystem, source, target, retryMs = 15) {
	for (let attempt = 0; 5 > attempt; attempt += 1) {
		try {
			await fileSystem.rename(source, target);
			break;
		}
		catch (error) {
			if (4 === attempt || !RETRYABLE_RENAME_CODES.has(error?.code)) {
				throw error;
			}
			if (0 < retryMs) {
				await delay(retryMs * (attempt + 1));
			}
		}
	}
}
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link writeFileAtomic}
 */
const writeTempSynced = async (fileSystem, tempFile, content) => {
	const fh = await fileSystem.open(tempFile, 'wx');
	try {
		await fh.writeFile(content);
		await fh.sync();
	}
	finally {
		await fh.close();
	}
};
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
/**
 * @used-by {@link import('../Shared-Projects/backup.mjs').backupProfiles}
 * @used-by {@link import('../Shared-Projects/backup.mjs')}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').CatalogStore#load}
 * @used-by {@link import('../Shared-Projects/catalog.mjs').CatalogStore#write}
 * @used-by {@link import('../Shared-Projects/catalog.mjs')}
 * @used-by {@link import('../Shared-Projects/cleanup.test.mjs')}
 * @used-by {@link import('../Shared-Projects/cleanup.test.mjs')} (fixture)
 * @used-by {@link import('../Shared-Projects/confirm-cancel.mjs')}
 * @used-by {@link import('../Shared-Projects/verify.mjs')}
 * @used-by {@link import('./atomic-io.test.mjs')}
 * @used-by {@link import('./store.mjs').FolderStore#write}
 * @used-by {@link import('./store.mjs')}
 * @used-by {@link readJsonWithBackup}
 */
export async function writeFileAtomic(file, content, {backup = false, backupContent = null, exclusive = false, fs: fileSystem = fs, retryMs = 15} = {}) {
	const dir = path.dirname(file);
	await fileSystem.mkdir(dir, {recursive: true});
	if (backup && !exclusive) {
		let prev = null;
		if (null !== backupContent) {
			prev = Buffer.isBuffer(backupContent) ? backupContent : Buffer.from(String(backupContent), 'utf8');
		}
		else {
			try {
				prev = await fileSystem.readFile(file);
			}
			catch (error) {
				if ('ENOENT' !== error?.code) {
					throw error;
				}
			}
		}
		if (prev && 0 < prev.length && -1 === prev.indexOf(0)) {
			const bakTmp = path.join(dir, `.${path.basename(file)}.bak.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
			try {
				await writeTempSynced(fileSystem, bakTmp, prev);
				await renameWithRetry(fileSystem, bakTmp, file + '.bak', retryMs);
			}
			finally {
				try {
					await fileSystem.rm(bakTmp, {force: true});
				}
				catch {}
			}
		}
	}
	const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
	try {
		await writeTempSynced(fileSystem, temp, content);
		if (!exclusive) {
			await renameWithRetry(fileSystem, temp, file, retryMs);
		}
		else {
			await fileSystem.link(temp, file);
		}
	}
	finally {
		try {
			await fileSystem.rm(temp, {force: true});
		}
		catch {}
	}
}