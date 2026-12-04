export type Analytics = {
  dependencyConflicts: number;
  remaining: number;
  milestoneCount: number;
  completedMilestones: number;
  milestones: {
    id: string;
    name: string;
    projectId: string;
    completedAt: string | null;
    dueAt: string | null;
  }[];
  projects: number;
  activeProjects: number;
  completedProjects: number;
  archivedProjects: number;
  tasks: number;
  completed: number;
  inProgress: number;
  overdue: number;
  upcoming: number;
  completionRate: number;
  onTimeRate: number | null;
  estimatedMinutes: number | null;
  missingEstimates: number;
  status: { name: string; count: number }[];
  priority: { name: string; count: number }[];
  trends: { day: string; count: number }[];
  progress: {
    id: string;
    name: string;
    total: number;
    completed: number;
    overdue: number;
    blocked: number;
    completionRate: number;
    health: string;
  }[];
  deadlines: { id: string; title: string; projectId: string; dueAt: string }[];
  activity: { id: string; action: string; createdAt: string }[];
  asOf: string;
};

export function reportingRange(preset: string, now = new Date()) {
  const today = new Date(
    new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10) +
      "T00:00:00Z",
  );
  const from = new Date(today),
    to = new Date(today);
  if (preset === "week") {
    from.setUTCDate(from.getUTCDate() - ((from.getUTCDay() + 6) % 7));
    to.setTime(from.getTime() + 6 * 86400000);
  } else if (preset === "month") {
    from.setUTCDate(1);
    to.setUTCMonth(to.getUTCMonth() + 1, 0);
  }
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

export const analyticsText = {
  en: {
    workload: "Team workload",
    allocated: "Allocated task units",
    capacity: "Capacity (minutes/week)",
    save: "Save capacity",
    heatmap: "Scheduled active tasks by due date",
    memberPrev: "Previous",
    memberNext: "Next",
    workloadNote:
      "Task counts may overlap between members; allocated task units and estimated effort are divided equally across all assignees. Missing effort is not zero. Capacity is prorated by calendar days and requires a date range. Unscheduled tasks are excluded from the heatmap (next 28 days by default). Workload is not a productivity score. Project details show up to 50 projects per member.",
    unknown: "Insufficient data",
    incomplete: "Missing estimates",
    over: "Over capacity",
    within: "Within capacity",
    analytics: "Analytics",
    milestones: "Milestones",
    dependencyConflicts: "Dependency conflicts",
    remaining: "Remaining tasks",
    title: "Workspace overview",
    all: "All",
    project: "Project",
    assignee: "Assignee",
    status: "Status",
    priority: "Priority",
    period: "Period",
    today: "Today",
    week: "This week",
    month: "This month",
    custom: "Custom range",
    from: "From",
    to: "To",
    apply: "Apply",
    reset: "Reset",
    archived: "Archived projects",
    exclude: "Exclude",
    include: "Include",
    only: "Only archived",
    projects: "Projects",
    activeProjects: "Active projects",
    completedProjects: "Completed projects",
    tasks: "Tasks",
    completed: "Completed tasks",
    inProgress: "In progress",
    overdue: "Overdue",
    upcoming: "Due today or next 7 days",
    rate: "Completion rate",
    onTime: "On-time completion",
    effort: "Estimated minutes",
    missing: "Tasks without estimates",
    distribution: "Task status",
    priorities: "Task priority",
    trends: "Completion dates",
    progress: "Project progress",
    health: "Health",
    deadlines: "Upcoming deadlines",
    recent: "Recent activity",
    empty: "No data matches these filters.",
    unavailable: "Not available",
    loading: "Loading analytics…",
    error: "Unable to load analytics.",
    denied: "You no longer have access to this workspace.",
    retry: "Retry",
    table: "View chart data",
    previous: "Previous projects",
    next: "Next projects",
    basis:
      "Date filters select tasks by due date (Vietnam time). Project counts use project and archive filters. Subtasks count as tasks. Missing estimates are excluded from effort totals. Project details show the first 50 projects by name.",
    history:
      "Current completed tasks grouped by their persisted completion date; reopened tasks are excluded. This is not a historical burndown.",
    "on-track": "On track",
    "at-risk": "At risk: overdue tasks",
    blocked: "Blocked tasks",
    "no-data": "No tasks",
  },
  vi: {
    workload: "Khối lượng nhóm",
    allocated: "Đơn vị công việc phân bổ",
    capacity: "Năng lực (phút/tuần)",
    save: "Lưu năng lực",
    heatmap: "Công việc chưa hoàn thành theo ngày đến hạn",
    memberPrev: "Trước",
    memberNext: "Tiếp",
    workloadNote:
      "Số công việc có thể trùng giữa các thành viên; đơn vị công việc và effort được chia đều cho tất cả người phụ trách. Chưa ước tính không có nghĩa là 0. Năng lực phân bổ theo số ngày lịch và cần khoảng thời gian. Heatmap không tính việc chưa có hạn (mặc định 28 ngày tới). Khối lượng không phải điểm năng suất. Chi tiết tối đa 50 dự án mỗi người.",
    unknown: "Chưa đủ dữ liệu",
    incomplete: "Thiếu ước tính",
    over: "Vượt năng lực",
    within: "Trong năng lực",
    analytics: "Phân tích",
    milestones: "Mốc tiến độ",
    dependencyConflicts: "Xung đột phụ thuộc",
    remaining: "Công việc còn lại",
    title: "Tổng quan không gian",
    all: "Tất cả",
    project: "Dự án",
    assignee: "Người phụ trách",
    status: "Trạng thái",
    priority: "Ưu tiên",
    period: "Khoảng thời gian",
    today: "Hôm nay",
    week: "Tuần này",
    month: "Tháng này",
    custom: "Tùy chọn",
    from: "Từ ngày",
    to: "Đến ngày",
    apply: "Áp dụng",
    reset: "Đặt lại",
    archived: "Dự án lưu trữ",
    exclude: "Loại trừ",
    include: "Bao gồm",
    only: "Chỉ dự án lưu trữ",
    projects: "Dự án",
    activeProjects: "Dự án đang hoạt động",
    completedProjects: "Dự án hoàn thành",
    tasks: "Công việc",
    completed: "Công việc hoàn thành",
    inProgress: "Đang thực hiện",
    overdue: "Quá hạn",
    upcoming: "Đến hạn hôm nay hoặc 7 ngày tới",
    rate: "Tỷ lệ hoàn thành",
    onTime: "Hoàn thành đúng hạn",
    effort: "Số phút ước tính",
    missing: "Công việc chưa ước tính",
    distribution: "Trạng thái công việc",
    priorities: "Độ ưu tiên",
    trends: "Ngày hoàn thành",
    progress: "Tiến độ dự án",
    health: "Tình trạng",
    deadlines: "Sắp đến hạn",
    recent: "Hoạt động gần đây",
    empty: "Không có dữ liệu khớp bộ lọc.",
    unavailable: "Chưa có dữ liệu",
    loading: "Đang tải phân tích…",
    error: "Không tải được phân tích.",
    denied: "Bạn không còn quyền truy cập không gian này.",
    retry: "Thử lại",
    table: "Xem dữ liệu biểu đồ",
    previous: "Dự án trước",
    next: "Dự án tiếp theo",
    basis:
      "Lọc thời gian theo hạn công việc (giờ Việt Nam). Số dự án theo bộ lọc dự án và lưu trữ. Công việc con được tính riêng. Tổng ước tính không bao gồm công việc chưa ước tính. Chi tiết hiển thị 50 dự án đầu theo tên.",
    history:
      "Công việc hiện đang hoàn thành, nhóm theo thời điểm hoàn thành đã lưu; không tính công việc đã mở lại. Đây không phải lịch sử burndown.",
    "on-track": "Đúng tiến độ",
    "at-risk": "Có công việc quá hạn",
    blocked: "Có công việc bị chặn",
    "no-data": "Chưa có công việc",
  },
};
