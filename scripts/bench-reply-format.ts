// Run: bun scripts/bench-reply-format.ts [--output /tmp/reply-format-render.json]
// Native Markdown controls isolate the cost of close-status.ts's bordered wrap-up + closing card transformer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, visibleWidth } from "@earendil-works/pi-tui";
import { formatCloseReport } from "../pi/.pi/agent/extensions/close-status";

initTheme("dark");
const sgrColors: Record<string, string> = {
	accent: "\x1b[38;2;167;152;215m",
	borderMuted: "\x1b[38;2;120;126;138m",
	syntaxVariable: "\x1b[38;2;93;179;186m",
	mdCode: "\x1b[38;2;167;152;215m",
	mdLink: "\x1b[38;2;105;173;208m",
	muted: "\x1b[38;2;157;165;169m",
	text: "\x1b[38;2;222;224;225m",
};
const activeTheme = {
	colors: sgrColors,
	fg: (color: string, text: string) => `${sgrColors[color] ?? ""}${text}\x1b[39m`,
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
} as any;
const mdTheme = getMarkdownTheme();
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const summary = (values: number[]) => ({
	medianUs: Number(median(values).toFixed(3)),
	p95BatchMeanUs: Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1].toFixed(3)),
});

const results: any[] = [];
for (const long of [false, true]) {
	const prose = long
		? Array.from({ length: 200 }, (_, i) => `Paragraph ${i}. This is a long native Markdown transcript with ordinary prose.`).join("\n\n")
		: "Fixed the cache key mismatch.\n\n- **Root cause:** omitted region.";
	const raw = [
		prose,
		"",
		"**TLDR:** Changes are ready for review.",
		"",
		"**Open ideas**",
		"- Add a toggle command.",
		"- Update code-blocks for Pi 1.9.1.",
		"",
		"safe_to_close: no",
		"close_reason: Review and publication approval remain.",
		"next_action: Review the diff.",
	].join("\n");

	for (const width of [36, 80, 120]) {
		for (const cached of [false, true]) {
			const samples: Record<string, number[]> = { bare: [], candidate: [] };
			const component = (candidate: boolean) =>
				new Markdown(
					raw,
					0,
					0,
					mdTheme,
					undefined,
					candidate ? { transform: (text, ctx) => formatCloseReport(text, activeTheme, ctx?.availableWidth ?? width) } : undefined,
				);
			const hosts = { bare: component(false), candidate: component(true) };
			for (const host of Object.values(hosts)) host.render(width);
			const iterations = cached ? 1000 : long ? 5 : 100;
			for (let batch = 0; batch < 9; batch++) {
				for (const name of batch % 2 ? ["candidate", "bare"] : ["bare", "candidate"]) {
					const start = performance.now();
					for (let i = 0; i < iterations; i++) {
						(cached ? hosts[name as keyof typeof hosts] : component(name === "candidate")).render(width);
					}
					samples[name].push(((performance.now() - start) * 1000) / iterations);
				}
			}
			for (const host of Object.values(hosts)) assert(host.render(width).every(row => visibleWidth(row) <= width));
			const bare = summary(samples.bare);
			const candidate = summary(samples.candidate);
			results.push({
				long,
				characters: raw.length,
				width,
				cached,
				bare,
				candidate,
				deltaUs: Number((candidate.medianUs - bare.medianUs).toFixed(3)),
			});
		}
	}
}

const report = {
	runtime: `Bun ${Bun.version}`,
	sourceSha256: createHash("sha256").update(readFileSync("pi/.pi/agent/extensions/close-status.ts")).digest("hex"),
	results,
};
const outArg = process.argv.indexOf("--output");
if (outArg !== -1 && process.argv[outArg + 1]) writeFileSync(process.argv[outArg + 1], JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
