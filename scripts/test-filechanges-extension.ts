// Real extension, UI components, files and Git. Tracker concurrency and lifecycle
// backstops have their own suite; this suite checks user-facing integration.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import ext, { FileChangesList, __setTmpRootsForTest } from "../pi/.pi/agent/extensions/filechanges.ts"
import { getSharedFileChangesTracker } from "../pi/.pi/agent/extensions/filechanges-tracker.ts"

const execFileAsync = promisify(execFile)
class MockPi {
  handlers: Record<string, Function[]> = {}
  commands: Record<string, { description: string; handler: Function }> = {}
  appended: { type: string; data: any }[] = []
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  registerCommand(name: string, def: { description: string; handler: Function }) { this.commands[name] = def }
  appendEntry(type: string, data: any) { this.appended.push({ type, data }) }
  latestSessionSetEntry(): any { return this.appended.filter((entry) => entry.type === "filechanges:session-set").at(-1)?.data }
}
class MockCtx {
  mode = "tui"
  hasUI = true
  widgets: Record<string, any> = {}
  listLines: string[] = []
  listCount = 0
  listFramed = false
  renderRequests = 0
  foregrounds: { color: string; text: string }[] = []
  boldTexts: string[] = []
  tui = { terminal: { rows: 1000 }, requestRender: () => this.renderRequests++ }
  statuses: Record<string, unknown> = {}
  notifications: string[] = []
  backgrounds = 0
  editorText = "draft in progress"
  editorWrites = 0
  branchEntries: any[] = []
  ui = {
    theme: {
      colors: {},
      fg: (color: string, text: string) => { this.foregrounds.push({ color, text }); return text },
      bold: (text: string) => { this.boldTexts.push(text); return text },
      bg: (_color: string, text: string) => { this.backgrounds++; return text },
    },
    getEditorText: () => this.editorText,
    setEditorText: (text: string) => { this.editorWrites++; this.editorText = text },
    setWidget: (id: string, widget: any) => { this.widgets[id] = typeof widget === "function" ? widget(this.tui, this.ui.theme) : widget },
    custom: async (factory: Function, options: any) => {
      assert.equal(this.panel(), undefined, "Panel must hide before opening the List")
      assert.equal(options?.overlay, true)
      assert.equal(options.overlayOptions.width, "100%")
      assert.equal(options.overlayOptions.anchor, "bottom-center")
      const list = factory(this.tui, this.ui.theme, { matches: () => false }, () => {})
      // Same shared calculation drives the component and Pi's overlay clamp, also after a resize.
      const geometry = options.overlayOptions
      assert.deepEqual(geometry.margin, { top: 1, right: 1, bottom: Math.min(5, this.tui.terminal.rows - 4), left: 1 })
      assert(geometry.maxHeight >= 3 && geometry.maxHeight <= this.tui.terminal.rows)
      assert(list instanceof FileChangesList)
      this.listCount++
      this.listLines = list.render(1000)
      this.listFramed = this.listLines[0]?.startsWith("╭") && this.listLines.at(-1)?.startsWith("╰")
    },
    setStatus: (id: string, text: unknown) => { this.statuses[id] = text },
    notify: (text: string) => { this.notifications.push(text) },
  }
  sessionManager = { getBranch: () => this.branchEntries }
  constructor(public cwd: string) {}
  async waitForIdle() {}
  panel(): string[] | undefined { return this.widgets.filechanges?.render(1000) }
  colored(color: string, text: string) { return this.foregrounds.some((call) => call.color === color && call.text.trim() === text) }
}
let checks = 0
function check(name: string, fn: () => void) { fn(); checks++; console.log(`ok ${name}`) }
async function fire(pi: MockPi, event: string, ctx: MockCtx, ev: any = {}) {
  for (const fn of pi.handlers[event] ?? []) await fn(ev, ctx)
}
const fixtures: string[] = []
const instances: { pi: MockPi; ctx: MockCtx; tracker: ReturnType<typeof getSharedFileChangesTracker> }[] = []
async function fixture(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix)); fixtures.push(dir); return dir
}
async function harness(cwd: string, data?: any) {
  const pi = new MockPi(), ctx = new MockCtx(cwd)
  if (data) ctx.branchEntries = Array.isArray(data) ? data : [{ type: "custom", customType: "filechanges:session-set", data }]
  ext(pi as any)
  const h = { pi, ctx, tracker: getSharedFileChangesTracker(pi as any) }
  instances.push(h)
  await fire(pi, "session_start", ctx)
  return h
}
type Harness = Awaited<ReturnType<typeof harness>>
let serial = 0
async function edit(h: Harness, path: string, content: string | Buffer | null) {
  const toolCallId = String(++serial)
  await fire(h.pi, "tool_call", h.ctx, { toolName: "write", input: { path }, toolCallId })
  if (content === null) await unlink(resolve(h.ctx.cwd, path))
  else await writeFile(resolve(h.ctx.cwd, path), content)
  await fire(h.pi, "tool_result", h.ctx, { toolName: "write", toolCallId, isError: false })
}
async function bash(h: Harness, command: string, action: () => Promise<unknown>) {
  const toolCallId = String(++serial)
  await fire(h.pi, "tool_call", h.ctx, { toolName: "bash", input: { command }, toolCallId })
  await action()
  await fire(h.pi, "tool_result", h.ctx, { toolName: "bash", toolCallId, isError: false })
}
const settle = (h: Harness) => fire(h.pi, "agent_settled", h.ctx)
const prompt = (h: Harness) => fire(h.pi, "before_agent_start", h.ctx, { messageType: "user" })
const persisted = (h: Harness) => [...h.ctx.branchEntries, ...h.pi.appended.map((entry) => ({ type: "custom", customType: entry.type, data: entry.data }))]
const rows = (h: Harness) => h.tracker.getChanges()
const row = (h: Harness, path: string) => rows(h).find((item) => item.path === path)!
const open = async (h: Harness) => { await h.pi.commands.filechanges.handler("", h.ctx); return h.ctx.listLines.join("\n") }
const clear = (h: Harness) => h.pi.commands["filechanges-clear"].handler("", h.ctx)
async function git(cwd: string, ...args: string[]) { return execFileAsync("git", args, { cwd }) }
async function repo() {
  const dir = await fixture("fc-repo-")
  await git(dir, "init", "-q")
  await writeFile(join(dir, "committed.txt"), "base\n")
  await git(dir, "add", ".")
  await git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base")
  return dir
}
try {
  const excluded = await fixture("fc-excluded-")
  __setTmpRootsForTest([excluded])
  const dir = await repo(), h = await harness(dir)
  await prompt(h)
  await edit(h, "a.txt", "hello\n")
  await settle(h)
  check("one-row Panel shows session and round counts, not file paths", () => {
    assert.deepEqual(h.ctx.panel(), ["│ Changes: 1 file · +1/-0 · 1 new · Round 1: 1 file · /filechanges"])
    assert.deepEqual(h.ctx.statuses, {})
    assert.equal(h.pi.latestSessionSetEntry().items.length, 1)
  })
  await prompt(h)
  await edit(h, "b.txt", "one\ntwo\n")
  await settle(h)
  check("edits accumulate while rounds remain separate", () => {
    assert.equal(rows(h).length, 2)
    assert.deepEqual(h.tracker.getRounds().map((r) => [r.number, r.files.map((f) => f.path)]), [[2, ["b.txt"]], [1, ["a.txt"]]])
    assert.equal(h.ctx.panel()?.length, 1)
  })
  const detail = await open(h)
  check("List shows newest round first and separate cumulative counts", () => {
    assert(detail.indexOf("Round 2") < detail.indexOf("Round 1"))
    assert(detail.includes("Session set (cumulative)") && detail.includes("Session set: 2 files"))
    assert(h.ctx.listFramed, "TUI List must be a bordered frame")
    assert(detail.includes("created  a.txt +1/-0") && detail.includes("created  b.txt +2/-0"))
    assert.equal(h.ctx.notifications.length, 0)
  })
  await writeFile(join(dir, "c.txt"), "original\n")
  await edit(h, "c.txt", "changed\n")
  check("modified counts compare with first-touch content", () => { assert.equal(row(h, "c.txt").added, 1); assert.equal(row(h, "c.txt").removed, 1) })
  await edit(h, "c.txt", "original\n")
  await edit(h, "a.txt", null)
  check("Revert removes current rows but preserves touched round paths", () => {
    assert(!row(h, "c.txt") && !row(h, "a.txt"))
    assert(h.tracker.getRounds()[0].files.some((file) => file.path === "c.txt"))
    assert(h.tracker.getRounds()[0].files.some((file) => file.path === "a.txt"))
  })
  await bash(h, "echo x > bash-new.txt && echo more >> committed.txt", async () => {
    await writeFile(join(dir, "bash-new.txt"), "x\ny\n")
    await writeFile(join(dir, "committed.txt"), "base\nmore\n")
  })
  check("Bash tracks creation and modification", () => { assert.equal(row(h, "bash-new.txt").added, 2); assert.equal(row(h, "committed.txt").added, 1) })
  await bash(h, "echo '{}' > package-lock.json", () => writeFile(join(dir, "package-lock.json"), "{}"))
  for (let i = 0; i < 7; i++) await edit(h, `f${i}.txt`, `row ${i}\n`)
  check("large file sets never expand the Panel", () => { assert.equal(h.ctx.panel()?.length, 1); assert(h.ctx.panel()?.[0].includes("10 files")); assert(!row(h, "package-lock.json")) })
  const many = await open(h)
  check("complete List keeps all current rows and a cached chronological order", () => {
    assert(rows(h).every((item) => many.includes(item.path)))
    assert.equal(rows(h)[0].path, "f6.txt")
  })
  const custom = h.ctx.ui.custom
  let resolveList!: () => void, rejectList!: (error: Error) => void
  h.ctx.ui.custom = async () => new Promise<void>((resolve, reject) => { resolveList = resolve; rejectList = reject })
  const pendingList = h.pi.commands.filechanges.handler("", h.ctx)
  for (let i = 0; i < 100 && !resolveList; i++) await Bun.sleep(5)
  assert(resolveList, "List must open")
  await edit(h, "during-list.txt", "new\n")
  check("open List suppresses all persistent widget updates", () => assert.equal(h.ctx.panel(), undefined))
  resolveList(); await pendingList
  check("closing restores latest one-line state", () => assert(h.ctx.panel()?.[0].includes("11 files")))
  let failedReady = false
  h.ctx.ui.custom = async () => new Promise<void>((_resolve, reject) => { rejectList = reject; failedReady = true })
  const failedList = h.pi.commands.filechanges.handler("", h.ctx)
  for (let i = 0; i < 100 && !failedReady; i++) await Bun.sleep(5)
  rejectList(new Error("overlay failure")); await failedList.catch(() => {})
  check("overlay failure restores the widget", () => assert.equal(h.ctx.panel()?.length, 1))
  h.ctx.ui.custom = custom
  await settle(h)
  const saved = h.pi.latestSessionSetEntry()
  const restored = await harness(dir, persisted(h))
  check("reload restores counts, markers, round history and Repo state", () => {
    assert.deepEqual(rows(restored), rows(h))
    assert.deepEqual(restored.tracker.getRounds(), h.tracker.getRounds())
  })
  await prompt(restored)
  await settle(restored)
  const resetRestored = await harness(dir, persisted(restored))
  check("read-only activity reset persists across reload without hiding rows or rounds", () => {
    assert.equal(rows(resetRestored).length, rows(h).length)
    assert(rows(resetRestored).every((item) => !item.touchedThisPrompt))
    assert.deepEqual(resetRestored.tracker.getRounds(), h.tracker.getRounds())
  })
  const legacyMode = await harness(dir, { ...saved, promptPaths: undefined, round: [], mode: "round", rounds: undefined, roundNumber: undefined })
  check("legacy empty Round filter cannot hide the cumulative set", () => {
    assert.equal(rows(legacyMode).length, rows(h).length)
    assert(rows(legacyMode).every((item) => !item.touchedThisPrompt))
    assert.deepEqual(legacyMode.tracker.getRounds(), [])
    assert.equal(legacyMode.ctx.panel()?.length, 1)
  })
  await edit(restored, "committed.txt", "base\nmore\neven-more\n")
  check("post-restore touch uses HEAD and does not duplicate canonical paths", () => {
    assert.equal(rows(restored).filter((r) => r.path === "committed.txt").length, 1)
    assert.equal(row(restored, "committed.txt").added, 2)
  })
  const beforeClear = await readFile(join(dir, "b.txt"))
  await clear(h)
  check("Clear forgets set, history and originals without changing bytes", () => {
    assert.equal(h.ctx.panel(), undefined)
    assert.deepEqual(h.pi.latestSessionSetEntry(), { items: [], promptPaths: [], roundNumber: 0 })
  })
  assert.deepEqual(await readFile(join(dir, "b.txt")), beforeClear)
  await edit(h, "b.txt", "one\ntwo\nthree\n")
  check("post-Clear counts capture a fresh Original", () => assert.equal(row(h, "b.txt").added, 1))
  const malformed = await harness(dir, { items: [{ path: "bad.txt", kind: "new" }, null, { nope: 1 }] })
  const batchOnly = await harness(dir)
  batchOnly.ctx.branchEntries = [{ type: "custom", customType: "filechanges:batch", data: saved }]
  await fire(batchOnly.pi, "session_tree", batchOnly.ctx)
  check("malformed and old batch data do not create a widget", () => {
    assert.equal(malformed.ctx.panel(), undefined); assert.equal(batchOnly.ctx.panel(), undefined)
  })
  const plainDir = await fixture("fc-plain-")
  await writeFile(join(plainDir, "x.txt"), "1\n")
  const plain = await harness(plainDir, { items: [{ path: "x.txt", absPath: join(plainDir, "x.txt"), kind: "modified", added: 5, removed: 2, updatedAt: 1 }] })
  check("legacy non-repo counts remain frozen without invented history", () => {
    assert.equal(row(plain, "x.txt").added, 5); assert.equal(row(plain, "x.txt").removed, 2)
    assert.deepEqual(plain.tracker.getRounds(), [])
  })
  const other = await repo(), noRepo = await fixture("fc-outside-")
  await writeFile(join(other, "committed.txt"), "base\ndirty\n")
  await bash(h, `echo new >> ${join(other, "committed.txt")}`, () => writeFile(join(other, "committed.txt"), "base\ndirty\nnew\n"))
  await bash(h, `echo hi > ${join(other, "outside.txt")}`, () => writeFile(join(other, "outside.txt"), "hi\n"))
  await bash(h, `cd ${noRepo} && echo hi > plain.txt`, () => writeFile(join(noRepo, "plain.txt"), "hi\n"))
  check("Bash follows absolute paths and cd outside the cwd repo", () => {
    assert.equal(row(h, join(other, "committed.txt")).added, 1)
    assert.equal(row(h, join(other, "outside.txt")).kind, "created")
    assert.equal(row(h, join(noRepo, "plain.txt")).added, 1)
  })
  const beforeRead = rows(h)
  await bash(h, `cat ${join(other, "outside.txt")}`, async () => {})
  check("read-only Bash preserves projection identity", () => assert.strictEqual(rows(h), beforeRead))
  await bash(h, `rm ${join(noRepo, "plain.txt")}`, () => rm(join(noRepo, "plain.txt")))
  await bash(h, "echo z > sniff-inrepo.txt", () => writeFile(join(dir, "sniff-inrepo.txt"), "z\n"))
  check("Bash reverts and sniffed in-repo identity stay correct", () => {
    assert(!row(h, join(noRepo, "plain.txt")))
    assert.equal(rows(h).filter((r) => r.path === "sniff-inrepo.txt").length, 1)
  })
  const leakDir = await repo(), leak = await harness(leakDir)
  await writeFile(join(leakDir, "committed.txt"), "base\ndirty\n")
  await bash(leak, "git add . && git commit -m snap", async () => {
    await git(leakDir, "add", ".")
    await git(leakDir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "snap")
  })
  check("index-only reconciliation does not invent content history", () => { assert.equal(leak.ctx.panel(), undefined); assert.deepEqual(leak.tracker.getRounds(), []) })
  await writeFile(join(leakDir, "committed.txt"), "base\nexternal\n")
  await edit(leak, "other.txt", "x\n")
  await edit(leak, "reverted.txt", "a\n")
  await edit(leak, "reverted.txt", null)
  await writeFile(join(leakDir, "reverted.txt"), "external\n")
  await settle(leak)
  check("external edits after reconciliation or Revert do not enter Session set", () => assert.deepEqual(rows(leak).map((r) => r.path), ["other.txt"]))
  await prompt(leak)
  await settle(leak)
  check("read-only prompt keeps cumulative rows and clears activity", () => {
    assert.equal(rows(leak).length, 1); assert(!rows(leak)[0].touchedThisPrompt)
    assert(leak.ctx.panel()?.[0].includes("Round 2: 0 files"))
  })
  const count = leak.ctx.listCount
  for (const args of ["all", "round", "unexpected argument"]) await leak.pi.commands.filechanges.handler(args, leak.ctx)
  await leak.pi.commands["filechanges-clear"].handler("all", leak.ctx)
  check("commands reject obsolete filters and Clear arguments", () => {
    assert.equal(leak.ctx.listCount, count); assert.equal(leak.ctx.notifications.length, 4)
    assert(leak.ctx.notifications.every((line) => line.startsWith("Usage:")))
    assert.equal(rows(leak).length, 1); assert(!leak.pi.commands["filechanges-mode"])
  })
  const colors = await harness(await fixture("fc-colors-"))
  await writeFile(join(colors.ctx.cwd, "existing.txt"), "old\n")
  await writeFile(join(colors.ctx.cwd, "gone.txt"), "gone\n")
  await edit(colors, "new.txt", "x\n")
  await edit(colors, "existing.txt", "new\n")
  await edit(colors, "gone.txt", null)
  await edit(colors, "binary.dat", Buffer.from([0, 1, 2]))
  const colorList = await open(colors)
  check("List keeps semantic kind, count and path colors", () => {
    assert(colors.ctx.colored("error", "deleted") && colors.ctx.colored("warning", "modified") && colors.ctx.colored("success", "created"))
    assert(colors.ctx.colored("toolDiffAdded", "+2") && colors.ctx.colored("toolDiffRemoved", "-2"))
    assert(colors.ctx.colored("dim", "+0") && colors.ctx.colored("dim", "-0") && colors.ctx.colored("text", "gone.txt"))
    assert(colorList.includes("(binary)") && colorList.includes("gone.txt +0/-1") && !/\([+-]\d/.test(colorList))
  })
  const states = await harness(await repo())
  await edit(states, "committed.txt", "base\nedit\n")
  check("no state before a refresh point", () => assert.equal(row(states, "committed.txt").repoState, undefined))
  await settle(states)
  check("settle annotates unstaged state", () => assert.equal(row(states, "committed.txt").repoState, "unstaged"))
  await bash(states, "git add committed.txt", () => git(states.ctx.cwd, "add", "committed.txt"))
  check("Bash index updates annotate staged state", () => assert.equal(row(states, "committed.txt").repoState, "staged"))
  await bash(states, "git commit -m snap", () => git(states.ctx.cwd, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "snap"))
  check("committed rows stay cumulative", () => { assert.equal(row(states, "committed.txt").repoState, "committed"); assert.equal(row(states, "committed.txt").added, 1) })
  await edit(states, "new.txt", "n\n"); await settle(states)
  await git(states.ctx.cwd, "add", "new.txt")
  await prompt(states)
  check("external staging stays stale across prompt boundaries", () => assert.equal(row(states, "new.txt").repoState, "untracked"))
  const stateList = await open(states)
  check("explicit List refresh sees staging and retains Repo state colors", () => {
    assert.equal(row(states, "new.txt").repoState, "staged")
    assert(stateList.includes("new.txt +1/-0 staged"))
    assert(states.ctx.colored("accent", "staged") && states.ctx.colored("dim", "committed"))
  })
  const outsidePath = join(noRepo, "stateplain.txt")
  await edit(states, outsidePath, "p\n"); await settle(states)
  check("outside non-repo file has no Repo state", () => assert.equal(row(states, outsidePath).repoState, undefined))
  const statesRestored = await harness(states.ctx.cwd, persisted(states))
  check("restore recomputes state, persisted rows omit it", () => {
    assert.equal(row(statesRestored, "new.txt").repoState, "staged")
    assert(states.pi.latestSessionSetEntry().items.every((item: any) => !("repoState" in item)))
  })
  await edit(statesRestored, "committed.txt", "base\nedit\nagain\n"); await settle(statesRestored)
  await open(statesRestored)
  check("unstaged state stays muted, not warning", () => assert(statesRestored.ctx.colored("muted", "unstaged") && !statesRestored.ctx.colored("warning", "unstaged")))
  const tmpRoot = join(states.ctx.cwd, "excluded"); await mkdir(tmpRoot)
  __setTmpRootsForTest([excluded, tmpRoot])
  const hidden = join(tmpRoot, "hidden.txt")
  await edit(states, hidden, "x\n")
  await bash(states, `echo y > ${hidden}`, () => writeFile(hidden, "y\n"))
  const outerHidden = join(excluded, "outer.txt")
  await bash(states, `echo z > ${outerHidden}`, () => writeFile(outerHidden, "z\n"))
  await edit(states, "notes.tmp", "temp\n"); await edit(states, "other.swp", "swap\n")
  const restoredTmp = await harness(states.ctx.cwd, { items: [
    { path: "safe.txt", absPath: join(states.ctx.cwd, "safe.txt"), kind: "created", added: 1 },
    { path: "hidden.txt", absPath: hidden, kind: "created", added: 1 },
  ] })
  check("all tracking and restore entry points exclude temporary paths", () => {
    assert(!row(states, hidden) && !row(states, outerHidden) && !row(states, "notes.tmp") && !row(states, "other.swp"))
    assert.deepEqual(rows(restoredTmp).map((r) => r.path), ["safe.txt"])
    assert(!states.tracker.getRounds().some((r) => r.files.some((f) => f.absPath === hidden)))
  })
  const historyOnly = await harness(await fixture("fc-history-"))
  await prompt(historyOnly); await edit(historyOnly, "revert.txt", "x\n"); await edit(historyOnly, "revert.txt", null); await settle(historyOnly)
  const historyList = await open(historyOnly)
  check("history-only widget and List remain usable after a complete revert", () => {
    assert(historyOnly.ctx.panel()?.[0].includes("Changes: 0 files"))
    assert(historyList.includes("Round 1") && historyList.includes("revert.txt") && historyList.includes("No remaining session changes"))
  })
  historyOnly.ctx.mode = "rpc"
  await historyOnly.pi.commands.filechanges.handler("", historyOnly.ctx)
  check("RPC requested text includes historical groups without opening an overlay", () => assert(historyOnly.ctx.notifications.at(-1)?.includes("Round 1")))
  const emptyTui = await harness(await fixture("fc-empty-"))
  check("only plural filechanges commands are registered", () => {
    assert.deepEqual(Object.keys(emptyTui.pi.commands).sort(), ["filechanges", "filechanges-clear"])
  })
  const emptyBefore = emptyTui.ctx.listCount
  const emptyText = await open(emptyTui)
  check("empty TUI List opens as a persistent overlay instead of a notification", () => {
    assert.equal(emptyTui.ctx.listCount, emptyBefore + 1)
    assert.equal(emptyTui.ctx.notifications.length, 0)
    assert(emptyText.includes("Session set: 0 files") && emptyText.includes("No files changed this session."))
    assert(emptyText.includes("Escape closes"))
    assert(emptyTui.ctx.colored("accent", "Session set: 0 files") && emptyTui.ctx.colored("muted", "No files changed this session."))
    assert.equal(emptyTui.ctx.panel(), undefined)
  })
  for (const [name, key] of [["Escape", "\x1b"], ["Ctrl+C", "\x03"]] as const) {
    const dismiss = await harness(await fixture("fc-dismiss-"))
    let closed = 0, shown = 0
    dismiss.ctx.ui.custom = async (factory: Function) => {
      assert.equal(dismiss.ctx.panel(), undefined, "Panel stays hidden while the empty List is open")
      let finish!: () => void
      const gate = new Promise<void>((resolve) => { finish = resolve })
      const list = factory(dismiss.ctx.tui, dismiss.ctx.ui.theme, { matches: () => false }, () => { closed++; finish() })
      shown = list.render(80).length
      await Bun.sleep(80)
      assert.equal(closed, 0, "empty List must not close on its own")
      list.handleInput(key)
      await gate
    }
    await dismiss.pi.commands.filechanges.handler("", dismiss.ctx)
    check(`empty List stays open until ${name} and preserves the Editor draft`, () => {
      assert(shown >= 3); assert.equal(closed, 1)
      assert.equal(dismiss.ctx.notifications.length, 0)
      assert.equal(dismiss.ctx.editorText, "draft in progress"); assert.equal(dismiss.ctx.editorWrites, 0)
      assert.equal(dismiss.ctx.panel(), undefined)
    })
  }
  const emptyRpc = await harness(await fixture("fc-empty-rpc-"))
  emptyRpc.ctx.mode = "rpc"
  await emptyRpc.pi.commands.filechanges.handler("", emptyRpc.ctx)
  check("RPC empty output stays plain and opens no overlay", () => {
    assert.equal(emptyRpc.ctx.listCount, 0)
    assert.deepEqual(emptyRpc.ctx.notifications, ["filechanges: no files changed this session."])
  })
  check("RPC requested text has no terminal escapes", () => assert(!/\x1b/.test(historyOnly.ctx.notifications.join("\n"))))
  historyOnly.ctx.mode = "print"; historyOnly.ctx.hasUI = false
  const printed: string[] = [], log = console.log
  console.log = (text: string) => { printed.push(text) }
  try { await historyOnly.pi.commands.filechanges.handler("", historyOnly.ctx) } finally { console.log = log }
  check("print output is plain, starts with Session set and keeps history", () => {
    assert.equal(printed.length, 1); assert(!/\x1b/.test(printed[0]))
    assert(printed[0].startsWith("Session set: 0 files") && printed[0].includes("Round 1") && printed[0].includes("Session set (cumulative)"))
  })
  check("panel and list never request background roles", () => assert.equal([h, emptyTui, historyOnly, colors].reduce((n, x) => n + x.ctx.backgrounds, 0), 0))
  check("Round, Session set and Panel use approved semantic roles", () => {
    assert(h.ctx.colored("accent", "Changes: 11 files") || h.ctx.foregrounds.some((c) => c.color === "accent" && c.text.startsWith("Changes:")))
    assert(h.ctx.foregrounds.some((c) => c.color === "muted" && /^Round \d+: \d+ files?$/.test(c.text.trim())))
    assert(h.ctx.colored("dim", "/filechanges"))
    assert(h.ctx.foregrounds.some((c) => c.color === "accent" && /^Round \d+$/.test(c.text)))
    assert(h.ctx.colored("accent", "Session set (cumulative)"))
    assert(h.ctx.foregrounds.some((c) => c.color === "accent" && /^Session set: \d+ files?$/.test(c.text)))
  })
  check("all default UI updates avoid automatic notifications", () => assert.equal(h.ctx.notifications.length, 0))
  console.log(`PASS ${checks} extension checks`)
} finally {
  for (const h of instances) await fire(h.pi, "session_shutdown", h.ctx)
  __setTmpRootsForTest(null)
  await Promise.all(fixtures.map((dir) => rm(dir, { recursive: true, force: true })))
}
