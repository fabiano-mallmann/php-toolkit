import * as net from 'net';
import { EventEmitter } from 'events';
import { XMLParser } from 'fast-xml-parser';

const xmlParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	textNodeName: '#text',
	isArray: (name) => name === 'property' || name === 'stack' || name === 'breakpoint'
});

export interface DbgpProperty {
	'@_name'?: string;
	'@_fullname'?: string;
	'@_type'?: string;
	'@_classname'?: string;
	'@_children'?: string;
	'@_numchildren'?: string;
	'@_encoding'?: string;
	'@_size'?: string;
	'#text'?: string;
	property?: DbgpProperty[];
}

export interface DbgpStackFrame {
	'@_level': string;
	'@_type': string;
	'@_filename': string;
	'@_lineno': string;
	'@_where'?: string;
}

/** Parsed response to a DBGp command (the `<response>` root element's attributes + children). */
export type DbgpResponse = Record<string, any>;

/**
 * Low-level DBGp (Xdebug wire protocol) client for a single TCP connection.
 * Handles message framing (`<len>\0<xml>\0`), transaction id correlation,
 * and surfaces async `init` / `stream` / `notify` packets as events.
 */
export class DbgpConnection extends EventEmitter {
	private buffer = Buffer.alloc(0);
	private nextTransactionId = 1;
	private readonly pending = new Map<number, { resolve: (r: DbgpResponse) => void; reject: (e: Error) => void }>();
	private closed = false;

	constructor(private readonly socket: net.Socket, private readonly log?: (msg: string) => void) {
		super();
		socket.on('data', (chunk) => this.onData(chunk));
		socket.on('close', () => {
			this.closed = true;
			this.emit('close');
			for (const p of this.pending.values()) {
				p.reject(new Error('Connection closed'));
			}
			this.pending.clear();
		});
		socket.on('error', (err) => this.emit('error', err));
	}

	private onData(chunk: Buffer) {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		for (;;) {
			const nullIdx = this.buffer.indexOf(0);
			if (nullIdx === -1) {
				return;
			}
			const lengthStr = this.buffer.slice(0, nullIdx).toString('ascii');
			const length = parseInt(lengthStr, 10);
			if (!Number.isFinite(length)) {
				// Corrupt stream — drop what we have to avoid spinning forever.
				this.buffer = Buffer.alloc(0);
				return;
			}
			const payloadStart = nullIdx + 1;
			const payloadEnd = payloadStart + length;
			if (this.buffer.length < payloadEnd + 1) {
				return; // wait for more data
			}
			const xml = this.buffer.slice(payloadStart, payloadEnd).toString('utf8');
			this.buffer = this.buffer.slice(payloadEnd + 1);
			this.handleMessage(xml);
		}
	}

	private handleMessage(xml: string) {
		this.log?.(`<< ${xml}`);
		let parsed: any;
		try {
			parsed = xmlParser.parse(xml);
		} catch (err) {
			this.emit('error', new Error(`Failed to parse DBGp XML: ${(err as Error).message}`));
			return;
		}

		if (parsed.init) {
			this.emit('init', parsed.init);
			return;
		}
		if (parsed.stream) {
			this.emit('stream', parsed.stream);
			return;
		}
		if (parsed.notify) {
			this.emit('notify', parsed.notify);
			return;
		}
		if (parsed.response) {
			const response = parsed.response;
			const txid = parseInt(response['@_transaction_id'], 10);
			const pending = this.pending.get(txid);
			if (pending) {
				this.pending.delete(txid);
				pending.resolve(response);
			}
			return;
		}
	}

	/** Sends a DBGp command and resolves with the parsed `<response>` element. */
	send(command: string, args: string[] = [], data?: string): Promise<DbgpResponse> {
		if (this.closed) {
			return Promise.reject(new Error('Connection closed'));
		}
		const txid = this.nextTransactionId++;
		const parts = [command, '-i', String(txid), ...args];
		let line = parts.join(' ');
		if (data !== undefined) {
			line += ` -- ${Buffer.from(data, 'utf8').toString('base64')}`;
		}
		this.log?.(`>> ${line}`);

		return new Promise((resolve, reject) => {
			this.pending.set(txid, { resolve, reject });
			this.socket.write(line + '\0', (err) => {
				if (err) {
					this.pending.delete(txid);
					reject(err);
				}
			});
		});
	}

	close(): void {
		if (!this.closed) {
			this.socket.end();
			this.socket.destroy();
			this.closed = true;
		}
	}
}
