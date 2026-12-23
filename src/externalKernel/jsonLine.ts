export function parseLastJsonLine<T>(text: string): T | undefined {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	for (let i = lines.length - 1; i >= 0; i--) {
		try {
			return JSON.parse(lines[i]) as T;
		} catch {
			// keep scanning
		}
	}
	return undefined;
}
