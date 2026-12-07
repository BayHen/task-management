export type ProfileFields = {
  jobTitle: string;
  department: string;
  biography: string;
  location: string;
  phone: string;
  website: string;
  availability: "AVAILABLE" | "BUSY" | "AWAY" | "DND" | "OFFLINE";
  statusMessage: string;
  statusExpiresAt: string | null;
  shareBiography: boolean;
  shareLocation: boolean;
  shareProfessional: boolean;
  shareContact: boolean;
};
export type AccountPreferences = {
  locale: "vi" | "en";
  timezone: string;
  theme: "light" | "dark" | "system";
  dateFormat: string;
  timeFormat: string;
  firstDayOfWeek: string;
};
export type AccountProfile = {
  id: string;
  name: string;
  email: string;
  avatarVersion: string | null;
  profile: ProfileFields;
  preferences: AccountPreferences;
  preferencesSaved: boolean;
  hasPassword: boolean;
  providers: string[];
};
export function recentWorkGroup(
  at: string,
  preferences: AccountPreferences,
  now = new Date(),
) {
  const dayKey = (date: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: preferences.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  const today = new Date(`${dayKey(now)}T12:00:00Z`);
  const day = new Date(`${dayKey(new Date(at))}T12:00:00Z`);
  const gap = Math.round((today.getTime() - day.getTime()) / 86400000);
  const weekday =
    preferences.firstDayOfWeek === "sunday"
      ? today.getUTCDay()
      : (today.getUTCDay() + 6) % 7;
  return gap <= 0
    ? "today"
    : gap === 1
      ? "yesterday"
      : gap <= weekday
        ? "week"
        : "earlier";
}
export function formatProfileDate(
  at: string,
  preferences: AccountPreferences,
  withTime = false,
) {
  const date = new Date(at);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: preferences.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const dateText =
    preferences.dateFormat === "YYYY-MM-DD"
      ? `${value("year")}-${value("month")}-${value("day")}`
      : preferences.dateFormat === "MM/DD/YYYY"
        ? `${value("month")}/${value("day")}/${value("year")}`
        : `${value("day")}/${value("month")}/${value("year")}`;
  return withTime
    ? `${dateText} ${new Intl.DateTimeFormat(preferences.locale, { timeZone: preferences.timezone, hour: "2-digit", minute: "2-digit", hour12: preferences.timeFormat === "12" }).format(date)}`
    : dateText;
}
export const profileText = {
  en: {
    profile: "My Profile",
    settings: "Account Settings",
    preferences: "Preferences",
    appearance: "Appearance",
    security: "Security",
    overview: "Overview",
    recent: "Recent Work",
    tasks: "Assigned Tasks",
    projects: "Projects",
    activity: "Activity",
    edit: "Edit Profile",
    name: "Display name",
    jobTitle: "Job title",
    department: "Department",
    biography: "Biography",
    location: "Location",
    phone: "Phone number",
    website: "Website",
    availability: "Availability",
    statusMessage: "Status message",
    statusExpiresAt: "Status expiration",
    shareBiography: "Share biography with workspace members",
    shareLocation: "Share location with workspace members",
    shareProfessional: "Share professional details with workspace members",
    shareContact: "Share phone number with workspace members",
    completion: "Optional profile details",
    saved: "Changes saved",
    unsaved: "You have unsaved changes",
    avatar: "Profile photo",
    upload: "Choose image or drop it here",
    remove: "Remove photo",
    zoom: "Zoom",
    horizontal: "Horizontal position",
    vertical: "Vertical position",
    imageError: "Choose a valid JPEG, PNG or WebP image under 5 MB",
    currentPassword: "Current password",
    newPassword: "New password",
    changePassword: "Change password",
    sessions: "Active sessions",
    currentSession: "Current session",
    revoke: "Revoke",
    revokeOthers: "Sign out other devices",
    oauth:
      "This account uses an authentication provider. Manage your password with that provider.",
    timezone: "Timezone",
    locale: "Language",
    theme: "Theme",
    dateFormat: "Date format",
    timeFormat: "Time format",
    firstDayOfWeek: "First day of week",
    light: "Light",
    dark: "Dark",
    system: "System",
    monday: "Monday",
    sunday: "Sunday",
    notifications: "Notification preferences",
    inApp: "In-app notifications",
    email: "Email notifications",
    unavailable: "Provider unavailable",
    all: "All",
    viewed: "Viewed",
    edited: "Edited",
    created: "Created",
    completed: "Completed",
    clear: "Clear viewed history",
    today: "Today",
    yesterday: "Yesterday",
    week: "This week",
    earlier: "Earlier",
    assigned: "Assigned",
    dueToday: "Due today",
    upcoming: "Upcoming",
    inProgress: "In progress",
    overdue: "Overdue",
    completionRate: "Completion rate",
    onTimeRate: "On-time completion",
    range: "Date range",
    statisticsNote:
      "Counts include currently assigned accessible tasks. On-time rate includes completed tasks with deadlines in the selected period.",
    AVAILABLE: "Available",
    BUSY: "Busy",
    AWAY: "Away",
    DND: "Do Not Disturb",
    OFFLINE: "Offline",
  },
  vi: {
    profile: "Hồ sơ của tôi",
    settings: "Cài đặt tài khoản",
    preferences: "Tùy chọn",
    appearance: "Giao diện",
    security: "Bảo mật",
    overview: "Tổng quan",
    recent: "Công việc gần đây",
    tasks: "Việc được giao",
    projects: "Dự án",
    activity: "Hoạt động",
    edit: "Sửa hồ sơ",
    name: "Tên hiển thị",
    jobTitle: "Chức danh",
    department: "Phòng ban",
    biography: "Giới thiệu",
    location: "Địa điểm",
    phone: "Số điện thoại",
    website: "Website",
    availability: "Trạng thái",
    statusMessage: "Thông điệp trạng thái",
    statusExpiresAt: "Thời hạn trạng thái",
    shareBiography: "Chia sẻ giới thiệu với thành viên workspace",
    shareLocation: "Chia sẻ địa điểm với thành viên workspace",
    shareProfessional: "Chia sẻ thông tin nghề nghiệp với thành viên workspace",
    shareContact: "Chia sẻ số điện thoại với thành viên workspace",
    completion: "Thông tin hồ sơ tùy chọn",
    saved: "Đã lưu thay đổi",
    unsaved: "Bạn có thay đổi chưa lưu",
    avatar: "Ảnh hồ sơ",
    upload: "Chọn ảnh hoặc kéo thả vào đây",
    remove: "Xóa ảnh",
    zoom: "Thu phóng",
    horizontal: "Vị trí ngang",
    vertical: "Vị trí dọc",
    imageError: "Chọn ảnh JPEG, PNG hoặc WebP hợp lệ dưới 5 MB",
    currentPassword: "Mật khẩu hiện tại",
    newPassword: "Mật khẩu mới",
    changePassword: "Đổi mật khẩu",
    sessions: "Phiên đang hoạt động",
    currentSession: "Phiên hiện tại",
    revoke: "Thu hồi",
    revokeOthers: "Đăng xuất thiết bị khác",
    oauth:
      "Tài khoản dùng nhà cung cấp xác thực. Quản lý mật khẩu tại nhà cung cấp đó.",
    timezone: "Múi giờ",
    locale: "Ngôn ngữ",
    theme: "Giao diện",
    dateFormat: "Định dạng ngày",
    timeFormat: "Định dạng giờ",
    firstDayOfWeek: "Ngày đầu tuần",
    light: "Sáng",
    dark: "Tối",
    system: "Hệ thống",
    monday: "Thứ hai",
    sunday: "Chủ nhật",
    notifications: "Tùy chọn thông báo",
    inApp: "Thông báo trong ứng dụng",
    email: "Thông báo email",
    unavailable: "Nhà cung cấp chưa khả dụng",
    all: "Tất cả",
    viewed: "Đã xem",
    edited: "Đã sửa",
    created: "Đã tạo",
    completed: "Hoàn thành",
    clear: "Xóa lịch sử xem",
    today: "Hôm nay",
    yesterday: "Hôm qua",
    week: "Tuần này",
    earlier: "Trước đó",
    assigned: "Được giao",
    dueToday: "Đến hạn hôm nay",
    upcoming: "Sắp tới",
    inProgress: "Đang làm",
    overdue: "Quá hạn",
    completionRate: "Tỷ lệ hoàn thành",
    onTimeRate: "Hoàn thành đúng hạn",
    range: "Khoảng thời gian",
    statisticsNote:
      "Số liệu tính trên việc hiện được giao và có quyền truy cập. Tỷ lệ đúng hạn tính trên việc có hạn chót hoàn thành trong khoảng đã chọn.",
    AVAILABLE: "Sẵn sàng",
    BUSY: "Bận",
    AWAY: "Vắng mặt",
    DND: "Không làm phiền",
    OFFLINE: "Ngoại tuyến",
  },
};
