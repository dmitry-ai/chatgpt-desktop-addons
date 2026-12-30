// 2026-10-15 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Synchronize workspace projects and folder catalog between C1 and C2 with trust-free replica restore (Shared-Projects)":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/7
import fs from 'node:fs/promises';
import path from 'node:path';
// 2026-12-30
// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
import {writeFileAtomic} from '../Folders/atomic-io.mjs';
/**
 * @used-by {@link import('./catalog.mjs').CatalogStore#load}
 * @used-by {@link import('./catalog.mjs')}
 */
export async function backupProfiles(profiles, destination) {
	await fs.mkdir(destination, {recursive: true});
	const {DatabaseSync} = await import('node:sqlite');
	const r = {createdAt: new Date().toISOString(), profiles: {}};
	for (const profile of profiles) {
		const folder = path.join(destination, profile.id);
		await fs.mkdir(folder, {recursive: true});
		const files = [];
		for (const name of ['.codex-global-state.json', 'ui-folders.json']) {
			try {
				const data = await fs.readFile(path.join(profile.home, name), 'utf8');
				JSON.parse(data);
				// 2026-12-30
				// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
				// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
				await writeFileAtomic(path.join(folder, name), data, {exclusive: true});
				files.push(name);
			}
			catch (error) {
				if ('ENOENT' !== error.code) {
					throw error;
				}
			}
		}
		const database = path.join(profile.home, 'state_5.sqlite');
		try {
			await fs.access(database);
			const source = new DatabaseSync(database, {readOnly: true});
			try {
				source.exec("VACUUM INTO '" + path.join(folder, 'state_5.sqlite').replaceAll("'", "''") + "'");
			}
			finally {
				source.close();
			}
			files.push('state_5.sqlite');
		}
		catch (error) {
			if ('ENOENT' !== error.code) {
				throw error;
			}
		}
		r.profiles[profile.id] = {home: profile.home, files};
	}
	// 2026-12-30
	// "Enforce fsync atomic JSON writes and backup recovery in ChatGPT Desktop Addons":
	// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/34
	await writeFileAtomic(path.join(destination, 'manifest.json'), JSON.stringify(r, null, 2) + '\n', {exclusive: true});
	return r;
}
