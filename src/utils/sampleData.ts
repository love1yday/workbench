import type {
  AttachmentItem,
  ProjectTag,
  RecurringRule,
  TodoItem,
  WeeklyGoal,
  WorkbenchData,
} from '../types'
import { addDays, getRolloverSourceDates, getTodayStr, getWeekStart, isWorkday } from './dates'
import { putCachedFile } from './fileCache'

export const SAMPLE_DOC_ID = 'att_sample_design_md'

const SAMPLE_DOC_CONTENT = `# 下月版本技术方案（示例文档）

## 1. 背景与目标
- 将核心检索链路 P95 延迟从 \`185ms\` 压降至 \`120ms\` 以内。
- 保障灰度期间可随时按租户一键回滚。

## 2. 关键改造点
1. 冷启动阶段增加热点键异步预热队列。
2. 序列化层切换为零拷贝结构，消除重复反序列化开销。
3. 增加熔断与降级阈值监控告警。

> 注：这是一份随示例数据生成的本地文档，可在「文件资料库」直接预览、下载或一键清空。
`

export async function seedSampleAttachmentBlobs(): Promise<void> {
  const blob = new Blob([SAMPLE_DOC_CONTENT], { type: 'text/markdown;charset=utf-8' })
  await putCachedFile(SAMPLE_DOC_ID, blob)
}

/**
 * Generates realistic Chinese sample data anchored to today so users can
 * immediately inspect trends, heatmaps, rollover prompts, file previews, and weekly reports.
 */
export function createSampleData(): WorkbenchData {
  const today = getTodayStr()
  const thisWeek = getWeekStart(today)
  const lastWeek = addDays(thisWeek, -7)
  const twoWeeksAgo = addDays(thisWeek, -14)
  const nowIso = new Date().toISOString()

  const projects: ProjectTag[] = [
    { id: 'proj_core', name: '核心研发', color: 'blue' },
    { id: 'proj_plan', name: '规划与方案', color: 'emerald' },
    { id: 'proj_team', name: '团队协作', color: 'amber' },
    { id: 'proj_doc', name: '技术沉淀', color: 'teal' },
  ]

  const attachments: AttachmentItem[] = [
    {
      id: SAMPLE_DOC_ID,
      kind: 'file',
      name: '下月版本技术方案-初稿.md',
      mimeType: 'text/markdown',
      size: new TextEncoder().encode(SAMPLE_DOC_CONTENT).byteLength,
      category: 'text',
      date: today,
      projectId: 'proj_plan',
      notes: '示例本地暂存文档，配置私有仓库 Token 后将自动同步到 workbench-data。',
      syncStatus: 'local_only',
      createdAt: nowIso,
    },
    {
      id: 'att_sample_link',
      kind: 'link',
      name: '线上性能压测基线看板（外链示例）',
      mimeType: 'text/uri-list',
      size: 0,
      category: 'link',
      date: today,
      projectId: 'proj_core',
      notes: '超大文件或外部在线文档可直接通过网盘/外链挂载。',
      externalUrl: 'https://github.com/love1yday/workbench',
      syncStatus: 'synced',
      createdAt: nowIso,
    },
  ]

  const weeklyGoals: WeeklyGoal[] = [
    {
      id: 'goal_w0_1',
      weekStart: thisWeek,
      title: '完成检索模块性能优化并上线灰度验证',
      description: '将 P95 响应延迟压降 30% 以上，并补充完整基准测试报告。',
      priority: 'high',
      projectId: 'proj_core',
      progressMode: 'auto',
      manualProgress: 0,
      milestones: [],
      attachmentIds: ['att_sample_link'],
      createdAt: nowIso,
    },
    {
      id: 'goal_w0_2',
      weekStart: thisWeek,
      title: '输出下月版本技术方案并完成评审',
      description: '覆盖核心接口契约、存储迁移方案与风险回滚预案。',
      priority: 'high',
      projectId: 'proj_plan',
      progressMode: 'manual',
      manualProgress: 67,
      milestones: [
        { id: 'ms_1', title: '梳理核心痛点与需求边界', done: true },
        { id: 'ms_2', title: '完成架构设计与数据流初稿', done: true },
        { id: 'ms_3', title: '组织团队评审并同步排期', done: false },
      ],
      attachmentIds: [SAMPLE_DOC_ID],
      createdAt: nowIso,
    },
    {
      id: 'goal_w0_3',
      weekStart: thisWeek,
      title: '清理历史遗留单测并补齐关键链路监控',
      description: '确保核心构建零 flaky 用例，关键告警接入通知。',
      priority: 'medium',
      projectId: 'proj_doc',
      progressMode: 'manual',
      manualProgress: 50,
      milestones: [],
      attachmentIds: [],
      createdAt: nowIso,
    },
    {
      id: 'goal_w1_1',
      weekStart: lastWeek,
      title: '重构数据清洗管道并缩短批处理耗时',
      description: '批处理窗口从 42 分钟缩减至 15 分钟以内。',
      priority: 'high',
      projectId: 'proj_core',
      progressMode: 'manual',
      manualProgress: 100,
      milestones: [
        { id: 'ms_l1', title: '切换并行分片策略', done: true },
        { id: 'ms_l2', title: '全量回归校验一致性', done: true },
      ],
      attachmentIds: [],
      createdAt: nowIso,
    },
    {
      id: 'goal_w1_2',
      weekStart: lastWeek,
      title: '整理季度复盘材料与核心指标看板',
      description: '汇总交付节奏与线上稳定性指标。',
      priority: 'medium',
      projectId: 'proj_team',
      progressMode: 'manual',
      manualProgress: 80,
      milestones: [],
      attachmentIds: [],
      createdAt: nowIso,
    },
  ]

  const prevWorkday = isWorkday(today)
    ? getRolloverSourceDates(today)[0]
    : addDays(thisWeek, 4)
  const prevInThisWeek = prevWorkday >= thisWeek

  const todos: TodoItem[] = [
    // Today
    {
      id: 'todo_today_1',
      date: today,
      title: '定位索引缓存命中率波动原因并提交优化 PR',
      status: 'in_progress',
      priority: 'high',
      projectId: 'proj_core',
      weeklyGoalId: 'goal_w0_1',
      notes: '重点对比冷启动前后 LRU 淘汰比例，确认批量预热逻辑是否生效。',
      subtasks: [
        { id: 'sub_1', title: '拉取昨日线上慢查询 Top 20 日志', done: true },
        { id: 'sub_2', title: '本地压测验证新缓存淘汰阈值', done: true },
        { id: 'sub_3', title: '补充单测并发起代码评审', done: false },
      ],
      attachmentIds: ['att_sample_link'],
      order: 0,
      createdAt: nowIso,
    },
    {
      id: 'todo_today_2',
      date: today,
      title: '完善下月方案文档的回滚与降级章节',
      status: 'todo',
      priority: 'high',
      projectId: 'proj_plan',
      weeklyGoalId: 'goal_w0_2',
      notes: '重点补齐灰度开关设计与异常熔断阈值。',
      subtasks: [],
      attachmentIds: [SAMPLE_DOC_ID],
      order: 1,
      createdAt: nowIso,
    },
    {
      id: 'todo_today_3',
      date: today,
      title: 'Review 同事提交的配置校验 PR #142',
      status: 'done',
      priority: 'medium',
      projectId: 'proj_team',
      notes: '已提出 2 条边界空值处理建议，其余逻辑清晰。',
      subtasks: [],
      attachmentIds: [],
      order: 2,
      createdAt: nowIso,
      completedAt: nowIso,
    },
    {
      id: 'todo_today_4',
      date: today,
      title: '整理本周关键接口指标并更新仪表板阈值',
      status: 'todo',
      priority: 'low',
      projectId: 'proj_doc',
      weeklyGoalId: 'goal_w0_3',
      notes: '',
      subtasks: [],
      attachmentIds: [],
      order: 3,
      createdAt: nowIso,
    },
    // Previous workday (includes 1 unfinished item to demonstrate gentle rollover)
    {
      id: 'todo_prev_1',
      date: prevWorkday,
      title: '完成查询链路火焰图采样与瓶颈归因',
      status: 'done',
      priority: 'high',
      projectId: 'proj_core',
      weeklyGoalId: prevInThisWeek ? 'goal_w0_1' : undefined,
      notes: '确认 41% 耗时集中在重复反序列化。',
      subtasks: [],
      attachmentIds: [],
      order: 0,
      createdAt: nowIso,
      completedAt: nowIso,
    },
    {
      id: 'todo_prev_2',
      date: prevWorkday,
      title: '同步设计评审结论并确认联调时间表',
      status: 'done',
      priority: 'medium',
      projectId: 'proj_team',
      notes: '',
      subtasks: [],
      attachmentIds: [],
      order: 1,
      createdAt: nowIso,
      completedAt: nowIso,
    },
    {
      id: 'todo_prev_3',
      date: prevWorkday,
      title: '补齐批量导入接口的异常重试单测',
      status: 'todo',
      priority: 'medium',
      projectId: 'proj_doc',
      weeklyGoalId: prevInThisWeek ? 'goal_w0_3' : undefined,
      notes: '昨日会议拉长未及收尾，可一键顺延至今日。',
      subtasks: [],
      attachmentIds: [],
      order: 2,
      createdAt: nowIso,
    },
  ]

  const historyTemplates: Array<{
    title: string
    projectId: string
    priority: TodoItem['priority']
  }> = [
    { title: '推进核心服务内存占用排查', projectId: 'proj_core', priority: 'high' },
    { title: '输出接口契约变更说明文档', projectId: 'proj_plan', priority: 'medium' },
    { title: '参与研发例会并对齐本周优先级', projectId: 'proj_team', priority: 'medium' },
    { title: '修复集成测试偶发超时问题', projectId: 'proj_core', priority: 'high' },
    { title: '归档线上发布检查清单', projectId: 'proj_doc', priority: 'low' },
  ]

  let cursor = twoWeeksAgo
  let idx = 0
  while (cursor < prevWorkday) {
    if (isWorkday(cursor) && cursor !== today) {
      const count = 3 + (idx % 3)
      const doneCount = Math.max(2, count - (idx % 3 === 0 ? 1 : 0))
      for (let k = 0; k < count; k++) {
        const tpl = historyTemplates[(idx + k) % historyTemplates.length]
        const isDone = k < doneCount
        const inThisWeek = cursor >= thisWeek
        todos.push({
          id: `todo_hist_${cursor}_${k}`,
          date: cursor,
          title: tpl.title,
          status: isDone ? 'done' : 'todo',
          priority: tpl.priority,
          projectId: tpl.projectId,
          weeklyGoalId: inThisWeek && k === 0 ? 'goal_w0_1' : undefined,
          notes: '',
          subtasks: [],
          attachmentIds: [],
          order: k,
          createdAt: nowIso,
          completedAt: isDone ? nowIso : undefined,
        })
      }
      idx++
    }
    cursor = addDays(cursor, 1)
  }

  const recurringRules: RecurringRule[] = [
    {
      id: 'rec_standup',
      title: '确认当日核心 3 件事并同步晨会进展',
      priority: 'medium',
      projectId: 'proj_team',
      notes: '控制核心待办不超过 5 条，优先推进高优目标项。',
      frequency: 'workdays',
      paused: false,
      skippedDates: [],
      materializedDates: [today],
      startDate: today,
      createdAt: nowIso,
    },
    {
      id: 'rec_weekly_report',
      title: '整理本周复盘并发送周报',
      priority: 'high',
      projectId: 'proj_team',
      notes: '可直接在「每周目标与复盘」页一键生成 Markdown 周报。',
      frequency: 'weekly',
      weekdays: [5],
      paused: false,
      skippedDates: [],
      materializedDates: [],
      startDate: today,
      createdAt: nowIso,
    },
    {
      id: 'rec_monthly_audit',
      title: '月初核查依赖更新与关键监控告警规则',
      priority: 'low',
      projectId: 'proj_doc',
      notes: '',
      frequency: 'monthly',
      monthDay: 1,
      paused: false,
      skippedDates: [],
      materializedDates: [],
      startDate: today,
      createdAt: nowIso,
    },
  ]

  return {
    schemaVersion: 1,
    updatedAt: nowIso,
    projects,
    todos,
    weeklyGoals,
    dailyNotes: {
      [today]: {
        date: today,
        content: [
          '### 今日要点',
          '- 缓存预热在冷启动阶段命中率从 `62%` 提升到 `89%`，下一步验证高峰期内存水位。',
          '- 下午 15:00 和团队确认下月方案的接口字段兼容性，参考文档：[下月版本技术方案-初稿.md](wb-file://' +
            SAMPLE_DOC_ID +
            ')。',
          '',
          '> 提示：直接在编辑器里 `Ctrl+V` 即可粘贴截图上传并自动嵌入预览。',
        ].join('\n'),
        updatedAt: nowIso,
      },
    },
    weeklyRetros: {
      [thisWeek]: {
        weekStart: thisWeek,
        highlights: '- 检索链路核心瓶颈已定位，验证原型延迟下降约 34%\n- 下月版本技术方案初稿提前完成',
        blockers: '- 周中临时插入两场跨组排期沟通，压缩了补单测的连续编码时间',
        nextWeekFocus: '- 完成灰度放量与稳定性观察\n- 启动下月核心模块开发',
        updatedAt: nowIso,
      },
    },
    recurringRules,
    attachments,
    dismissedRolloverDates: [],
    compressImages: false,
  }
}
