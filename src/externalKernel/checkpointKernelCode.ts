/** Build kernel code that loads checkpointNamespace.py without running its CLI. */
export function wrapHelperCall(helperSource: string, fnName: string, argsLiteral = ''): string {
	return [
		'_pho_helper_ns = dict(globals())',
		// Jupyter kernels set __name__ to "__main__". Keep the helper from
		// entering `if __name__ == "__main__"` and parsing ipykernel sys.argv.
		'_pho_helper_ns["__name__"] = "_pho_checkpoint_helper"',
		`exec(${JSON.stringify(helperSource)}, _pho_helper_ns)`,
		'import json as _pho_json',
		`print(_pho_json.dumps(_pho_helper_ns[${JSON.stringify(fnName)}](${argsLiteral})))`,
		'',
	].join('\n');
}
