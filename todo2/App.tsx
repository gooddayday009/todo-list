import { computed, effect, Image, mount, Scroll, signal, Storage, Text, View, type ContextMenuEvent, type InputRef } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { createRichEditor, Input, RichEditor, Slider, Switch, toggleMark, type RichEditorSession } from "nsh/base";
import { Application, currentWindow, displays, GlobalShortcut, Menu, Tray, Window } from "nsh/desktop";
import { Backup, IslandInput, Settings, Tasks, Webhooks, type Channel, type Task } from "todo2/native";
import icAlarm from "./assets/icons/alarm.svg";
import icAlert from "./assets/icons/alert.svg";
import icCheck from "./assets/icons/check.svg";
import icCheckBold from "./assets/icons/check-bold.svg";
import icChevronDown from "./assets/icons/chevron-down.svg";
import icChevronLeft from "./assets/icons/chevron-left.svg";
import icChevronRight from "./assets/icons/chevron-right.svg";
import icChevronUp from "./assets/icons/chevron-up.svg";
import icDockLeft from "./assets/icons/dock-left.svg";
import icDockRight from "./assets/icons/dock-right.svg";
import icEnter from "./assets/icons/enter.svg";
import icHistory from "./assets/icons/history.svg";
import icMore from "./assets/icons/more.svg";
import icSettings from "./assets/icons/settings.svg";
import icTodoList from "./assets/icons/todo-list.svg";

// 沿用原项目字体栈，避免回落到系统默认粗黑体。
const FONT_FAMILY = '"Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

// 界面字体缺 ⚙ ⏰ ⋯ ↵ ⌃ ⌄ 等字形会显示成方块，图标一律用 SVG 模板图按 tintColor 着色。
function Icon(props: { src: typeof icCheck; size?: number; width?: number; height?: number; color: string }) {
  return <Image src={props.src} style={{ width: props.width ?? props.size ?? 12, height: props.height ?? props.size ?? 12, flexShrink: 0, objectFit: "contain", tintColor: props.color }} />;
}

const GREEN = "#87e2b6";
const CYAN = "#9acddd";
const RED_TEXT = "#ff8d84";
const TEXT = "rgba(255,255,255,0.96)";
const SECONDARY = "rgba(255,255,255,0.68)";
const FAINT = "rgba(255,255,255,0.52)";
const GLASS_BORDER = "rgba(255,255,255,0.2)";

const tasks = signal<Task[]>([]);
const expanded = signal(false);
const draft = signal("");
const error = signal("");
const page = signal<"today" | "history" | "settings">("today");
const history = signal<Task[]>([]);
const historyMonth = signal("");
const selectedDay = signal("");
const autostart = signal(false);
const dueTasks = signal<Task[]>([]);
const missedReminder = signal(false);
let firstReminderScan = true;
const dockMode = signal<"none" | "left" | "right" | "top">("none");
const topDock = signal(true);
const opacity = signal(100);
const dataMessage = signal("");
const resetDone = signal(false);
const pillHovered = signal(false);
const inputFocusedSig = signal(false);
const channels = signal<Channel[]>([]);
const webhookDirty = signal(false);
const webhookBusy = signal(false);
const webhookPlatforms = [
  { platform: "wecom", name: "企业微信", placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
  { platform: "feishu", name: "飞书", placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/…" },
  { platform: "dingtalk", name: "钉钉", placeholder: "https://oapi.dingtalk.com/robot/send?access_token=…" },
] as const;
const webhookMessage = signal("");
const editingId = signal<number | null>(null);
const pillMenu = signal(false);
const taskMenu = signal<number | null>(null);
const editMode = signal<"title" | "remind" | "note">("title");
const editTitle = signal("");
const editReminder = signal("");
let noteEditor: RichEditorSession | null = null;
let editingFlipUp = false;
const pointerInside = signal<boolean | null>(null);
const backupBusy = signal(false);
let quickInput: InputRef | null = null;
type IslandBounds = { origin: { x: number; y: number }; size: { width: number; height: number } };
// 窗口移动与缩放异步，锚点统一取目标几何缓存，避免写后立刻回读拿到旧值。
let targetBounds: IslandBounds | null = null;
let dragStartBounds: IslandBounds | null = null;
let pendingBounds: IslandBounds | null = null;
let moveSettleTimer: ReturnType<typeof setTimeout> | undefined;
let expandTimer: ReturnType<typeof setTimeout> | undefined;
let collapseTimer: ReturnType<typeof setTimeout> | undefined;
let pointerWatchTimer: ReturnType<typeof setInterval> | undefined;
let expandCursor: { x: number; y: number } | null = null;
let enteredPhysically = false;
let opacitySaveTimer: ReturnType<typeof setTimeout> | undefined;
let dataMessageTimer: ReturnType<typeof setTimeout> | undefined;
let resetDoneTimer: ReturnType<typeof setTimeout> | undefined;
let island: ReturnType<typeof currentWindow> | null = null;

const EDGE_SNAP_PX = 36;
const TOP_GAP = 8;
const EDGE_GAP = 10;
const EXPAND_DELAY = 150;
const COLLAPSE_DELAY = 100;

function isOverdue(task: Task) {
  return task.status === 0 && task.remindAt != null && task.remindFiredAt != null;
}

function fmtHHMM(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function fmtRemindLabel(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((dayStart(d) - dayStart(now)) / 86_400_000);
  const hhmm = fmtHHMM(ts);
  if (dayDiff === 0) return hhmm;
  if (dayDiff === 1) return `明天 ${hhmm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`;
}

function parseQuickSyntax(raw: string): { title: string; remindAt: number | null } {
  const m = raw.match(/(明天|后天)?\s*([0-9]{1,2}):([0-9]{2})/);
  if (!m) return { title: raw.trim(), remindAt: null };
  const at = new Date();
  at.setHours(Number(m[2]), Number(m[3]), 0, 0);
  at.setDate(at.getDate() + (m[1] === "明天" ? 1 : m[1] === "后天" ? 2 : at.getTime() <= Date.now() ? 1 : 0));
  const remindAt = Number(m[2]) < 24 && Number(m[3]) < 60 ? at.getTime() : null;
  const title = remindAt === null ? raw.trim() : raw.replace(m[0], "").trim() || raw.trim();
  return { title, remindAt };
}

function refresh() {
  try {
    tasks.set(Tasks.today());
    error.set("");
  } catch (e) {
    error.set(String(e));
  }
}

function currentArea() {
  return island?.state()?.display?.visibleBounds ?? displays().find((display) => display.primary)?.visibleBounds ?? null;
}

function clampOrigin(origin: { x: number; y: number }, size: { width: number; height: number }, area: IslandBounds) {
  const maxX = Math.max(area.origin.x, area.origin.x + area.size.width - size.width);
  const maxY = Math.max(area.origin.y, area.origin.y + area.size.height - size.height);
  return {
    x: Math.min(maxX, Math.max(area.origin.x, Math.round(origin.x))),
    y: Math.min(maxY, Math.max(area.origin.y, Math.round(origin.y))),
  };
}

function applyWindowBounds(next: IslandBounds) {
  if (!island) return;
  targetBounds = next;
  dragStartBounds = null;
  island.setBounds(next);
}

function clearHoverTimers() {
  if (expandTimer) { clearTimeout(expandTimer); expandTimer = undefined; }
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
}

function scheduleExpand() {
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
  if (dockMode() !== "none" || expanded() || pillMenu()) return;
  if (expandTimer) clearTimeout(expandTimer);
  expandTimer = setTimeout(() => {
    expandTimer = undefined;
    if (pointerInside() && !pillMenu() && !IslandInput.isMoving()) changeMode(true);
  }, EXPAND_DELAY);
}

function scheduleCollapse() {
  if (expandTimer) { clearTimeout(expandTimer); expandTimer = undefined; }
  if (collapseTimer) clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => {
    collapseTimer = undefined;
    if (!canCollapse()) return;
    if (moveSettleTimer !== undefined || IslandInput.isMoving()) scheduleCollapse();
    else changeMode(false);
  }, COLLAPSE_DELAY);
}

function stopPointerWatch() {
  if (pointerWatchTimer) { clearInterval(pointerWatchTimer); pointerWatchTimer = undefined; }
  expandCursor = null;
  enteredPhysically = false;
}

// Win32 在捕获释放（如拖滑条出界松手）或模态菜单关闭后不补发 WM_MOUSELEAVE，展开期间轮询兜底。
function startPointerWatch() {
  stopPointerWatch();
  pointerWatchTimer = setInterval(() => {
    if (!expanded() || dockMode() !== "none") { stopPointerWatch(); return; }
    const state = IslandInput.pointerState();
    if (!state) return;
    if (!expandCursor) expandCursor = { x: state.x, y: state.y };
    const cursorMoved = state.x !== expandCursor.x || state.y !== expandCursor.y;
    if (state.inside) {
      enteredPhysically = true;
      if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = undefined; }
      if (pointerInside() !== true) pointerInside.set(true);
    } else if (!state.pressed && (enteredPhysically || cursorMoved) && pointerInside() === true) {
      pointerInside.set(false);
    } else if (!state.pressed && pointerInside() === false && !collapseTimer && canCollapse()) {
      scheduleCollapse();
    }
  }, 120);
}

function changeMode(open: boolean) {
  if (!island || dockMode() !== "none" || expanded() === open) return;
  clearHoverTimers();
  if (open && pointerInside() === false) pointerInside.set(null);
  if (!open) {
    stopPointerWatch();
    taskMenu.set(null);
    inputFocusedSig.set(false);
    if (page() === "history" || (page() === "settings" && !webhookDirty())) {
      page.set("today");
    }
  }
  expanded.set(open);
  if (open) startPointerWatch();
  const base = targetBounds ?? island.state()?.bounds;
  const size = { width: open ? 420 : 380, height: open ? 580 : 64 };
  if (!base) {
    island.setBounds({ size });
    return;
  }
  const area = currentArea();
  const rawOrigin = { x: base.origin.x + (base.size.width - size.width) / 2, y: base.origin.y };
  const origin = area ? clampOrigin(rawOrigin, size, area) : rawOrigin;
  applyWindowBounds({ origin, size });
}

function canCollapse() {
  const editingInput = inputFocusedSig() && island?.state()?.focused !== false;
  return expanded() && pointerInside() === false && editingId() === null
    && !pillMenu() && taskMenu() === null && !editingInput && !backupBusy();
}

function dock(side: "left" | "right" | "top") {
  if (!island) return;
  const area = currentArea();
  if (!area) return;
  clearHoverTimers();
  stopPointerWatch();
  if (moveSettleTimer) { clearTimeout(moveSettleTimer); moveSettleTimer = undefined; }
  pendingBounds = null;
  pointerInside.set(null);
  pillHovered.set(false);
  const base = targetBounds ?? island.state()?.bounds;
  dockMode.set(side);
  expanded.set(false);
  pillMenu.set(false);
  taskMenu.set(null);
  inputFocusedSig.set(false);
  const size = side === "top" ? { width: 100, height: 16 } : { width: 16, height: 100 };
  let x: number;
  let y: number;
  if (side === "top") {
    // 顶部停靠保留当前水平中心，而不是强行跳回屏幕正中。
    const centerX = base ? base.origin.x + base.size.width / 2 : area.origin.x + area.size.width / 2;
    x = Math.min(Math.max(area.origin.x, area.origin.x + area.size.width - size.width), Math.max(area.origin.x, Math.round(centerX - size.width / 2)));
    y = area.origin.y;
  } else {
    x = side === "left" ? area.origin.x : area.origin.x + area.size.width - size.width;
    y = Math.round(area.origin.y + (area.size.height - size.height) / 2);
  }
  applyWindowBounds({ origin: { x, y }, size });
  void Storage.setItem("island-mode", side);
  void Storage.setItem("island-position", JSON.stringify({ x, y }));
}

function undock() {
  if (!island || dockMode() === "none") return;
  const side = dockMode();
  const area = currentArea();
  if (!area) return;
  clearHoverTimers();
  const base = targetBounds ?? island.state()?.bounds;
  const size = { width: 380, height: 64 };
  let origin: { x: number; y: number };
  if (side === "top") {
    const centerX = base ? base.origin.x + base.size.width / 2 : area.origin.x + area.size.width / 2;
    origin = clampOrigin({ x: centerX - size.width / 2, y: area.origin.y + TOP_GAP }, size, area);
  } else {
    const y = base ? base.origin.y : area.origin.y + 20;
    const x = side === "left" ? area.origin.x + EDGE_GAP : area.origin.x + area.size.width - size.width - EDGE_GAP;
    origin = clampOrigin({ x, y }, size, area);
  }
  dockHovered.set(false);
  dockMode.set("none");
  applyWindowBounds({ origin, size });
  void Storage.setItem("island-mode", "none");
  void Storage.setItem("island-position", JSON.stringify(origin));
}

function resetPosition() {
  if (!island) return;
  const primary = displays().find((display) => display.primary);
  if (!primary) return;
  clearHoverTimers();
  stopPointerWatch();
  pointerInside.set(null);
  dockHovered.set(false);
  dockMode.set("none");
  expanded.set(false);
  taskMenu.set(null);
  inputFocusedSig.set(false);
  const size = { width: 380, height: 64 };
  const origin = {
    x: Math.round(primary.visibleBounds.origin.x + (primary.visibleBounds.size.width - size.width) / 2),
    y: Math.round(primary.visibleBounds.origin.y + TOP_GAP),
  };
  applyWindowBounds({ origin, size });
  void Storage.removeItem("island-position");
  void Storage.setItem("island-mode", "none");
  resetDone.set(true);
  if (resetDoneTimer) clearTimeout(resetDoneTimer);
  resetDoneTimer = setTimeout(() => resetDone.set(false), 1500);
}

function onMoved(bounds: IslandBounds) {
  const reference = dragStartBounds;
  // 只响应正文左键开启的移动，程序性尺寸和位置变化不会触发贴边。
  if (!reference || Math.abs(reference.size.width - bounds.size.width) > 3 || Math.abs(reference.size.height - bounds.size.height) > 3) return;
  targetBounds = bounds;
  clearHoverTimers();
  pendingBounds = bounds;
  if (moveSettleTimer) clearTimeout(moveSettleTimer);
  moveSettleTimer = setTimeout(settleDrag, 180);
}

function settleDrag() {
  moveSettleTimer = undefined;
  if (IslandInput.isMoving()) {
    moveSettleTimer = setTimeout(settleDrag, 180);
    return;
  }
  const bounds = pendingBounds;
  const reference = dragStartBounds;
  pendingBounds = null;
  dragStartBounds = null;
  if (canCollapse()) scheduleCollapse();
  if (!bounds || !reference || dockMode() !== "none") return;
  if (Math.abs(reference.origin.x - bounds.origin.x) <= 1 && Math.abs(reference.origin.y - bounds.origin.y) <= 1) return;
  const area = currentArea();
  if (!area) return;
  const clamped = clampOrigin(bounds.origin, bounds.size, area);
  if (clamped.x - area.origin.x <= EDGE_SNAP_PX) return dock("left");
  if (area.origin.x + area.size.width - (clamped.x + bounds.size.width) <= EDGE_SNAP_PX) return dock("right");
  if (topDock() && clamped.y - area.origin.y <= EDGE_SNAP_PX) return dock("top");
  if (Math.abs(clamped.x - bounds.origin.x) > 1 || Math.abs(clamped.y - bounds.origin.y) > 1) {
    applyWindowBounds({ origin: clamped, size: bounds.size });
  }
  void Storage.setItem("island-mode", "none");
  const pillOrigin = clampOrigin({ x: clamped.x + (bounds.size.width - 380) / 2, y: clamped.y }, { width: 380, height: 64 }, area);
  void Storage.setItem("island-position", JSON.stringify(pillOrigin));
}

function run(action: () => void) {
  try {
    action();
    refresh();
  } catch (e) {
    error.set(String(e));
  }
}

function add() {
  const raw = draft().trim();
  if (!raw) return;
  const parsed = parseQuickSyntax(raw);
  run(() => Tasks.add(parsed.title || raw, parsed.remindAt));
  if (!error()) draft.set("");
}

function localDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function loadHistory() {
  run(() => history.set(Tasks.month(historyMonth())));
}

function shiftMonth(delta: number) {
  const [year, month] = historyMonth().split("-").map(Number);
  const next = new Date(year, month - 1 + delta, 1);
  historyMonth.set(localDay(next).slice(0, 7));
  selectedDay.set(localDay(next));
  loadHistory();
}

function openPage(next: "today" | "history" | "settings") {
  if (next === "history") {
    const today = localDay(new Date());
    historyMonth.set(today.slice(0, 7));
    selectedDay.set(today);
    loadHistory();
  }
  page.set(next);
  if (next === "settings") {
    void Application.launchAtLogin().then((value) => autostart.set(value)).catch((e) => error.set(String(e)));
    run(() => channels.set(Webhooks.get()));
    webhookDirty.set(false);
    webhookMessage.set("");
  }
}

function startEdit(task: Task, mode: "title" | "remind" | "note", flipUp: boolean) {
  error.set("");
  editTitle.set(task.title);
  const at = task.remindAt == null ? null : new Date(task.remindAt);
  editReminder.set(at ? `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")} ${fmtHHMM(at.getTime())}` : "");
  noteEditor = mode === "note" ? createRichEditor({ content: task.note, format: "html" }) : null;
  editingFlipUp = flipUp;
  editingId.set(task.id);
  editMode.set(mode);
}

function commitEdit() {
  const id = editingId();
  if (id === null) return;
  try {
    if (editMode() === "title") {
      const title = editTitle().trim();
      if (title) Tasks.rename(id, title);
    } else if (editMode() === "remind") {
      const time = editReminder().trim();
      const remindAt = time ? new Date(time.replace(" ", "T")).getTime() : null;
      if (remindAt !== null && !Number.isFinite(remindAt)) {
        error.set("提醒时间格式应为 年-月-日 时:分");
        return;
      }
      Tasks.setReminder(id, remindAt);
    } else {
      const note = noteEditor?.getHTML() ?? "";
      if ((noteEditor?.getText() ?? "").length > 255) {
        error.set("正文不能超过 255 字");
        return;
      }
      Tasks.setNote(id, note);
    }
    refresh();
    editingId.set(null);
    noteEditor = null;
  } catch (e) {
    error.set(String(e));
  }
}

function cancelEdit() {
  editingId.set(null);
  noteEditor = null;
  error.set("");
}
function notePreview(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function CircleButton(props: { size: number; onPress: () => void; accessibilityLabel?: string; children: JSX.Element }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={props.onPress}
    role="button"
    accessibilityLabel={props.accessibilityLabel}
    style={{ width: props.size, height: props.size, flexShrink: 0, borderRadius: Math.ceil(props.size / 2), borderWidth: 1, borderColor: "rgba(255,255,255,0.18)", backgroundColor: hovered() ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.08)", alignItems: "center", justifyContent: "center" }}
  >{props.children}</View>;
}

// NSH 组件只执行一次（Solid 语义），在 JSX 表达式里调用才会随信号重算。
function OverviewCard() {
  return <>{overviewCardView()}</>;
}

function overviewCardView() {
  const open = tasks().filter((task) => task.status === 0);
  const done = tasks().filter((task) => task.status === 1);
  const overdue = open.filter(isOverdue);
  const total = open.length + done.length;
  const progress = total ? Math.round((done.length / total) * 100) : 0;
  const reminds = open.map((task) => task.remindAt).filter((value): value is number => value != null);
  const nextRemind = reminds.length ? Math.min(...reminds) : null;
  return <View style={{ borderRadius: 18, backgroundImage: "linear-gradient(120deg, rgba(135,226,182,0.1), rgba(135,226,182,0.02))", borderWidth: 1, borderColor: overdue.length ? "rgba(255,105,92,0.45)" : "rgba(135,226,182,0.16)", paddingVertical: 15, paddingHorizontal: 16, gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11, letterSpacing: 1 }}>今日概览</Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 5 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 38, fontWeight: "600", letterSpacing: -1.5 }}>{open.length}</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 12 }}>项待办</Text>
          {overdue.length > 0 && <Text style={{ fontFamily: FONT_FAMILY, color: "#ff6b61", fontSize: 11.5 }}>· {overdue.length} 项已过期</Text>}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <CircleButton size={28} onPress={() => openPage("history")} accessibilityLabel="历史报表">
          <Icon src={icHistory} size={13} color={SECONDARY} />
        </CircleButton>
        <CircleButton size={28} onPress={() => openPage("settings")} accessibilityLabel="设置">
          <Icon src={icSettings} size={13} color={SECONDARY} />
        </CircleButton>
      </View>
    </View>
    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>已完成 <Text style={{ fontFamily: FONT_FAMILY, color: TEXT }}>{done.length}</Text> / {total}</Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>下一提醒 <Text style={{ fontFamily: FONT_FAMILY, color: CYAN }}>{nextRemind !== null ? fmtHHMM(nextRemind) : "暂无"}</Text></Text>
    </View>
    <View style={{ height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.08)" }}>
      <View style={{ height: 3, borderRadius: 2, width: `${progress}%`, backgroundColor: GREEN }} />
    </View>
  </View>;
}

function MenuItem(props: { label: string; danger?: boolean; onPress: () => void }) {
  const hovered = signal(false);
  return <View onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)} onPress={props.onPress} role="button" style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: hovered() ? "rgba(255,255,255,0.1)" : "transparent" }}>
    <Text style={{ fontFamily: FONT_FAMILY, color: props.danger ? "#ff6961" : TEXT, fontSize: 12 }}>{props.label}</Text>
  </View>;
}

const menuCard = { position: "absolute" as const, zIndex: 30, minWidth: 132, borderRadius: 12, backgroundColor: "rgba(28,30,34,0.96)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)", boxShadow: "0 12px 32px rgba(0,0,0,0.5)", padding: 4, gap: 2 };

function TaskEditorOverlay() {
  return <View style={{ position: "absolute", right: 0, ...(editingFlipUp ? { bottom: 50 } : { top: 50 }), width: 296, zIndex: 25, borderRadius: 12, backgroundColor: "rgba(28,30,34,0.97)", borderWidth: 1, borderColor: "rgba(100,210,255,0.35)", boxShadow: "0 12px 32px rgba(0,0,0,0.5)", padding: 8, gap: 6 }}>
    {editMode() === "title" && <Input value={editTitle()} onChange={(event) => editTitle.set(event.value)} onSubmit={commitEdit} onBlur={commitEdit} autoFocus placeholder="任务标题" style={{ height: 30, borderWidth: 1, borderColor: "rgba(100,210,255,0.5)", borderRadius: 8, backgroundColor: "rgba(255,255,255,0.1)", color: TEXT, fontFamily: FONT_FAMILY, fontSize: 13, paddingHorizontal: 8 }} />}
    {editMode() === "remind" && <>
      <Input value={editReminder()} onChange={(event) => editReminder.set(event.value)} onSubmit={commitEdit} autoFocus placeholder="2026-11-25 14:30" style={{ height: 30, borderWidth: 1, borderColor: "rgba(100,210,255,0.5)", borderRadius: 8, backgroundColor: "rgba(255,255,255,0.1)", color: TEXT, fontFamily: FONT_FAMILY, fontSize: 13, paddingHorizontal: 8 }} />
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10 }}>格式 年-月-日 时:分 · 留空清除提醒</Text>
    </>}
    {editMode() === "note" && <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        {(["bold", "italic", "underline"] as const).map((mark) => <View onPress={() => noteEditor?.run(toggleMark(mark))} role="button" style={{ minWidth: 22, height: 22, borderRadius: 6, backgroundColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12, fontWeight: mark === "bold" ? "700" : "400", fontStyle: mark === "italic" ? "italic" : "normal", textDecorationLine: mark === "underline" ? "underline" : "none" }}>{mark === "bold" ? "B" : mark === "italic" ? "I" : "U"}</Text>
        </View>)}
        <Text style={{ fontFamily: FONT_FAMILY, marginLeft: "auto", color: FAINT, fontSize: 11 }}>{(noteEditor?.getText() ?? "").length}/255</Text>
      </View>
      <RichEditor editor={noteEditor} placeholder="补充任务详情" style={{ minHeight: 80, maxHeight: 150, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.06)", padding: 6 }} styles={{ root: { color: TEXT }, content: { color: TEXT, fontFamily: FONT_FAMILY, fontSize: 12.5 } }} />
    </>}
    {error() && <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 10, numberOfLines: 2 }}>{error()}</Text>}
    <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
      <View onPress={cancelEdit} role="button" style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7, backgroundColor: "rgba(255,255,255,0.08)" }}><Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>取消</Text></View>
      <View onPress={commitEdit} role="button" style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7, backgroundColor: "rgba(135,226,182,0.14)", borderWidth: 1, borderColor: "rgba(135,226,182,0.3)" }}><Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontSize: 11 }}>保存</Text></View>
    </View>
  </View>;
}

function TaskRow(props: { task: Task; index: number; total: number }) {
  const rowHovered = signal(false);
  const checkHovered = signal(false);
  const moreHovered = signal(false);
  const flipUp = () => props.index >= Math.max(0, props.total - 3);
  const preview = () => notePreview(props.task.note);
  return <View
    onMouseEnter={() => rowHovered.set(true)}
    onMouseLeave={() => rowHovered.set(false)}
    style={{ position: "relative", flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 11, minHeight: 42, borderRadius: 12, borderWidth: 1, borderColor: isOverdue(props.task) ? "rgba(255,105,92,0.14)" : props.task.status === 1 ? "transparent" : "rgba(255,255,255,0.045)", backgroundColor: rowHovered() ? "rgba(255,255,255,0.07)" : isOverdue(props.task) ? "rgba(255,105,92,0.05)" : props.task.status === 1 ? "transparent" : "rgba(255,255,255,0.025)" }}
  >
    <View
      onMouseEnter={() => checkHovered.set(true)}
      onMouseLeave={() => checkHovered.set(false)}
      onPress={() => run(() => Tasks.complete(props.task.id, props.task.status === 0))}
      role="checkbox"
      style={{ width: 17, height: 17, borderRadius: 9, borderWidth: 1.5, borderColor: props.task.status === 1 || checkHovered() ? GREEN : "rgba(255,255,255,0.35)", backgroundColor: props.task.status === 1 ? GREEN : "transparent", alignItems: "center", justifyContent: "center" }}
    >
      {props.task.status === 1 && <Icon src={icCheckBold} size={10} color="#10241a" />}
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, color: props.task.status === 1 ? FAINT : isOverdue(props.task) ? RED_TEXT : TEXT, fontSize: 13, textDecorationLine: props.task.status === 1 ? "line-through" : "none" }}>{props.task.title}</Text>
      {preview() !== "" && <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, color: FAINT, fontSize: 11 }}>{preview()}</Text>}
    </View>
    {props.task.remindAt != null && <View onPress={() => startEdit(props.task, "remind", flipUp())} role="button" style={{ opacity: props.task.remindFiredAt != null && !isOverdue(props.task) ? 0.45 : 1, backgroundColor: isOverdue(props.task) ? "rgba(255,69,58,0.16)" : "rgba(100,210,255,0.12)", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 99, flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon src={icAlarm} size={10} color={isOverdue(props.task) ? RED_TEXT : CYAN} />
      <Text style={{ fontFamily: FONT_FAMILY, color: isOverdue(props.task) ? RED_TEXT : CYAN, fontSize: 11 }}>{fmtRemindLabel(props.task.remindAt)}</Text>
    </View>}
    <View
      onMouseEnter={() => moreHovered.set(true)}
      onMouseLeave={() => moreHovered.set(false)}
      onPress={() => taskMenu.set(taskMenu() === props.task.id ? null : props.task.id)}
      role="button"
      style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: moreHovered() ? "rgba(255,255,255,0.14)" : "transparent", alignItems: "center", justifyContent: "center" }}
    >
      <Icon src={icMore} size={12} color={moreHovered() ? TEXT : rowHovered() ? SECONDARY : FAINT} />
    </View>
    {taskMenu() === props.task.id && <View onMouseLeave={() => taskMenu.set(null)} style={{ ...menuCard, right: 0, top: 24 }}>
      <MenuItem label="编辑标题" onPress={() => { taskMenu.set(null); startEdit(props.task, "title", flipUp()); }} />
      <MenuItem label={props.task.note ? "编辑正文" : "写正文"} onPress={() => { taskMenu.set(null); startEdit(props.task, "note", flipUp()); }} />
      <MenuItem label={props.task.remindAt != null ? "修改提醒" : "设提醒"} onPress={() => { taskMenu.set(null); startEdit(props.task, "remind", flipUp()); }} />
      {props.task.remindAt != null && <MenuItem label="清除提醒" onPress={() => { taskMenu.set(null); run(() => Tasks.setReminder(props.task.id, null)); }} />}
      <MenuItem label="删除" danger onPress={() => { taskMenu.set(null); run(() => Tasks.remove(props.task.id)); }} />
    </View>}
    {editingId() === props.task.id && <TaskEditorOverlay />}
  </View>;
}

function AddBar() {
  // 输入框不能随 draft 重建，否则每次按键都会丢焦点，只把派生值做成访问器。
  const parsed = () => parseQuickSyntax(draft());
  const hasText = () => draft().trim().length > 0;
  return <View>
    <View style={{ position: "relative" }}>
      {parsed().remindAt !== null && <View style={{ pointerEvents: "none", position: "absolute", top: -20, right: 4, zIndex: 5, backgroundColor: "rgba(100,210,255,0.12)", borderWidth: 1, borderColor: "rgba(100,210,255,0.3)", borderRadius: 99, paddingHorizontal: 8, paddingVertical: 1, flexDirection: "row", alignItems: "center", gap: 3 }}>
        <Icon src={icAlarm} size={11} color={CYAN} />
        <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 11 }}>{fmtRemindLabel(parsed().remindAt!)}</Text>
      </View>}
      <View style={{ pointerEvents: "none", position: "absolute", left: 13, top: 12, width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontSize: 20 }}>+</Text>
      </View>
      <Input testID="quick-input" ref={(input) => { quickInput = input; }} value={draft()} onChange={(event) => draft.set(event.value)} onSubmit={add} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} placeholder="添加一件待办…" style={{ height: 44, borderWidth: 1, borderColor: inputFocusedSig() ? GREEN : "rgba(135,226,182,0.2)", borderRadius: 12, backgroundColor: inputFocusedSig() ? "rgba(255,255,255,0.12)" : "rgba(135,226,182,0.04)", color: TEXT, fontFamily: FONT_FAMILY, fontSize: 13, paddingLeft: 35, paddingRight: 44 }} />
      <View onPress={add} role="button" accessibilityLabel="添加待办" style={{ position: "absolute", right: 7, top: 7, width: 30, height: 30, borderRadius: 8, backgroundColor: hasText() ? GREEN : "rgba(255,255,255,0.06)", alignItems: "center", justifyContent: "center" }}>
        <Icon src={icEnter} size={15} color={hasText() ? "#172a22" : FAINT} />
      </View>
    </View>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginHorizontal: 2, marginTop: 8 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10 }}>输入 14:30 自动设置提醒</Text>
      <View style={{ borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", backgroundColor: "rgba(255,255,255,0.06)", borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 9 }}>Alt + N</Text>
      </View>
    </View>
  </View>;
}

function TodayView() {
  const rows = () => tasks();
  return <View style={{ flex: 1, gap: 12 }}>
    <OverviewCard />
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12, fontWeight: "600" }}>今日清单 <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11, fontWeight: "400" }}>{rows().length}</Text></Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10 }}>把重要的事，一件件完成</Text>
    </View>
    <Scroll testID="today-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
      {rows().length === 0 && <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 30, gap: 6 }}>
        <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: "rgba(135,226,182,0.07)", borderWidth: 1, borderColor: "rgba(135,226,182,0.16)", alignItems: "center", justifyContent: "center", marginBottom: 8 }}>
          <Icon src={icCheck} size={20} color={GREEN} />
        </View>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 13 }}>给今天一个小目标</Text>
        <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>记下第一件事，从这里开始</Text>
      </View>}
      {rows().map((task, index) => <TaskRow task={task} index={index} total={rows().length} />)}
    </Scroll>
    <AddBar />
  </View>;
}
function HistoryDayCell(props: { day: number | null; date: string; selected: boolean; isToday: boolean; allDone: boolean; hasRows: boolean; pct: number }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => { if (props.day !== null) hovered.set(true); }}
    onMouseLeave={() => hovered.set(false)}
    onPress={() => props.day !== null && selectedDay.set(props.date)}
    role="button"
    style={{ height: 44, borderRadius: 10, borderWidth: 1, borderColor: props.selected ? "rgba(135,226,182,0.4)" : props.isToday ? "rgba(100,210,255,0.5)" : "transparent", backgroundColor: props.selected ? "rgba(135,226,182,0.16)" : props.day === null ? "transparent" : hovered() ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.04)", alignItems: "center", justifyContent: "center", gap: 3 }}
  >
    <Text style={{ fontFamily: FONT_FAMILY, color: props.allDone ? GREEN : TEXT, fontSize: 12, fontWeight: props.allDone ? "600" : "400" }}>{props.day === null ? "" : String(props.day)}</Text>
    {props.hasRows && <View style={{ width: 24, height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.1)" }}>
      <View style={{ width: `${props.pct}%`, height: 3, borderRadius: 2, backgroundColor: props.pct === 0 ? "#ff6b61" : GREEN }} />
    </View>}
  </View>;
}

function HistoryView() {
  return <>{historyView()}</>;
}

function historyView() {
  const [year, month] = historyMonth().split("-").map(Number);
  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const days = new Date(year, month, 0).getDate();
  const cells = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, index) => index + 1)];
  const sumDone = history().filter((task) => task.status === 1).length;
  const dayTasks = history().filter((task) => task.date === selectedDay());
  const doneCount = dayTasks.filter((task) => task.status === 1).length;
  const todayKey = localDay(new Date());
  const [sy, sm, sd] = selectedDay().split("-").map(Number);
  const selectedLabel = `${sm}月${sd}日 周${["一", "二", "三", "四", "五", "六", "日"][(new Date(sy, sm - 1, sd).getDay() + 6) % 7]}`;
  return <Scroll testID="history-page-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <CircleButton size={26} onPress={() => openPage("today")} accessibilityLabel="返回">
        <Icon src={icChevronLeft} size={12} color={TEXT} />
      </CircleButton>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 16, fontWeight: "600" }}>历史报表</Text>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <CircleButton size={24} onPress={() => shiftMonth(-1)} accessibilityLabel="上个月"><Icon src={icChevronLeft} size={10} color={TEXT} /></CircleButton>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 13.5, fontWeight: "600", minWidth: 86, textAlign: "center" }}>{year}年{month}月</Text>
      <CircleButton size={24} onPress={() => shiftMonth(1)} accessibilityLabel="下个月"><Icon src={icChevronRight} size={10} color={TEXT} /></CircleButton>
      <Text style={{ fontFamily: FONT_FAMILY, marginLeft: "auto", color: SECONDARY, fontSize: 11 }}>完成 <Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontWeight: "600" }}>{sumDone}</Text> · 未完成 <Text style={{ fontFamily: FONT_FAMILY, color: "#ff6b61", fontWeight: "600" }}>{history().length - sumDone}</Text></Text>
    </View>
    <View style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
      {["一", "二", "三", "四", "五", "六", "日"].map((day) => <Text style={{ fontFamily: FONT_FAMILY, textAlign: "center", color: FAINT, fontSize: 10.5 }}>{day}</Text>)}
    </View>
    <View style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
      {cells.map((day) => {
        const date = day === null ? "" : `${historyMonth()}-${String(day).padStart(2, "0")}`;
        const dayRows = history().filter((task) => task.date === date);
        const allDone = dayRows.length > 0 && dayRows.every((task) => task.status === 1);
        const pct = dayRows.length ? Math.round((dayRows.filter((task) => task.status === 1).length / dayRows.length) * 100) : 0;
        return <HistoryDayCell day={day} date={date} selected={date === selectedDay()} isToday={date === todayKey} allDone={allDone} hasRows={dayRows.length > 0} pct={pct} />;
      })}
    </View>
    <View style={{ borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", backgroundColor: "rgba(255,255,255,0.04)", paddingHorizontal: 10, paddingVertical: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", paddingHorizontal: 4, paddingBottom: 8 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5, fontWeight: "600" }}>{selectedLabel}</Text>
        {dayTasks.length > 0 && <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>完成 {doneCount} · 未完成 {dayTasks.length - doneCount}</Text>}
      </View>
      {dayTasks.length === 0 && <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 12, textAlign: "center", paddingVertical: 18 }}>这一天没有任务</Text>}
      {dayTasks.map((task) => <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, paddingVertical: 5, borderRadius: 8 }}>
        <View style={{ width: 15, height: 15, borderRadius: 8, borderWidth: 1.5, borderColor: task.status ? GREEN : "rgba(255,255,255,0.35)", backgroundColor: task.status ? GREEN : "transparent", alignItems: "center", justifyContent: "center" }}>
          {task.status === 1 && <Icon src={icCheckBold} size={8} color="#10241a" />}
        </View>
        <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, flex: 1, minWidth: 0, color: task.status ? FAINT : TEXT, fontSize: 12.5, textDecorationLine: task.status ? "line-through" : "none" }}>{task.title}</Text>
      </View>)}
    </View>
  </Scroll>;
}

function SettingsRow(props: { children: JSX.Element; first?: boolean }) {
  return <View style={{ paddingTop: 9, paddingBottom: 9, borderTopWidth: props.first ? 0 : 1, borderTopColor: "rgba(255,255,255,0.08)" }}>{props.children}</View>;
}

function SettingsGroup(props: { children: JSX.Element }) {
  return <View style={{ borderWidth: 1, borderColor: "rgba(255,255,255,0.08)", borderRadius: 14, backgroundColor: "rgba(255,255,255,0.04)", paddingHorizontal: 12, paddingVertical: 4, gap: 0 }}>{props.children}</View>;
}

function PillButton(props: { label: string; onPress: () => void }) {
  const hovered = signal(false);
  return <View
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={props.onPress}
    role="button"
    style={{ borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", borderRadius: 8, backgroundColor: hovered() ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.09)", paddingHorizontal: 14, paddingVertical: 5 }}
  >
    <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>{props.label}</Text>
  </View>;
}

function ToggleRow(props: { label: string; value: boolean; onChange: (next: boolean) => void; testID?: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
    <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>{props.label}</Text>
    <Switch
      testID={props.testID}
      checked={props.value}
      onChange={(event) => props.onChange(event.checked)}
      style={{ flexShrink: 0 }}
      trackStyle={{ width: 34, height: 18, borderRadius: 9, padding: 2, justifyContent: "center", alignItems: "flex-start", backgroundColor: props.value ? GREEN : "rgba(255,255,255,0.16)", transitionProperty: "background-color", transitionDuration: 160 }}
      thumbStyle={{ width: 14, height: 14, borderRadius: 7, flexShrink: 0, backgroundColor: "rgba(255,255,255,0.95)", transform: `translateX(${props.value ? 16 : 0}px)`, transitionProperty: "transform", transitionDuration: 160 }}
    />
  </View>;
}

function channelOf(platform: Channel["platform"]) {
  return channels().find((item) => item.platform === platform) ?? { platform, enabled: false, url: "", secret: "" };
}

function updateChannel(platform: Channel["platform"], patch: Partial<Channel>) {
  const current = channelOf(platform);
  channels.set([...channels().filter((item) => item.platform !== platform), { ...current, ...patch }]);
  webhookDirty.set(true);
  webhookMessage.set("");
}

function runWebhook(platform?: Channel["platform"]) {
  if (webhookBusy()) return;
  webhookBusy.set(true);
  webhookMessage.set(platform === undefined ? "正在保存…" : "正在发送测试消息…");
  const finish = (text: string) => {
    webhookMessage.set(text);
    webhookBusy.set(false);
  };
  if (platform === undefined) {
    try {
      Webhooks.save(channels());
      webhookDirty.set(false);
      finish("通知配置已保存");
    } catch (e) {
      finish(`操作失败：${e}`);
    }
    return;
  }
  const name = webhookPlatforms.find((item) => item.platform === platform)?.name ?? "";
  const dirty = webhookDirty();
  void Webhooks.test(channelOf(platform)).then(() => finish(`${name}测试发送成功${dirty ? "，配置尚未保存" : ""}`)).catch((e) => finish(`操作失败：${e}`));
}

function WebhookSection() {
  const inputStyle = { height: 34, borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.2)", color: TEXT, fontFamily: FONT_FAMILY, fontSize: 12, paddingHorizontal: 8 };
  return <View style={{ borderWidth: 1, borderColor: "rgba(255,255,255,0.08)", borderRadius: 14, backgroundColor: "rgba(255,255,255,0.04)", paddingHorizontal: 12, paddingVertical: 4, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 9, paddingBottom: 4 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>群机器人通知</Text>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>{webhookDirty() ? "有未保存更改" : "任务到期时发送"}</Text>
    </View>
    <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>可同时启用三个平台，包含错过的提醒。地址和密钥保存在本机设置文件中。机器人关键词可设为「todo2」。</Text>
    {webhookPlatforms.map((item) => <View style={{ borderWidth: 1, borderColor: GLASS_BORDER, borderRadius: 10, padding: 8, gap: 8, opacity: webhookBusy() ? 0.6 : 1 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>{item.name}</Text>
      <ToggleRow label="启用通知" value={channelOf(item.platform).enabled} onChange={(next) => updateChannel(item.platform, { enabled: next })} />
      <View style={{ gap: 6 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>Webhook 地址</Text>
        <Input value={channelOf(item.platform).url} onChange={(event) => updateChannel(item.platform, { url: event.value })} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} placeholder={item.placeholder} masked style={inputStyle} />
      </View>
      {item.platform !== "wecom" && <View style={{ gap: 6 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>签名密钥（开启加签时填写）</Text>
        <Input value={channelOf(item.platform).secret} onChange={(event) => updateChannel(item.platform, { secret: event.value })} onFocus={() => inputFocusedSig.set(true)} onBlur={() => inputFocusedSig.set(false)} placeholder="未开启加签可留空" masked style={inputStyle} />
      </View>}
      <View onPress={() => runWebhook(item.platform)} role="button" style={{ alignSelf: "flex-start", opacity: channelOf(item.platform).url.trim() && !webhookBusy() ? 1 : 0.5, borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", borderRadius: 8, backgroundColor: "rgba(255,255,255,0.09)", paddingHorizontal: 14, paddingVertical: 5 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12 }}>发送测试消息</Text>
      </View>
    </View>)}
    <View style={{ flexDirection: "row", paddingTop: 9, paddingBottom: 9, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)" }}>
      <PillButton label="保存通知配置" onPress={() => runWebhook()} />
    </View>
    {webhookMessage() !== "" && <Text style={{ fontFamily: FONT_FAMILY, color: CYAN, fontSize: 12, numberOfLines: 3 }}>{webhookMessage()}</Text>}
  </View>;
}

function showDataMessage(text: string) {
  dataMessage.set(text);
  if (dataMessageTimer) clearTimeout(dataMessageTimer);
  dataMessageTimer = setTimeout(() => dataMessage.set(""), 6000);
}

function backup(exporting: boolean) {
  backupBusy.set(true);
  try {
    const result = exporting ? Backup.export() : Backup.import();
    if (result) showDataMessage(result);
    if (!exporting) refresh();
  } catch (e) {
    showDataMessage(String(e));
  } finally {
    backupBusy.set(false);
  }
}

function SettingsView() {
  return <Scroll testID="settings-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 14 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <CircleButton size={26} onPress={() => openPage("today")} accessibilityLabel="返回">
        <Icon src={icChevronLeft} size={12} color={TEXT} />
      </CircleButton>
      <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 16, fontWeight: "600" }}>设置</Text>
    </View>
    <SettingsGroup>
      <SettingsRow first>
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>透明度</Text>
            <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>{opacity()}%</Text>
          </View>
          <Slider
            testID="opacity-slider"
            accessibilityLabel="透明度滑块"
            value={opacity()}
            min={70}
            max={100}
            step={1}
            onChange={(event) => {
              const value = Math.round(event.value as number);
              opacity.set(value);
              if (opacitySaveTimer) clearTimeout(opacitySaveTimer);
              opacitySaveTimer = setTimeout(() => void Storage.setItem("ui-opacity", String(value)), 400);
            }}
            style={{ width: "100%", paddingHorizontal: 7 }}
            trackStyle={{ width: "100%", height: 20, justifyContent: "center" }}
            indicatorStyle={{ width: "100%", height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.16)" }}
            rangeStyle={{ borderRadius: 2, backgroundColor: GREEN }}
            thumbStyle={{ width: 14, height: 14, borderRadius: 7, backgroundColor: GREEN, borderWidth: 2, borderColor: "rgba(255,255,255,0.85)", boxShadow: "0 1px 6px rgba(0,0,0,0.4)" }}
          />
        </View>
      </SettingsRow>
      <SettingsRow>
        <ToggleRow testID="autostart-switch" label="开机自启" value={autostart()} onChange={(next) => void Application.setLaunchAtLogin(next).then(() => autostart.set(next)).catch((e) => error.set(String(e)))} />
      </SettingsRow>
      <SettingsRow>
        <ToggleRow testID="topdock-switch" label="靠近顶部自动收边" value={topDock()} onChange={(next) => { topDock.set(next); void Storage.setItem("top-dock", String(next)); }} />
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>岛位置</Text>
          <PillButton label={resetDone() ? "已重置" : "重置到顶部居中"} onPress={resetPosition} />
        </View>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup>
      <SettingsRow first>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>数据备份</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <PillButton label="导出…" onPress={() => backup(true)} />
            <PillButton label="导入…" onPress={() => backup(false)} />
          </View>
        </View>
      </SettingsRow>
      {dataMessage() !== "" && <SettingsRow><Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11, numberOfLines: 1 }}>{dataMessage()}</Text></SettingsRow>}
    </SettingsGroup>
    <SettingsGroup>
      <SettingsRow first>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>显示 / 隐藏岛</Text>
          <View style={{ backgroundColor: "rgba(255,255,255,0.1)", borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 }}><Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>Alt + Q</Text></View>
        </View>
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>快速添加任务</Text>
          <View style={{ backgroundColor: "rgba(255,255,255,0.1)", borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 }}><Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 11 }}>Alt + N</Text></View>
        </View>
      </SettingsRow>
      <SettingsRow>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 12.5 }}>停靠</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 11 }}>胶囊右键菜单或托盘菜单</Text>
        </View>
      </SettingsRow>
    </SettingsGroup>
    <WebhookSection />
    {error() !== "" && <Text style={{ fontFamily: FONT_FAMILY, color: RED_TEXT, fontSize: 11 }}>{error()}</Text>}
    <View style={{ paddingTop: 6, paddingBottom: 4 }}>
      <Text style={{ fontFamily: FONT_FAMILY, color: FAINT, fontSize: 10.5, textAlign: "center", lineHeight: 18 }}>todo2 v0.1.1 · Windows 灵动岛待办{"\n"}数据保存在本地 SQLite</Text>
    </View>
  </Scroll>;
}
const dockHovered = signal(false);

function DockHandleView() {
  const open = computed(() => tasks().filter((task) => task.status === 0));
  const overdue = computed(() => open().filter(isOverdue));
  const count = () => open().length;
  const hasTopTodos = () => dockMode() === "top" && count() > 0;
  const labelColor = () => (hasTopTodos() || dockHovered() ? "#ffffff" : "#b5f0d2");
  const handleBg = () => (hasTopTodos() ? (dockHovered() ? "#8a3c35" : "#73332f") : dockHovered() ? "#35473f" : "#202a27");
  // 停靠把手窗口与把手等大且底色为实色：去掉外阴影与 backdropFilter 避免透明边角溢出，圆角不超过短边一半（8px）避免背景与边框半径错位。
  // 不因 dockHovered 重建节点，避免指针移入并立刻点击时丢 onPress。
  return <View style={{ flex: 1, backgroundColor: "transparent", alignItems: dockMode() === "top" ? "center" : dockMode() === "left" ? "flex-start" : "flex-end", justifyContent: dockMode() === "top" ? "flex-start" : "center" }}>
    {dockMode() === "top" ? <View
      onMouseEnter={() => dockHovered.set(true)}
      onMouseLeave={() => dockHovered.set(false)}
      onPress={undock}
      role="button"
      accessibilityLabel="取消停靠"
      style={{ width: 100, height: 16, borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, borderTopWidth: 0, borderLeftWidth: 1, borderRightWidth: 1, borderBottomWidth: 1, borderColor: "rgba(255,255,255,0.12)", backgroundColor: handleBg(), flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}
    >
      <Icon src={icTodoList} size={11} color={labelColor()} />
      <Text style={{ fontFamily: FONT_FAMILY, color: labelColor(), fontSize: 11, fontWeight: "600", lineHeight: 14, letterSpacing: 0.5 }}>todo</Text>
      {count() > 0 && <View style={{ minWidth: 14, height: 14, borderRadius: 7, paddingHorizontal: 3, backgroundImage: "linear-gradient(180deg, #ff6b5e, #ff453a 55%, #d6332a)", alignItems: "center", justifyContent: "center", animationName: overdue().length ? "pulse" : "none", animationDuration: "1.1s", animationIterationCount: overdue().length ? "infinite" : 1 }}>
        <Text style={{ fontFamily: FONT_FAMILY, color: "#ffffff", fontSize: 9.5, fontWeight: "700", lineHeight: 12 }}>{count() > 99 ? "99+" : String(count())}</Text>
      </View>}
    </View> : <View
      onMouseEnter={() => dockHovered.set(true)}
      onMouseLeave={() => dockHovered.set(false)}
      onPress={undock}
      role="button"
      accessibilityLabel="取消停靠"
      style={{ width: 16, height: 100, ...(dockMode() === "left" ? { borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderTopRightRadius: 8, borderBottomRightRadius: 8, borderTopWidth: 1, borderRightWidth: 1, borderBottomWidth: 1, borderLeftWidth: 0 } : { borderTopRightRadius: 0, borderBottomRightRadius: 0, borderTopLeftRadius: 8, borderBottomLeftRadius: 8, borderTopWidth: 1, borderLeftWidth: 1, borderBottomWidth: 1, borderRightWidth: 0 }), borderColor: "rgba(255,255,255,0.12)", backgroundColor: handleBg(), alignItems: "center", justifyContent: "center" }}
    >
      <Icon src={dockMode() === "left" ? icDockLeft : icDockRight} width={7} height={26} color={dockHovered() ? "#ffffff" : "#e8f1ed"} />
      {overdue().length > 0 && <View style={{ position: "absolute", top: 12, left: "50%", marginLeft: -3.5, width: 7, height: 7, borderRadius: 4, backgroundColor: "#ff453a", animationName: "pulse", animationDuration: "1.1s", animationIterationCount: "infinite" }} />}
    </View>}
  </View>;
}

const reminderAckHovered = signal(false);

function Reminder() {
  return <>{reminderView()}</>;
}

function reminderView() {
  const missed = missedReminder();
  return <View style={{ flex: 1, padding: 12, backgroundColor: "transparent" }}>
    <View style={{ flex: 1, borderRadius: 18, backgroundColor: `rgba(17,19,23,${(0.9 * opacity() / 100).toFixed(3)})`, borderWidth: 1, borderColor: GLASS_BORDER, boxShadow: "0 18px 56px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.14)", padding: 22, gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <Icon src={icAlarm} size={28} color="#ffb340" />
        <View style={{ gap: 3 }}>
          <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 19, fontWeight: "600" }}>{missed ? "有任务提醒已过期" : "任务到期"}</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: SECONDARY, fontSize: 12.5 }}>{dueTasks().length > 1 ? `共 ${dueTasks().length} 项待处理` : "请及时处理"}</Text>
        </View>
      </View>
      <Scroll testID="history-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 8 }}>
        {dueTasks().map((task) => <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)", backgroundColor: "rgba(255,255,255,0.04)" }}>
          <Text style={{ fontFamily: FONT_FAMILY, numberOfLines: 1, flex: 1, minWidth: 0, color: TEXT, fontSize: 13.5 }}>{task.title}</Text>
          <Text style={{ fontFamily: FONT_FAMILY, color: "#ffb340", fontSize: 11, borderWidth: 1, borderColor: "rgba(255,179,64,0.35)", borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2 }}>到期</Text>
        </View>)}
      </Scroll>
      <View
        onMouseEnter={() => reminderAckHovered.set(true)}
        onMouseLeave={() => reminderAckHovered.set(false)}
        onPress={() => Window.get("reminder")?.close()}
        role="button"
        style={{ borderRadius: 12, backgroundColor: reminderAckHovered() ? "rgba(135,226,182,0.24)" : "rgba(135,226,182,0.14)", borderWidth: 1, borderColor: "rgba(135,226,182,0.3)", paddingVertical: 10, alignItems: "center" }}
      >
        <Text style={{ fontFamily: FONT_FAMILY, color: GREEN, fontSize: 13.5 }}>知道了</Text>
      </View>
    </View>
  </View>;
}

function checkReminders() {
  try {
    const due = Tasks.takeDue(firstReminderScan);
    missedReminder.set(firstReminderScan);
    firstReminderScan = false;
    if (!due.length) return;
    dueTasks.set(due);
    refresh();
    const reminder = Window.open(Reminder, { id: "reminder", kind: "dialog", title: "todo2 · 任务到期", defaultSize: { width: 400, height: 440 }, frame: "none", transparent: true, resizable: false, level: "floating", taskbar: false });
    reminder.focus();
  } catch (e) {
    error.set(String(e));
  }
}

function App() {
  island = currentWindow();
  return <>{dockMode() !== "none" ? <DockHandleView /> : <IslandView />}</>;
}

function openPillContextMenu(event: ContextMenuEvent) {
  if (pillMenu()) return;
  clearHoverTimers();
  pillMenu.set(true);
  void Menu.popup([
    { label: "停靠到左缘", onSelect: () => dock("left") },
    { label: "停靠到右缘", onSelect: () => dock("right") },
    { label: "停靠到上方", onSelect: () => dock("top") },
    { type: "separator" },
    { label: expanded() ? "收起面板" : "展开面板", onSelect: () => changeMode(!expanded()) },
    { label: "设置", onSelect: () => { changeMode(true); openPage("settings"); } },
    { type: "separator" },
    { label: "隐藏（Alt+Q 恢复）", destructive: true, onSelect: hideIsland },
  ], event.pagePosition).catch((e) => error.set(String(e))).finally(() => pillMenu.set(false));
}

function IslandView() {
  effect(() => { if (canCollapse()) scheduleCollapse(); });
  return (
    <View
      testID="island-root"
      style={{ flex: 1, padding: 10, backgroundColor: "transparent" }}
      onMouseEnter={() => pointerInside.set(true)}
      onMouseLeave={() => {
        clearHoverTimers();
        taskMenu.set(null);
        // 按住拖动滑块越出窗口边界时保持展开，松手后由 pointerWatch 收起。
        if (IslandInput.pointerState()?.pressed) return;
        pointerInside.set(false);
      }}
    >
      <Pill />
      {expanded() && (
        <View style={{ flex: 1, minHeight: 0, marginTop: 10, borderRadius: 22, backgroundColor: `rgba(17,19,23,${(0.9 * opacity() / 100).toFixed(3)})`, borderWidth: 1, borderColor: GLASS_BORDER, backdropFilter: "blur(32px) saturate(170%)", boxShadow: "0 20px 56px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.12)", padding: 16 }}>
          {page() === "today" && <TodayView />}
          {page() === "history" && <HistoryView />}
          {page() === "settings" && <SettingsView />}
        </View>
      )}
    </View>
  );
}

function Pill() {
  const open = computed(() => tasks().filter((task) => task.status === 0));
  const next = computed(() => [...open()].sort((a, b) => (a.remindAt ?? Infinity) - (b.remindAt ?? Infinity))[0]);
  const overdue = computed(() => open().filter(isOverdue));
  const alarming = () => overdue().length > 0;
  const sub = () => {
    const late = overdue();
    if (late.length === 1) return `「${late[0].title}」已过期,请及时处理`;
    if (late.length > 1) return `「${late[0].title}」等 ${late.length} 项已过期,请及时处理`;
    return open().length ? `今日 ${open().length} 项 · 下一项:${next()?.title ?? ""}` : "今日无任务 · 悬停展开添加";
  };
  const pillBg = () => {
    const f = opacity() / 100;
    return pillHovered()
      ? `linear-gradient(180deg, rgba(54,59,67,${(0.94 * f).toFixed(3)}), rgba(28,31,36,${(0.94 * f).toFixed(3)}))`
      : `linear-gradient(180deg, rgba(43,47,54,${(0.92 * f).toFixed(3)}), rgba(17,19,23,${(0.9 * f).toFixed(3)}))`;
  };
  return (
      <View
        style={{ position: "relative", zIndex: 20, height: 44, borderRadius: 22, backgroundImage: pillBg(), borderWidth: 1, borderColor: alarming() ? "rgba(255,105,92,0.55)" : GLASS_BORDER, boxShadow: alarming() ? "0 10px 34px rgba(0,0,0,0.38), 0 0 26px rgba(255,69,58,0.32), inset 0 1px 0 rgba(255,255,255,0.14)" : "0 10px 34px rgba(0,0,0,0.38), inset 0 1px 0 rgba(255,255,255,0.14)", backdropFilter: "blur(28px) saturate(170%)", flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 7 }}
        onMouseEnter={() => pillHovered.set(true)}
        onMouseLeave={() => pillHovered.set(false)}
        onContextMenu={openPillContextMenu}
      >
        <View
          testID="pill-body"
          onMouseEnter={scheduleExpand}
          onMouseLeave={clearHoverTimers}
          onPressDown={clearHoverTimers}
          onPress={scheduleExpand}
          onPanStart={() => {
            clearHoverTimers();
            if (IslandInput.beginDrag()) dragStartBounds = targetBounds ?? island?.state()?.bounds ?? null;
          }}
          style={{ height: "100%", flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 }}
        >
          <View style={{ pointerEvents: "none", width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: alarming() ? "rgba(255,105,92,0.5)" : "rgba(135,226,182,0.35)", backgroundColor: alarming() ? "#ff453a" : "rgba(135,226,182,0.14)", boxShadow: alarming() ? "0 0 16px rgba(255,69,58,0.75)" : "none", alignItems: "center", justifyContent: "center", animationName: alarming() ? "pulse" : "none", animationDuration: "1.1s", animationIterationCount: alarming() ? "infinite" : 1 }}>
            {alarming() ? <Icon src={icAlert} size={15} color="#ffffff" /> : <Icon src={icCheck} size={14} color={GREEN} />}
          </View>
          <View style={{ pointerEvents: "none", flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 9, paddingLeft: 2 }}>
            <Text style={{ fontFamily: FONT_FAMILY, color: TEXT, fontSize: 15, fontWeight: "700", letterSpacing: 0.2 }}>待办</Text>
            <View style={{ width: 1, height: 13, backgroundColor: "rgba(255,255,255,0.22)" }} />
            <Text style={{ fontFamily: FONT_FAMILY, color: alarming() ? RED_TEXT : SECONDARY, fontSize: 12.5, fontWeight: alarming() ? "600" : "400", flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>{sub()}</Text>
            {next()?.remindAt != null && !alarming() && <Text style={{ fontFamily: FONT_FAMILY, marginLeft: "auto", color: CYAN, fontSize: 13, fontWeight: "600" }}>{fmtRemindLabel(next()!.remindAt!)}</Text>}
          </View>
        </View>
        <CircleButton size={31} onPress={() => changeMode(!expanded())} accessibilityLabel={expanded() ? "收起面板" : "展开面板"}>
          <Icon src={expanded() ? icChevronUp : icChevronDown} size={12} color={TEXT} />
        </CircleButton>
      </View>
  );
}

function hideIsland() {
  clearHoverTimers();
  stopPointerWatch();
  pointerInside.set(null);
  pillHovered.set(false);
  island?.hide();
}

function showAndOpen(targetPage: "today" | "history" | "settings", focusQuick = false) {
  island?.show();
  if (dockMode() !== "none") undock();
  changeMode(true);
  openPage(targetPage);
  if (focusQuick) setTimeout(() => quickInput?.focus(), 200);
}

mount(App);
refresh();
setTimeout(async () => {
  if (!island) return;
  island.set({ minSize: { width: 16, height: 16 } });
  island.on("boundsChange", ({ bounds }) => onMoved(bounds));
  island.on("focusChange", ({ focused }) => {
    if (!focused) {
      if (expanded() && pointerInside() === null) pointerInside.set(false);
      if (canCollapse()) scheduleCollapse();
    }
  });
  const [saved, savedMode, savedTopDock, savedOpacity] = await Promise.all([
    Storage.getItem("island-position"),
    Storage.getItem("island-mode"),
    Storage.getItem("top-dock"),
    Storage.getItem("ui-opacity"),
  ]);
  let legacy: ReturnType<typeof Settings.legacy> | null = null;
  try { legacy = Settings.legacy(); } catch { /* 旧设置损坏时使用默认值 */ }
  topDock.set(savedTopDock === null ? legacy?.topDock !== false : savedTopDock !== "false");
  opacity.set(Math.min(100, Math.max(70, Number(savedOpacity ?? legacy?.opacity ?? 100) || 100)));
  const primary = displays().find((display) => display.primary);
  if (!primary) return;
  const area = primary.visibleBounds;
  const legacyMode = legacy?.mode === "docked-top" ? "top" : legacy?.mode === "docked-left" ? "left" : legacy?.mode === "docked-right" ? "right" : "none";
  const mode = savedMode ?? legacyMode;
  let origin = { x: Math.round(area.origin.x + (area.size.width - 380) / 2), y: Math.round(area.origin.y + TOP_GAP) };
  let migratedPosition = false;
  if (saved) {
    try {
      const point = JSON.parse(saved) as { x: number; y: number };
      if (Number.isFinite(point.x) && Number.isFinite(point.y)) origin = point;
    } catch { /* 旧位置无效时使用默认位置 */ }
  } else if (savedMode === null && legacy?.x != null && legacy.y != null) {
    const point = { x: legacy.x / primary.scaleFactor, y: legacy.y / primary.scaleFactor };
    if (point.x >= area.origin.x && point.x + 380 <= area.origin.x + area.size.width && point.y >= area.origin.y && point.y + 64 <= area.origin.y + area.size.height) {
      origin = point;
      migratedPosition = true;
    }
  }
  if (mode === "top" || mode === "left" || mode === "right") {
    const size = mode === "top" ? { width: 100, height: 16 } : { width: 16, height: 100 };
    const dockOrigin = mode === "top"
      ? { x: clampOrigin(saved ? origin : { ...origin, x: origin.x + (380 - size.width) / 2 }, size, area).x, y: area.origin.y }
      : { x: mode === "left" ? area.origin.x : area.origin.x + area.size.width - size.width, y: Math.round(area.origin.y + (area.size.height - size.height) / 2) };
    dockMode.set(mode);
    applyWindowBounds({ origin: dockOrigin, size });
    if (!saved) void Storage.setItem("island-position", JSON.stringify(dockOrigin));
    if (savedMode === null) void Storage.setItem("island-mode", mode);
    return;
  }
  const size = { width: 380, height: 64 };
  const pillOrigin = clampOrigin(origin, size, area);
  applyWindowBounds({ origin: pillOrigin, size });
  if (migratedPosition) void Storage.setItem("island-position", JSON.stringify(pillOrigin));
  if (savedMode === null) void Storage.setItem("island-mode", "none");
}, 0);
Tray.set({ tooltip: "todo2", onClick: () => island?.show(), menu: [
  { label: "显示待办", onSelect: () => showAndOpen("today") },
  { label: "快速添加", onSelect: () => showAndOpen("today", true) },
  { label: "历史", onSelect: () => showAndOpen("history") },
  { label: "设置", onSelect: () => showAndOpen("settings") },
  { type: "separator" },
  { label: "停靠到上方", onSelect: () => { island?.show(); dock("top"); } },
  { label: "停靠到左缘", onSelect: () => { island?.show(); dock("left"); } },
  { label: "停靠到右缘", onSelect: () => { island?.show(); dock("right"); } },
  { type: "separator" },
  { label: "隐藏", onSelect: hideIsland },
  { label: "退出", onSelect: () => Application.quit() },
] });
void GlobalShortcut.register("alt+q", () => { if (!island) return; if (island.state()?.visible) hideIsland(); else island.show(); });
void GlobalShortcut.register("alt+n", () => showAndOpen("today", true));
setInterval(refresh, 60_000);
checkReminders();
setInterval(checkReminders, 1000);
