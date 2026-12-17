/** Local response fixture for reply-format + close-status live Rex checks. No model network calls. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

export default function fixture(pi: ExtensionAPI) {
	const log = (type: string, data = {}) => appendFileSync(process.env.REPLY_LIVE_EVENTS!, JSON.stringify({ type, pid: process.pid, ...data }) + "\n");
	const snapshot = (ctx: any) => ({ uuid: ctx.sessionManager.getSessionId(), file: ctx.sessionManager.getSessionFile(), leaf: ctx.sessionManager.getLeafId() });

	pi.registerProvider("ai-model-router", {
		api: "reply-live-stream",
		baseUrl: "http://local.invalid",
		apiKey: "fixture",
		models: [{ id: "fixture", name: "Reply Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
		streamSimple(model, context, options) {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(async () => {
				const message: AssistantMessage = {
					role: "assistant",
					api: model.api,
					provider: model.provider,
					model: model.id,
					timestamp: Date.now(),
					content: [],
					stopReason: "stop",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				};
				const last = context.messages.findLast(m => m.role === "user");
				const prompt = typeof last?.content === "string" ? last.content : last?.content?.filter(p => p.type === "text").map(p => p.text).join(" ") ?? "";
				try {
					stream.push({ type: "start", partial: message });
					await delay(80, undefined, { signal: options?.signal });
					let text = "Quick confirmation.\n\n---\n\nsafe_to_close: yes\nclose_reason: Answered cleanly.\nnext_action: none";
					if (prompt === "medium") {
						text = [
							"Fixed the cache key mismatch.",
							"",
							"- **Root cause:** omitted region.",
							"",
							"## Next steps",
							"",
							"- Review git diff.",
							"",
							"## Open ideas",
							"",
							"- Cache filter in one place.",
							"",
							"safe_to_close: no",
							"close_reason: Changes are unstaged.",
							"next_action: Review git diff.",
						].join("\n");
					} else if (prompt === "long") {
						text = [
							"Convert `orders_daily` to a view.",
							"",
							"## Findings",
							"",
							"- **Model:** no partitioning.",
							"",
							"## Open ideas",
							"",
							"- Add CI grant check.",
							"",
							"## TLDR",
							"",
							"Conversion is ready and tested locally.",
							"",
							"safe_to_close: no",
							"close_reason: Awaiting approval.",
							"next_action: Approve commit.",
						].join("\n");
					}
					message.content.push({ type: "text", text: "" });
					stream.push({ type: "text_start", contentIndex: 0, partial: message });
					message.content[0] = { type: "text", text };
					stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
					stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
					stream.push({ type: "done", reason: "stop", message });
					stream.end();
				} catch (error) {
					message.stopReason = options?.signal?.aborted ? "aborted" : "error";
					message.errorMessage = String(error);
					stream.push({ type: "error", reason: message.stopReason, error: message });
					stream.end();
				}
			});
			return stream;
		},
	});
	pi.on("session_start", (_event, ctx) => log("ready", snapshot(ctx)));
	pi.on("agent_settled", (_event, ctx) => log("settled", snapshot(ctx)));
}
