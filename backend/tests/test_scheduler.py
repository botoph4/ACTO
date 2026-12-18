import pytest

from app.demo import DEMO_SCENARIO
from app.models import Lane, LoopConfig, ManualStart, Scenario, Task
from app.scheduler import ScheduleValidationError, solve_schedule


def test_demo_schedule_is_parallel_and_has_critical_path():
    result = solve_schedule(DEMO_SCENARIO, time_limit_seconds=2)
    assert result.status in {"optimal", "feasible"}
    assert result.metrics.makespan > 0
    assert result.metrics.overlap_time > 0
    assert result.metrics.critical_task_count > 0
    assert len(result.scheduled_tasks) == len(DEMO_SCENARIO.tasks)


def test_precedence_and_lane_exclusivity():
    scenario = Scenario(
        id="small",
        name="small",
        lanes=[Lane(id="arm", name="Arm", short_name="A", color="#000000")],
        tasks=[
            Task(id="a", name="A", lane="arm", duration=2, color="#111111"),
            Task(
                id="b",
                name="B",
                lane="arm",
                duration=3,
                color="#222222",
                dependencies=["a"],
            ),
        ],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}
    assert by_id["b"].start >= by_id["a"].end
    assert result.metrics.makespan == 5


def test_global_non_parallel_task_cannot_overlap_other_lane():
    scenario = Scenario(
        id="exclusive",
        name="exclusive",
        lanes=[
            Lane(id="left", name="Left", short_name="L", color="#000000"),
            Lane(id="right", name="Right", short_name="R", color="#111111"),
        ],
        tasks=[
            Task(
                id="left_task",
                name="Left task",
                lane="left",
                duration=3,
                color="#111111",
                can_parallel=False,
            ),
            Task(id="right_task", name="Right task", lane="right", duration=2, color="#222222"),
        ],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}
    left = by_id["left_task"]
    right = by_id["right_task"]
    assert left.end <= right.start or right.end <= left.start
    assert result.metrics.makespan == 5


def test_mutex_tasks_cannot_overlap_across_lanes():
    scenario = Scenario(
        id="mutex",
        name="mutex",
        lanes=[
            Lane(id="left", name="Left", short_name="L", color="#000000"),
            Lane(id="right", name="Right", short_name="R", color="#111111"),
        ],
        tasks=[
            Task(
                id="task_a",
                name="Task A",
                lane="left",
                duration=2,
                color="#111111",
                mutex_task_ids=["task_b"],
            ),
            Task(
                id="task_b",
                name="Task B",
                lane="right",
                duration=2,
                color="#222222",
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}
    task_a = by_id["task_a"]
    task_b = by_id["task_b"]

    assert task_a.end <= task_b.start or task_b.end <= task_a.start
    assert result.metrics.makespan == 4


def test_mutex_rejects_unknown_task():
    scenario = Scenario(
        id="bad-mutex",
        name="bad-mutex",
        lanes=[Lane(id="arm", name="Arm", short_name="A", color="#000000")],
        tasks=[
            Task(
                id="task",
                name="Task",
                lane="arm",
                duration=1,
                color="#111111",
                mutex_task_ids=["missing"],
            ),
        ],
    )

    with pytest.raises(ScheduleValidationError) as error:
        solve_schedule(scenario, time_limit_seconds=1)

    assert error.value.diagnostics[0].title == "互斥动作引用失效"


def test_empty_scenario_has_zero_makespan():
    scenario = Scenario(
        id="empty",
        name="empty",
        lanes=[Lane(id="arm", name="Arm", short_name="A", color="#000000")],
        tasks=[],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    assert result.metrics.makespan == 0
    assert result.scheduled_tasks == []


def test_manual_start_is_fixed_in_solver():
    scenario = Scenario(
        id="manual",
        name="manual",
        lanes=[
            Lane(id="left", name="Left", short_name="L", color="#000000"),
            Lane(id="right", name="Right", short_name="R", color="#111111"),
        ],
        tasks=[
            Task(
                id="manual_task",
                name="Manual task",
                lane="left",
                duration=1.5,
                color="#111111",
                manual_start=4.2,
            ),
            Task(
                id="auto_task",
                name="Auto task",
                lane="right",
                duration=0.5,
                color="#222222",
            ),
        ],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}

    assert by_id["manual_task"].start == 4.2
    assert by_id["manual_task"].end == 5.7


def test_locked_resource_blocks_tasks_assigned_to_that_lane():
    scenario = Scenario(
        id="locked-resource",
        name="locked-resource",
        lanes=[
            Lane(id="left", name="Left", short_name="L", color="#000000"),
            Lane(id="right", name="Right", short_name="R", color="#111111"),
        ],
        tasks=[
            Task(
                id="right_task",
                name="Right task",
                lane="right",
                duration=5,
                color="#111111",
            ),
            Task(
                id="left_task",
                name="Left task",
                lane="left",
                duration=2,
                color="#222222",
                locked_resources=["right"],
            ),
        ],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}
    left = by_id["left_task"]
    right = by_id["right_task"]

    assert left.end <= right.start or right.end <= left.start
    assert result.metrics.makespan == 7
    lane_metrics = {
        metric.lane: metric for metric in result.metrics.lane_metrics
    }
    assert lane_metrics["right"].busy_time == 5
    assert lane_metrics["left"].busy_time == 2


def test_loop_start_waits_for_configured_release_task():
    scenario = Scenario(
        id="loop",
        name="loop",
        repeat_count=3,
        loop=LoopConfig(
            start_task_id="a",
            release_after_task_id="b",
        ),
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(id="a", name="Start", lane="arm", duration=1, color="#111111"),
            Task(
                id="b",
                name="Release",
                lane="arm",
                duration=2,
                color="#222222",
                dependencies=["a"],
            ),
        ],
    )
    result = solve_schedule(scenario, time_limit_seconds=1)
    first_cycle = [
        item for item in result.scheduled_tasks if item.iteration == 1
    ]
    second_start = next(
        item
        for item in result.scheduled_tasks
        if item.template_id == "a" and item.iteration == 2
    )
    first_release = next(
        item
        for item in first_cycle
        if item.template_id == "b"
    )

    assert first_release.end <= second_start.start
    assert len(result.scheduled_tasks) == 6
    assert result.repeat_count == 3
    assert result.metrics.makespan == 9


def test_manual_start_applies_to_first_repeated_cycle():
    scenario = Scenario(
        id="manual-repeat",
        name="manual-repeat",
        repeat_count=2,
        loop=LoopConfig(
            start_task_id="task",
            release_after_task_id="task",
        ),
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(
                id="task",
                name="Task",
                lane="arm",
                duration=2,
                color="#111111",
                manual_start=3,
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    instances = [
        item for item in result.scheduled_tasks if item.template_id == "task"
    ]
    first = next(item for item in instances if item.iteration == 1)
    second = next(item for item in instances if item.iteration == 2)

    assert first.start == 3
    assert second.start >= first.end
    assert result.metrics.makespan == 7


def test_manual_start_can_target_a_later_cycle():
    scenario = Scenario(
        id="manual-later-cycle",
        name="manual-later-cycle",
        repeat_count=2,
        loop=LoopConfig(
            start_task_id="task",
            release_after_task_id="task",
        ),
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(
                id="task",
                name="Task",
                lane="arm",
                duration=1,
                color="#111111",
                manual_starts=[ManualStart(iteration=2, start=4)],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_iteration = {
        item.iteration: item
        for item in result.scheduled_tasks
        if item.template_id == "task"
    }

    assert by_iteration[1].start == 0
    assert by_iteration[2].start == 4
    assert result.metrics.makespan == 5


def test_repeated_scenario_reports_missing_loop_start_and_end():
    scenario = Scenario(
        id="missing-loop",
        name="missing-loop",
        repeat_count=2,
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(id="task", name="Task", lane="arm", duration=1, color="#111111"),
        ],
    )

    with pytest.raises(ScheduleValidationError) as error:
        solve_schedule(scenario, time_limit_seconds=1)

    assert [item.title for item in error.value.diagnostics] == [
        "缺少循环开始",
        "缺少循环结束",
    ]


def test_repeated_scenario_reports_only_missing_loop_end():
    scenario = Scenario(
        id="missing-loop-end",
        name="missing-loop-end",
        repeat_count=2,
        loop=LoopConfig(
            start_task_id="task",
            release_after_task_id="",
        ),
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(id="task", name="Task", lane="arm", duration=1, color="#111111"),
        ],
    )

    with pytest.raises(ScheduleValidationError) as error:
        solve_schedule(scenario, time_limit_seconds=1)

    assert [item.title for item in error.value.diagnostics] == [
        "缺少循环结束",
    ]


def test_deleted_loop_boundaries_use_short_diagnostics():
    scenario = Scenario(
        id="stale-loop",
        name="stale-loop",
        repeat_count=2,
        loop=LoopConfig(
            start_task_id="deleted-start",
            release_after_task_id="deleted-end",
        ),
        lanes=[
            Lane(id="arm", name="Arm", short_name="A", color="#000000"),
        ],
        tasks=[
            Task(id="task", name="Task", lane="arm", duration=1, color="#111111"),
        ],
    )

    with pytest.raises(ScheduleValidationError) as error:
        solve_schedule(scenario, time_limit_seconds=1)

    assert [item.title for item in error.value.diagnostics] == [
        "缺少循环开始",
        "缺少循环结束",
    ]


def test_barrier_group_starts_together_and_waits_for_all_lanes():
    scenario = Scenario(
        id="barrier-cycle",
        name="barrier-cycle",
        repeat_count=2,
        loop=LoopConfig(
            start_task_id="a1",
            release_after_task_id="a2",
        ),
        barrier_lane_ids=["lane_a", "lane_b"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(id="a1", name="A1", lane="lane_a", duration=1, color="#111111"),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=2,
                color="#111111",
                dependencies=["a1"],
            ),
            Task(id="b1", name="B1", lane="lane_b", duration=1, color="#222222"),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                dependencies=["b1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=2)
    by_key = {
        (item.template_id, item.iteration): item
        for item in result.scheduled_tasks
    }

    assert by_key[("a1", 1)].start == by_key[("b1", 1)].start
    assert by_key[("a2", 1)].start == by_key[("b2", 1)].start == 1
    assert by_key[("b2", 1)].end == 2
    assert by_key[("a2", 1)].end == 3
    assert by_key[("a1", 2)].start == by_key[("b1", 2)].start
    first_cycle_end = max(
        item.end
        for item in result.scheduled_tasks
        if item.iteration == 1
    )
    assert by_key[("a1", 2)].start == first_cycle_end
    assert by_key[("b1", 2)].start == first_cycle_end


def test_barrier_preserves_conflicting_cross_lane_dependency():
    scenario = Scenario(
        id="barrier-overrides-chain",
        name="barrier-overrides-chain",
        barrier_lane_ids=["lane_a", "lane_b"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(id="a1", name="A1", lane="lane_a", duration=1, color="#111111"),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=1,
                color="#111111",
                dependencies=["a1"],
            ),
            Task(
                id="b1",
                name="B1",
                lane="lane_b",
                duration=2,
                color="#222222",
                dependencies=["a1"],
            ),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                dependencies=["b1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert by_id["a1"].start == 0
    assert by_id["b1"].start == 1
    assert by_id["a2"].start == 1
    assert by_id["b2"].start == 3
    assert result.metrics.makespan == 4


def test_barrier_preserves_prerequisite_from_unselected_lane():
    scenario = Scenario(
        id="barrier-external-prerequisite",
        name="barrier-external-prerequisite",
        barrier_lane_ids=["lane_a", "lane_b"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
            Lane(id="lane_c", name="C", short_name="C", color="#333333"),
        ],
        tasks=[
            Task(id="a1", name="A1", lane="lane_a", duration=1, color="#111111"),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=1,
                color="#111111",
                dependencies=["a1", "c1"],
            ),
            Task(id="b1", name="B1", lane="lane_b", duration=1, color="#222222"),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                dependencies=["b1"],
            ),
            Task(
                id="c1",
                name="C1",
                lane="lane_c",
                duration=1,
                color="#333333",
                dependencies=["a1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert by_id["a1"].start == by_id["b1"].start == 0
    assert by_id["c1"].start == 1
    assert by_id["a2"].start == by_id["b2"].start == 2
    assert result.metrics.makespan == 3


def test_barrier_skips_simultaneous_start_for_locked_resource_conflict():
    scenario = Scenario(
        id="barrier-resource-conflict",
        name="barrier-resource-conflict",
        barrier_lane_ids=["lane_a", "lane_b"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(id="a1", name="A1", lane="lane_a", duration=1, color="#111111"),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=1,
                color="#111111",
                dependencies=["a1"],
            ),
            Task(
                id="b1",
                name="B1",
                lane="lane_b",
                duration=1,
                color="#222222",
                locked_resources=["lane_a"],
            ),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                dependencies=["b1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert (
        by_id["a1"].end <= by_id["b1"].start
        or by_id["b1"].end <= by_id["a1"].start
    )
    assert by_id["a2"].start == by_id["b2"].start == 2
    assert result.metrics.makespan == 3


def test_barrier_skips_simultaneous_start_for_mutex_conflict():
    scenario = Scenario(
        id="barrier-mutex-conflict",
        name="barrier-mutex-conflict",
        barrier_lane_ids=["lane_a", "lane_b"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(id="a1", name="A1", lane="lane_a", duration=1, color="#111111"),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=1,
                color="#111111",
                dependencies=["a1"],
            ),
            Task(id="b1", name="B1", lane="lane_b", duration=1, color="#222222"),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                dependencies=["b1"],
                mutex_task_ids=["a2"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert by_id["a1"].start == by_id["b1"].start == 0
    assert (
        by_id["a2"].end <= by_id["b2"].start
        or by_id["b2"].end <= by_id["a2"].start
    )
    assert result.metrics.makespan == 3


def test_barrier_categories_synchronize_matching_actions():
    scenario = Scenario(
        id="category-barrier",
        name="category-barrier",
        barrier_categories=["视觉识别", "机器人运动"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(
                id="a1",
                name="A1",
                lane="lane_a",
                duration=1,
                color="#111111",
                category="视觉识别",
            ),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=2,
                color="#111111",
                category="视觉识别",
                dependencies=["a1"],
            ),
            Task(
                id="b1",
                name="B1",
                lane="lane_b",
                duration=1,
                color="#222222",
                category="机器人运动",
            ),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                category="机器人运动",
                dependencies=["b1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert by_id["a1"].start == by_id["b1"].start == 0
    assert by_id["a2"].start == by_id["b2"].start == 1
    assert result.metrics.makespan == 3


def test_barrier_combines_execution_unit_and_category_members():
    scenario = Scenario(
        id="mixed-barrier",
        name="mixed-barrier",
        barrier_lane_ids=["lane_a"],
        barrier_categories=["视觉识别"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
            Lane(id="lane_b", name="B", short_name="B", color="#222222"),
        ],
        tasks=[
            Task(
                id="a1",
                name="A1",
                lane="lane_a",
                duration=1,
                color="#111111",
            ),
            Task(
                id="a2",
                name="A2",
                lane="lane_a",
                duration=1,
                color="#111111",
                dependencies=["a1"],
            ),
            Task(
                id="b1",
                name="B1",
                lane="lane_b",
                duration=1,
                color="#222222",
                category="视觉识别",
            ),
            Task(
                id="b2",
                name="B2",
                lane="lane_b",
                duration=1,
                color="#222222",
                category="视觉识别",
                dependencies=["b1"],
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.template_id: item for item in result.scheduled_tasks}

    assert by_id["a1"].start == by_id["b1"].start == 0
    assert by_id["a2"].start == by_id["b2"].start == 1
    assert result.metrics.makespan == 2


def test_single_lane_barrier_selection_has_no_effect():
    scenario = Scenario(
        id="single-barrier",
        name="single-barrier",
        barrier_lane_ids=["lane"],
        lanes=[
            Lane(id="lane", name="Lane", short_name="L", color="#111111"),
        ],
        tasks=[
            Task(id="task", name="Task", lane="lane", duration=1, color="#111111"),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)

    assert result.scheduled_tasks[0].start == 0
    assert result.scheduled_tasks[0].end == 1


def test_barrier_rejects_unknown_lane():
    scenario = Scenario(
        id="bad-barrier",
        name="bad-barrier",
        barrier_lane_ids=["lane_a", "missing"],
        lanes=[
            Lane(id="lane_a", name="A", short_name="A", color="#111111"),
        ],
        tasks=[
            Task(id="task", name="Task", lane="lane_a", duration=1, color="#111111"),
        ],
    )

    with pytest.raises(ScheduleValidationError) as error:
        solve_schedule(scenario, time_limit_seconds=1)

    assert error.value.diagnostics[0].title == "同步屏障执行单元不存在"


def test_legacy_stop_after_is_merged_into_dependencies():
    task = Task(
        id="merged",
        name="Merged",
        lane="arm",
        duration=1,
        color="#111111",
        dependencies=["dependency"],
        stop_after=["stop"],
    )

    assert task.dependencies == ["dependency", "stop"]
    assert task.stop_after == []


def test_dependency_delay_adds_wait_after_last_dependency():
    scenario = Scenario(
        id="delay",
        name="delay",
        lanes=[
            Lane(id="left", name="Left", short_name="L", color="#000000"),
            Lane(id="right", name="Right", short_name="R", color="#111111"),
        ],
        tasks=[
            Task(
                id="first",
                name="First",
                lane="left",
                duration=1,
                color="#222222",
            ),
            Task(
                id="second",
                name="Second",
                lane="right",
                duration=2,
                color="#333333",
                dependencies=["first"],
                dependency_delay_enabled=True,
                dependency_delay_seconds=2,
            ),
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)
    by_id = {item.id: item for item in result.scheduled_tasks}

    assert by_id["second"].start >= by_id["first"].end + 2 - 1e-6
    assert abs(result.metrics.makespan - 5) < 1e-6


def test_dependency_delay_does_not_apply_without_dependencies():
    scenario = Scenario(
        id="delay-no-dependency",
        name="delay-no-dependency",
        lanes=[Lane(id="arm", name="Arm", short_name="A", color="#000000")],
        tasks=[
            Task(
                id="only",
                name="Only",
                lane="arm",
                duration=1,
                color="#222222",
                dependency_delay_enabled=True,
                dependency_delay_seconds=5,
            )
        ],
    )

    result = solve_schedule(scenario, time_limit_seconds=1)

    assert abs(result.metrics.makespan - 1) < 1e-6
