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

export async function pickPythonKernelName(
	record: Pick<DurableServerRecord, 'baseUrl' | 'token'>
): Promise<string> {
	try {
		const specs = await requestJson<{
			default?: string;
			kernelspecs?: Record<string, { name?: string; spec?: { language?: string } }>;
		}>(record, 'GET', '/api/kernelspecs');
		const entries = Object.values(specs.kernelspecs ?? {});
		const python = entries.find((entry) => (entry.spec?.language || '').toLowerCase() === 'python');
		return python?.name || specs.default || 'python3';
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
