import {
  AlertCircle,
  ChevronDown,
  Download,
  Expand,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitBranch,
  ImageDown,
  LoaderCircle,
  Minus,
  MoveHorizontal,
  PinOff,
  Plus,
  ScanLine,
  Sparkles,
  Table2,
} from "lucide-react";
import { toCanvas } from "html-to-image";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Scenario, ScheduledTask, ScheduleResult, Task } from "../types";
import {
  calculateIterationCycleTimes,
  clamp,
  formatSeconds,
  scenarioToGanttXlsx,
} from "../utils";

const BAR_HEIGHT = 40;
const LABEL_WIDTH = 164;
const HEADER_HEIGHT = 48;
const EXPORT_HEADER_HEIGHT = 110;
const MIN_BAR_WIDTH = 8;
const BAR_GAP = 8;
const DEPENDENCY_PORT_SIZE = 14;
const MIN_AUTO_FIT_SCALE = 72;
const LABEL_SLOT_HEIGHT = 24;
const LABEL_CODE_FONT_SIZE = 10.4;
const LABEL_NAME_FONT_SIZE = 12.4;
const BAR_CODE_FONT_SIZE = 10.4;
const BAR_DURATION_FONT_SIZE = 11.2;

type BarLayout = {
  width: number;
  barTop: number;
  callout?: {
    width: number;
    slot: number;
  };
};

type GanttExportFormat = "png" | "svg" | "pdf";

const EXPORT_FORMAT_LABELS: Record<GanttExportFormat, string> = {
  png: "PNG",
  svg: "SVG",
  pdf: "PDF",
};

function downloadUrl(url: string, filename: string) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = url;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function escapeSvgText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function measureSvgText(text: string, fontSize: number): number {
  return Array.from(text).reduce(
    (width, character) =>
      width +
      (/[\u2E80-\u9FFF\uF900-\uFAFF]/.test(character) ? 1 : 0.58) *
        fontSize,
    0,
  );
}

function fitSvgText(text: string, maxWidth: number, fontSize: number): string {
  if (measureSvgText(text, fontSize) <= maxWidth) return text;
  const characters = Array.from(text);
  while (characters.length > 1) {
    characters.pop();
    const candidate = `${characters.join("")}…`;
    if (measureSvgText(candidate, fontSize) <= maxWidth) return candidate;
  }
  return "…";
}

function wrapSvgText(
  text: string,
  maxWidth: number,
  fontSize: number,
  maxLines = Number.POSITIVE_INFINITY,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const character of Array.from(text)) {
    if (character === "\n") {
      lines.push(current);
      current = "";
      continue;
    }
    const candidate = `${current}${character}`;
    if (current && measureSvgText(candidate, fontSize) > maxWidth) {
      lines.push(current.trimEnd());
      current = character.trimStart();
    } else {
      current = candidate;
    }
    if (lines.length >= maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current.trimEnd());
  if (!lines.length) lines.push("");
  if (lines.length === maxLines) {
    const consumed = lines.join("").length;
    const remaining = Array.from(text).slice(consumed).join("").trim();
    if (remaining) {
      lines[lines.length - 1] = fitSvgText(
        `${lines[lines.length - 1]}${remaining}`,
        maxWidth,
        fontSize,
      );
    }
  }
  return lines;
}

type DragMode = "move" | "resize-start" | "resize-end";

type DragState = {
  taskId: string;
  instanceId: string;
  repeatIndex: number;
  mode: DragMode;
  originX: number;
  originStart: number;
  originEnd: number;
  originDuration: number;
  moved: boolean;
};

type TimePreview = {
  taskId: string;
  instanceId: string;
  repeatIndex: number;
  start: number;
  end: number;
  duration: number;
};

type GanttInstance = ScheduledTask & {
  instanceId: string;
  templateId: string;
  repeatIndex: number;
};

type ConnectorPath = {
  key: string;
  path: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  bend: number;
  loop?: boolean;
  sourceId?: string;
  targetId?: string;
};

type DependencyRelation = {
  sourceId: string;
  targetId: string;
};

type SelectedDependency = DependencyRelation & {
  pathKey: string;
};

function isEditableElement(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName))
  );
}

function dependencyDelaySeconds(task: Task): number {
  if (
    !task.dependency_delay_enabled ||
    task.dependencies.length === 0
  ) {
    return 0;
  }
  return Math.max(0, task.dependency_delay_seconds ?? 0);
}

function manualStartForIteration(
  task: Task,
  iteration: number,
): number | null {
  const override = task.manual_starts?.find(
    (item) => item.iteration === iteration,
  );
  if (override) return override.start;
  return iteration === 1 ? (task.manual_start ?? null) : null;
}

function drawConnector(
  context: CanvasRenderingContext2D,
  connector: ConnectorPath,
  scale: number,
  offsetY = 0,
) {
  const x1 = (LABEL_WIDTH + connector.x1) * scale;
  const y1 = (HEADER_HEIGHT + connector.y1) * scale + offsetY;
  const x2 = (LABEL_WIDTH + connector.x2) * scale;
  const y2 = (HEADER_HEIGHT + connector.y2) * scale + offsetY;
  const bend = connector.bend * scale;

  context.beginPath();
  context.moveTo(x1, y1);
  context.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2);
  context.lineWidth = (connector.loop ? 1.2 : 0.9) * scale;
  context.strokeStyle = connector.loop ? "#7b61d9" : "#aab3c3";
  context.globalAlpha = connector.loop ? 0.9 : 0.7;
  context.setLineDash(
    connector.loop ? [4 * scale, 3 * scale] : [],
  );
  context.stroke();

  const arrowSize = (connector.loop ? 6 : 5) * scale;
  context.globalAlpha = connector.loop ? 0.9 : 0.7;
  context.fillStyle = connector.loop ? "#7b61d9" : "#a8b1c2";
  context.setLineDash([]);
  context.beginPath();
  context.moveTo(x2, y2);
  context.lineTo(x2 - arrowSize, y2 - arrowSize * 0.55);
  context.lineTo(x2 - arrowSize, y2 + arrowSize * 0.55);
  context.closePath();
  context.fill();
  context.globalAlpha = 1;
}

type Props = {
  scenario: Scenario;
  schedule: ScheduleResult | null;
  selectedTaskId: string | null;
  taskCodes: Map<string, string>;
  isScheduling: boolean;
  isScheduleDirty: boolean;
  hasErrors: boolean;
  errorCount: number;
  repeatCount: number;
  cycleTime: number | null;
  shortestCycleTime: number | null;
  ctStartTaskId: string | null;
  ctEndTaskId: string | null;
  onSelect: (taskId: string) => void;
  onExportCsv: () => void;
  onRunOptimize: () => void;
  onNotify: (message: string, tone?: "success" | "error" | "info") => void;
  onTaskTimeChange: (
    taskId: string,
    patch: { manual_start: number; duration: number },
    iteration?: number,
  ) => void;
  onMoveTaskToLane: (
    taskId: string,
    laneId: string,
    start: number,
  ) => void;
  onUpdateDependency: (
    previous: DependencyRelation | null,
    next: DependencyRelation | null,
  ) => void;
  onReorderLane: (sourceId: string, targetId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onClearManualMoves: () => void;
};

export default function GanttChart({
  scenario,
  schedule,
  selectedTaskId,
  taskCodes,
  isScheduling,
  isScheduleDirty,
  hasErrors,
  errorCount,
  repeatCount,
  cycleTime,
  shortestCycleTime,
  ctStartTaskId,
  ctEndTaskId,
  onSelect,
  onExportCsv,
  onRunOptimize,
  onNotify,
  onTaskTimeChange,
  onMoveTaskToLane,
  onUpdateDependency,
  onReorderLane,
  onDeleteTask,
  onClearManualMoves,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(42);
  const [viewportWidth, setViewportWidth] = useState(800);
  const [showDependencies, setShowDependencies] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [dropLaneId, setDropLaneId] = useState<string | null>(null);
  const [dropLaneOrderId, setDropLaneOrderId] = useState<string | null>(
    null,
  );
  const [linkSourceId, setLinkSourceId] = useState<string | null>(null);
  const [selectedDependency, setSelectedDependency] =
    useState<SelectedDependency | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [timePreview, setTimePreview] = useState<TimePreview | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const timePreviewRef = useRef<TimePreview | null>(null);
  const hasFitted = useRef(false);
  const lastFitRepeatCount = useRef(repeatCount);

  const tasksMap = new Map(scenario.tasks.map((task) => [task.id, task]));
  const loopStartTaskId =
    scenario.loop?.start_task_id || null;
  const loopReleaseTaskId =
    scenario.loop?.release_after_task_id || null;
  const barrierLaneIds = scenario.barrier_lane_ids ?? [];
  const barrierCategories = scenario.barrier_categories ?? [];
  const barrierActive =
    barrierLaneIds.length + barrierCategories.length >= 2;
  const activeBarrierLaneIds = new Set(
    barrierActive ? barrierLaneIds : [],
  );
  const activeBarrierCategories = new Set(
    barrierActive ? barrierCategories : [],
  );
  const instances = useMemo<GanttInstance[]>(
    () => {
      const scheduledInstances =
        schedule?.scheduled_tasks.map((task) => {
          const repeatIndex = (task.iteration ?? 1) - 1;
          return {
            ...task,
            instanceId: task.id,
            templateId: task.template_id ?? task.id,
            repeatIndex,
          };
        }) ?? [];
      const scheduledTemplates = new Set(
        scheduledInstances.map((task) => task.templateId),
      );
      let cursor = scheduledInstances.reduce(
        (maximum, task) => Math.max(maximum, task.end),
        0,
      );
      const draftInstances = scenario.tasks
        .filter((task) => !scheduledTemplates.has(task.id))
        .map((task) => {
          const start = task.manual_start ?? cursor;
          const end = start + task.duration;
          cursor = Math.max(cursor, end);
          return {
            id: `draft_${task.id}`,
            start,
            end,
            duration: task.duration,
            lane: task.lane,
            critical: false,
            waiting_for_dependency: 0,
            waiting_for_resource: 0,
            driver: null,
            template_id: task.id,
            iteration: 1,
            instanceId: `draft_${task.id}`,
            templateId: task.id,
            repeatIndex: 0,
          };
        });
      return [...scheduledInstances, ...draftInstances];
    },
    [schedule, scenario.tasks],
  );
  const instanceById = new Map(
    instances.map((item) => [item.instanceId, item]),
  );
  const draftMakespan = instances.reduce(
    (maximum, task) => Math.max(maximum, task.end),
    0,
  );
  const batchMakespan = schedule?.metrics.makespan ?? draftMakespan;
  const instanceByTemplateIteration = useMemo(
    () =>
      new Map(
        instances.map((item) => [
          `${item.templateId}__${item.repeatIndex + 1}`,
          item,
        ]),
      ),
    [instances],
  );
  const ctCycleInstances = useMemo(
    () =>
      instances
        .filter((item) => item.templateId === ctStartTaskId)
        .sort((left, right) => left.repeatIndex - right.repeatIndex),
    [instances, ctStartTaskId],
  );
  const iterationCycleTimes = useMemo(
    () =>
      schedule
        ? calculateIterationCycleTimes(
            schedule,
            repeatCount,
            ctStartTaskId,
            ctEndTaskId,
          )
        : [],
    [schedule, repeatCount, ctStartTaskId, ctEndTaskId],
  );
  const { barLayouts, labelSlotsByLane } = useMemo(() => {
    const layouts = new Map<string, BarLayout>();
    const calloutCandidates = new Map<
      string,
      Array<{
        instanceId: string;
        left: number;
        right: number;
        width: number;
      }>
    >();
    for (const item of instances) {
      const task = tasksMap.get(item.templateId);
      if (!task) continue;
      const preview =
        timePreview?.instanceId === item.instanceId
          ? timePreview
          : null;
      const start = preview?.start ?? item.start;
      const duration = preview?.duration ?? item.duration;
      const width = Math.max(MIN_BAR_WIDTH, duration * scale);
      const delayWidth = dependencyDelaySeconds(task) * scale;
      const visualWidth =
        Math.max(MIN_BAR_WIDTH, width - BAR_GAP) + delayWidth;
      const layout: BarLayout = { width, barTop: 0 };
      layouts.set(item.instanceId, layout);
      const code = taskCodes.get(task.id) ?? "—";
      const codeLabel =
        item.repeatIndex > 0
          ? `${code}·${item.repeatIndex + 1}`
          : code;
      const naturalCalloutWidth =
        Math.ceil(
          measureSvgText(codeLabel, LABEL_CODE_FONT_SIZE) +
            measureSvgText(task.name, LABEL_NAME_FONT_SIZE),
        ) + 26;
      const calloutWidth = Math.max(
        naturalCalloutWidth +
          (activeBarrierLaneIds.has(task.lane) ||
          activeBarrierCategories.has(task.category)
            ? 32
            : 0),
        visualWidth,
      );
      const left =
        (start - dependencyDelaySeconds(task)) * scale +
        BAR_GAP / 2;
      const laneCandidates =
        calloutCandidates.get(item.lane) ?? [];
      laneCandidates.push({
        instanceId: item.instanceId,
        left,
        right: left + calloutWidth,
        width: calloutWidth,
      });
      calloutCandidates.set(item.lane, laneCandidates);
    }
    const slotCounts = new Map<string, number>();
    for (const [laneId, candidates] of calloutCandidates) {
      candidates.sort((left, right) => left.left - right.left);
      const slotEnds: number[] = [];
      for (const candidate of candidates) {
        let slot = slotEnds.findIndex(
          (end) => end + 8 <= candidate.left,
        );
        if (slot < 0) {
          slot = slotEnds.length;
          slotEnds.push(candidate.right);
        } else {
          slotEnds[slot] = candidate.right;
        }
        const layout = layouts.get(candidate.instanceId);
        if (layout) {
          layout.callout = {
            width: candidate.width,
            slot,
          };
        }
      }
      const sharedBarTop =
        slotEnds.length * LABEL_SLOT_HEIGHT + 4;
      for (const candidate of candidates) {
        const layout = layouts.get(candidate.instanceId);
        if (layout) layout.barTop = sharedBarTop;
      }
      slotCounts.set(laneId, slotEnds.length);
    }
    return {
      barLayouts: layouts,
      labelSlotsByLane: slotCounts,
    };
  }, [
    instances,
    timePreview,
    scale,
    tasksMap,
    taskCodes,
    barrierLaneIds,
    barrierCategories,
  ]);

  const laneLayouts = useMemo(() => {
    let top = 0;
    return scenario.lanes.map((lane) => {
      const laneInstances = instances.filter(
        (instance) => instance.lane === lane.id,
      );
      const labelSlots = labelSlotsByLane.get(lane.id) ?? 0;
      const barTop =
        labelSlots > 0
          ? labelSlots * LABEL_SLOT_HEIGHT + 4
          : 8;
      const height = barTop + BAR_HEIGHT + 8;
      const labelPaddingTop = Math.max(
        0,
        2 * barTop + BAR_HEIGHT - height,
      );
      const layout = {
        lane,
        instances: laneInstances,
        top,
        height,
        barTop,
        labelSlots,
        labelPaddingTop,
      };
      top += height;
      return layout;
    });
  }, [scenario.lanes, instances, labelSlotsByLane]);
  const laneLayoutMap = new Map(
    laneLayouts.map((layout) => [layout.lane.id, layout]),
  );
  const totalBodyHeight = laneLayouts.reduce(
    (total, layout) => total + layout.height,
    0,
  );
  const previewEnd = timePreview?.end ?? 0;
  const previewBatchEnd =
    timePreview && repeatCount > 1
      ? Math.max(
          previewEnd,
          Math.max(0, ...instances.map((item) => item.end)),
        )
      : previewEnd;
  const totalTime = Math.max(
    10,
    Math.ceil(Math.max(batchMakespan, previewBatchEnd) + 1),
  );
  const timelineWidth = Math.max(viewportWidth - LABEL_WIDTH - 2, totalTime * scale);
  const tickStep =
    scale >= 70 ? 1 : scale >= 38 ? 2 : scale >= 12 ? 5 : 10;
  const ticks = useMemo(
    () =>
      Array.from(
        { length: Math.floor(totalTime / tickStep) + 2 },
        (_, index) => index * tickStep,
      ),
    [tickStep, totalTime],
  );

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setViewportWidth(element.clientWidth);
    });
    observer.observe(element);
    setViewportWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !exportMenuRef.current?.contains(event.target)
      ) {
        setExportMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExportMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [exportMenuOpen]);

  useEffect(() => {
    if (!linkSourceId && !selectedDependency && !selectedTaskId) return;
    const handleGanttShortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLinkSourceId(null);
        setSelectedDependency(null);
        return;
      }
      if (isEditableElement(event.target as Element | null)) return;
      if (
        (event.key === "Delete" ||
          event.key === "Backspace" ||
          event.key === "Del")
      ) {
        if (selectedDependency) {
          event.preventDefault();
          onUpdateDependency(selectedDependency, null);
          setSelectedDependency(null);
          setLinkSourceId(null);
          return;
        }
        if (linkSourceId || !selectedTaskId) return;
        event.preventDefault();
        onDeleteTask(selectedTaskId);
      }
    };
    document.addEventListener("keydown", handleGanttShortcut, true);
    return () =>
      document.removeEventListener("keydown", handleGanttShortcut, true);
  }, [
    linkSourceId,
    onDeleteTask,
    onUpdateDependency,
    selectedDependency,
    selectedTaskId,
  ]);

  useEffect(() => {
    if (!selectedDependency) return;
    const target = tasksMap.get(selectedDependency.targetId);
    if (!target?.dependencies.includes(selectedDependency.sourceId)) {
      setSelectedDependency(null);
    }
  }, [scenario.tasks, selectedDependency, tasksMap]);

  useEffect(() => {
    if (!schedule || viewportWidth <= 0 || dragState) return;
    if (
      hasFitted.current &&
      lastFitRepeatCount.current === repeatCount
    ) {
      return;
    }
    const fit = (viewportWidth - LABEL_WIDTH - 32) / totalTime;
    setScale(
      Math.max(
        MIN_AUTO_FIT_SCALE,
        Math.round(clamp(fit, 2, 96)),
      ),
    );
    hasFitted.current = true;
    lastFitRepeatCount.current = repeatCount;
  }, [schedule, totalTime, viewportWidth, dragState, repeatCount]);

  const fitToWindow = () => {
    if (!scrollRef.current) return;
    const fit =
      (scrollRef.current.clientWidth - LABEL_WIDTH - 72) / Math.max(1, totalTime);
    setScale(
      Math.max(
        0.5,
        Math.min(96, Math.floor(fit * 10) / 10),
      ),
    );
    window.requestAnimationFrame(() => {
      if (!scrollRef.current) return;
      scrollRef.current.scrollLeft = 0;
      scrollRef.current.scrollTop = 0;
    });
  };

  const changeScale = (direction: number) => {
    setScale((current) => clamp(current + direction * 10, 2, 120));
  };

  const manualCount = scenario.tasks.filter(
    (task) =>
      task.manual_start != null ||
      (task.manual_starts?.length ?? 0) > 0,
  ).length;

  const snapTime = (value: number) =>
    Math.round(clamp(value, 0, 600) * 10) / 10;

  const selectDependency = (item: ConnectorPath) => {
    const { sourceId, targetId } = item;
    if (!sourceId || !targetId) return;
    if (isEditableElement(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
    setLinkSourceId(null);
    setSelectedDependency({
      sourceId,
      targetId,
      pathKey: item.key,
    });
  };

  const handleDependencyEndpoint = (
    taskId: string,
    side: "source" | "target",
  ) => {
    if (side === "source") {
      if (selectedDependency) {
        onUpdateDependency(selectedDependency, {
          sourceId: taskId,
          targetId: selectedDependency.targetId,
        });
        setSelectedDependency(null);
        return;
      }
      setLinkSourceId((current) =>
        current === taskId ? null : taskId,
      );
      return;
    }

    if (selectedDependency) {
      onUpdateDependency(selectedDependency, {
        sourceId: selectedDependency.sourceId,
        targetId: taskId,
      });
      setSelectedDependency(null);
      return;
    }
    if (!linkSourceId) {
      onNotify("请先点击前置动作右侧的依赖节点", "info");
      return;
    }
    if (linkSourceId === taskId) {
      onNotify("动作不能依赖自身", "error");
      return;
    }
    onUpdateDependency(null, {
      sourceId: linkSourceId,
      targetId: taskId,
    });
    setLinkSourceId(null);
  };

  const setDrag = (next: DragState | null) => {
    dragStateRef.current = next;
    setDragState(next);
  };

  const setPreview = (next: TimePreview | null) => {
    timePreviewRef.current = next;
    setTimePreview(next);
  };

  const beginDrag = (
    event: React.PointerEvent<HTMLElement>,
    item: GanttInstance,
    mode: DragMode,
  ) => {
    if (isScheduling) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(item.templateId);
    const nextDrag: DragState = {
      taskId: item.templateId,
      instanceId: item.instanceId,
      repeatIndex: item.repeatIndex,
      mode,
      originX: event.clientX,
      originStart: item.start,
      originEnd: item.end,
      originDuration: item.duration,
      moved: false,
    };
    setDrag(nextDrag);
    setPreview({
      taskId: item.templateId,
      instanceId: item.instanceId,
      repeatIndex: item.repeatIndex,
      start: item.start,
      end: item.end,
      duration: item.duration,
    });
    const bar = (event.currentTarget as HTMLElement).closest(
      ".gantt-bar",
    ) as HTMLElement | null;
    bar?.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragStateRef.current;
    if (!current) return;
    const delta = (event.clientX - current.originX) / scale;
    let start = current.originStart;
    let duration = current.originDuration;

    if (current.mode === "move") {
      start = snapTime(current.originStart + delta);
    } else if (current.mode === "resize-end") {
      duration = snapTime(current.originDuration + delta);
      duration = Math.max(0.1, duration);
    } else {
      start = snapTime(
        Math.min(current.originStart + delta, current.originEnd - 0.1),
      );
      duration = snapTime(current.originEnd - start);
    }

    const nextDrag = {
      ...current,
      moved:
        current.moved || Math.abs(event.clientX - current.originX) > 2,
    };
    dragStateRef.current = nextDrag;
    setDragState(nextDrag);
    setPreview({
      taskId: current.taskId,
      instanceId: current.instanceId,
      repeatIndex: current.repeatIndex,
      start,
      end: start + duration,
      duration,
    });
  };

  const finishDrag = (commit: boolean) => {
    const current = dragStateRef.current;
    const preview = timePreviewRef.current;
    if (commit && current?.moved && preview) {
      onTaskTimeChange(
        current.taskId,
        {
          manual_start: preview.start,
          duration: preview.duration,
        },
        current.repeatIndex + 1,
      );
      window.setTimeout(() => {
        if (timePreviewRef.current === preview) setPreview(null);
      }, 1200);
    } else {
      setPreview(null);
    }
    setDrag(null);
  };

  useEffect(() => {
    if (!timePreview || dragState) return;
    const item = instanceById.get(timePreview.instanceId);
    if (
      item &&
      Math.abs(item.start - timePreview.start) < 0.05 &&
      Math.abs(item.duration - timePreview.duration) < 0.05
    ) {
      setPreview(null);
    }
  }, [schedule, dragState, instanceById, timePreview]);

  const dependencyPaths: ConnectorPath[] =
    showDependencies && schedule
      ? scenario.tasks
          .flatMap((target) => {
            const targetLane = laneLayoutMap.get(target.lane);
            if (!targetLane) return [];
            return target.dependencies.flatMap((sourceId) => {
              const source = tasksMap.get(sourceId);
              if (!source) return [];
              const sourceLane = laneLayoutMap.get(source.lane);
              if (!sourceLane) return [];
              return Array.from({ length: repeatCount }, (_, repeatIndex) => {
                const sourceSchedule = instanceByTemplateIteration.get(
                  `${sourceId}__${repeatIndex + 1}`,
                );
                const targetSchedule = instanceByTemplateIteration.get(
                  `${target.id}__${repeatIndex + 1}`,
                );
                if (!sourceSchedule || !targetSchedule) return null;
                const x1 =
                  (timePreview?.taskId === sourceId &&
                  timePreview.repeatIndex === repeatIndex
                    ? timePreview.end
                    : sourceSchedule.end) * scale;
                const x2 =
                  ((timePreview?.taskId === target.id &&
                  timePreview.repeatIndex === repeatIndex
                    ? timePreview.start
                    : targetSchedule.start) -
                    dependencyDelaySeconds(target)) *
                  scale;
                const y1 =
                  sourceLane.top +
                  (barLayouts.get(sourceSchedule.instanceId)?.barTop ??
                    sourceLane.barTop) +
                  BAR_HEIGHT / 2;
                const y2 =
                  targetLane.top +
                  (barLayouts.get(targetSchedule.instanceId)?.barTop ??
                    targetLane.barTop) +
                  BAR_HEIGHT / 2;
                const bend = Math.max(
                  18,
                  Math.min(52, Math.abs(x2 - x1) / 2),
                );
                return {
                  key: `${sourceId}-${target.id}-${repeatIndex}`,
                  path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
                  x1,
                  y1,
                  x2,
                  y2,
                  bend,
                  sourceId,
                  targetId: target.id,
                };
              });
            });
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
      : [];

  const loopPaths =
    showDependencies &&
    schedule &&
    repeatCount > 1 &&
    loopStartTaskId &&
    loopReleaseTaskId
      ? Array.from(
          { length: repeatCount - 1 },
          (_, index) => {
            const iteration = index + 1;
            const releaseInstance = instanceByTemplateIteration.get(
              `${loopReleaseTaskId}__${iteration}`,
            );
            const nextStartInstance = instanceByTemplateIteration.get(
              `${loopStartTaskId}__${iteration + 1}`,
            );
            if (!releaseInstance || !nextStartInstance) return null;
            const releaseTask = tasksMap.get(loopReleaseTaskId);
            const startTask = tasksMap.get(loopStartTaskId);
            if (!releaseTask || !startTask) return null;
            const sourceLane = laneLayoutMap.get(releaseTask.lane);
            const targetLane = laneLayoutMap.get(startTask.lane);
            if (!sourceLane || !targetLane) return null;
            const x1 = releaseInstance.end * scale;
            const x2 =
              (nextStartInstance.start -
                dependencyDelaySeconds(startTask)) *
              scale;
            const y1 =
              sourceLane.top +
              (barLayouts.get(releaseInstance.instanceId)?.barTop ??
                sourceLane.barTop) +
              BAR_HEIGHT / 2;
            const y2 =
              targetLane.top +
              (barLayouts.get(nextStartInstance.instanceId)?.barTop ??
                targetLane.barTop) +
              BAR_HEIGHT / 2;
            const bend = Math.max(
              18,
              Math.min(52, Math.abs(x2 - x1) / 2),
            );
            return {
              key: `loop-${iteration}`,
              path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
              x1,
              y1,
              x2,
              y2,
              bend,
              loop: true,
            };
          },
        ).filter((item): item is NonNullable<typeof item> => item !== null)
      : [];

  const gridStyle = {
    "--major-grid": `${scale * tickStep}px`,
    "--minor-grid": `${scale}px`,
  } as CSSProperties;

  const buildGanttSvg = (): string => {
    const width = Math.ceil(LABEL_WIDTH + timelineWidth + 2);
    const height = Math.ceil(
      EXPORT_HEADER_HEIGHT + HEADER_HEIGHT + totalBodyHeight,
    );
    const bodyTop = EXPORT_HEADER_HEIGHT + HEADER_HEIGHT;
    const fontFamily =
      "Manrope, Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif";
    const monoFamily =
      "DM Mono, SFMono-Regular, Menlo, Consolas, monospace";
    const escape = escapeSvgText;
    const parts: string[] = [];
    const push = (markup: string) => parts.push(markup);
    const metricCount = repeatCount > 2 ? 2 : 1;
    const metricGap = 8;
    const metricWidth = Math.min(
      180,
      Math.max(
        112,
        (width - 300 - metricGap * (metricCount - 1)) / metricCount,
      ),
    );
    const metricsStart =
      width -
      27 -
      metricWidth * metricCount -
      metricGap * (metricCount - 1);
    const brandClipWidth = Math.max(20, metricsStart - 91);
    const headerTitle = fitSvgText(
      scenario.name || "未命名场景",
      brandClipWidth,
      23,
    );
    const headerSubtitle = fitSvgText(
      `动作甘特图 · 重复 ${repeatCount} 次`,
      brandClipWidth,
      9,
    );
    const gridPatternWidth = Math.max(1, scale * tickStep);
    const minorGridLines = Array.from(
      { length: Math.max(0, tickStep - 1) },
      (_, index) => {
        const x = (index + 1) * scale;
        return `M${x.toFixed(2)} 0V10`;
      },
    ).join(" ");

    push(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
    );
    push(
      `<title>${escape(scenario.name || "未命名场景")} · 动作甘特图</title>`,
    );
    push(
      `<desc>包含执行单元、动作时间、循环边界、依赖线和关键排程指标的矢量甘特图。</desc>`,
    );
    push("<defs>");
    push(
      `<marker id="dependency-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L0,6 L6,3 z" fill="#a8b1c2"/></marker>`,
    );
    push(
      `<marker id="loop-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L0,6 L6,3 z" fill="#7b61d9"/></marker>`,
    );
    push(
      `<pattern id="gantt-grid" x="${LABEL_WIDTH}" y="0" width="${gridPatternWidth}" height="10" patternUnits="userSpaceOnUse"><path d="M0 0V10 ${minorGridLines}" fill="none" stroke="#e5e9ef" stroke-width="0.8"/></pattern>`,
    );
    push(
      `<clipPath id="brand-clip"><rect x="79" y="0" width="${brandClipWidth.toFixed(2)}" height="${EXPORT_HEADER_HEIGHT}"/></clipPath>`,
    );
    push(
      `<clipPath id="timeline-clip"><rect x="${LABEL_WIDTH}" y="${bodyTop}" width="${timelineWidth}" height="${totalBodyHeight}"/></clipPath>`,
    );
    push("</defs>");

    push(
      `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    );
    push(
      `<rect width="${width}" height="${EXPORT_HEADER_HEIGHT}" fill="#f7f9fd"/>`,
    );
    push(
      `<rect width="${width}" height="3" fill="#315efb"/>`,
    );
    push(
      `<rect y="${EXPORT_HEADER_HEIGHT - 1}" width="${width}" height="1" fill="#dfe5ef"/>`,
    );
    push(
      `<rect x="27" y="38" width="34" height="34" rx="9" fill="#0b1733"/>`,
    );
    push(
      `<text x="44" y="61" text-anchor="middle" font-family="${fontFamily}" font-size="16" font-weight="700" fill="#ffffff">A</text>`,
    );
    push(`<g clip-path="url(#brand-clip)">`);
    push(
      `<text x="79" y="51" font-family="${monoFamily}" font-size="9" font-weight="600" letter-spacing="0.6" fill="#6d79df">ACTO · CYCLE STUDIO</text>`,
    );
    push(
      `<text x="79" y="74" font-family="${fontFamily}" font-size="23" font-weight="700" fill="#0b1733">${escape(headerTitle)}</text>`,
    );
    push(
      `<text x="79" y="93" font-family="${fontFamily}" font-size="9" fill="#778397">${escape(headerSubtitle)}</text>`,
    );
    push("</g>");

    const metricItems = [
      {
        label: "平均 CT",
        value: cycleTime,
        fill: "#f1f5ff",
        accent: "#315efb",
      },
      ...(repeatCount > 2
        ? [
            {
              label: "最短 CT",
              value: shortestCycleTime,
              fill: "#eff9f5",
              accent: "#1b9877",
            },
          ]
        : []),
    ];
    for (const [index, metric] of metricItems.entries()) {
      const x = metricsStart + index * (metricWidth + metricGap);
      push(
        `<g transform="translate(${x.toFixed(2)} 20)">`,
      );
      push(
        `<rect width="${metricWidth.toFixed(2)}" height="64" rx="9" fill="${metric.fill}" stroke="#dfe5ef"/>`,
      );
      push(
        `<path d="M0 9 A9 9 0 0 1 9 0 H3 V64 H0 Z" fill="${metric.accent}"/>`,
      );
      push(
        `<text x="11" y="16" font-family="${fontFamily}" font-size="9" font-weight="600" fill="#778397">${metric.label}</text>`,
      );
      push(
        `<text x="11" y="48" font-family="${fontFamily}" font-size="${metricWidth < 150 ? 21 : 25}" font-weight="700" fill="#0b1733">${metric.value == null ? "—" : metric.value.toFixed(1)}</text>`,
      );
      push(
        `<text x="${metricWidth.toFixed(2)}" y="48" text-anchor="end" font-family="${fontFamily}" font-size="9" fill="#778397">s / 件</text>`,
      );
      push("</g>");
    }

    push(
      `<rect y="${EXPORT_HEADER_HEIGHT}" width="${width}" height="${HEADER_HEIGHT}" fill="#fafbfc"/>`,
    );
    push(
      `<rect x="${LABEL_WIDTH}" y="${EXPORT_HEADER_HEIGHT}" width="${timelineWidth}" height="${HEADER_HEIGHT}" fill="#fafbfc"/>`,
    );
    push(
      `<line x1="0" y1="${bodyTop - 1}" x2="${width}" y2="${bodyTop - 1}" stroke="#e8ecf2"/>`,
    );
    push(
      `<line x1="${LABEL_WIDTH}" y1="${EXPORT_HEADER_HEIGHT}" x2="${LABEL_WIDTH}" y2="${height}" stroke="#e6e9ef"/>`,
    );
    push(
      `<text x="15" y="${EXPORT_HEADER_HEIGHT + 30}" font-family="${fontFamily}" font-size="8.5" font-weight="600" letter-spacing="0.45" fill="#8a94a6">执行单元</text>`,
    );
    for (const tick of ticks) {
      const x = LABEL_WIDTH + tick * scale;
      if (x > width) continue;
      const overlapsCycleStart = ctCycleInstances.some(
        (instance) => Math.abs(instance.start - tick) * scale < 66,
      );
      push(
        `<line x1="${x}" y1="${EXPORT_HEADER_HEIGHT}" x2="${x}" y2="${bodyTop}" stroke="#e7eaf0"/>`,
      );
      if (!overlapsCycleStart) {
        push(
          `<text x="${x + 5}" y="${EXPORT_HEADER_HEIGHT + 20}" font-family="${monoFamily}" font-size="8" font-weight="500" fill="#939cab">${tick}s</text>`,
        );
      }
    }
    if (schedule) {
      for (const [index, instance] of ctCycleInstances.entries()) {
        const x = LABEL_WIDTH + instance.start * scale + 5;
        const iterationCt = iterationCycleTimes[index];
        push(
          `<text x="${x}" y="${EXPORT_HEADER_HEIGHT + 11}" font-family="${monoFamily}" font-size="7" font-weight="600" fill="#7890c6">第 ${index + 1} 次${iterationCt == null ? "" : ` · CT ${formatSeconds(iterationCt, 1)}`}</text>`,
        );
        push(
          `<text x="${x}" y="${EXPORT_HEADER_HEIGHT + 22}" font-family="${monoFamily}" font-size="7" font-weight="500" fill="#8895aa">${formatSeconds(instance.start, 1)}</text>`,
        );
      }
      const flagX = Math.max(
        LABEL_WIDTH + 18,
        Math.min(width - 18, LABEL_WIDTH + batchMakespan * scale),
      );
      push(
        `<rect x="${(flagX - 17).toFixed(2)}" y="${EXPORT_HEADER_HEIGHT + 6}" width="34" height="12" rx="4" fill="#17233b"/>`,
      );
      push(
        `<text x="${flagX.toFixed(2)}" y="${EXPORT_HEADER_HEIGHT + 14.5}" text-anchor="middle" font-family="${monoFamily}" font-size="7" font-weight="600" fill="#ffffff">总 CT</text>`,
      );
    }

    push(
      `<rect x="0" y="${bodyTop}" width="${width}" height="${totalBodyHeight}" fill="#ffffff"/>`,
    );
    for (const layout of laneLayouts) {
      push(
        `<rect x="${LABEL_WIDTH}" y="${bodyTop + layout.top}" width="${timelineWidth}" height="${layout.height}" fill="${escape(layout.lane.color)}" opacity="0.035"/>`,
      );
    }
    push(`<g clip-path="url(#timeline-clip)">`);
    push(
      `<rect x="${LABEL_WIDTH}" y="${bodyTop}" width="${timelineWidth}" height="${totalBodyHeight}" fill="url(#gantt-grid)"/>`,
    );
    if (schedule) {
      for (const instance of ctCycleInstances.slice(1)) {
        const x = LABEL_WIDTH + instance.start * scale;
        push(
          `<line x1="${x}" y1="${bodyTop}" x2="${x}" y2="${bodyTop + totalBodyHeight}" stroke="#9aa6ba" stroke-width="1" stroke-dasharray="2 5" opacity="0.35"/>`,
        );
      }
    }
    push("</g>");

    for (const layout of laneLayouts) {
      const y = bodyTop + layout.top;
      const centerY = y + layout.barTop + BAR_HEIGHT / 2;
      const laneTasks = scenario.tasks.filter(
        (task) => task.lane === layout.lane.id,
      );
      const totalDuration =
        laneTasks.reduce((sum, task) => sum + task.duration, 0) * repeatCount;
      push(
        `<rect x="0" y="${y}" width="${LABEL_WIDTH}" height="${layout.height}" fill="#fdfdfe"/>`,
      );
      push(
        `<rect x="13" y="${(centerY - 13.5).toFixed(2)}" width="27" height="27" rx="8" fill="${escape(layout.lane.color)}" opacity="0.08"/>`,
      );
      push(
        `<text x="26.5" y="${(centerY + 3.5).toFixed(2)}" text-anchor="middle" font-family="${monoFamily}" font-size="9" font-weight="700" fill="${escape(layout.lane.color)}">${escape(layout.lane.short_name)}</text>`,
      );
      push(
        `<text x="49" y="${(centerY - 2).toFixed(2)}" font-family="${fontFamily}" font-size="9.5" font-weight="600" fill="#465268">${escape(layout.lane.name)}</text>`,
      );
      push(
        `<text x="49" y="${(centerY + 10).toFixed(2)}" font-family="${fontFamily}" font-size="7.5" fill="#9ba4b3">${laneTasks.length} 个动作 ×${repeatCount} · ${totalDuration.toFixed(1)}s</text>`,
      );
      push(
        `<line x1="0" y1="${y + layout.height}" x2="${width}" y2="${y + layout.height}" stroke="#eef1f5"/>`,
      );
    }

    if (showDependencies && (dependencyPaths.length || loopPaths.length)) {
      push(`<g transform="translate(${LABEL_WIDTH} ${bodyTop})" fill="none">`);
      for (const connector of dependencyPaths) {
        push(
          `<path d="${connector.path}" stroke="#aab3c3" stroke-width="0.9" stroke-opacity="0.7" marker-end="url(#dependency-arrow)"/>`,
        );
      }
      for (const connector of loopPaths) {
        push(
          `<path d="${connector.path}" stroke="#7b61d9" stroke-width="1.2" stroke-opacity="0.9" stroke-dasharray="4 3" marker-end="url(#loop-arrow)"/>`,
        );
      }
      push("</g>");
    }
    if (schedule) {
      const makespanX = LABEL_WIDTH + batchMakespan * scale;
      push(
        `<line x1="${makespanX}" y1="${bodyTop}" x2="${makespanX}" y2="${bodyTop + totalBodyHeight}" stroke="#27344d" stroke-width="1" stroke-dasharray="4 4" opacity="0.38"/>`,
      );
    }

    let barIndex = 0;
    const calloutParts: string[] = [];
    for (const layout of laneLayouts) {
      for (const item of layout.instances) {
        const task = tasksMap.get(item.templateId);
        if (!task) continue;
        const barLayout = barLayouts.get(item.instanceId);
        const barWidth = barLayout?.width ?? MIN_BAR_WIDTH;
        const barHeight = BAR_HEIGHT;
        const delaySeconds = dependencyDelaySeconds(task);
        const delayWidth = delaySeconds * scale;
        const visualLeft =
          (item.start - delaySeconds) * scale + BAR_GAP / 2;
        const actionWidth = Math.max(MIN_BAR_WIDTH, barWidth - BAR_GAP);
        const barTop = barLayout?.barTop ?? layout.barTop;
        const x = LABEL_WIDTH + visualLeft;
        const y = bodyTop + layout.top + barTop;
        const tiny = barWidth < 30;
        const compact = barWidth < 86;
        const callout = barLayout?.callout;
        const padding = tiny ? 2 : compact ? 4 : 7;
        const code = taskCodes.get(task.id) ?? "—";
        const manual =
          manualStartForIteration(task, item.repeatIndex + 1) != null;
        const isLoopStart = task.id === loopStartTaskId;
        const isLoopEnd = task.id === loopReleaseTaskId;
        const barrierMember =
          activeBarrierLaneIds.has(task.lane) ||
          activeBarrierCategories.has(task.category);
        const radius = tiny ? 4 : compact ? 6 : 8;
        const clipId = `bar-${barIndex}`;
        const contentX = delayWidth + padding;
        const codeWidth = measureSvgText(
          `${code}${item.repeatIndex > 0 ? `·${item.repeatIndex + 1}` : ""}`,
          BAR_CODE_FONT_SIZE,
        );
        const durationX =
          delayWidth + (tiny ? 0.5 : compact ? 0.5 : 7);

        push(
          `<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)})">`,
        );
        push(
          `<clipPath id="${clipId}"><rect width="${(actionWidth + delayWidth).toFixed(2)}" height="${barHeight.toFixed(2)}" rx="${radius}"/></clipPath>`,
        );
        push(
          `<rect width="${(actionWidth + delayWidth).toFixed(2)}" height="${barHeight.toFixed(2)}" rx="${radius}" fill="${escape(task.color)}"/>`,
        );
        push(`<g clip-path="url(#${clipId})">`);
        if (delayWidth > 0) {
          push(
            `<rect width="${delayWidth.toFixed(2)}" height="${barHeight.toFixed(2)}" fill="#d8dde5"/>`,
          );
          push(
            `<line x1="${delayWidth.toFixed(2)}" y1="0" x2="${delayWidth.toFixed(2)}" y2="${barHeight.toFixed(2)}" stroke="#5c6778" stroke-dasharray="3 3" opacity="0.55"/>`,
          );
          if (delayWidth >= 18) {
            const delayLabel =
              delayWidth >= 48
                ? `等待 ${delaySeconds.toFixed(1)}s`
                : `${delaySeconds.toFixed(1)}s`;
            push(
              `<text x="${(delayWidth / 2).toFixed(2)}" y="${(barHeight / 2 + 3).toFixed(2)}" text-anchor="middle" font-family="${fontFamily}" font-size="${delayWidth >= 48 ? 7.2 : 6.3}" font-weight="600" fill="#596273">${escape(delayLabel)}</text>`,
            );
          }
        }
        if (callout) {
          const calloutLeft = clamp(
            visualLeft,
            0,
            Math.max(0, timelineWidth - callout.width),
          );
          const calloutX = LABEL_WIDTH + calloutLeft;
          const calloutY =
            bodyTop +
            layout.top +
            2 +
            (layout.labelSlots - 1 - callout.slot) *
              LABEL_SLOT_HEIGHT;
          const calloutCode =
            `${code}${item.repeatIndex > 0 ? `·${item.repeatIndex + 1}` : ""}`;
          const calloutCodeWidth = measureSvgText(
            calloutCode,
            LABEL_CODE_FONT_SIZE,
          );
          const barrierBadge = barrierMember
            ? `<rect x="${(callout.width - 34).toFixed(2)}" y="4" width="28" height="14" rx="4" fill="#edf2ff"/><text x="${(callout.width - 20).toFixed(2)}" y="13.5" text-anchor="middle" font-family="${fontFamily}" font-size="7.2" font-weight="700" fill="#315efb">屏障</text>`
            : "";
          calloutParts.push(
            `<g transform="translate(${calloutX.toFixed(2)} ${calloutY.toFixed(2)})">`,
            `<rect width="${callout.width.toFixed(2)}" height="22" rx="6" fill="#ffffff" stroke="#dbe2ee"/>`,
            `<rect width="3" height="22" rx="1.5" fill="${escape(task.color)}"/>`,
            `<text x="10" y="15" font-family="${monoFamily}" font-size="${LABEL_CODE_FONT_SIZE}" font-weight="700" fill="#6e7b91">${escape(calloutCode)}</text>`,
            `<text x="${(10 + calloutCodeWidth + 5).toFixed(2)}" y="15" font-family="${fontFamily}" font-size="${LABEL_NAME_FONT_SIZE}" font-weight="650" fill="#26354e">${escape(task.name)}</text>`,
            barrierBadge,
            `</g>`,
          );
        }
        push(
          `<text x="${contentX.toFixed(2)}" y="12" font-family="${monoFamily}" font-size="${BAR_CODE_FONT_SIZE}" font-weight="700" fill="#ffffff">${escape(code)}${item.repeatIndex > 0 ? `<tspan fill="#ffffff" opacity="0.72">·${item.repeatIndex + 1}</tspan>` : ""}</text>`,
        );
        if (!tiny && (isLoopStart || isLoopEnd)) {
          const roleX = contentX + codeWidth + 3;
          const roleText = isLoopStart ? "头" : "尾";
          push(
            `<rect x="${roleX.toFixed(2)}" y="5" width="12" height="11" rx="3" fill="${isLoopStart ? "#1a8e6c" : "#664dbe"}" opacity="0.8"/>`,
          );
          push(
            `<text x="${(roleX + 6).toFixed(2)}" y="12.5" text-anchor="middle" font-family="${fontFamily}" font-size="6" font-weight="700" fill="#ffffff">${roleText}</text>`,
          );
        }
        push(
          `<text x="${durationX.toFixed(2)}" y="${(barHeight - (tiny ? 3 : compact ? 4 : 4)).toFixed(2)}" text-anchor="start" font-family="${monoFamily}" font-size="${BAR_DURATION_FONT_SIZE}" font-weight="700" fill="#ffffff">${item.duration.toFixed(1)}s</text>`,
        );
        if (item.critical) {
          push(
            `<rect x="${(delayWidth + 5).toFixed(2)}" y="${(barHeight - 4).toFixed(2)}" width="${Math.max(2, actionWidth - 10).toFixed(2)}" height="2" rx="1" fill="#fff6e1" opacity="0.86"/>`,
          );
        }
        if (manual) {
          push(
            `<circle cx="${(barWidth - 6).toFixed(2)}" cy="6" r="2.5" fill="#ffd389"/>`,
          );
        }
        push("</g>");
        push(
          `<rect x="0.5" y="0.5" width="${Math.max(0, actionWidth + delayWidth - 1).toFixed(2)}" height="${Math.max(0, barHeight - 1).toFixed(2)}" rx="${radius}" fill="none" stroke="#ffffff" stroke-opacity="0.18"/>`,
        );
        push("</g>");
        barIndex += 1;
      }
    }

    parts.push(...calloutParts);
    push("</svg>");
    return parts.join("");
  };

  const exportGantt = async (format: GanttExportFormat) => {
    const node = exportRef.current;
    setExportMenuOpen(false);
    if (!node || !schedule || isExporting) return;
    setIsExporting(true);
    node.classList.add("gantt-exporting");
    try {
      await document.fonts?.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const width = Math.ceil(node.scrollWidth);
      const height = Math.ceil(node.scrollHeight);
      const timestamp = new Date()
        .toISOString()
        .slice(0, 19)
        .replaceAll(":", "-");
      const baseFilename = `ACTO-甘特图-${timestamp}`;
      const exportStyle = {
        width: `${width}px`,
        height: `${height}px`,
        overflow: "visible",
      };

      if (format === "svg") {
        const svg = buildGanttSvg();
        const blobUrl = URL.createObjectURL(
          new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
        );
        downloadUrl(blobUrl, `${baseFilename}.svg`);
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      } else {
        const canvas = await toCanvas(node, {
          cacheBust: true,
          skipFonts: true,
          backgroundColor: "#ffffff",
          pixelRatio: width > 6500 ? 1 : 2,
          width,
          height,
          filter: (element) =>
            !(
              element instanceof SVGElement &&
              element.classList.contains("dependency-layer")
            ),
          style: exportStyle,
        });
        const context = canvas.getContext("2d");
        if (context) {
          context.save();
          context.lineCap = "round";
          const outputScale = canvas.width / width;
          const headerOffset = EXPORT_HEADER_HEIGHT * outputScale;
          for (const connector of [...dependencyPaths, ...loopPaths]) {
            if (connector) {
              drawConnector(context, connector, outputScale, headerOffset);
            }
          }
          context.restore();
        }

        if (format === "png") {
          downloadUrl(canvas.toDataURL("image/png"), `${baseFilename}.png`);
        } else {
          const { jsPDF } = await import("jspdf");
          const pageScale = Math.min(
            0.75,
            14400 / Math.max(width, height),
          );
          const pageWidth = width * pageScale;
          const pageHeight = height * pageScale;
          const pdf = new jsPDF({
            orientation: pageWidth >= pageHeight ? "landscape" : "portrait",
            unit: "pt",
            format: [pageWidth, pageHeight],
            compress: true,
          });
          pdf.setProperties({
            title: `${scenario.name || "未命名场景"} · 动作甘特图`,
            subject: `ACTO 动作甘特图 · 重复 ${repeatCount} 次`,
            creator: "ACTO Cycle Studio",
          });
          pdf.addImage(
            canvas.toDataURL("image/png"),
            "PNG",
            0,
            0,
            pageWidth,
            pageHeight,
            undefined,
            "FAST",
          );
          pdf.save(`${baseFilename}.pdf`);
        }
      }
      onNotify(
        `甘特图 ${EXPORT_FORMAT_LABELS[format]} 已导出`,
        "success",
      );
    } catch (error) {
      onNotify(
        `${EXPORT_FORMAT_LABELS[format]} 导出失败：${error instanceof Error ? error.message : "未知错误"}`,
        "error",
      );
    } finally {
      node.classList.remove("gantt-exporting");
      setIsExporting(false);
    }
  };

  const exportGanttXlsx = async () => {
    setExportMenuOpen(false);
    if (isExporting) return;
    setIsExporting(true);
    try {
      const blob = await scenarioToGanttXlsx(
        scenario,
        schedule,
        repeatCount,
      );
      const url = URL.createObjectURL(blob);
      const filename = (scenario.name || "未命名场景").replace(
        /[\\/:*?"<>|]/g,
        "-",
      );
      downloadUrl(url, `${filename}-设备节拍表.xlsx`);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("设备节拍表 Excel 已导出", "success");
    } catch (error) {
      onNotify(
        `Excel 导出失败：${error instanceof Error ? error.message : "未知错误"}`,
        "error",
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <section className="gantt-card">
      <header className="gantt-toolbar">
        <div className="gantt-title">
          <div className="gantt-icon">
            <ScanLine size={18} />
          </div>
          <div>
            <div className="gantt-title-line">
              <h2>动作甘特图</h2>
              <span className="gantt-repeat-badge">单循环模板 ×{repeatCount}</span>
              {isScheduling ? (
                <span className="solve-status solving">
                  <LoaderCircle size={12} className="spin" />
                  求解中
                </span>
              ) : hasErrors ? (
                <span className="solve-status solve-status-error">
                  <AlertCircle size={12} />
                  约束异常 · {errorCount} 项
                </span>
              ) : scenario.tasks.length === 0 ? (
                <span className="solve-status">
                  <span className="status-dot" />
                  等待添加动作
                </span>
              ) : isScheduleDirty ? (
                <span className="solve-status solve-status-dirty">
                  <AlertCircle size={12} />
                  待重新优化
                </span>
              ) : (
                <span className="solve-status">
                  <span className="status-dot" />
                  约束已满足
                </span>
              )}
            </div>
            <p>
              {dragState
                ? "拖动调整开始时间；拖动两端调整动作时长"
                : linkSourceId
                ? `已选择前置动作 ${taskCodes.get(linkSourceId) ?? ""} · 点击目标动作左侧节点`
                : selectedDependency
                ? `已选依赖 ${taskCodes.get(selectedDependency.sourceId) ?? ""} → ${taskCodes.get(selectedDependency.targetId) ?? ""} · 点击新端点修改，Delete 删除`
                : hasErrors
                ? "排程未更新 · 请根据上方异常信息修复当前工作表"
                : scenario.tasks.length === 0
                ? "新建动作后可拖入甘特图，先完成排布再点击“重新优化”"
                : isScheduleDirty
                ? "流程已修改 · 点击“重新优化”更新排程结果"
                : schedule
                ? `${schedule.algorithm} · ${schedule.solve_time_ms} ms · 单循环模板 ×${repeatCount}`
                : "正在读取排程结果"}
            </p>
          </div>
        </div>

        <div className="gantt-toolbar-actions">
          <button
            type="button"
            className={`toolbar-toggle ${showDependencies ? "active" : ""}`}
            onClick={() => setShowDependencies((value) => !value)}
          >
            <GitBranch size={14} />
            依赖线
          </button>
          <div className="zoom-control" aria-label="时间轴缩放">
            <button type="button" onClick={() => changeScale(-1)} title="缩小">
              <Minus size={14} />
            </button>
            <span>{Math.round(scale)} px/s</span>
            <button type="button" onClick={() => changeScale(1)} title="放大">
              <Plus size={14} />
            </button>
          </div>
          <button
            type="button"
            className="icon-only-tool"
            onClick={fitToWindow}
            title="适配窗口"
          >
            <Expand size={15} />
          </button>
          <div className="gantt-export-menu" ref={exportMenuRef}>
            <button
              type="button"
              className={`toolbar-toggle gantt-export-trigger ${
                exportMenuOpen ? "active" : ""
              }`}
              onClick={() => setExportMenuOpen((open) => !open)}
              disabled={isExporting}
              title="导出甘特图或动作表"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              aria-controls="gantt-export-options"
            >
              {isExporting ? (
                <LoaderCircle size={13} className="spin" />
              ) : (
                <Download size={13} />
              )}
              {isExporting ? "导出中" : "导出"}
              <ChevronDown
                size={11}
                className={`export-caret ${
                  exportMenuOpen ? "open" : ""
                }`}
              />
            </button>
            {exportMenuOpen && !isExporting && (
              <div
                className="gantt-export-options"
                id="gantt-export-options"
                role="menu"
                aria-label="甘特图导出选项"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void exportGantt("png")}
                  disabled={!schedule}
                >
                  <ImageDown size={15} />
                  <span>
                    <strong>PNG</strong>
                    <small>高清位图，适合文档与聊天分享</small>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void exportGantt("svg")}
                  disabled={!schedule}
                >
                  <FileCode2 size={15} />
                  <span>
                    <strong>SVG</strong>
                    <small>可缩放矢量，适合继续编辑</small>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void exportGantt("pdf")}
                  disabled={!schedule}
                >
                  <FileText size={15} />
                  <span>
                    <strong>PDF</strong>
                    <small>完整单页，适合打印与归档</small>
                  </span>
                </button>
                <div
                  className="gantt-export-separator"
                  role="separator"
                />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void exportGanttXlsx()}
                >
                  <FileSpreadsheet size={15} />
                  <span>
                    <strong>Excel</strong>
                    <small>模板配色，模块甘特按颜色显示</small>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportCsv();
                  }}
                >
                  <Table2 size={15} />
                  <span>
                    <strong>CSV</strong>
                    <small>纯数据格式，不包含单元格颜色</small>
                  </span>
                </button>
              </div>
            )}
          </div>
          {manualCount > 0 && (
            <button
              type="button"
              className="toolbar-manual-clear"
              onClick={onClearManualMoves}
              title="清除全部手动调整"
            >
              <PinOff size={13} />
              清除手动 {manualCount}
            </button>
          )}
          <button
            type="button"
            className="optimize-button"
            onClick={onRunOptimize}
            disabled={isScheduling}
          >
            <Sparkles size={14} />
            重新优化
          </button>
        </div>
      </header>

      <div className="gantt-scroll" ref={scrollRef}>
        <div
          className="gantt-canvas"
          ref={exportRef}
          style={{ width: LABEL_WIDTH + timelineWidth + 2 }}
        >
          <div
            className="gantt-export-header"
            style={{ height: EXPORT_HEADER_HEIGHT }}
          >
            <div className="gantt-export-brand">
              <span className="gantt-export-mark">A</span>
              <span className="gantt-export-copy">
                <small>ACTO · CYCLE STUDIO</small>
                <strong>{scenario.name || "未命名场景"}</strong>
                <em>动作甘特图 · 重复 {repeatCount} 次</em>
              </span>
            </div>
            <div className="gantt-export-metrics">
              <span className="gantt-export-metric average">
                <small>平均 CT</small>
                <span>
                  <strong>
                    {cycleTime == null ? "—" : cycleTime.toFixed(1)}
                  </strong>
                  <em>s / 件</em>
                </span>
              </span>
              {repeatCount > 2 && (
                <span className="gantt-export-metric shortest">
                  <small>最短 CT</small>
                  <span>
                    <strong>
                      {shortestCycleTime == null
                        ? "—"
                        : shortestCycleTime.toFixed(1)}
                    </strong>
                    <em>s / 件</em>
                  </span>
                </span>
              )}
            </div>
          </div>
          <div className="gantt-header">
            <div className="gantt-corner">执行单元</div>
            <div
              className="gantt-time-axis"
              style={{ width: timelineWidth, ...gridStyle }}
            >
              {ticks.map((tick) => {
                const overlapsCycleStart = ctCycleInstances.some(
                  (instance) =>
                    Math.abs(instance.start - tick) * scale < 66,
                );
                return (
                  <div
                    className="time-tick"
                    key={tick}
                    style={{ left: tick * scale }}
                  >
                    <span
                      className={
                        overlapsCycleStart
                          ? "time-tick-label-hidden"
                          : undefined
                      }
                    >
                      {tick}s
                    </span>
                  </div>
                );
              })}
              {schedule &&
                ctCycleInstances.map((startInstance, repeatIndex) => (
                  <div
                    className="cycle-band-label"
                    key={`cycle-label-${repeatIndex}`}
                    style={{ left: startInstance.start * scale + 5 }}
                  >
                    <div className="cycle-band-heading">
                      <span>第 {repeatIndex + 1} 次</span>
                      {iterationCycleTimes[repeatIndex] != null && (
                        <em>
                          CT {formatSeconds(
                            iterationCycleTimes[repeatIndex]!,
                            1,
                          )}
                        </em>
                      )}
                    </div>
                    <small>{formatSeconds(startInstance.start, 1)}</small>
                  </div>
                ))}
              {schedule && (
                <div
                  className="ct-flag"
                  style={{ left: batchMakespan * scale }}
                  title={`批次总时间 ${formatSeconds(batchMakespan, 2)}`}
                >
                  总 CT
                </div>
              )}
            </div>
          </div>

          <div
            className={`gantt-body ${
              linkSourceId
                ? "dependency-edit-mode"
                : ""
            }`}
            style={{ height: totalBodyHeight }}
          >
            {showDependencies && (
              <svg
                className="dependency-layer"
                width={timelineWidth}
                height={totalBodyHeight}
                style={{ left: LABEL_WIDTH, overflow: "visible" }}
                aria-label="依赖线"
              >
                <defs>
                  <marker
                    id="dependency-arrow"
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0,0 L0,6 L6,3 z" fill="#a8b1c2" />
                  </marker>
                  <marker
                    id="loop-arrow"
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0,0 L0,6 L6,3 z" fill="#7b61d9" />
                  </marker>
                </defs>
                {dependencyPaths.map((item) => {
                  if (!item) return null;
                  const active =
                    selectedDependency?.pathKey === item.key;
                  const midpointX = (item.x1 + item.x2) / 2;
                  const midpointY = (item.y1 + item.y2) / 2;
                  return (
                    <g className="dependency-item" key={item.key}>
                      {active && (
                        <path
                          d={item.path}
                          className="dependency-link-highlight"
                          fill="none"
                          strokeLinecap="round"
                          aria-hidden="true"
                        />
                      )}
                      <path
                        d={item.path}
                        className={`dependency-link ${
                          active ? "active" : ""
                        }`}
                        fill="none"
                        stroke={active ? "#315efb" : "#aab3c3"}
                        strokeWidth={active ? 1.8 : 0.9}
                        strokeOpacity={active ? 1 : 0.7}
                        markerEnd="url(#dependency-arrow)"
                      />
                      <path
                        d={item.path}
                        className="dependency-hit-path"
                        fill="none"
                        stroke="transparent"
                        strokeWidth="12"
                        role="button"
                        tabIndex={0}
                        aria-label={`选择依赖 ${taskCodes.get(item.sourceId ?? "") ?? ""} 到 ${taskCodes.get(item.targetId ?? "") ?? ""}`}
                        onClick={(event) => {
                          selectDependency(item);
                          event.currentTarget.focus();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            selectDependency(item);
                          }
                        }}
                      />
                      {active && (
                        <>
                          <circle
                            cx={item.x1}
                            cy={item.y1}
                            r={4.5}
                            className="dependency-endpoint source active"
                            aria-hidden="true"
                          />
                          <circle
                            cx={item.x2}
                            cy={item.y2}
                            r={4.5}
                            className="dependency-endpoint target active"
                            aria-hidden="true"
                          />
                        </>
                      )}
                      <circle
                        cx={midpointX}
                        cy={midpointY}
                        r={4}
                        className={`dependency-select-node ${
                          active ? "active" : ""
                        }`}
                        data-source-id={item.sourceId}
                        data-target-id={item.targetId}
                        role="button"
                        tabIndex={0}
                        aria-label={`修改依赖 ${taskCodes.get(item.sourceId ?? "") ?? ""} 到 ${taskCodes.get(item.targetId ?? "") ?? ""}`}
                        onClick={() => selectDependency(item)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            selectDependency(item);
                          }
                        }}
                      >
                        <title>点击修改这条依赖关系</title>
                      </circle>
                    </g>
                  );
                })}
                {loopPaths.map(
                  (item) =>
                    item && (
                      <path
                        key={item.key}
                        d={item.path}
                        className="loop-link"
                        fill="none"
                        stroke="#7b61d9"
                        strokeWidth="1.2"
                        strokeOpacity="0.9"
                        strokeDasharray="4 3"
                        markerEnd="url(#loop-arrow)"
                      />
                    ),
                )}
              </svg>
            )}

            {schedule && (
              <>
                {ctCycleInstances.slice(1).map((startInstance, index) => (
                  <div
                    className="cycle-divider-line"
                    key={`cycle-divider-${index}`}
                    style={{
                      left: LABEL_WIDTH + startInstance.start * scale,
                      height: totalBodyHeight,
                    }}
                  />
                ))}
                <div
                  className="makespan-line"
                  style={{
                    left: LABEL_WIDTH + batchMakespan * scale,
                    height: totalBodyHeight,
                  }}
                />
              </>
            )}

            {laneLayouts.map(
              ({
                lane,
                instances: laneInstances,
                height,
                barTop: fallbackBarTop,
                labelSlots,
                labelPaddingTop,
              }) => {
              const laneTemplateTasks = scenario.tasks.filter(
                (task) => task.lane === lane.id,
              );
              const isBarrierLane = activeBarrierLaneIds.has(lane.id);
              return (
                <div
                  className="gantt-row"
                  key={lane.id}
                  style={{ height }}
                >
                  <div
                    className={`lane-label ${
                      dropLaneOrderId === lane.id ? "drop-target" : ""
                    }`}
                    style={{
                      height,
                      paddingTop: labelPaddingTop,
                    }}
                    draggable
                    title="拖动调整执行单元行顺序"
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(
                        "application/x-acto-lane",
                        lane.id,
                      );
                      event.dataTransfer.setData("text/plain", lane.id);
                    }}
                    onDragOver={(event) => {
                      if (
                        !event.dataTransfer.types.includes(
                          "application/x-acto-lane",
                        )
                      ) {
                        return;
                      }
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDropLaneOrderId(lane.id);
                    }}
                    onDragLeave={(event) => {
                      if (
                        !(
                          event.relatedTarget instanceof Node &&
                          event.currentTarget.contains(event.relatedTarget)
                        )
                      ) {
                        setDropLaneOrderId(null);
                      }
                    }}
                    onDragEnd={() => setDropLaneOrderId(null)}
                    onDrop={(event) => {
                      const sourceId =
                        event.dataTransfer.getData(
                          "application/x-acto-lane",
                        ) || event.dataTransfer.getData("text/plain");
                      setDropLaneOrderId(null);
                      if (!sourceId || sourceId === lane.id) return;
                      event.preventDefault();
                      onReorderLane(sourceId, lane.id);
                    }}
                  >
                    <span
                      className="lane-monogram"
                      style={{
                        color: lane.color,
                        background: `${lane.color}14`,
                      }}
                    >
                      {lane.short_name}
                    </span>
                    <span>
                      <strong
                        title={
                          isBarrierLane
                            ? "该执行单元参与并发屏障"
                            : undefined
                        }
                      >
                        {isBarrierLane && (
                          <i className="lane-barrier-badge">屏障</i>
                        )}
                        {lane.name}
                      </strong>
                      <small>
                        {laneTemplateTasks.length} 个动作 ×{repeatCount} ·{" "}
                        {(laneTemplateTasks
                          .reduce((sum, task) => sum + task.duration, 0)
                          * repeatCount
                        ).toFixed(1)}
                        s
                      </small>
                    </span>
                  </div>
                  <div
                    className={`gantt-track ${
                      dropLaneId === lane.id ? "drop-target" : ""
                    }`}
                    style={
                      {
                        width: timelineWidth,
                        height,
                        "--lane-tint": `${lane.color}0d`,
                        ...gridStyle,
                      } as CSSProperties
                    }
                    onDragEnter={(event) => {
                      if (
                        event.dataTransfer.types.includes(
                          "application/x-acto-task",
                        )
                      ) {
                        event.preventDefault();
                        setDropLaneId(lane.id);
                      }
                    }}
                    onDragOver={(event) => {
                      if (
                        event.dataTransfer.types.includes(
                          "application/x-acto-task",
                        )
                      ) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        if (dropLaneId !== lane.id) setDropLaneId(lane.id);
                      }
                    }}
                    onDragLeave={(event) => {
                      if (
                        !(
                          event.relatedTarget instanceof Node &&
                          event.currentTarget.contains(event.relatedTarget)
                        )
                      ) {
                        setDropLaneId(null);
                      }
                    }}
                    onDrop={(event) => {
                      const taskId =
                        event.dataTransfer.getData("application/x-acto-task") ||
                        event.dataTransfer.getData("text/plain");
                      setDropLaneId(null);
                      if (
                        !taskId ||
                        !tasksMap.has(taskId) ||
                        isScheduling
                      ) {
                        return;
                      }
                      event.preventDefault();
                      const track = event.currentTarget.getBoundingClientRect();
                      const start = snapTime(
                        (event.clientX - track.left) / scale,
                      );
                      onMoveTaskToLane(taskId, lane.id, start);
                    }}
                  >
                    {laneInstances.map((item) => {
                      const task = tasksMap.get(item.templateId);
                      if (!task) return null;
                      const preview =
                        timePreview?.instanceId === item.instanceId
                          ? timePreview
                          : null;
                      const displayStart = preview?.start ?? item.start;
                      const displayEnd = preview?.end ?? item.end;
                      const displayDuration =
                        preview?.duration ?? item.duration;
                      const barLayout = barLayouts.get(item.instanceId);
                      const barTop =
                        barLayout?.barTop || fallbackBarTop;
                      const width = barLayout?.width ?? MIN_BAR_WIDTH;
                      const delaySeconds = dependencyDelaySeconds(task);
                      const delayWidth = delaySeconds * scale;
                      const visualLeft =
                        (displayStart - delaySeconds) * scale + BAR_GAP / 2;
                      const visualWidth =
                        Math.max(MIN_BAR_WIDTH, width - BAR_GAP) +
                        delayWidth;
                      const barHeight = BAR_HEIGHT;
                      const tiny = width < 30;
                      const compact = width < 86;
                      const callout = barLayout?.callout;
                      const calloutLeft = callout
                        ? clamp(
                            visualLeft,
                            0,
                            Math.max(0, timelineWidth - callout.width),
                          )
                        : 0;
                      const selected = task.id === selectedTaskId;
                      const code = taskCodes.get(task.id) ?? "—";
                      const activelyDragging =
                        dragState?.instanceId === item.instanceId &&
                        dragState.moved;
                      const manual =
                        manualStartForIteration(
                          task,
                          item.repeatIndex + 1,
                        ) != null || preview != null;
                      const isLoopStart = task.id === loopStartTaskId;
                      const isLoopEnd = task.id === loopReleaseTaskId;
                      const barrierMember =
                        activeBarrierLaneIds.has(task.lane) ||
                        activeBarrierCategories.has(task.category);
                      const canMove = true;
                      const canResize = item.repeatIndex === 0;
                      const showDependencyPorts = showDependencies;
                      const sourcePortActive =
                        linkSourceId === task.id;
                      const targetPortReady = Boolean(linkSourceId);
                      return (
                        <Fragment key={item.instanceId}>
                          {preview && dragState && (
                            <>
                              <div
                                className="drag-start-guide"
                                style={{ left: preview.start * scale }}
                              />
                              <div
                                className="drag-time-bubble"
                                style={{
                                  left: Math.min(
                                    preview.start * scale,
                                    Math.max(0, timelineWidth - 128),
                                  ),
                                }}
                              >
                                {preview.start.toFixed(1)} →{" "}
                                {preview.end.toFixed(1)}s
                              </div>
                            </>
                          )}
                          {callout && (
                            <div
                              className="bar-callout"
                              style={
                                {
                                  left: calloutLeft,
                                  top:
                                    2 +
                                    (labelSlots - 1 - callout.slot) *
                                      LABEL_SLOT_HEIGHT,
                                  width: callout.width,
                                  "--bar-color": task.color,
                                } as CSSProperties
                              }
                              title={`${code} · ${task.name} · ${displayDuration.toFixed(1)}s`}
                            >
                              <span className="bar-callout-code">
                                {code}
                                {item.repeatIndex > 0 && (
                                  <em>·{item.repeatIndex + 1}</em>
                                )}
                              </span>
                              <strong>{task.name}</strong>
                              {barrierMember && (
                                <em className="bar-callout-barrier">
                                  屏障
                                </em>
                              )}
                            </div>
                          )}
                          <button
                            type="button"
                            className={[
                              "gantt-bar",
                              compact ? "compact" : "",
                              tiny ? "tiny" : "",
                              selected ? "selected" : "",
                              item.critical ? "critical" : "",
                              manual ? "manual" : "",
                              activelyDragging ? "dragging" : "",
                              item.repeatIndex > 0 ? "repeat-instance" : "",
                              delayWidth > 0 ? "with-delay" : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            style={{
                              left: visualLeft,
                              top: barTop,
                              width: visualWidth,
                              height: barHeight,
                              background: task.color,
                              "--bar-color": task.color,
                            } as CSSProperties}
                            onClick={(event) => {
                              if (
                                (event.metaKey || event.ctrlKey) &&
                                selectedTaskId &&
                                selectedTaskId !== task.id
                              ) {
                                event.preventDefault();
                                event.stopPropagation();
                                setLinkSourceId(null);
                                setSelectedDependency(null);
                                onUpdateDependency(null, {
                                  sourceId: selectedTaskId,
                                  targetId: task.id,
                                });
                                onSelect(task.id);
                                return;
                              }
                              setLinkSourceId(null);
                              setSelectedDependency(null);
                              onSelect(task.id);
                            }}
                            onPointerDown={
                              canMove
                                ? (event) => {
                                    if (
                                      event.metaKey ||
                                      event.ctrlKey
                                    ) {
                                      event.stopPropagation();
                                      return;
                                    }
                                    beginDrag(event, item, "move");
                                  }
                                : undefined
                            }
                            onPointerMove={canMove ? moveDrag : undefined}
                            onPointerUp={
                              canMove
                                ? () => finishDrag(true)
                                : undefined
                            }
                            onPointerCancel={
                              canMove
                                ? () => finishDrag(false)
                                : undefined
                            }
                            title={`${code} · ${task.name}${isLoopStart ? " · 循环开始" : ""}${isLoopEnd ? " · 循环结束/回跳" : ""}\n第 ${item.repeatIndex + 1} 次 · ${displayStart.toFixed(2)}s → ${displayEnd.toFixed(2)}s · ${displayDuration.toFixed(1)}s${delaySeconds > 0 ? ` · 前置等待 ${delaySeconds.toFixed(1)}s` : ""}${manual ? " · 手动调整" : ""}\n拖动当前循环 bar 调整开始时间${canResize ? "或拖动两端调整时长" : ""}`}
                          >
                            {delayWidth > 0 && (
                              <>
                                <span
                                  className="bar-delay-segment"
                                  style={{ width: delayWidth }}
                                />
                                <span
                                  className={`bar-delay-value ${
                                    delayWidth < 30 ? "compact" : ""
                                  }`}
                                  style={{ width: delayWidth }}
                                >
                                  <em>等待</em>
                                  {delaySeconds % 1 === 0
                                    ? `${delaySeconds.toFixed(0)}s`
                                    : `${delaySeconds.toFixed(1)}s`}
                                </span>
                              </>
                            )}
                            <span
                              className="bar-content"
                              style={{ marginLeft: delayWidth }}
                            >
                              <span className="bar-meta-line">
                                <span className="bar-code">
                                  {code}
                                  {item.repeatIndex > 0 && (
                                    <em>·{item.repeatIndex + 1}</em>
                                  )}
                                </span>
                                {isLoopStart && (
                                  <span className="bar-loop-role start">头</span>
                                )}
                                {isLoopEnd && (
                                  <span className="bar-loop-role end">尾</span>
                                )}
                              </span>
                            </span>
                            <span className="bar-duration">
                              {displayDuration.toFixed(1)}s
                            </span>
                            {item.critical && (
                              <span
                                className="critical-rail"
                                style={
                                  delayWidth > 0
                                    ? { left: delayWidth + 5 }
                                    : undefined
                                }
                              />
                            )}
                            {manual && <span className="manual-pin" />}
                            {selected && (
                              <span className="selected-handle" />
                            )}
                            {canResize && (
                              <>
                                <span
                                  className="bar-resize-handle resize-left"
                                  style={
                                    delayWidth > 0
                                      ? { left: delayWidth }
                                      : undefined
                                  }
                                  onPointerDown={(event) =>
                                    event.metaKey || event.ctrlKey
                                      ? event.stopPropagation()
                                      : beginDrag(
                                          event,
                                          item,
                                          "resize-start",
                                        )
                                  }
                                />
                                <span
                                  className="bar-resize-handle resize-right"
                                  onPointerDown={(event) =>
                                    event.metaKey || event.ctrlKey
                                      ? event.stopPropagation()
                                      : beginDrag(
                                          event,
                                          item,
                                          "resize-end",
                                        )
                                  }
                                />
                              </>
                            )}
                          </button>
                          {showDependencyPorts && (
                            <>
                              <span
                                role="button"
                                tabIndex={0}
                                className={`dependency-port source ${
                                  sourcePortActive ? "active" : ""
                                }`}
                                data-task-id={task.id}
                                data-port-side="source"
                                style={{
                                  left:
                                    visualLeft +
                                    visualWidth -
                                    DEPENDENCY_PORT_SIZE / 2,
                                  top:
                                    barTop -
                                    DEPENDENCY_PORT_SIZE / 2,
                                }}
                                title="点击后选择目标动作，建立出向依赖"
                                aria-label={`${code} ${task.name} 作为前置动作`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleDependencyEndpoint(task.id, "source");
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    event.key === "Enter" ||
                                    event.key === " "
                                  ) {
                                    event.preventDefault();
                                    handleDependencyEndpoint(
                                      task.id,
                                      "source",
                                    );
                                  }
                                }}
                              />
                              <span
                                role="button"
                                tabIndex={0}
                                className={`dependency-port target ${
                                  targetPortReady ? "ready" : ""
                                }`}
                                data-task-id={task.id}
                                data-port-side="target"
                                style={{
                                  left:
                                    visualLeft -
                                    DEPENDENCY_PORT_SIZE / 2,
                                  top:
                                    barTop +
                                    barHeight -
                                    DEPENDENCY_PORT_SIZE / 2,
                                }}
                                title="点击作为依赖目标；或先点击前置动作右侧节点再点此"
                                aria-label={`${code} ${task.name} 作为依赖目标`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleDependencyEndpoint(task.id, "target");
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    event.key === "Enter" ||
                                    event.key === " "
                                  ) {
                                    event.preventDefault();
                                    handleDependencyEndpoint(
                                      task.id,
                                      "target",
                                    );
                                  }
                                }}
                              />
                            </>
                          )}
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <footer className="gantt-footer">
        <div className="legend">
          <span>
            <i className="legend-critical" />
            关键路径
          </span>
          <span>
            <i className="legend-dependency" />
            前置依赖
          </span>
          {repeatCount > 1 && (
            <span>
              <i className="legend-loop" />
              循环回跳
            </span>
          )}
        </div>
        <div className="gantt-hint">
          <MoveHorizontal size={13} />
          {linkSourceId
            ? "点击目标动作左侧节点建立依赖，按 Esc 取消"
            : selectedDependency
            ? "点击新端点修改依赖；按 Delete 删除，按 Esc 取消"
            : repeatCount > 1
            ? "循环模式：可拖动任一循环 bar 调整开始时间，点击“重新优化”更新排程"
            : "拖动色块调整开始时间；按住 ⌘/Ctrl 点击另一条 bar 建立依赖"}
        </div>
      </footer>
    </section>
  );
}

