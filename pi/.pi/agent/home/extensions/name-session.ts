import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function normalizeSessionName(value: string): string {
	const name = value.replace(/\s+/g, " ").trim();
	if (/[\x00-\x1f\x7f-\x9f]/.test(name)) throw new Error("Session names must not contain control characters.");
	if (name.length > 120) throw new Error("Keep the session name within 120 characters.");
	const parts = name.split(" / ");
	if (parts.length !== 3 || !["personal", "work", "mixed"].includes(parts[0]) || parts.some(part => !part.trim())) {
		throw new Error("Use personal, work, or mixed / project / workstream.");
	}
	return parts.map(part => part.trim()).join(" / ");
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "set_session_name",
		label: "Name session",
		description: "Rename only the current Pi session when the user asks. Use domain / project / workstream. Keep IDs, history, and recovery records unchanged.",
		// A plain JSON schema avoids adding a package for this single string field.
		parameters: {
			type: "object",
			properties: { name: { type: "string", description: "personal, work, or mixed / project / workstream", minLength: 1, maxLength: 120 } },
			required: ["name"],
			additionalProperties: false,
		} as const,
		async execute(_toolCallId, params) {
			const name = normalizeSessionName(params.name);
			pi.setSessionName(name);
			const appliedName = pi.getSessionName();
			if (appliedName !== name) throw new Error("Pi did not apply the requested session name.");
			return {
				content: [{ type: "text", text: `Session named: ${appliedName}` }],
				details: { name: appliedName },
			};
		},
	});
}
