/** Remove secrets from user-visible text before it reaches logs, errors or tool output. */
export function redactSecret(input: string, secret?: string | null): string {
	let output = input;
	if (secret && secret.length > 0) {
		output = output.split(secret).join("[REDACTED]");
	}
	// Catch bearer credentials and common DeepSeek key shapes even if they were not the configured key.
	output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
	output = output.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
	return output;
}

/** Show that a key is configured without exposing it in chat or logs. */
export function maskSecret(secret?: string | null): string {
	if (!secret) return "(none)";
	if (secret.length <= 8) return "••••";
	return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}
