import * as http from 'http';
import { DurableServerRecord } from './DurableServerManager';

export type JupyterKernelInfo = {
	id: string;
	name: string;
	execution_state?: string;
};

function requestJson<T>(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>,
	method: string,
	pathname: string,
	body?: unknown
): Promise<T> {
	return new Promise((resolve, reject) => {
		try {
			const url = new URL(pathname, record.baseUrl.endsWith('/') ? record.baseUrl : record.baseUrl + '/');
			if (record.token) {
				url.searchParams.set('token', record.token);
			}
			const payload = body === undefined ? undefined : JSON.stringify(body);
			const req = http.request(
				url,
				{
					method,
					timeout: 8000,
					headers: {
						...(record.token ? { Authorization: `token ${record.token}` } : {}),
						...(payload
							? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
							: {}),
					},
				},
				(res) => {
					const chunks: Buffer[] = [];
					res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
					res.on('end', () => {
						const text = Buffer.concat(chunks).toString('utf8');
						if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
							reject(new Error(`Jupyter ${method} ${pathname} failed (${res.statusCode}): ${text.slice(0, 200)}`));
							return;
						}
						if (!text) {
							resolve(undefined as T);
							return;
						}
						try {
							resolve(JSON.parse(text) as T);
						} catch (err) {
							reject(err);
						}
					});
				}
			);
			req.on('error', reject);
			req.on('timeout', () => {
				req.destroy();
				reject(new Error(`Jupyter ${method} ${pathname} timed out`));
			});
			if (payload) {
				req.write(payload);
			}
			req.end();
		} catch (err) {
			reject(err);
		}
	});
}

export async function listServerKernels(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<JupyterKernelInfo[]> {
	const kernels = await requestJson<JupyterKernelInfo[]>(record, 'GET', '/api/kernels');
	return Array.isArray(kernels) ? kernels : [];
}

export type JupyterSessionInfo = {
	id?: string;
	path?: string;
	notebook?: { path?: string };
	kernel?: { id?: string; name?: string };
};

export async function listServerSessions(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<JupyterSessionInfo[]> {
	const sessions = await requestJson<JupyterSessionInfo[]>(record, 'GET', '/api/sessions');
	return Array.isArray(sessions) ? sessions : [];
}

export async function createServerSession(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>,
	notebookPath: string,
	kernelName: string
): Promise<JupyterSessionInfo> {
	return requestJson<JupyterSessionInfo>(record, 'POST', '/api/sessions', {
		path: notebookPath,
		type: 'notebook',
		name: notebookPath,
		kernel: { name: kernelName },
	});
}

export type JupyterKernelSpecInfo = {
	name: string;
	displayName: string;
	language: string;
	argv: string[];
	executable: string;
};

export async function listServerKernelSpecs(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<JupyterKernelSpecInfo[]> {
	const specs = await requestJson<{
		default?: string;
		kernelspecs?: Record<
			string,
			{
				name?: string;
				spec?: {
					display_name?: string;
					language?: string;
					argv?: string[];
				};
			}
		>;
	}>(record, 'GET', '/api/kernelspecs');

	return Object.entries(specs.kernelspecs ?? {}).map(([key, entry]) => {
		const argv = Array.isArray(entry.spec?.argv) ? entry.spec!.argv!.map(String) : [];
		const name = entry.name || key;
		return {
			name,
			displayName: entry.spec?.display_name || name,
			language: (entry.spec?.language || '').toLowerCase(),
			argv,
			executable: argv[0] || '',
		};
	});
}

export async function pickPythonKernelName(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<string> {
	try {
		const specs = await listServerKernelSpecs(record);
		const python = specs.find((entry) => entry.language === 'python');
		return python?.name || specs[0]?.name || 'python3';
	} catch {
		return 'python3';
	}
}

export async function startServerPythonKernel(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<JupyterKernelInfo> {
	const name = await pickPythonKernelName(record);
	return requestJson<JupyterKernelInfo>(record, 'POST', '/api/kernels', { name });
}

export async function ensureServerPythonKernel(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<JupyterKernelInfo> {
	const existing = await listServerKernels(record);
	const idlePython = existing.find((kernel) => (kernel.name || '').toLowerCase().includes('python')) ?? existing[0];
	if (idlePython) {
		return idlePython;
	}
	return startServerPythonKernel(record);
}
