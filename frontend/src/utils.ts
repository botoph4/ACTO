import type { Scenario, ScheduleResult, ScheduledTask, Task } from "./types";

export type ParallelWindowTask = {
  instanceId: string;
  taskId: string;
  code: string;
  name: string;
  laneName: string;
  laneColor: string;
  iteration: number;
  start: number;
  end: number;
};

export type ParallelWindow = {
  id: string;
  start: number;
  end: number;
  duration: number;
  tasks: ParallelWindowTask[];
};

export function formatSeconds(value: number, digits = 1): string {
  return `${value.toFixed(digits)}s`;
}

export type CycleTimingMetrics = {
  average: number | null;
  shortest: number | null;
  sampleCount: number;
};

export function calculateIterationCycleTimes(
  schedule: ScheduleResult,
  repeatCount: number,
  startTaskId: string | null,
  endTaskId: string | null,
): Array<number | null> {
  const effectiveRepeat = Math.max(
    1,
    schedule.repeat_count ?? repeatCount,
  );
  const result = Array<number | null>(effectiveRepeat).fill(null);
  if (!startTaskId || !endTaskId) return result;
  const startsByIteration = new Map<number, number>();
  const endsByIteration = new Map<number, number>();
  const durationsByIteration = new Map<number, number>();
  for (const task of schedule.scheduled_tasks) {
    if ((task.template_id ?? task.id) !== startTaskId) continue;
    const iteration = task.iteration ?? 1;
    startsByIteration.set(iteration, task.start);
    durationsByIteration.set(iteration, task.duration);
  }
  for (const task of schedule.scheduled_tasks) {
    if ((task.template_id ?? task.id) !== endTaskId) continue;
    endsByIteration.set(task.iteration ?? 1, task.end);
  }
  for (let iteration = 1; iteration <= effectiveRepeat; iteration += 1) {
    if (startTaskId === endTaskId) {
      const current = startsByIteration.get(iteration);
      const next = startsByIteration.get(iteration + 1);
      result[iteration - 1] =
        current == null
          ? null
          : next != null
            ? Math.max(0, next - current)
            : (durationsByIteration.get(iteration) ?? null);
      continue;
    }
    const start = startsByIteration.get(iteration);
    const end = endsByIteration.get(iteration);
    result[iteration - 1] =
      start == null || end == null ? null : Math.max(0, end - start);
  }
  return result;
}

export function calculateCycleTiming(
  schedule: ScheduleResult,
  repeatCount: number,
  startTaskId: string | null,
  endTaskId: string | null,
): CycleTimingMetrics {
  const effectiveRepeat = Math.max(
    1,
    schedule.repeat_count ?? repeatCount,
  );
  const fallback = schedule.metrics.makespan / effectiveRepeat;
  if (!startTaskId || !endTaskId) {
    return {
      average: fallback,
      shortest: fallback,
      sampleCount: effectiveRepeat,
    };
  }

  const startsByIteration = new Map<number, number>();
  const endsByIteration = new Map<number, number>();
  for (const task of schedule.scheduled_tasks) {
    const templateId = task.template_id ?? task.id;
    const iteration = task.iteration ?? 1;
    if (templateId === startTaskId) {
      startsByIteration.set(iteration, task.start);
    }
    if (templateId === endTaskId) {
      endsByIteration.set(iteration, task.end);
    }
  }

  const cycleDurations =
    startTaskId === endTaskId
      ? Array.from(
          {
            length:
              effectiveRepeat === 3
                ? 1
                : effectiveRepeat < 3
                  ? 0
                  : Math.max(0, effectiveRepeat - 3),
          },
          (_, index) => {
            const startIteration =
              effectiveRepeat === 3 ? 1 : index + 2;
            const endIteration =
              startIteration + 1;
            const currentStart = startsByIteration.get(startIteration);
            const nextStart = startsByIteration.get(endIteration);
            return currentStart == null || nextStart == null
              ? null
              : nextStart - currentStart;
          },
        ).filter(
          (duration): duration is number =>
            duration != null && duration >= 0,
        )
      : Array.from(
          { length: effectiveRepeat === 2 ? 1 : Math.max(0, effectiveRepeat - 2) },
          (_, index) => {
            const iteration = effectiveRepeat === 2 ? 2 : index + 2;
            const start = startsByIteration.get(iteration);
            const end = endsByIteration.get(iteration);
            return start == null || end == null ? null : end - start;
          },
        ).filter(
          (duration): duration is number =>
            duration != null && duration >= 0,
        );

  if (!cycleDurations.length) {
    return {
      average: fallback,
      shortest: null,
      sampleCount: 0,
    };
  }
  return {
    average: fallback,
    shortest: Math.min(...cycleDurations),
    sampleCount: cycleDurations.length,
  };
}

export type MotionProfile = {
  duration: number;
  peakVelocity: number;
  accelerationTime: number;
  cruiseTime: number;
  accelerationDistance: number;
  reachesMaxVelocity: boolean;
};

export function calculateTrapezoidalProfile(
  distanceMm: number,
  maxVelocityMmS: number,
  accelerationMmS2: number,
): MotionProfile | null {
  if (
    !Number.isFinite(distanceMm) ||
    !Number.isFinite(maxVelocityMmS) ||
    !Number.isFinite(accelerationMmS2) ||
    distanceMm <= 0 ||
    maxVelocityMmS <= 0 ||
    accelerationMmS2 <= 0
  ) {
    return null;
  }

  const fullAccelerationDistance =
    (maxVelocityMmS * maxVelocityMmS) / accelerationMmS2;
  const reachesMaxVelocity = distanceMm > fullAccelerationDistance;
  const peakVelocity = reachesMaxVelocity
    ? maxVelocityMmS
    : Math.sqrt(distanceMm * accelerationMmS2);
  const accelerationTime = peakVelocity / accelerationMmS2;
  const cruiseTime = reachesMaxVelocity
    ? (distanceMm - fullAccelerationDistance) / maxVelocityMmS
    : 0;

  return {
    duration: 2 * accelerationTime + cruiseTime,
    peakVelocity,
    accelerationTime,
    cruiseTime,
    accelerationDistance: reachesMaxVelocity
      ? fullAccelerationDistance
      : distanceMm,
    reachesMaxVelocity,
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function uid(prefix = "task"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function taskCode(index: number): string {
  return String(index + 1).padStart(2, "0");
}

export function computeParallelWindows(
  schedule: ScheduleResult,
  scenario: Scenario,
): ParallelWindow[] {
  const scheduledTasks =
    (schedule.repeat_count ?? 1) > 1
      ? schedule.scheduled_tasks.filter(
          (task) => (task.iteration ?? 1) === 1,
        )
      : schedule.scheduled_tasks;
  const tasksById = new Map(
    scenario.tasks.map((task, index) => [
      task.id,
      { task, code: taskCode(index) },
    ]),
  );
  const lanesById = new Map(scenario.lanes.map((lane) => [lane.id, lane]));
  const points = Array.from(
    new Set(
      scheduledTasks.flatMap((task) => [task.start, task.end]),
    ),
  ).sort((left, right) => left - right);
  const windows: ParallelWindow[] = [];

  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (end - start < 0.01) continue;
    const active = scheduledTasks.filter(
      (task) => task.start < end - 0.001 && task.end > start + 0.001,
    );
    if (active.length < 2) continue;

    const activeTasks = active.flatMap((item) => {
      const templateId = item.template_id ?? item.id;
      const source = tasksById.get(templateId);
      if (!source) return [];
      const lane = lanesById.get(source.task.lane);
      const iteration = item.iteration ?? 1;
      return [{
        instanceId: item.id,
        taskId: templateId,
        code: `${source.code}${iteration > 1 ? `·${iteration}` : ""}`,
        name: source.task.name,
        laneName: lane?.name ?? "未分配",
        laneColor: lane?.color ?? source.task.color,
        iteration,
        start: item.start,
        end: item.end,
      }];
    });
    if (activeTasks.length < 2) continue;

    const key = activeTasks
      .map((task) => task.instanceId)
      .sort()
      .join("|");
    const previous = windows.at(-1);
    if (
      previous &&
      Math.abs(previous.end - start) < 0.011 &&
      previous.tasks
        .map((task) => task.instanceId)
        .sort()
        .join("|") === key
    ) {
      previous.end = end;
      previous.duration = previous.end - previous.start;
    } else {
      windows.push({
        id: `${key}-${start}`,
        start,
        end,
        duration: end - start,
        tasks: activeTasks.sort((left, right) =>
          left.start === right.start
            ? left.code.localeCompare(right.code)
            : left.start - right.start
        ),
      });
    }
  }

  return windows;
}

export function mergeLegacyDependencies(scenario: Scenario): Scenario {
  return {
    ...scenario,
    tags: Array.isArray(scenario.tags) ? scenario.tags : [],
    tasks: scenario.tasks.map((task) => ({
      ...task,
      dependencies: Array.from(
        new Set([...(task.dependencies ?? []), ...(task.stop_after ?? [])]),
      ),
      stop_after: [],
    })),
  };
}

export function downloadFile(
  filename: string,
  content: string,
  contentType: string,
): void {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function serializeCsvRows(lines: Array<Array<string | number>>): string {
  return lines
    .map((line) =>
      line
        .map((cell) => `"${String(cell).replaceAll('"', '""')}"`)
        .join(","),
    )
    .join("\n");
}

function csvNumber(
  value: number | null | undefined,
  digits = 3,
): string {
  if (value == null || !Number.isFinite(value)) return "";
  const factor = 10 ** digits;
  return String(Math.round(value * factor) / factor);
}

export function scenarioToCsv(scenario: Scenario): string {
  const lines = [
    [
      "任务ID",
      "动作名称",
      "分类",
      "执行单元",
      "预计耗时(s)",
      "运动类型",
      "运动行程(mm)",
      "最大速度(mm/s)",
      "加速度(mm/s²)",
      "时长模式",
      "甘特图颜色",
      "前置依赖",
      "启用前置延时",
      "前置延时等待(s)",
      "可与其他动作并行",
      "附加占用资源",
      "手动开始时间(s)",
      "备注",
    ],
    ...scenario.tasks.map((task) => [
      task.id,
      task.name,
      task.category,
      task.lane,
      String(task.duration),
      task.motion_type === "motion" ? "运动" : "非运动",
      task.motion_type === "motion" ? String(task.motion_distance_mm ?? "") : "",
      task.motion_type === "motion" ? String(task.motion_velocity_mm_s ?? "") : "",
      task.motion_type === "motion"
        ? String(task.motion_acceleration_mm_s2 ?? "")
        : "",
      task.motion_type === "motion"
        ? task.motion_duration_mode === "manual"
          ? "人工"
          : "自动"
        : "人工",
      task.color,
      task.dependencies.join("|"),
      task.dependency_delay_enabled ? "是" : "否",
      task.dependency_delay_enabled
        ? String(task.dependency_delay_seconds ?? 0)
        : "",
      task.can_parallel ? "是" : "否",
      task.locked_resources.join("|"),
      task.manual_start == null ? "" : String(task.manual_start),
      task.notes,
    ]),
  ];
  return serializeCsvRows(lines);
}

export function scenarioToGanttCsv(
  scenario: Scenario,
  schedule: ScheduleResult | null,
  repeatCountOverride?: number,
): string {
  const csvColumnLimit = 1000;
  const fixedColumnCount = 16;
  const maxTimeColumnCount = csvColumnLimit - fixedColumnCount;
  const preferredResolutions = [
    0.5,
    1,
    2,
    5,
    10,
    15,
    20,
    30,
    60,
    120,
    300,
    600,
  ];
  const repeatCount = Math.max(
    1,
    Math.trunc(
      repeatCountOverride ??
        scenario.repeat_count ??
        schedule?.repeat_count ??
        1,
    ),
  );
  const laneNames = new Map(
    scenario.lanes.map((lane) => [lane.id, lane.name]),
  );
  const scheduledByTemplate = new Map<string, ScheduledTask[]>();
  for (const task of schedule?.scheduled_tasks ?? []) {
    const templateId = task.template_id ?? task.id;
    const current = scheduledByTemplate.get(templateId) ?? [];
    current.push(task);
    scheduledByTemplate.set(templateId, current);
  }

  const timelineByTemplate = new Map<
    string,
    Array<{ start: number; end: number }>
  >();
  const sourceRepeatCount = Math.max(
    1,
    schedule?.repeat_count ??
      Math.max(
        1,
        ...Array.from(scheduledByTemplate.values())
          .flat()
          .map((entry) => entry.iteration ?? 1),
      ),
  );
  let fallbackCycleCursor = 0;
  const fallbackStartByTemplate = new Map<string, number>();
  for (const task of scenario.tasks) {
    const start = task.manual_start ?? fallbackCycleCursor;
    fallbackStartByTemplate.set(task.id, start);
    fallbackCycleCursor = Math.max(fallbackCycleCursor, start + task.duration);
  }
  const fallbackCycleDuration =
    fallbackCycleCursor ||
    Math.max(0.1, ...scenario.tasks.map((task) => task.duration));
  const cyclePeriod =
    schedule && schedule.metrics.makespan > 0
      ? schedule.metrics.makespan / sourceRepeatCount
      : fallbackCycleDuration;

  for (const task of scenario.tasks) {
    const scheduled = scheduledByTemplate.get(task.id) ?? [];
    const byIteration = new Map(
      scheduled.map((entry) => [
        entry.iteration ?? 1,
        entry,
      ]),
    );
    const base =
      byIteration.get(1) ??
      scheduled[0];
    const baseStart =
      base?.start ?? fallbackStartByTemplate.get(task.id) ?? 0;
    const baseDuration = base?.duration ?? task.duration;
    const timeline = Array.from({ length: repeatCount }, (_, index) => {
      const iteration = index + 1;
      const existing = byIteration.get(iteration);
      const start =
        existing?.start ?? baseStart + index * cyclePeriod;
      return {
        start,
        end: existing?.end ?? start + baseDuration,
      };
    });
    timelineByTemplate.set(task.id, timeline);
  }

  const allEntries = Array.from(timelineByTemplate.values()).flat();
  const calculatedEnd = Math.max(
    0.5,
    ...allEntries.map((entry) => entry.end),
  );
  const batchEnd = calculatedEnd;
  const resolution =
    preferredResolutions.find(
      (candidate) => Math.ceil(batchEnd / candidate) <= maxTimeColumnCount,
    ) ?? Math.ceil(batchEnd / maxTimeColumnCount);
  const axisEnd = Math.ceil(batchEnd / resolution) * resolution;
  const averageCycleTime = calculatedEnd / repeatCount;
  const slotEnds = Array.from(
    { length: Math.ceil(axisEnd / resolution) },
    (_, index) => Math.round((index + 1) * resolution * 1000) / 1000,
  );

  const taskCategory = (task: Task) =>
    task.category?.trim() || "未分类";
  const categoryDurations = new Map<string, number>();
  const categoryFirstStart = new Map<string, number>();
  for (const task of scenario.tasks) {
    const category = taskCategory(task);
    categoryDurations.set(
      category,
      (categoryDurations.get(category) ?? 0) + task.duration,
    );
    const firstStart =
      timelineByTemplate.get(task.id)?.[0]?.start ??
      Number.POSITIVE_INFINITY;
    categoryFirstStart.set(
      category,
      Math.min(categoryFirstStart.get(category) ?? Infinity, firstStart),
    );
  }
  const orderedTasks = scenario.tasks
    .map((task, index) => ({
      task,
      originalIndex: index,
      category: taskCategory(task),
      firstStart:
        timelineByTemplate.get(task.id)?.[0]?.start ??
        Number.POSITIVE_INFINITY,
    }))
    .sort((left, right) => {
      const categoryOrder =
        (categoryFirstStart.get(left.category) ?? Infinity) -
        (categoryFirstStart.get(right.category) ?? Infinity);
      if (categoryOrder !== 0) return categoryOrder;
      if (left.firstStart !== right.firstStart) {
        return left.firstStart - right.firstStart;
      }
      return left.originalIndex - right.originalIndex;
    });
  const displayedCategories = new Set<string>();

  const header: Array<string | number> = [
    "",
    "模块",
    "序号",
    "动作描述",
    "执行机构",
    "移动行程\n（mm）",
    "导程\n（mm）",
    "速度\n（mm/s）",
    "加减速时间（s）",
    "单步时间\n（s）",
    "开始时间",
    "结束时间",
    "动作时长",
    "模块累计时长",
    "平均 CT",
    "循环次数",
    ...slotEnds.map((value) =>
      Number.isInteger(value * 10)
        ? value.toFixed(1)
        : String(Math.round(value * 100) / 100),
    ),
  ];
  const titleRow: Array<string | number> = [
    "",
    "",
    "",
    `${scenario.name || "未命名场景"}设备节拍表`,
    "参数",
    "",
    "",
    "",
    "",
    "",
    "开始时间",
    "结束时间",
    "分辨率",
    "",
    "平均 CT",
    "循环次数",
  ];
  const timingRow: Array<string | number> = [
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    0,
    axisEnd,
    resolution,
    "",
    averageCycleTime,
    repeatCount,
    "时间（秒）",
  ];
  const totalRow: Array<string | number> = [
    "",
    "",
    "序号",
    "总检测节拍",
    "",
    "",
    "",
    "",
    "",
    "",
    0,
    axisEnd,
    calculatedEnd,
    "",
    averageCycleTime,
    repeatCount,
  ];

  const taskRows = orderedTasks.map(
    ({ task, originalIndex, category }) => {
    const timeline = timelineByTemplate.get(task.id) ?? [];
    const first = timeline[0] ?? {
      start: 0,
      end: task.duration,
    };
    const delaySeconds =
      task.dependency_delay_enabled && task.dependencies.length
        ? Math.max(0, task.dependency_delay_seconds ?? 0)
        : 0;
    const isMotion = task.motion_type === "motion";
    const profile =
      isMotion &&
      task.motion_distance_mm != null &&
      task.motion_velocity_mm_s != null &&
      task.motion_acceleration_mm_s2 != null
        ? calculateTrapezoidalProfile(
            task.motion_distance_mm,
            task.motion_velocity_mm_s,
            task.motion_acceleration_mm_s2,
          )
        : null;
    const firstCategoryTask = !displayedCategories.has(category);
    displayedCategories.add(category);
    const ganttSlots = slotEnds.map((slotEnd) => {
      const slotStart = slotEnd - resolution;
      const hasAction = timeline.some(
        (entry) => entry.start < slotEnd && entry.end > slotStart,
      );
      if (hasAction) return "■";
      const hasWait = timeline.some(
        (entry) =>
          entry.start - delaySeconds < slotEnd &&
          entry.start > slotStart,
      );
      return hasWait ? "░" : "";
    });
    return [
      "",
      firstCategoryTask ? category : "",
      String(originalIndex + 1),
      task.name,
      laneNames.get(task.lane) ?? task.lane,
      isMotion ? csvNumber(task.motion_distance_mm, 2) : "-",
      "-",
      isMotion ? csvNumber(task.motion_velocity_mm_s, 2) : "-",
      profile ? csvNumber(profile.accelerationTime, 3) : "-",
      csvNumber(task.duration, 3),
      csvNumber(first.start, 3),
      csvNumber(first.end, 3),
      csvNumber(first.end - first.start, 3),
      firstCategoryTask
        ? csvNumber(categoryDurations.get(category), 3)
        : "",
      "",
      "",
      ...ganttSlots,
    ];
  },
  );

  const padRow = (row: Array<string | number>) => [
    ...row,
    ...(Array(Math.max(0, header.length - row.length)).fill("") as string[]),
  ];
  return serializeCsvRows([
    padRow(titleRow),
    padRow(timingRow),
    header,
    padRow(totalRow),
    ...taskRows,
  ]);
}

const MODULE_COLORS = [
  "#4F8DF7",
  "#22A67A",
  "#7B61D9",
  "#E89B2D",
  "#D65A70",
  "#278EA5",
  "#6F7FA8",
  "#A35CB5",
  "#4E9F3D",
  "#C2733B",
  "#4263D6",
  "#B16A93",
];

function excelColumnLetter(column: number): string {
  let value = column;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function normalizeArgb(color: string): string {
  const hex = color.replace(/^#/, "").toUpperCase();
  return `FF${hex.padStart(6, "0").slice(-6)}`;
}

function mixWithWhite(color: string, amount: number): string {
  const hex = color.replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) return "#EEF4F8";
  const channels = [0, 2, 4].map((offset) =>
    Math.round(
      Number.parseInt(hex.slice(offset, offset + 2), 16) * amount +
        255 * (1 - amount),
    ),
  );
  return `#${channels
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

export async function scenarioToGanttXlsx(
  scenario: Scenario,
  schedule: ScheduleResult | null,
  repeatCountOverride?: number,
): Promise<Blob> {
  const repeatCount = Math.max(
    1,
    Math.trunc(
      repeatCountOverride ??
        scenario.repeat_count ??
        schedule?.repeat_count ??
        1,
    ),
  );
  const rows = parseCsv(
    scenarioToGanttCsv(scenario, schedule, repeatCountOverride),
  );
  const { Workbook } = await import("exceljs");
  const workbook = new Workbook();
  workbook.calcProperties = { fullCalcOnLoad: true };
  workbook.creator = "ACTO Cycle Studio";
  workbook.created = new Date();
  workbook.modified = new Date();
  const worksheet = workbook.addWorksheet("设备节拍表", {
    views: [
      {
        state: "frozen",
        xSplit: 16,
        ySplit: 4,
        topLeftCell: "Q5",
        activeCell: "Q5",
        showGridLines: false,
      },
    ],
    pageSetup: {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: {
        left: 0.25,
        right: 0.25,
        top: 0.35,
        bottom: 0.35,
        header: 0.15,
        footer: 0.15,
      },
    },
  });
  const timeStartColumn = 17;
  const totalColumns = rows[0]?.length ?? 16;
  const calculatedEnd =
    Number(rows[3]?.[12]) ||
    Math.max(
      0.5,
      ...scenario.tasks.map((task) => task.duration),
    );
  const initialResolution = Math.max(
    0.1,
    Number(rows[1]?.[12]) || 0.5,
  );
  const averageCycleTime = calculatedEnd / repeatCount;
  const scheduledStartByIteration = new Map<number, number>();
  for (const task of schedule?.scheduled_tasks ?? []) {
    const iteration = task.iteration ?? 1;
    scheduledStartByIteration.set(
      iteration,
      Math.min(
        scheduledStartByIteration.get(iteration) ?? Infinity,
        task.start,
      ),
    );
  }
  const sourceRepeatCount = Math.max(
    1,
    schedule?.repeat_count ??
      Math.max(1, ...scheduledStartByIteration.keys()),
  );
  const firstCycleStart =
    scheduledStartByIteration.get(1) ??
    Math.min(
      0,
      ...scheduledStartByIteration.values(),
    );
  const cyclePeriod =
    schedule && schedule.metrics.makespan > 0
      ? schedule.metrics.makespan / sourceRepeatCount
      : averageCycleTime;
  const cycleStarts = Array.from({ length: repeatCount }, (_, index) =>
    scheduledStartByIteration.get(index + 1) ??
      firstCycleStart + index * cyclePeriod,
  );
  const cycleHelper = workbook.addWorksheet("循环索引", {
    state: "hidden",
  });
  cycleStarts.forEach((start, index) => {
    cycleHelper.getCell(index + 1, 1).value = start;
    cycleHelper.getCell(index + 1, 2).value = index + 1;
  });
  const parsedRows = rows.map((row) =>
    row.map((cell) => {
      if (!cell) return null;
      if (/^-?\d+(?:\.\d+)?$/.test(cell)) return Number(cell);
      return cell;
    }),
  );
  worksheet.addRows(parsedRows);

  const categoryColors = new Map<string, string>();
  for (const task of scenario.tasks) {
    const category = task.category?.trim() || "未分类";
    if (category && !categoryColors.has(category)) {
      categoryColors.set(
        category,
        MODULE_COLORS[categoryColors.size % MODULE_COLORS.length],
      );
    }
  }

  worksheet.getRow(1).height = 28;
  worksheet.getRow(2).height = 24;
  worksheet.getRow(3).height = 50;
  worksheet.getRow(4).height = 22;
  for (let row = 5; row <= rows.length; row += 1) {
    worksheet.getRow(row).height = 20;
  }
  worksheet.getColumn(1).width = 2;
  worksheet.getColumn(2).width = 12;
  worksheet.getColumn(3).width = 7;
  worksheet.getColumn(4).width = 36;
  worksheet.getColumn(5).width = 18;
  worksheet.getColumn(6).width = 11;
  worksheet.getColumn(7).width = 8;
  worksheet.getColumn(8).width = 10;
  worksheet.getColumn(9).width = 12;
  worksheet.getColumn(10).width = 11;
  worksheet.getColumn(11).width = 11;
  worksheet.getColumn(12).width = 11;
  worksheet.getColumn(13).width = 10;
  worksheet.getColumn(14).width = 12;
  worksheet.getColumn(15).width = 11;
  worksheet.getColumn(16).width = 10;
  for (let column = timeStartColumn; column <= totalColumns; column += 1) {
    worksheet.getColumn(column).width = 2.6;
  }

  const headerFill = {
    type: "pattern" as const,
    pattern: "solid" as const,
    fgColor: { argb: "FFCCFFFF" },
  };
  const tableBorder = {
    top: { style: "thin" as const, color: { argb: "FF9DB7C5" } },
    left: { style: "thin" as const, color: { argb: "FF9DB7C5" } },
    bottom: { style: "thin" as const, color: { argb: "FF9DB7C5" } },
    right: { style: "thin" as const, color: { argb: "FF9DB7C5" } },
  };
  const bodyBorder = {
    top: { style: "thin" as const, color: { argb: "FFD7E0E7" } },
    left: { style: "thin" as const, color: { argb: "FFD7E0E7" } },
    bottom: { style: "thin" as const, color: { argb: "FFD7E0E7" } },
    right: { style: "thin" as const, color: { argb: "FFD7E0E7" } },
  };

  worksheet.getCell("D1").value =
    `${scenario.name || "未命名场景"}设备节拍表`;
  worksheet.getCell("D1").font = {
    name: "Microsoft YaHei",
    size: 14,
    bold: true,
    color: { argb: "FF153A4A" },
  };
  worksheet.getCell("D1").alignment = {
    horizontal: "center",
    vertical: "middle",
  };
  worksheet.getCell("D1").fill = headerFill;
  worksheet.mergeCells("D1:J1");
  for (let column = 4; column <= 10; column += 1) {
    worksheet.getCell(1, column).fill = headerFill;
  }

  worksheet.getCell("K2").value = 0;
  worksheet.getCell("L2").value = calculatedEnd;
  worksheet.getCell("M2").value = initialResolution;
  worksheet.getCell("O2").value = averageCycleTime;
  worksheet.getCell("P2").value = repeatCount;
  worksheet.getCell("Q2").value = "时间（秒）";
  for (const address of ["K1", "L1", "M1", "O1", "P1", "Q2"]) {
    const cell = worksheet.getCell(address);
    cell.fill = headerFill;
    cell.font = {
      name: "Microsoft YaHei",
      size: 9,
      bold: true,
      color: { argb: "FF244354" },
    };
    cell.alignment = { horizontal: "center", vertical: "middle" };
  }
  worksheet.getCell("M2").fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFFF2CC" },
  };
  worksheet.getCell("M2").font = {
    name: "Microsoft YaHei",
    size: 10,
    bold: true,
    color: { argb: "FF7A5200" },
  };
  worksheet.getCell("M2").border = {
    top: { style: "thin", color: { argb: "FFE0A800" } },
    left: { style: "thin", color: { argb: "FFE0A800" } },
    bottom: { style: "thin", color: { argb: "FFE0A800" } },
    right: { style: "thin", color: { argb: "FFE0A800" } },
  };
  worksheet.getCell("M2").dataValidation = {
    type: "decimal",
    operator: "between",
    allowBlank: false,
    showInputMessage: true,
    promptTitle: "修改分辨率",
    prompt: "输入时间刻度间隔，右侧甘特图会自动更新。",
    formulae: [
      initialResolution,
      Math.max(60, initialResolution * 2),
    ],
  };
  worksheet.getCell("O2").numFmt = "0.0##";
  worksheet.getCell("P2").numFmt = "0";

  for (let column = 2; column <= totalColumns; column += 1) {
    const cell = worksheet.getCell(3, column);
    cell.fill = headerFill;
    cell.font = {
      name: "Microsoft YaHei",
      size: column >= timeStartColumn ? 8 : 9,
      bold: true,
      color: { argb: "FF163847" },
    };
    cell.alignment = {
      horizontal: "center",
      vertical: "middle",
      wrapText: true,
    };
    cell.border = tableBorder;
  }

  for (let column = timeStartColumn; column <= totalColumns; column += 1) {
    const slotIndex = column - timeStartColumn + 1;
    const slotStart = `($K$2+${slotIndex - 1}*$M$2)`;
    const slotEnd = `($K$2+${slotIndex}*$M$2)`;
    const cycleRange = "'循环索引'!$A:$A";
    worksheet.getCell(3, column).value = {
      formula: `IF($M$2<=0,"",IF(COUNTIFS(${cycleRange},">="&${slotStart},${cycleRange},"<"&${slotEnd})>0,"第"&MATCH(${slotEnd},${cycleRange},1)&"次"&CHAR(10)&TEXT(LOOKUP(${slotEnd},${cycleRange}),"0.0")&"s",${slotEnd}))`,
    };
    worksheet.getCell(3, column).numFmt = "0.0##";
  }

  const lastColumnLetter = excelColumnLetter(totalColumns);
  worksheet.addConditionalFormatting({
    ref: `Q3:${lastColumnLetter}3`,
    rules: [
      {
        type: "expression",
        priority: 1,
        formulae: ['LEFT(Q3,1)="第"'],
        style: {
          fill: {
            type: "pattern",
            pattern: "solid",
            bgColor: { argb: "FFFFE699" },
          },
          font: {
            bold: true,
            color: { argb: "FF7A5200" },
          },
        },
      },
    ],
  });

  for (let column = 2; column <= 16; column += 1) {
    const cell = worksheet.getCell(4, column);
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFFF6DC" },
    };
    cell.font = {
      name: "Microsoft YaHei",
      size: 9,
      bold: true,
      color: { argb: "FF5C4A20" },
    };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = tableBorder;
  }

  let categoryStartRow = 5;
  let currentCategory = "";

  for (let rowIndex = 0; rowIndex < rows.length - 4; rowIndex += 1) {
    const rowNumber = rowIndex + 5;
    const rowCategory = String(rows[rowIndex + 4]?.[1] ?? "").trim();
    const category = rowCategory || currentCategory || "未分类";
    if (category !== currentCategory) {
      if (currentCategory) {
        if (rowNumber - 1 > categoryStartRow) {
          worksheet.mergeCells(
            worksheet.getCell(categoryStartRow, 2).address,
            worksheet.getCell(rowNumber - 1, 2).address,
          );
        }
      }
      currentCategory = category;
      categoryStartRow = rowNumber;
      worksheet.getCell(rowNumber, 2).value = category;
      worksheet.getCell(rowNumber, 2).alignment = {
        horizontal: "center",
        vertical: "middle",
        wrapText: true,
      };
    }
    const moduleColor = categoryColors.get(category) ?? "#4F8DF7";
    const lightModuleColor = mixWithWhite(moduleColor, 0.35);
    const waitColor = mixWithWhite(moduleColor, 0.16);
    const originalTaskIndex =
      Number(rows[rowIndex + 4]?.[2] ?? 0) - 1;
    const sourceTask = scenario.tasks[originalTaskIndex];
    const delaySeconds =
      sourceTask?.dependency_delay_enabled &&
      sourceTask.dependencies.length
        ? Math.max(0, sourceTask.dependency_delay_seconds ?? 0)
        : 0;

    for (let column = 2; column <= totalColumns; column += 1) {
      const cell = worksheet.getCell(rowNumber, column);
      cell.font = {
        name: "Microsoft YaHei",
        size: 9,
        color: { argb: "FF203040" },
      };
      cell.alignment = {
        horizontal: column === 4 ? "left" : "center",
        vertical: "middle",
        wrapText: column === 4 || column === 5,
      };
      cell.border = bodyBorder;
      if (column === 2 && category) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: normalizeArgb(lightModuleColor) },
        };
        cell.font = {
          name: "Microsoft YaHei",
          size: 9,
          bold: true,
          color: { argb: normalizeArgb(moduleColor) },
        };
      }
      if (column >= 6 && column <= 14) {
        cell.alignment = {
          horizontal: "right",
          vertical: "middle",
        };
      }
      if (column >= timeStartColumn) {
        const slotIndex = column - timeStartColumn + 1;
        const slotStart = `($K$2+${slotIndex - 1}*$M$2)`;
        const slotEnd = `($K$2+${slotIndex}*$M$2)`;
        const repeatOffset =
          '(ROW(INDIRECT("1:"&MAX(1,$P$2)))-1)*$O$2';
        const actionOverlap =
          `SUMPRODUCT(($K${rowNumber}+${repeatOffset}<${slotEnd})*($L${rowNumber}+${repeatOffset}>${slotStart}))>0`;
        const waitOverlap =
          `SUMPRODUCT(($K${rowNumber}-${delaySeconds}+${repeatOffset}<${slotEnd})*($K${rowNumber}+${repeatOffset}>${slotStart}))>0`;
        cell.value = {
          formula: `IF($M$2<=0,"",IF(${actionOverlap},1,IF(${waitOverlap},2,"")))`,
        };
        cell.numFmt = ";;;";
      }
    }

    const timeRowRef = `Q${rowNumber}:${lastColumnLetter}${rowNumber}`;
    worksheet.addConditionalFormatting({
      ref: timeRowRef,
      rules: [
        {
          type: "expression",
          priority: rowNumber * 10,
          formulae: [`Q${rowNumber}=1`],
          style: {
            fill: {
              type: "pattern",
              pattern: "solid",
              bgColor: { argb: normalizeArgb(moduleColor) },
            },
          },
        },
        {
          type: "expression",
          priority: rowNumber * 10 + 1,
          formulae: [`Q${rowNumber}=2`],
          style: {
            fill: {
              type: "pattern",
              pattern: "solid",
              bgColor: { argb: normalizeArgb(waitColor) },
            },
          },
        },
      ],
    });
  }
  if (rows.length > categoryStartRow) {
    worksheet.mergeCells(
      worksheet.getCell(categoryStartRow, 2).address,
      worksheet.getCell(rows.length, 2).address,
    );
  }

  worksheet.getRow(2).font = {
    name: "Arial",
    size: 9,
    color: { argb: "FF203040" },
  };
  worksheet.getCell("M2").font = {
    name: "Microsoft YaHei",
    size: 10,
    bold: true,
    color: { argb: "FF7A5200" },
  };
  worksheet.getCell("K2").numFmt = "#,##0.00";
  worksheet.getCell("L2").numFmt = "#,##0.00";
  worksheet.getCell("M2").numFmt = "0.0##";
  worksheet.getRow(3).alignment = {
    horizontal: "center",
    vertical: "middle",
    wrapText: true,
  };
  worksheet.getRow(4).font = {
    name: "Microsoft YaHei",
    size: 9,
    bold: true,
    color: { argb: "FF4A3A18" },
  };
  for (let column = 11; column <= 16; column += 1) {
    worksheet.getCell(4, column).numFmt = "#,##0.00";
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([new Uint8Array(buffer)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

export function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    if (char === '"') {
      if (quoted && next === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell);
      if (row.some((item) => item.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some((item) => item.trim() !== "")) rows.push(row);
  return rows;
}

export function scenarioFromCsv(
  content: string,
  base: Scenario,
  name: string,
): Scenario {
  const rows = parseCsv(content.replace(/^\uFEFF/, ""));
  if (rows.length < 2) throw new Error("CSV 中没有动作数据");

  const headers = rows[0].map((header) => header.trim());
  const value = (row: string[], ...aliases: string[]): string => {
    for (const alias of aliases) {
      const index = headers.findIndex(
        (header) => header.toLowerCase() === alias.toLowerCase(),
      );
      if (index >= 0) return row[index]?.trim() ?? "";
    }
    return "";
  };
  const splitRefs = (text: string) =>
    text
      .split(/[|;]/)
      .map((item) => item.trim())
      .filter(Boolean);
  const laneIds = new Set(base.lanes.map((lane) => lane.id));
  const defaultLane = base.lanes[0]?.id ?? "";
  const tasks: Task[] = [];

  rows.slice(1).forEach((row, rowIndex) => {
    const taskName = value(row, "动作名称", "name");
    if (!taskName) return;
    const lane = value(row, "执行单元", "lane") || defaultLane;
    if (!laneIds.has(lane)) {
      throw new Error(`第 ${rowIndex + 2} 行引用了不存在的执行单元：${lane}`);
    }
    const motionTypeText = value(
      row,
      "运动类型",
      "motion_type",
    ).toLowerCase();
    const motionType = ["运动", "motion", "true", "是", "1"].includes(
      motionTypeText,
    )
      ? "motion"
      : "non_motion";
    const numberValue = (...aliases: string[]): number | null => {
      const raw = value(row, ...aliases);
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };
    const motionDistance = numberValue("运动行程(mm)", "motion_distance_mm");
    const motionVelocity = numberValue(
      "最大速度(mm/s)",
      "motion_velocity_mm_s",
    );
    const motionAcceleration = numberValue(
      "加速度(mm/s²)",
      "motion_acceleration_mm_s2",
      "加速度(mm/s2)",
    );
    const durationModeText = value(row, "时长模式", "motion_duration_mode");
    const motionDurationMode =
      motionType === "motion" &&
      !["人工", "manual"].includes(durationModeText.toLowerCase())
        ? "auto"
        : "manual";
    const motionProfile =
      motionType === "motion" &&
      motionDistance != null &&
      motionVelocity != null &&
      motionAcceleration != null
        ? calculateTrapezoidalProfile(
            motionDistance,
            motionVelocity,
            motionAcceleration,
          )
        : null;
    if (motionType === "motion" && !motionProfile) {
      throw new Error(
        `第 ${rowIndex + 2} 行运动参数无效，请填写行程、最大速度和加速度`,
      );
    }
    const importedDuration = Number(
      value(row, "预计耗时(s)", "duration", "耗时"),
    );
    const duration =
      motionType === "motion" && motionDurationMode === "auto"
        ? motionProfile!.duration
        : importedDuration;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error(`第 ${rowIndex + 2} 行动作耗时无效`);
    }
    const laneColor =
      base.lanes.find((laneItem) => laneItem.id === lane)?.color ?? "#3978F6";
    const canParallelValue = value(
      row,
      "可与其他动作并行",
      "can_parallel",
    ).toLowerCase();
    const dependencies = splitRefs(
      value(row, "前置依赖", "dependencies"),
    );
    const legacyStopAfter = splitRefs(
      value(row, "必须停止后执行", "stop_after", "停止条件"),
    );
    const delayEnabledValue = value(
      row,
      "启用前置延时",
      "dependency_delay_enabled",
    ).toLowerCase();
    const dependencyDelayEnabled = ["是", "true", "1", "yes"].includes(
      delayEnabledValue,
    );
    const dependencyDelaySeconds = Number(
      value(
        row,
        "前置延时等待(s)",
        "dependency_delay_seconds",
      ) || 0,
    );
    if (
      dependencyDelayEnabled &&
      (!Number.isFinite(dependencyDelaySeconds) ||
        dependencyDelaySeconds < 0 ||
        dependencyDelaySeconds > 600)
    ) {
      throw new Error(`第 ${rowIndex + 2} 行前置延时等待时间无效`);
    }
    tasks.push({
      id: value(row, "任务ID", "id") || `imported_${rowIndex + 1}`,
      name: taskName,
      category: value(row, "分类", "category") || "导入动作",
      lane,
      duration: Math.round(duration * 1000) / 1000,
      motion_type: motionType,
      motion_distance_mm: motionType === "motion" ? motionDistance : null,
      motion_velocity_mm_s: motionType === "motion" ? motionVelocity : null,
      motion_acceleration_mm_s2:
        motionType === "motion" ? motionAcceleration : null,
      motion_duration_mode: motionDurationMode,
      color:
        value(row, "甘特图颜色", "color") ||
        laneColor,
      dependencies: Array.from(
        new Set([...dependencies, ...legacyStopAfter]),
      ),
      stop_after: [],
      can_parallel: !["否", "false", "0", "no"].includes(canParallelValue),
      locked_resources: splitRefs(
        value(row, "附加占用资源", "locked_resources"),
      ),
      dependency_delay_enabled: dependencyDelayEnabled,
      dependency_delay_seconds: dependencyDelayEnabled
        ? dependencyDelaySeconds
        : 0,
      manual_start: (() => {
        const raw = value(row, "手动开始时间(s)", "manual_start");
        if (!raw) return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
      })(),
      notes: value(row, "备注", "notes"),
    });
  });

  if (!tasks.length) throw new Error("CSV 中没有可导入的动作");
  return {
    ...base,
    id: uid("scenario"),
    name,
    description: `由 CSV 动作表导入：${name}`,
    tasks,
  };
}

