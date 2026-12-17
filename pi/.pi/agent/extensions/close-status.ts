/** Reported closing safety and trailing wrap-up card for this Pi TUI session. No tools, polling, or model calls. */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, SessionEntry, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const CLOSE_STATUS_KEY = "close-status";
const ENTRY_TYPE = "dotfiles.close-status";
const MAX_VALUE = 240;
const TAIL_LINES = 60;
const MIN_BOX_WIDTH = 24;
// This stable section adds no per-run state and does not replace the cached system prompt.
export const CLOSE_GUIDANCE = `End each final reply with a blank line followed by these three plain lines, in this order, outside quotes or code fences. Do not add a separate verdict heading. Pi formats these fields for display:
safe_to_close: yes|no|unknown
close_reason: <one short line>
next_action: <one short line, or none>
Choose one lowercase value, not the alternatives. Each reason/action is at most 240 characters. Report yes only when no forgotten session-owned work or unresolved decision remains. Pending answers, approval, publication, requested checks/deployment, or owned background work mean no. Published work is not done if the required live main checkout has not been synced to the published commit. When required sync is pending, report no unless the user explicitly defers it or requests remote-only publication. Explicit preserved deferrals/handoffs may mean yes. Verify relevant evidence first; unrelated changes do not block closure. Unknown means evidence is missing. This report never authorizes publication, deployment, or worktree removal.`;

export interface CloseReport {
	safe_to_close: "yes" | "no" | "unknown";
	close_reason: string;
	next_action: string;
}
interface SavedReport {
	version: 2;
	report?: CloseReport;
	sourceId?: string;
	provider?: string;
	model?: string;
	at: number;
}
interface BulletItem {
	text: string;
	subItems: string[];
}
interface TailBlock {
	kind: "tldr-heading" | "tldr" | "next-heading" | "ideas-heading" | "list" | "hr" | "paragraph" | "other";
	start: number;
	lines: string[];
}
interface WrapUpData {
	tldr?: string;
	nextItems: BulletItem[];
	ideaItems: BulletItem[];
}

const terminal = (ctx: ExtensionContext) => ctx.mode === "tui" && ctx.hasUI;
const cleanValue = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_VALUE && value.trim() === value && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
const hasCodeOrHtmlSyntax = (text: string) => text.includes("```") || text.includes("~~~") || text.includes("<");

/** Exact suffix only. Markdown examples are not reports, even with an unclosed fence. */
export function parseCloseReport(text: string): CloseReport | undefined {
	const normalized = text.includes("\r") ? text.replace(/\r\n/g, "\n") : text;
	const trimmed = normalized.replace(/\n+$/, "");
	if (!trimmed) return;
	const tailOffset = findTailOffset(trimmed, 5);
	const tailLines = trimmed.slice(tailOffset).split("\n");
	if (tailLines.length < 3) return;
	const suffix = tailLines.slice(-3);
	const match = /^safe_to_close: (yes|no|unknown)$/.exec(suffix[0]);
	if (!match || !suffix[1].startsWith("close_reason: ") || !suffix[2].startsWith("next_action: ")) return;
	const heading = match[1] === "yes" ? "Safe to close (reported)" : match[1] === "no" ? "Keep open" : "Not checked";
	const prior = tailLines.at(-4);
	if (prior?.trim() && !(prior.toLowerCase() === `**${heading.toLowerCase()}**` && !tailLines.at(-5)?.trim())) return;
	const reason = suffix[1].slice(14), action = suffix[2].slice(13);
	if (!cleanValue(reason) || !cleanValue(action)) return;
	const suffixOffset = findTailOffset(trimmed, 3);
	const prefixRaw = suffixOffset > 0 ? trimmed.slice(0, suffixOffset - 1) : "";
	if (!hasCodeOrHtmlSyntax(prefixRaw) && !prefixRaw.includes("safe_to_close:") && !prefixRaw.includes("close_reason:") && !prefixRaw.includes("next_action:")) {
		return { safe_to_close: match[1] as CloseReport["safe_to_close"], close_reason: reason, next_action: action };
	}
	let fence: { char: string; length: number } | undefined;
	let htmlEnd: RegExp | undefined;
	for (const line of prefixRaw.split("\n")) {
		// Raw HTML examples can hide valid-looking fields from the native Markdown renderer.
		if (!fence && !htmlEnd) {
			if (/<!--/.test(line)) htmlEnd = /-->/;
			else {
				const rawTag = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i.exec(line);
				if (rawTag) htmlEnd = new RegExp(`</${rawTag[1]}\\s*>`, "i");
				else if (/^ {0,3}<(?:[A-Za-z][\w-]*(?:\s|\/?>|$)|[!?])/.test(line)) return;
			}
		}
		if (htmlEnd) {
			if (htmlEnd.test(line)) htmlEnd = undefined;
			continue;
		}
		// Duplicate plain fields make the report ambiguous. Quoted/fenced examples stay examples.
		if (!fence && /^(?:safe_to_close|close_reason|next_action):/.test(line)) return;
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (!marker) continue;
		if (!fence) fence = { char: marker[1][0], length: marker[1].length };
		else if (marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
	}
	if (fence || htmlEnd) return;
	return { safe_to_close: match[1] as CloseReport["safe_to_close"], close_reason: reason, next_action: action };
}

const cleanSource = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, "");
const replyText = (message: AssistantMessage) => message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
const sameReply = (a: AssistantMessage, b: AssistantMessage) => a.timestamp === b.timestamp && a.provider === b.provider && a.model === b.model && a.stopReason === b.stopReason && replyText(a) === replyText(b);
const validReply = (message: AssistantMessage) => message.stopReason === "stop" && !message.content.some(part => part.type === "toolCall");

/** Raw selected branch, not the compacted model projection or abandoned branches. */
export function restoreCloseReport(branch: SessionEntry[]): SavedReport | undefined {
	let saved: SavedReport | undefined;
	let latest: { id: string; message: AssistantMessage } | undefined;
	for (const entry of branch) {
		if (entry.type === "message") {
			// Any new conversation activity invalidates an older report until a settled record follows.
			if (entry.message.role !== "system") {
				saved = undefined;
				latest = entry.message.role === "assistant" ? { id: entry.id, message: entry.message } : undefined;
			}
		} else if (entry.type === "custom_message" || entry.type === "branch_summary" || entry.type === "context_edit") {
			saved = undefined;
			latest = undefined;
		} else if (entry.type === "custom" && entry.customType === ENTRY_TYPE) {
			const value = entry.data as Partial<SavedReport> | undefined;
			saved = undefined;
			// Reports from the old policy can be green while a required live sync is pending.
			if (value?.version !== 2 || typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0 || value.at > 8.64e15) continue;
			if (!value.report) { saved = { version: 2, at: value.at }; continue; }
			const source = value.sourceId === latest?.id ? latest?.message : undefined;
			if (!source || !validReply(source) || value.provider !== source.provider || value.model !== source.model) continue;
			const report = parseCloseReport(replyText(source));
			if (!report || report.safe_to_close !== value.report.safe_to_close || report.close_reason !== value.report.close_reason || report.next_action !== value.report.next_action) continue;
			saved = { version: 2, report, sourceId: value.sourceId, provider: source.provider, model: source.model, at: value.at };
		}
	}
	return saved;
}

const TLDR_HEADING_RE = /^#{1,2}\s+TLDR:?\s*$/i;
const TLDR_INLINE_RE = /^(?:\*\*TLDR:?\*\*|TLDR:)\s+([\s\S]+)$/i;
const NEXT_LABEL_RE = /^(?:#{1,2}\s+Next\s+steps:?\s*|\*\*Next\s+steps:?\*\*:?\s*|Next\s+steps:\s*)$/i;
const IDEAS_LABEL_RE = /^(?:#{1,2}\s+Open\s+ideas:?\s*|\*\*Open\s+ideas:?\*\*:?\s*|Open\s+ideas:\s*)$/i;
const HR_RE = /^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/;
const LIST_ITEM_RE = /^( {0,3})(?:[-+*]|\d+[.)])\s+(.*)$/;
const SUB_LIST_ITEM_RE = /^( {2,})(?:[-+*]|\d+[.)])\s+(.*)$/;
const TAIL_WRAP_HINT_RE = /(?:^|\n)(?:#{1,2}\s+(?:TLDR|Next\s+steps|Open\s+ideas)\b|\*\*(?:TLDR:?|Next\s+steps:?|Open\s+ideas:?)\*\*|TLDR:\s|Next\s+steps:\s|Open\s+ideas:\s)/i;

function normalizeCompare(text: string): string {
	return text.replace(/`/g, "").replace(/[.!?\s]+$/g, "").trim().toLowerCase();
}

function scanFenceHtmlState(lines: string[]): { fence: { char: string; length: number } | undefined; htmlEnd: RegExp | undefined; blocked: boolean } {
	let fence: { char: string; length: number } | undefined;
	let htmlEnd: RegExp | undefined;
	for (const line of lines) {
		if (!fence && !htmlEnd) {
			if (/<!--/.test(line)) htmlEnd = /-->/;
			else {
				const rawTag = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i.exec(line);
				if (rawTag) htmlEnd = new RegExp(`</${rawTag[1]}\\s*>`, "i");
				else if (/^ {0,3}<(?:[A-Za-z][\w-]*(?:\s|\/?>|$)|[!?])/.test(line)) return { fence, htmlEnd, blocked: true };
			}
		}
		if (htmlEnd) {
			if (htmlEnd.test(line)) htmlEnd = undefined;
			continue;
		}
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (!marker) continue;
		if (!fence) fence = { char: marker[1][0], length: marker[1].length };
		else if (marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
	}
	return { fence, htmlEnd, blocked: Boolean(fence || htmlEnd) };
}

function splitTailBlocks(lines: string[], startFence: { char: string; length: number } | undefined, startHtmlEnd: RegExp | undefined): { blocks: TailBlock[]; endedOpen: boolean } {
	const blocks: TailBlock[] = [];
	let fence = startFence;
	let htmlEnd = startHtmlEnd;
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (fence || htmlEnd) {
			const start = i;
			while (i < lines.length && (fence || htmlEnd)) {
				const cur = lines[i++];
				if (htmlEnd) {
					if (htmlEnd.test(cur)) htmlEnd = undefined;
					continue;
				}
				const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(cur);
				if (marker && fence && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
			}
			blocks.push({ kind: "other", start, lines: lines.slice(start, i) });
			continue;
		}
		if (!line.trim()) { i++; continue; }
		const fenceMarker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fenceMarker) {
			const start = i++;
			fence = { char: fenceMarker[1][0], length: fenceMarker[1].length };
			while (i < lines.length && fence) {
				const cur = lines[i++];
				const close = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(cur);
				if (close && close[1][0] === fence.char && close[1].length >= fence.length && !close[2].trim()) fence = undefined;
			}
			blocks.push({ kind: "other", start, lines: lines.slice(start, i) });
			continue;
		}
		if (/^ {0,3}<!--/.test(line) || /^ {0,3}<(?:pre|script|style|textarea|[A-Za-z][\w-]*|[!?])(?:\s|>|\/?>|$)/i.test(line)) {
			const start = i++;
			if (/^ {0,3}<!--/.test(line) && !/-->/.test(line)) htmlEnd = /-->/;
			else {
				const rawTag = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i.exec(line);
				if (rawTag) {
					const endRe = new RegExp(`</${rawTag[1]}\\s*>`, "i");
					if (!endRe.test(line)) htmlEnd = endRe;
				}
			}
			while (i < lines.length && htmlEnd) {
				if (htmlEnd.test(lines[i++])) htmlEnd = undefined;
			}
			blocks.push({ kind: "other", start, lines: lines.slice(start, i) });
			continue;
		}
		if (/^ {0,3}>/.test(line) || /^ {4,}\S/.test(line)) {
			const start = i++;
			while (i < lines.length && lines[i].trim() && (/^ {0,3}>/.test(lines[i]) || /^ {4,}\S/.test(lines[i]))) i++;
			blocks.push({ kind: "other", start, lines: lines.slice(start, i) });
			continue;
		}
		if (HR_RE.test(line)) {
			blocks.push({ kind: "hr", start: i, lines: [line] });
			i++;
			continue;
		}
		if (TLDR_HEADING_RE.test(line.trim())) {
			blocks.push({ kind: "tldr-heading", start: i, lines: [line.trim()] });
			i++;
			continue;
		}
		if (NEXT_LABEL_RE.test(line.trim())) {
			blocks.push({ kind: "next-heading", start: i, lines: [line.trim()] });
			i++;
			continue;
		}
		if (IDEAS_LABEL_RE.test(line.trim())) {
			blocks.push({ kind: "ideas-heading", start: i, lines: [line.trim()] });
			i++;
			continue;
		}
		if (LIST_ITEM_RE.test(line)) {
			const start = i++;
			while (i < lines.length) {
				const cur = lines[i];
				if (!cur.trim()) break;
				if (TLDR_HEADING_RE.test(cur.trim()) || NEXT_LABEL_RE.test(cur.trim()) || IDEAS_LABEL_RE.test(cur.trim()) || HR_RE.test(cur)) break;
				if (/^ {0,3}(`{3,}|~{3,})/.test(cur) || /^ {0,3}>/.test(cur) || /^#{1,6}\s/.test(cur)) break;
				i++;
			}
			blocks.push({ kind: "list", start, lines: lines.slice(start, i) });
			continue;
		}
		if (/^#{1,6}\s/.test(line)) {
			blocks.push({ kind: "other", start: i, lines: [line] });
			i++;
			continue;
		}
		const start = i++;
		while (i < lines.length) {
			const cur = lines[i];
			if (!cur.trim()) break;
			if (TLDR_HEADING_RE.test(cur.trim()) || NEXT_LABEL_RE.test(cur.trim()) || IDEAS_LABEL_RE.test(cur.trim()) || HR_RE.test(cur)) break;
			if (LIST_ITEM_RE.test(cur) || /^ {0,3}(`{3,}|~{3,})/.test(cur) || /^ {0,3}>/.test(cur) || /^#{1,6}\s/.test(cur)) break;
			i++;
		}
		const pLines = lines.slice(start, i);
		const joined = pLines.join(" ").trim();
		const kind = TLDR_INLINE_RE.test(joined) ? "tldr" : "paragraph";
		blocks.push({ kind, start, lines: pLines });
	}
	return { blocks, endedOpen: Boolean(fence || htmlEnd) };
}

function parseBulletList(lines: string[]): BulletItem[] {
	const items: BulletItem[] = [];
	for (const line of lines) {
		const sub = SUB_LIST_ITEM_RE.exec(line);
		if (sub && items.length > 0 && line.startsWith("  ")) {
			items[items.length - 1].subItems.push(sub[2].trim());
			continue;
		}
		const top = LIST_ITEM_RE.exec(line);
		if (top) {
			items.push({ text: top[2].trim(), subItems: [] });
			continue;
		}
		if (items.length > 0 && line.trim()) {
			const last = items[items.length - 1];
			if (last.subItems.length > 0) last.subItems[last.subItems.length - 1] += ` ${line.trim()}`;
			else last.text += ` ${line.trim()}`;
		}
	}
	return items.filter(item => item.text.length > 0);
}

function findTailOffset(text: string, maxLines: number): number {
	let pos = text.length;
	for (let count = 0; count < maxLines && pos > 0; count++) {
		const prev = text.lastIndexOf("\n", pos - 1);
		if (prev === -1) return 0;
		pos = prev;
	}
	return pos === 0 ? 0 : pos + 1;
}

function extractTailWrapUp(prefix: string, hasReport: boolean): { bodyPrefix: string; wrapUp: WrapUpData; unsafeTail: boolean } {
	const empty: WrapUpData = { nextItems: [], ideaItems: [] };
	if (!prefix) return { bodyPrefix: "", wrapUp: empty, unsafeTail: false };
	const tailOffset = findTailOffset(prefix, TAIL_LINES);
	const headRaw = tailOffset > 0 ? prefix.slice(0, tailOffset - 1) : "";
	const tailLines = prefix.slice(tailOffset).split("\n");

	let startFence: { char: string; length: number } | undefined;
	let startHtmlEnd: RegExp | undefined;
	if (!hasReport && headRaw.length > 0 && hasCodeOrHtmlSyntax(headRaw)) {
		const state = scanFenceHtmlState(headRaw.split("\n"));
		if (state.blocked) return { bodyPrefix: prefix, wrapUp: empty, unsafeTail: true };
		startFence = state.fence;
		startHtmlEnd = state.htmlEnd;
	}

	const { blocks, endedOpen } = splitTailBlocks(tailLines, startFence, startHtmlEnd);
	if (endedOpen) return { bodyPrefix: prefix, wrapUp: empty, unsafeTail: true };

	let cutBlock = blocks.length;
	let tldr: string | undefined;
	let nextItems: BulletItem[] = [];
	let ideaItems: BulletItem[] = [];
	let consumedWrapUp = false;

	// Walk backward from the tail so normal body sections above stay 100% untouched.
	for (let idx = blocks.length - 1; idx >= 0; idx--) {
		const block = blocks[idx];
		if (block.kind === "hr") {
			if (consumedWrapUp || hasReport) {
				cutBlock = idx;
				if (!consumedWrapUp) break;
				continue;
			}
			break;
		}
		if (block.kind === "tldr" && tldr === undefined) {
			const match = TLDR_INLINE_RE.exec(block.lines.join(" ").trim());
			if (match) {
				tldr = match[1].trim();
				cutBlock = idx;
				consumedWrapUp = true;
				continue;
			}
		}
		if (block.kind === "paragraph" && idx > 0 && blocks[idx - 1].kind === "tldr-heading" && tldr === undefined) {
			tldr = block.lines.join(" ").trim();
			cutBlock = idx - 1;
			consumedWrapUp = true;
			idx--;
			continue;
		}
		if (block.kind === "list" && idx > 0) {
			const prev = blocks[idx - 1];
			if (prev.kind === "next-heading" && nextItems.length === 0) {
				nextItems = parseBulletList(block.lines);
				cutBlock = idx - 1;
				consumedWrapUp = true;
				idx--;
				continue;
			}
			if (prev.kind === "ideas-heading" && ideaItems.length === 0) {
				ideaItems = parseBulletList(block.lines);
				cutBlock = idx - 1;
				consumedWrapUp = true;
				idx--;
				continue;
			}
		}
		break;
	}

	if (!consumedWrapUp && cutBlock === blocks.length) {
		return { bodyPrefix: prefix, wrapUp: empty, unsafeTail: false };
	}

	const cutLine = cutBlock < blocks.length ? blocks[cutBlock].start : tailLines.length;
	const keptTail = tailLines.slice(0, cutLine).join("\n");
	const bodyPrefix = (tailOffset > 0 ? (keptTail ? `${headRaw}\n${keptTail}` : headRaw) : keptTail).trimEnd();
	return { bodyPrefix, wrapUp: { tldr, nextItems, ideaItems }, unsafeTail: false };
}

function sanitizeCardText(text: string): string {
	return text
		.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]/g, "")
		.replace(/<!--/g, "<\u200b!--")
		.replace(/-->/g, "--\u200b>");
}

function styleInlineCode(text: string, theme?: Theme, proseColor?: ThemeColor): string {
	const safe = sanitizeCardText(text);
	if (!theme) return safe;
	let out = "";
	let inTicks = false;
	let start = 0;
	for (let i = 0; i < safe.length; i++) {
		if (safe[i] === "`") {
			const seg = safe.slice(start, i);
			if (seg) out += inTicks ? theme.fg("mdCode", seg) : proseColor ? theme.fg(proseColor, seg) : seg;
			let end = i;
			while (end < safe.length && safe[end] === "`") end++;
			out += theme.fg("mdCode", safe.slice(i, end));
			inTicks = !inTicks;
			start = end;
			i = end - 1;
		}
	}
	const tail = safe.slice(start);
	if (tail) out += inTicks ? theme.fg("mdCode", tail) : proseColor ? theme.fg(proseColor, tail) : tail;
	return out;
}

function wrapBullet(marker: string, hanging: string, content: string, innerWidth: number, markerColor?: ThemeColor, theme?: Theme, proseColor?: ThemeColor): string[] {
	const textWidth = Math.max(4, innerWidth - visibleWidth(marker));
	const styled = styleInlineCode(content, theme, proseColor);
	const wrapped = wrapTextWithAnsi(styled, textWidth);
	const styledMarker = theme && markerColor ? theme.fg(markerColor, marker) : marker;
	return wrapped.map((line, idx) => (idx === 0 ? styledMarker : hanging) + line);
}

function renderUnboxedFallback(wrapUp: WrapUpData, report: CloseReport | undefined): string {
	const parts: string[] = [];
	if (wrapUp.tldr) parts.push(`**TLDR:** ${wrapUp.tldr}`);
	if (wrapUp.nextItems.length > 0) {
		parts.push(["**Next steps**", ...wrapUp.nextItems.flatMap(item => [`- ${item.text}`, ...item.subItems.map(s => `  - ${s}`)])].join("\n"));
	}
	if (wrapUp.ideaItems.length > 0) {
		parts.push(["**Open ideas**", ...wrapUp.ideaItems.flatMap(item => [`- ${item.text}`, ...item.subItems.map(s => `  - ${s}`)])].join("\n"));
	}
	if (report) {
		const labels = { yes: "Safe to close", no: "Keep open", unknown: "Not checked" };
		const next = report.next_action === "none" ? "" : `  \n> **Next:** ${report.next_action}`;
		parts.push(`> **Reported: ${labels[report.safe_to_close]}** · ${report.close_reason}${next}`);
	}
	return parts.join("\n\n");
}

function renderWrapUpCard(wrapUp: WrapUpData, report: CloseReport | undefined, theme: Theme | undefined, width: number): string {
	if (width < MIN_BOX_WIDTH) return renderUnboxedFallback(wrapUp, report);
	const innerWidth = width - 4;
	const border = (s: string) => theme ? theme.fg("borderMuted", s) : s;
	const hasWrapUp = Boolean(wrapUp.tldr || wrapUp.nextItems.length > 0 || wrapUp.ideaItems.length > 0);
	const titleText = hasWrapUp ? "Wrap-up" : "Closing";
	const styledTitle = theme ? theme.fg("accent", theme.bold(titleText)) : titleText;
	const topFill = Math.max(1, width - 5 - visibleWidth(titleText));
	const topLine = `${border("╭─ ")}${styledTitle}${border(` ${"─".repeat(topFill)}╮`)}`;

	let footerHint = "";
	if (report) footerHint = width >= 40 ? "agent-reported · /close-status" : "/close-status";
	else if (width >= 26) footerHint = "wrap-up";
	const bottomLine = footerHint && width - 5 - visibleWidth(footerHint) >= 1
		? `${border("╰─ ")}${theme ? theme.fg("muted", footerHint) : footerHint}${border(` ${"─".repeat(width - 5 - visibleWidth(footerHint))}╯`)}`
		: border(`╰${"─".repeat(width - 2)}╯`);

	const contentLines: string[] = [];
	const pushGap = () => { if (contentLines.length > 0) contentLines.push(""); };

	if (wrapUp.tldr) {
		const prefix = theme ? theme.fg("accent", theme.bold("TLDR:")) : "TLDR:";
		const body = styleInlineCode(wrapUp.tldr, theme);
		contentLines.push(...wrapTextWithAnsi(`${prefix} ${body}`, innerWidth));
	}
	if (wrapUp.nextItems.length > 0) {
		pushGap();
		contentLines.push(theme ? theme.fg("mdLink", theme.bold("Next steps")) : "Next steps");
		for (const item of wrapUp.nextItems) {
			contentLines.push(...wrapBullet("• ", "  ", item.text, innerWidth, "mdLink", theme));
			for (const sub of item.subItems) contentLines.push(...wrapBullet("  ◦ ", "    ", sub, innerWidth, "mdLink", theme));
		}
	}
	if (wrapUp.ideaItems.length > 0) {
		pushGap();
		contentLines.push(theme ? theme.fg("muted", theme.bold("Open ideas")) : "Open ideas");
		for (const item of wrapUp.ideaItems) {
			contentLines.push(...wrapBullet("• ", "  ", item.text, innerWidth, "muted", theme, "muted"));
			for (const sub of item.subItems) contentLines.push(...wrapBullet("  ◦ ", "    ", sub, innerWidth, "muted", theme, "muted"));
		}
	}
	if (report) {
		if (hasWrapUp) pushGap();
		const labels = { yes: "Safe to close", no: "Keep open", unknown: "Not checked" };
		const labelText = `Reported: ${labels[report.safe_to_close]}`;
		const styledLabel = theme ? theme.fg("text", theme.bold(labelText)) : labelText;
		const styledReason = styleInlineCode(` · ${report.close_reason}`, theme, "muted");
		contentLines.push(...wrapTextWithAnsi(`${styledLabel}${styledReason}`, innerWidth));
		if (report.next_action !== "none") {
			const nextLabel = theme ? theme.fg("mdLink", theme.bold("Next:")) : "Next:";
			const nextBody = styleInlineCode(report.next_action, theme);
			contentLines.push(...wrapTextWithAnsi(`${nextLabel} ${nextBody}`, innerWidth));
		}
	}

	const framed = contentLines.map(line => {
		const clipped = visibleWidth(line) > innerWidth ? truncateToWidth(line, innerWidth, "") : line;
		const pad = " ".repeat(Math.max(0, innerWidth - visibleWidth(clipped)));
		return `${border("│ ")}${clipped}${pad}${border(" │")}`;
	});

	// Prefixing each box row with <!----> keeps Pi's Markdown parser from interpreting *, _, [, #, or > inside the card.
	return [topLine, ...framed, bottomLine].map(row => `<!---->${row}`).join("\n");
}

/** Display only. Native session history and model context retain the original raw Markdown. */
export function formatCloseReport(markdown: string, theme?: Theme, availableWidth = 80): string {
	if (!markdown) return markdown;
	const trimmedEnd = markdown.trimEnd();
	const lastLineStart = trimmedEnd.lastIndexOf("\n") + 1;
	if (trimmedEnd.slice(lastLineStart).startsWith("<!---->╰")) return markdown;

	const hasClose = markdown.slice(-600).includes("\nnext_action: ");
	const tailSlice = markdown.slice(-4096);
	const hasWrapHint = TAIL_WRAP_HINT_RE.test(tailSlice);
	if (!hasClose && !hasWrapHint) return markdown;

	const report = hasClose ? parseCloseReport(markdown) : undefined;
	if (hasClose && !report) return markdown;

	let prefix = markdown;
	if (report) {
		const labels = { yes: "Safe to close", no: "Keep open", unknown: "Not checked" };
		const label = labels[report.safe_to_close];
		const suffixOffset = findTailOffset(trimmedEnd, 3);
		const body = (suffixOffset > 0 ? trimmedEnd.slice(0, suffixOffset - 1) : "").trimEnd();
		const previousHeading = `**${label}${report.safe_to_close === "yes" ? " (reported)" : ""}**`;
		const prevStart = findTailOffset(body, 2);
		const prevTail = body.slice(prevStart).split("\n");
		const standalone = prevTail.at(-1)?.toLowerCase() === previousHeading.toLowerCase() && (prevTail.length === 1 || !prevTail.at(-2)?.trim());
		if (standalone) {
			const dropOffset = findTailOffset(body, 1);
			prefix = (dropOffset > 0 ? body.slice(0, dropOffset - 1) : "").trimEnd();
		} else {
			prefix = body;
		}
	}

	const { bodyPrefix, wrapUp, unsafeTail } = extractTailWrapUp(prefix, Boolean(report));
	if (unsafeTail) return markdown;

	if (report && report.next_action !== "none" && wrapUp.nextItems.length === 1 && wrapUp.nextItems[0].subItems.length === 0) {
		if (normalizeCompare(wrapUp.nextItems[0].text) === normalizeCompare(report.next_action)) {
			wrapUp.nextItems = [];
		}
	}

	if (!report && !wrapUp.tldr && wrapUp.nextItems.length === 0 && wrapUp.ideaItems.length === 0) {
		return markdown;
	}

	const useTheme = theme && !(process.env.NO_COLOR && process.env.NO_COLOR.length > 0) ? theme : undefined;
	let card: string;
	try {
		card = renderWrapUpCard(wrapUp, report, useTheme, availableWidth);
	} catch {
		card = renderWrapUpCard(wrapUp, report, undefined, availableWidth);
	}

	return bodyPrefix ? `${bodyPrefix}\n\n${card}` : card;
}

export default function closeStatus(pi: ExtensionAPI) {
	let activeCtx: ExtensionContext | undefined;
	let lastInput: string | undefined;
	let lastWidth: number | undefined;
	let lastColors: Theme["colors"] | undefined;
	let lastOutput: string | undefined;

	// Streaming is an O(1) bypass. Transcript verdicts stay neutral because message_end precedes settlement.
	pi.registerMarkdownTransformer((markdown, { isStreaming, availableWidth }) => {
		if (isStreaming) return markdown;
		const theme = activeCtx?.ui.theme;
		const colors = theme?.colors;
		if (lastOutput !== undefined && markdown === lastInput && availableWidth === lastWidth && colors === lastColors) {
			return lastOutput;
		}
		const formatted = formatCloseReport(markdown, theme, availableWidth);
		lastInput = markdown;
		lastWidth = availableWidth;
		lastColors = colors;
		lastOutput = formatted;
		return formatted;
	}, { messageTypes: ["assistant"] });

	let saved: SavedReport | undefined;
	let candidate: { message: AssistantMessage; id: string } | undefined;
	let working = false;
	let active = false;
	const display = (ctx: ExtensionContext) => {
		if (!terminal(ctx)) return;
		const state = saved?.report?.safe_to_close ?? "unknown";
		const label = working ? "WORKING" : state === "yes" ? "SAFE TO CLOSE" : state === "no" ? "KEEP OPEN" : "NOT CHECKED";
		const color = working ? "accent" : state === "yes" ? "success" : state === "no" ? "warning" : "muted";
		const theme = ctx.ui.theme;
		ctx.ui.setStatus(CLOSE_STATUS_KEY, theme ? theme.bold(theme.fg(color, label)) : label);
	};
	const restore = (ctx: ExtensionContext) => {
		if (!terminal(ctx)) return;
		activeCtx = ctx;
		saved = restoreCloseReport(ctx.sessionManager.getBranch());
		candidate = undefined;
		working = !ctx.isIdle();
		display(ctx);
	};
	pi.on("session_start", (_event, ctx) => { active = terminal(ctx); if (active) restore(ctx); });
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_compact", (_event, ctx) => { if (!working) restore(ctx); });
	const invalidate = (ctx: ExtensionContext) => {
		if (!terminal(ctx)) return;
		activeCtx = ctx;
		saved = undefined;
		candidate = undefined;
		display(ctx);
	};
	pi.on("input", (_event, ctx) => invalidate(ctx));
	pi.on("user_bash", (_event, ctx) => invalidate(ctx));
	pi.on("before_agent_start", (event, ctx) => {
		if (!terminal(ctx)) return;
		invalidate(ctx);
		event.systemPromptOptions.sections.close_status = CLOSE_GUIDANCE;
	});
	pi.on("agent_start", (_event, ctx) => { if (terminal(ctx)) { activeCtx = ctx; candidate = undefined; working = true; display(ctx); } });
	pi.on("agent_end", (event, ctx) => {
		if (!terminal(ctx)) return;
		candidate = undefined;
		const last = event.messages.findLast(message => message.role === "assistant") as AssistantMessage | undefined;
		if (!last || !validReply(last)) return;
		// A bounded metadata walk avoids both a full branch scan and an actionable turn_end hook.
		// The latter makes Pi build boundary projections on every tool turn.
		let entry = ctx.sessionManager.getLeafEntry();
		for (let i = 0; entry && i < 64; i++, entry = entry.parentId ? ctx.sessionManager.getEntry(entry.parentId) : undefined) {
			if (entry.type === "message" && entry.message.role !== "system") {
				if (entry.message.role === "assistant" && sameReply(entry.message, last)) candidate = { message: last, id: entry.id };
				break;
			}
			if (entry.type === "custom_message" || entry.type === "context_edit" || entry.type === "branch_summary") break;
		}
	});
	pi.on("agent_settled", (event, ctx) => {
		if (!terminal(ctx)) return;
		working = false;
		let source: SessionEntry | undefined;
		let entry = ctx.sessionManager.getLeafEntry();
		for (let i = 0; candidate && entry && i < 64; i++, entry = entry.parentId ? ctx.sessionManager.getEntry(entry.parentId) : undefined) {
			if (entry.id === candidate.id) { source = entry; break; }
			if (entry.type === "custom_message" || entry.type === "context_edit" || entry.type === "branch_summary" || entry.type === "message" && entry.message.role !== "system") break;
		}
		const report = !event.aborted && !ctx.hasPendingMessages() && source?.type === "message" && source.message.role === "assistant" && sameReply(source.message, candidate!.message)
			? parseCloseReport(replyText(source.message)) : undefined;
		saved = report ? { version: 2, report, sourceId: candidate!.id, provider: candidate!.message.provider, model: candidate!.message.model, at: Date.now() }
			: { version: 2, at: Date.now() };
		candidate = undefined;
		// Metadata records final settlement, including failed runs. It never reaches the model.
		pi.appendEntry(ENTRY_TYPE, saved);
		display(ctx);
	});
	pi.on("session_shutdown", (_event, ctx) => {
		if (active && terminal(ctx)) ctx.ui.setStatus(CLOSE_STATUS_KEY, undefined);
		active = false; activeCtx = undefined; saved = undefined; candidate = undefined; working = false;
		lastInput = undefined; lastWidth = undefined; lastColors = undefined; lastOutput = undefined;
	});
	pi.registerCommand("close-status", {
		description: "Show this session's reported closing safety without a model call",
		handler: async (args, ctx) => {
			if (!terminal(ctx)) return;
			if (args.trim()) { ctx.ui.notify("Use /close-status without arguments.", "warning"); return; }
			const report = saved?.report;
			const text = [
				"Closing safety report",
				`Safe to close: ${working ? "Unknown (agent working)" : report?.safe_to_close === "yes" ? "Yes (reported)" : report?.safe_to_close === "no" ? "No (reported)" : "Unknown"}`,
				`Reason: ${working ? "This run has not settled." : report?.close_reason ?? "No valid final report for the current conversation branch."}`,
				`Next action: ${working ? "Wait for this run to settle." : report?.next_action ?? "Ask the agent for a fresh closing report."}`,
				...(report ? [`Reported: ${new Date(saved!.at).toISOString()}`, `Source: ${cleanSource(saved!.provider!)}/${cleanSource(saved!.model!)}, message ${cleanSource(saved!.sourceId!)}`] : []),
				"External changes are not monitored. This is an agent report, not verified live safety.",
				"Worktree: Keep this checkout. Removal safety has not been checked.",
				"Closing does not authorize publication, deployment, or worktree removal.",
			].join("\n\n");
			await ctx.ui.custom<void>((tui, theme, keys, done) => {
				const body = new Text(text, 0, 0);
				let top = 0;
				return {
					render(width) {
						const rows = body.render(width);
						const height = Math.max(1, Math.floor(tui.terminal.rows * 0.75) - 2);
						top = Math.min(top, Math.max(0, rows.length - height));
						return [...rows.slice(top, top + height), "", truncateToWidth(theme.fg("dim", "Up/Down scroll. Enter/Escape close."), width)];
					},
					handleInput(data) {
						if (keys.matches(data, "tui.select.cancel") || keys.matches(data, "tui.select.confirm")) { done(); return; }
						if (keys.matches(data, "tui.select.up")) top = Math.max(0, top - 1);
						else if (keys.matches(data, "tui.select.down")) top++;
						else return;
						tui.requestRender();
					},
					invalidate() { body.invalidate(); },
				};
			}, { overlay: true, overlayOptions: { width: "90%", maxHeight: "80%", anchor: "center" } });
		},
	});
}
