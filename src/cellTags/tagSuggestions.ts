/**
 * Neighbor tag-suggestion helpers. Kept free of the `vscode` module so unit
 * tests can run in plain Node.
 */

export const TAG_SUGGESTION_NEIGHBOR_RADIUS = 5;
export const DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS = 10;

const ITALIC_SMALL_H = '\u210E';

export type TagSuggestionRecord = {
	originCellUri: string;
	expiresAt: number;
};

export type TagSuggestionVisibility = {
	cellIndex: number;
	originIndex: number | undefined;
	cellHasTag: boolean;
	expiresAt: number;
	now: number;
	radius?: number;
};

/**
 * Convert Latin letters to Unicode mathematical italic. Digits, punctuation,
 * and non-Latin characters are left unchanged. Italic h uses U+210E because
 * U+1D455 is reserved.
 */
export function toUnicodeItalic(text: string): string {
	let out = '';
	for (const ch of text) {
		const code = ch.codePointAt(0);
		if (code === undefined) {
			continue;
		}
		if (code >= 65 && code <= 90) {
			out += String.fromCodePoint(0x1d434 + (code - 65));
		} else if (ch === 'h') {
			out += ITALIC_SMALL_H;
		} else if (code >= 97 && code <= 122) {
			out += String.fromCodePoint(0x1d44e + (code - 97));
		} else {
			out += ch;
		}
	}
	return out;
}

export function suggestionChipText(tag: string): string {
	return `+? ${toUnicodeItalic(tag)}`;
}

export function shouldShowTagSuggestion(args: TagSuggestionVisibility): boolean {
	if (args.cellHasTag) {
		return false;
	}
	if (args.originIndex === undefined) {
		return false;
	}
	if (args.now >= args.expiresAt) {
		return false;
	}
	const radius = args.radius ?? TAG_SUGGESTION_NEIGHBOR_RADIUS;
	const distance = Math.abs(args.cellIndex - args.originIndex);
	return distance >= 1 && distance <= radius;
}

function suggestionKey(notebookUri: string, tag: string): string {
	return `${notebookUri}\0${tag}`;
}

export class TagSuggestionStore {
	private readonly records = new Map<string, TagSuggestionRecord & { notebookUri: string; tag: string }>();

	record(
		notebookUri: string,
		tag: string,
		originCellUri: string,
		timeoutSeconds: number,
		now: number = Date.now()
	): void {
		if (!(timeoutSeconds > 0) || !tag) {
			this.records.delete(suggestionKey(notebookUri, tag));
			return;
		}
		this.records.set(suggestionKey(notebookUri, tag), {
			notebookUri,
			tag,
			originCellUri,
			expiresAt: now + timeoutSeconds * 1000,
		});
	}

	get(notebookUri: string, tag: string, now: number = Date.now()): TagSuggestionRecord | undefined {
		const record = this.records.get(suggestionKey(notebookUri, tag));
		if (!record) {
			return undefined;
		}
		if (now >= record.expiresAt) {
			this.records.delete(suggestionKey(notebookUri, tag));
			return undefined;
		}
		return { originCellUri: record.originCellUri, expiresAt: record.expiresAt };
	}

	listActive(
		notebookUri: string,
		now: number = Date.now()
	): Array<TagSuggestionRecord & { tag: string }> {
		this.pruneExpired(now);
		const active: Array<TagSuggestionRecord & { tag: string }> = [];
		for (const record of this.records.values()) {
			if (record.notebookUri === notebookUri) {
				active.push({
					tag: record.tag,
					originCellUri: record.originCellUri,
					expiresAt: record.expiresAt,
				});
			}
		}
		return active;
	}

	pruneExpired(now: number = Date.now()): boolean {
		let removed = false;
		for (const [key, record] of this.records) {
			if (now >= record.expiresAt) {
				this.records.delete(key);
				removed = true;
			}
		}
		return removed;
	}

	nextExpiry(now: number = Date.now()): number | undefined {
		this.pruneExpired(now);
		let next: number | undefined;
		for (const record of this.records.values()) {
			if (next === undefined || record.expiresAt < next) {
				next = record.expiresAt;
			}
		}
		return next;
	}

	clearNotebook(notebookUri: string): void {
		for (const [key, record] of this.records) {
			if (record.notebookUri === notebookUri) {
				this.records.delete(key);
			}
		}
	}

	clear(): void {
		this.records.clear();
	}
}

export const tagSuggestionStore = new TagSuggestionStore();
