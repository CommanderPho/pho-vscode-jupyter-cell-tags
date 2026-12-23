export const KERNEL_ACCESS_REVOKED_MESSAGE =
	'Jupyter has not granted this extension access to execute kernel code. Allow access when prompted, or run Jupyter: Manage Access To Jupyter Kernels.';

export function isKernelAccessRevokedError(err: unknown): boolean {
	const name = err instanceof Error ? err.name : '';
	const message = err instanceof Error ? err.message : String(err);
	return (
		name === 'vscode.jupyter.apiAccessRevoked' ||
		/Kernel has been revoked/i.test(message) ||
		message === KERNEL_ACCESS_REVOKED_MESSAGE
	);
}
