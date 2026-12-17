// 2026-10-17 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Add C1 post-update UI recovery, DWM freeze resilience, and idempotent external project registration with auto-trust policy":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/9
import fs from 'node:fs/promises';
// 2026-12-17 "Replace hardcoded legacy powershell.exe calls with PowerShell 7": https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/31
import {createReadStream, existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {StringDecoder} from 'node:string_decoder';
export class TurnLog {
	/**
	 * @used-by {@link SessionActivity#read}
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	constructor(since) {
		this.since = since;
		this.offset = 0;
		this.carry = '';
		this.decoder = new StringDecoder('utf8');
		this.active = new Set();
		this.error = null;
	}
	/**
	 * @used-by {@link SessionActivity#files}
	 * @used-by {@link SessionActivity#read}
	 * @used-by {@link UpdateIntentLog#read}
	 * @used-by {@link import('../Folders/context-menu.test.mjs')}
	 * @used-by {@link import('../Folders/context-menu.test.mjs')} (fixture)
	 * @used-by {@link import('../Folders/project-creation.test.mjs')} (fixture)
	 * @used-by {@link import('../Folders/renderer.js')} (installCodexFolders)
	 * @used-by {@link import('../Folders/store.mjs').applyOperation}
	 * @used-by {@link import('../Folders/store.test.mjs')}
	 * @used-by {@link import('../Shared-Projects/backup.mjs').backupProfiles}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs').ensureProject}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs').migrateSeeds}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs').observeProjects}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs').planOperation}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs').projectState}
	 * @used-by {@link import('../Shared-Projects/catalog.mjs')} (conflict)
	 * @used-by {@link import('../Shared-Projects/cleanup.mjs').cleanupProject}
	 * @used-by {@link import('../Shared-Projects/cleanup.mjs').pruneProject}
	 * @used-by {@link import('../Shared-Projects/cleanup.test.mjs')}
	 * @used-by {@link import('../Shared-Projects/cleanup.test.mjs')} (fixture)
	 * @used-by {@link import('../Shared-Projects/desktop.mjs').findMessageBusImport}
	 * @used-by {@link import('../Shared-Projects/desktop.mjs').findProjectHostImport}
	 * @used-by {@link import('../Shared-Projects/desktop.mjs').findProjectServiceExport}
	 * @used-by {@link import('../Shared-Projects/desktop.mjs')} (connectDesktop)
	 * @used-by {@link import('../Shared-Projects/sync.mjs').ProjectSynchronizer#collect}
	 * @used-by {@link import('../Shared-Projects/sync.test.mjs')}
	 * @used-by {@link import('../Shared-Projects/trust.mjs').resolveUpworkRuntime}
	 * @used-by {@link import('../Shared-Projects/trust.test.mjs')} (connection)
	 * @used-by {@link import('../Shared-Projects/verify.mjs')}
	 * @used-by {@link import('./daemon.mjs')}
	 * @used-by {@link import('./recovery.test.mjs')}
	 * @used-by {@link import('./recovery.test.mjs')} (fixture)
	 * @used-by {@link import('./recovery.test.mjs')} (updateFixture)
	 */
	push(chunk) {
		this.offset += chunk.length;
		this.carry += this.decoder.write(chunk);
		let end;
		while (0 <= (end = this.carry.indexOf('\n'))) {
			const line = this.carry.slice(0, end);
			this.carry = this.carry.slice(end + 1);
			if (line.trim()) {
				let row = null;
				try {
					row = JSON.parse(line);
				}
				catch {
					this.error = 'Incomplete or invalid session lifecycle data';
				}
				if (row && 'event_msg' === row.type && Date.parse(row.timestamp) >= this.since) {
					const event = row.payload;
					if ('task_started' === event?.type) {
						if ('string' !== typeof event.turn_id) {
							this.error = 'Unknown task_started format';
						}
						else {
							this.active.add(event.turn_id);
						}
					}
					else if ('task_complete' === event?.type || 'turn_aborted' === event?.type) {
						if ('string' !== typeof event.turn_id) {
							this.error = 'Unknown task completion format';
						}
						else {
							this.active.delete(event.turn_id);
						}
					}
				}
			}
		}
	}
}
export class SessionActivity {
	/**
	 * @used-by {@link createC1Recovery}
	 */
	constructor(home) {
		this.root = path.join(home, 'sessions');
		this.logs = new Map();
		this.since = null;
	}
	/**
	 * @used-by {@link SessionActivity#read}
	 */
	async files(directory = this.root) {
		const r = [];
		for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
			const file = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				r.push(...await this.files(file));
			}
			else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
				r.push(file);
			}
		}
		return r;
	}
	/**
	 * @used-by {@link createC1Recovery}
	 */
	async read(startedAt, now) {
		const since = Date.parse(startedAt);
		if (!Number.isFinite(since)) {
			throw Error('C1 process start time is unavailable');
		}
		if (this.since !== since) {
			this.since = since;
			this.logs.clear();
		}
		let latest = since;
		let active = 0;
		for (const file of await this.files()) {
			const stat = await fs.stat(file);
			if (stat.mtimeMs >= since) {
				latest = Math.max(latest, stat.mtimeMs);
				let log = this.logs.get(file);
				if (!log || stat.size < log.offset) {
					log = new TurnLog(since);
					this.logs.set(file, log);
				}
				if (stat.size > log.offset) {
					for await (const chunk of createReadStream(file, {start: log.offset, end: stat.size - 1})) {
						log.push(chunk);
					}
				}
				if (log.error) {
					throw Error(log.error);
				}
				active += log.active.size;
				if (log.carry.trim()) {
					active++;
				}
			}
		}
		return {active, quiet: 5000 <= now - latest};
	}
}
export class C1Recovery {
	/**
	 * @used-by {@link createC1Recovery}
	 * @used-by {@link import('./recovery.test.mjs')}
	 * @used-by {@link import('./recovery.test.mjs')} (fixture)
	 */
	constructor({probe, recover, closeHidden, activity, log = async () => {}, allowAutomaticRestart = false}) {
		Object.assign(this, {probe, recover, closeHidden, activity, log, allowAutomaticRestart});
		this.status = {state: 'initializing'};
		this.nextProbe = 0;
		this.blocked = false;
		this.seenVisible = new Set();
	}
	/**
	 * @used-by {@link import('./daemon.mjs')} (scan)
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	connected() {
		this.blocked = false;
		this.status = {state: 'connected'};
		this.nextProbe = 0;
	}
	/**
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	async tick(now = Date.now()) {
		if (!this.stopped && !this.blocked && now >= this.nextProbe) {
			this.nextProbe = now + 2000;
			try {
				const process = await this.probe();
				if (!this.stopped) {
					if (!process) {
						this.seenVisible.clear();
						this.status = {state: 'closed'};
						this.nextProbe = now + 15000;
					}
					else {
						const key = process.Pid + ':' + process.StartTicks;
						if (false !== process.HasVisibleWindow) {
							this.seenVisible.add(key);
						}
						if (false === process.HasVisibleWindow && this.closeHidden && (this.seenVisible.has(key) || 15000 <= now - Date.parse(process.StartedAt))) {
							this.seenVisible.delete(key);
							await this.closeHidden(process);
							await this.log('Closed hidden C1 tray process PID ' + process.Pid);
							this.status = {state: 'closed', closedHiddenPid: process.Pid};
						}
						else if (process.HasDebugPort) {
							this.status = {state: 'waiting-for-ui', pid: process.Pid};
						}
						else if (!this.allowAutomaticRestart) {
							this.status = {state: 'waiting-for-manual-launch', pid: process.Pid};
						}
						else {
							if (!process.RestartRegistered) {
								throw Error('C1 is not registered for graceful Windows restart');
							}
							const activity = await this.activity(process.StartedAt, now);
							if (!this.stopped) {
								this.status = {state: activity.active ? 'waiting-for-turns' : 'waiting-for-idle', pid: process.Pid, activeTurns: activity.active};
								if (!activity.active && activity.quiet) {
									const confirmed = await this.activity(process.StartedAt, Date.now());
									if (!this.stopped && !confirmed.active && confirmed.quiet) {
										this.blocked = true;
										this.status = {state: 'restarting', pid: process.Pid};
										await this.log('C1 lost its UI launch flag; graceful recovery of PID ' + process.Pid);
										const pid = await this.recover(process);
										this.status = {state: 'waiting-for-verification', pid};
										await this.log('C1 relaunched with --remote-debugging-port=9223, PID ' + pid);
									}
								}
							}
						}
					}
				}
			}
			catch (error) {
				this.blocked = true;
				this.status = {state: 'error', error: error.message};
				await this.log('C1 recovery stopped: ' + error.message);
			}
		}
	}
}
export class UpdateIntentLog {
	/**
	 * @used-by {@link createC1Recovery}
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	constructor(root) {
		this.root = root;
		this.seen = new Map();
		this.intent = null;
	}
	/**
	 * @used-by {@link createC1Recovery}
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	async read(process, now = Date.now()) {
		for (const time of [now, now - 86400000]) {
			const date = new Date(time).toISOString().slice(0, 10).split('-');
			const directory = path.join(this.root, ...date);
			let names = null;
			try {
				names = await fs.readdir(directory);
			}
			catch (error) {
				if ('ENOENT' !== error.code) {
					throw error;
				}
			}
			if (names) {
				const pattern = new RegExp('^codex-desktop-[a-f0-9-]{36}-' + process.Pid + '-t0-.*\\.log$');
				for (const name of names.filter(name => pattern.test(name))) {
					const file = path.join(directory, name);
					const stat = await fs.stat(file);
					let offset = this.seen.get(file) ?? Math.max(0, stat.size - 65536);
					if (offset > stat.size) {
						offset = 0;
					}
					if (offset !== stat.size) {
						const chunks = [];
						for await (const chunk of createReadStream(file, {start: offset, end: stat.size - 1})) {
							chunks.push(chunk);
						}
						const bytes = Buffer.concat(chunks);
						const end = bytes.lastIndexOf(10);
						if (0 <= end) {
							this.seen.set(file, offset + end + 1);
							for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
								const match = /^(\S+) info update_resume_state_saved threadCount=\d+\s*$/.exec(line);
								const at = match ? Date.parse(match[1]) : NaN;
								if (at >= Date.parse(process.StartedAt) && at <= now && 120000 >= now - at) {
									this.intent = {at, pid: process.Pid, startTicks: process.StartTicks};
								}
							}
						}
					}
				}
			}
		}
		return this.intent?.pid === process.Pid && this.intent.startTicks === process.StartTicks && 120000 >= now - this.intent.at ? this.intent : null;
	}
}
// 2026-10-17 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Register staged MSIX updates in c1-runtime.ps1 and activate C1 on WinSta0\Default via IApplicationActivationManager":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/10
export class UpdateRecovery {
	/**
	 * @used-by {@link createC1Recovery}
	 * @used-by {@link import('./recovery.test.mjs')} (updateFixture)
	 */
	constructor({probe, prepare, launch, recover, activity, intent, log = async () => {}}) {
		Object.assign(this, {probe, prepare, launch, recover, activity, intent, log});
		this.status = {state: 'watching'};
		this.nextProbe = 0;
		this.handled = new Set();
	}
	/**
	 * @used-by {@link import('./recovery.test.mjs')}
	 */
	async tick(now = Date.now(), uiReady = false) {
		if (!this.stopped && now >= this.nextProbe) {
			this.nextProbe = now + 2000;
			try {
				const current = await this.probe();
				if (!this.stopped) {
					let proceed = true;
					if (this.failed) {
						if (uiReady) {
							this.failed = false;
							this.pending = null;
							this.previous = current;
							this.status = {state: 'watching', lastError: this.status.error};
							proceed = false;
						}
						else if (current && (!this.pending || current.Pid !== this.pending.origin.Pid || current.StartTicks !== this.pending.origin.StartTicks)) {
							const nextIntent = await this.intent(current, now);
							if (nextIntent && !this.handled.has(nextIntent.at)) {
								this.failed = false;
								this.pending = null;
								this.previous = current;
							}
							else {
								proceed = false;
							}
						}
						else {
							proceed = false;
						}
					}
					if (proceed) {
						if (!this.pending && this.previous) {
							const intent = await this.intent(this.previous, now);
							if (intent && !this.handled.has(intent.at)) {
								this.pending = {origin: this.previous, intent, deadline: intent.at + 120000};
								this.handled.add(intent.at);
								await this.log('User-requested C1 update observed, PID ' + this.previous.Pid);
							}
						}
						if (!this.pending) {
							this.previous = current;
						}
						else {
							const task = this.pending;
							if (now > task.deadline) {
								throw Error('Update did not reach a verified C1 UI within two minutes');
							}
							if (current?.Pid === task.origin.Pid && current.StartTicks === task.origin.StartTicks) {
								this.status = {state: 'waiting-for-updater-exit', pid: current.Pid};
							}
							else if (current) {
								const version = value => {
									const match = /^OpenAI\.Codex_(\d+)\.(\d+)\.(\d+)\.(\d+)_/.exec(value ?? '');
									if (!match) {
										throw Error('Unknown running package identity');
									}
									return match.slice(1).map(Number);
								};
								const before = version(task.origin.Package);
								const after = version(current.Package);
								const difference = after.map((n, i) => n - before[i]).find(n => 0 !== n) ?? 0;
								if (0 > difference || (0 === difference && (task.restarted || current.HasDebugPort))) {
									throw Error('The updater reopened an older or unchanged package; automatic recovery stopped');
								}
								if (0 < difference && current.HasDebugPort) {
									if (!uiReady) {
										this.status = {state: 'waiting-for-ui', pid: current.Pid};
									}
									else {
										this.status = {state: 'verified', pid: current.Pid, package: current.Package};
										this.previous = current;
										this.pending = null;
										await this.log('Updated C1 verified: new package and Folders/CSS connected');
									}
								}
								else {
									if (20000 < now - Date.parse(current.StartedAt)) {
										throw Error('C1 is already in use; reopen its shortcut when convenient');
									}
									if (task.restarted) {
										throw Error('The replacement C1 still has no UI launch flag');
									}
									if (!current.RestartRegistered) {
										throw Error('Updated C1 does not support graceful Windows restart');
									}
									const state = await this.activity(task.origin.StartedAt, now);
									if (!this.stopped) {
										if (state.active || !state.quiet) {
											this.status = {state: 'waiting-for-turns', pid: current.Pid};
										}
										else {
											const confirmed = await this.activity(task.origin.StartedAt, Date.now());
											if (!this.stopped && !confirmed.active && confirmed.quiet) {
												task.restarted = true;
												await this.recover(current);
												this.status = {state: 'waiting-for-ui'};
											}
										}
									}
								}
							}
							else {
								this.status = {state: 'registering'};
								const prepared = await this.prepare(task.origin);
								if (!this.stopped) {
									if (!prepared.Ready) {
										this.status = {state: 'waiting-for-other-apps', package: prepared.PendingPackage};
									}
									else {
										if (!prepared.Newer) {
											throw Error('Windows has not registered a newer package; the previous version was not relaunched');
										}
										if (task.launched) {
											throw Error('The updated C1 exited before UI verification; automatic launch will not repeat');
										}
										task.launched = true;
										const pid = await this.launch();
										this.status = {state: 'waiting-for-ui', pid};
									}
								}
							}
						}
					}
				}
			}
			catch (error) {
				if (this.pending) {
					this.failed = true;
				}
				this.status = {state: 'error', error: error.message};
				await this.log('C1 update recovery stopped: ' + error.message);
			}
		}
	}
	/**
	 * @used-by {@link import('./daemon.mjs')} (scan)
	 */
	get handling() {
		return !!this.pending && !this.failed;
	}
}
// 2026-12-17 "Replace hardcoded legacy powershell.exe calls with PowerShell 7": https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/31
/**
 * @used-by {@link NativeRuntime#send}
 * @used-by {@link import('./recovery.mjs')}
 * @used-by {@link import('./recovery.test.mjs')}
 */
export const resolvePwsh = (fileSystem = {existsSync}, env = process.env) => {
	const primary = path.join(env?.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
	let r = 'pwsh.exe';
	if (fileSystem.existsSync(primary)) {
		r = primary;
	}
	else if (env?.LOCALAPPDATA) {
		const alias = path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe');
		if (fileSystem.existsSync(alias)) {
			r = alias;
		}
	}
	return r;
};
class NativeRuntime {
	/**
	 * @used-by {@link createC1Recovery}
	 */
	call(request) {
		const run = () => this.send(request);
		const r = (this.queue ?? Promise.resolve()).then(run, run);
		this.queue = r.catch(() => {});
		return r;
	}
	/**
	 * @used-by {@link NativeRuntime#call}
	 * @used-by {@link import('./cdp.mjs').CDP#call}
	 */
	send(request) {
		if (!this.child) {
			const executable = resolvePwsh();
			this.child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./c1-runtime.ps1', import.meta.url))], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
			this.buffer = '';
			this.stderr = '';
			this.child.stdout.setEncoding('utf8');
			this.child.stderr.setEncoding('utf8');
			this.child.stdout.on('data', chunk => {
				this.buffer += chunk;
				const end = this.buffer.indexOf('\n');
				if (0 <= end) {
					const line = this.buffer.slice(0, end).replace(/^\uFEFF/, '');
					this.buffer = this.buffer.slice(end + 1);
					try {
						const response = JSON.parse(line);
						response.ok ? this.finish(null, response.result) : this.finish(Error(response.error));
					}
					catch (error) {
						this.finish(error);
					}
				}
			});
			this.child.stderr.on('data', chunk => {
				this.stderr = (this.stderr + chunk).slice(-4000);
			});
			this.child.on('error', error => this.finish(error));
			this.child.on('exit', () => {
				this.child = null;
				this.finish(Error(this.stderr.trim() || 'C1 runtime worker exited'));
			});
			this.child.stdin.on('error', error => this.finish(error));
		}
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => this.finish(Error('C1 runtime request timed out')), 45000);
			this.pending = {resolve, reject, timer};
			this.child.stdin.write(JSON.stringify(request) + '\n');
		});
	}
	/**
	 * @used-by {@link NativeRuntime#send}
	 */
	finish(error, result) {
		const pending = this.pending;
		if (pending) {
			this.pending = null;
			clearTimeout(pending.timer);
			error ? pending.reject(error) : pending.resolve(result);
		}
	}
	/**
	 * @used-by {@link createC1Recovery}
	 */
	close() {
		this.child?.stdin.end();
	}
}
/**
 * @used-by {@link import('./daemon.mjs')}
 */
export function createC1Recovery(home, log) {
	let r = null;
	if ('win32' === process.platform) {
		const runtime = new NativeRuntime();
		const activity = new SessionActivity(home);
		const closeHidden = process => runtime.call({command: 'close-hidden', pid: process.Pid, startTicks: process.StartTicks});
		r = new C1Recovery({
			probe: () => runtime.call({command: 'probe'}),
			recover: process => runtime.call({command: 'recover', pid: process.Pid, startTicks: process.StartTicks}),
			closeHidden,
			activity: (startedAt, now) => activity.read(startedAt, now),
			log
		});
		const intents = new UpdateIntentLog(path.join(process.env.LOCALAPPDATA, 'Codex', 'Logs'));
		const updates = new UpdateRecovery({
			probe: () => runtime.call({command: 'probe'}),
			prepare: origin => runtime.call({command: 'prepare-update', originPackage: origin.Package}),
			launch: () => runtime.call({command: 'launch'}),
			recover: process => runtime.call({command: 'recover', pid: process.Pid, startTicks: process.StartTicks}),
			activity: (startedAt, now) => activity.read(startedAt, now),
			intent: (process, now) => intents.read(process, now),
			log
		});
		r.updates = updates;
		r.probeWindow = port => runtime.call({command: 'probe-window', port});
		r.closeHidden = closeHidden;
		r.stop = () => {
			r.stopped = true;
			updates.stopped = true;
			runtime.close();
		};
	}
	return r;
}
