// 2026-10-11 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Enforce non-interactive full-access sandbox (danger-full-access) and never approval policy across C1 and C2 via CDP":
// https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/4
export class CDP {
	/**
	 * @used-by {@link CDP#open}
	 */
	constructor(socket) {
		this.socket = socket;
		this.sequence = 0;
		this.pending = new Map();
		this.listeners = new Map();
		socket.addEventListener('message', event => {
			const message = JSON.parse(event.data);
			if (!message.id) {
				for (const handler of this.listeners.get(message.method) ?? []) {
					handler(message.params);
				}
			}
			else {
				const request = this.pending.get(message.id);
				if (request) {
					this.pending.delete(message.id);
					clearTimeout(request.timer);
					message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result);
				}
			}
		});
		socket.addEventListener('close', () => {
			for (const request of this.pending.values()) {
				clearTimeout(request.timer);
				request.reject(Error('CDP disconnected'));
			}
			this.pending.clear();
			this.closed = true;
			for (const handler of this.listeners.get('close') ?? []) {
				handler();
			}
		});
	}
	/**
	 * @used-by {@link import('../Shared-Projects/confirm-cancel.mjs')}
	 * @used-by {@link import('../Shared-Projects/probe.mjs')}
	 * @used-by {@link import('../Shared-Projects/verify.mjs')} (connection)
	 * @used-by {@link import('./daemon.mjs')} (attach)
	 */
	static async open(url) {
		const socket = new WebSocket(url);
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				socket.close();
				reject(Error('CDP connect timeout'));
			}, 5000);
			socket.addEventListener('open', () => {
				clearTimeout(timer);
				resolve();
			}, {once: true});
			socket.addEventListener('error', () => {
				clearTimeout(timer);
				reject(Error('CDP connection failed'));
			}, {once: true});
		});
		return new CDP(socket);
	}
	/**
	 * @used-by {@link import('./daemon.mjs')} (attach)
	 */
	on(event, handler) {
		const handlers = this.listeners.get(event) ?? new Set();
		handlers.add(handler);
		this.listeners.set(event, handlers);
	}
	/**
	 * @used-by {@link CDP#evaluate}
	 * @used-by {@link import('../Shared-Projects/probe.mjs')}
	 * @used-by {@link import('../Shared-Projects/verify.mjs')} (connection)
	 * @used-by {@link import('./daemon.mjs')} (attach)
	 * @used-by {@link import('./daemon.mjs')} (install)
	 */
	call(method, params = {}, timeoutMs = 10000) {
		return this.closed
			? Promise.reject(Error('CDP disconnected'))
			: new Promise((resolve, reject) => {
				const id = ++this.sequence;
				const timer = setTimeout(() => {
					this.pending.delete(id);
					reject(Error(method + ' timed out'));
				}, timeoutMs);
				this.pending.set(id, {resolve, reject, timer});
				this.socket.send(JSON.stringify({id, method, params}));
			});
	}
	/**
	 * @used-by {@link import('../Shared-Projects/confirm-cancel.mjs')}
	 * @used-by {@link import('../Shared-Projects/probe.mjs')}
	 * @used-by {@link import('../Shared-Projects/verify.mjs')}
	 * @used-by {@link import('../Shared-Projects/verify.mjs')} (native)
	 * @used-by {@link import('../Shared-Projects/verify.mjs')} (read)
	 * @used-by {@link import('./daemon.mjs')} (attach)
	 * @used-by {@link import('./daemon.mjs')} (install)
	 */
	async evaluate(expression, timeoutMs = 10000) {
		const result = await this.call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, timeoutMs);
		if (result.exceptionDetails) {
			throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		}
		return result.result?.value;
	}
	/**
	 * @used-by {@link import('../Shared-Projects/confirm-cancel.mjs')}
	 * @used-by {@link import('../Shared-Projects/probe.mjs')}
	 * @used-by {@link import('./daemon.mjs')} (attach)
	 */
	close() {
		this.socket.close();
	}
}
