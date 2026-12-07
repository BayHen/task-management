import { Env } from "./config";
import { preferenceInput } from "./profile-input";
import { Mail } from "./email.service";

export type EmailKind =
  | "password-reset"
  | "workspace-invitation"
  | "notification"
  | "welcome"
  | "security-alert"
  | "password-changed";
export function emailLocale(preferences: unknown) {
  const result = preferenceInput.safeParse(preferences);
  return result.success ? result.data.locale : "vi";
}
export const emailCopy = {
  vi: {
    "security-alert": [
      "Cập nhật bảo mật TaskFlow",
      "Các phiên đăng nhập khác của bạn vừa được đăng xuất. Nếu không phải bạn thực hiện, hãy đặt lại mật khẩu ngay.",
      "Bảo vệ tài khoản",
    ],
    "password-reset": [
      "Đặt lại mật khẩu TaskFlow",
      "Sử dụng liên kết này trong 15 phút để đặt lại mật khẩu. Nếu không yêu cầu, hãy bỏ qua thư này.",
      "Đặt lại mật khẩu",
    ],
    "workspace-invitation": [
      "Lời mời tham gia TaskFlow",
      "Bạn được mời tham gia không gian làm việc trên TaskFlow. Liên kết có hiệu lực trong 72 giờ.",
      "Xem lời mời",
    ],
    notification: [
      "Thông báo TaskFlow",
      "Bạn có thông báo mới trên TaskFlow. Đăng nhập để xem chi tiết.",
      "Xem thông báo",
    ],
    welcome: [
      "Chào mừng đến với TaskFlow",
      "Không gian làm việc của bạn đã sẵn sàng. Cùng đội ngũ bắt đầu công việc hôm nay.",
      "Mở TaskFlow",
    ],
    "password-changed": [
      "Mật khẩu TaskFlow đã thay đổi",
      "Mật khẩu của bạn vừa được thay đổi. Nếu không phải bạn thực hiện, hãy đặt lại mật khẩu ngay.",
      "Bảo vệ tài khoản",
    ],
  },
  en: {
    "security-alert": [
      "TaskFlow security update",
      "Your other sessions were just signed out. If this was not you, reset your password immediately.",
      "Secure your account",
    ],
    "password-reset": [
      "Reset your TaskFlow password",
      "Use this link within 15 minutes to reset your password. If you did not request this, ignore this email.",
      "Reset password",
    ],
    "workspace-invitation": [
      "Your TaskFlow workspace invitation",
      "You have been invited to a TaskFlow workspace. This link expires in 72 hours.",
      "View invitation",
    ],
    notification: [
      "TaskFlow notification",
      "You have a new TaskFlow notification. Sign in to view the details.",
      "View notification",
    ],
    welcome: [
      "Welcome to TaskFlow",
      "Your workspace is ready. Start working together with your team today.",
      "Open TaskFlow",
    ],
    "password-changed": [
      "Your TaskFlow password changed",
      "Your password was just changed. If this was not you, reset your password immediately.",
      "Secure your account",
    ],
  },
} as const;
export function transactionalMail(
  env: Env,
  kind: EmailKind,
  locale: "vi" | "en",
  to: string,
  link: string,
  key: string,
): Mail {
  const url = new URL(link);
  if (
    url.origin !== env.WEB_ORIGIN ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error("Invalid email link");
  const [subject, description] = emailCopy[locale][kind];
  return {
    to,
    key,
    subject,
    text: `${description}\n${link}`,
    ...(env.RESEND_TEMPLATE_PREFIX
      ? {
          template: {
            id: `${env.RESEND_TEMPLATE_PREFIX}-${kind}-${locale}`,
            variables: { ACTION_URL: link },
          },
        }
      : {}),
  };
}
