/** Strip ANSI escape sequences such as arrow keys or bracketed-paste markers. */
export function stripAnsi(input: string): string {
	return input
		.replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
		.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/\u001b[@-_]/g, "");
}

/** Keep only non-whitespace printable characters from a pasted or typed secret. */
export function sanitizeSecretInput(data: string): string {
	return stripAnsi(data)
		.replace(/[\r\n]/g, "")
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.replace(/\s+/g, "");
}

/** Pure state for a masked secret input; its display never contains the actual value. */
export class MaskedInputState {
	private readonly chars: string[] = [];

	get value(): string {
		return this.chars.join("");
	}

	get length(): number {
		return this.chars.length;
	}

	get display(): string {
		return "•".repeat(this.chars.length);
	}

	insert(text: string): void {
		for (const ch of sanitizeSecretInput(text)) this.chars.push(ch);
	}

	backspace(): void {
		this.chars.pop();
	}

	clear(): void {
		this.chars.length = 0;
	}
}
