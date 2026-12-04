export function foldSearch(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .toLowerCase();
}
export const searchText = {
  en: {
    title: "Search workspace",
    placeholder: "Search projects, tasks, people and labels…",
    hint: "Type at least 2 characters. Up to 30 results; narrow your search for more specific matches.",
    loading: "Searching…",
    empty: "No accessible results.",
    error: "Search is unavailable. Please try again.",
    close: "Close",
    retry: "Retry",
    projects: "Projects",
    tasks: "Tasks",
    subtasks: "Subtasks",
    members: "Members",
    labels: "Labels",
  },
  vi: {
    title: "Tìm trong không gian",
    placeholder: "Tìm dự án, công việc, thành viên và nhãn…",
    hint: "Nhập ít nhất 2 ký tự. Tối đa 30 kết quả; thêm từ khóa để tìm cụ thể hơn.",
    loading: "Đang tìm…",
    empty: "Không có kết quả trong phạm vi truy cập.",
    error: "Không tìm kiếm được. Hãy thử lại.",
    close: "Đóng",
    retry: "Thử lại",
    projects: "Dự án",
    tasks: "Công việc",
    subtasks: "Công việc con",
    members: "Thành viên",
    labels: "Nhãn",
  },
};
