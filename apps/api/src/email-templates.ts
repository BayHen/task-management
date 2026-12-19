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
const htmlEscapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => htmlEscapes[char]!);
}
// Table layout with inline styles: the subset desktop and mobile mail clients agree on.
export function renderEmailHtml(
  locale: "vi" | "en",
  subject: string,
  description: string,
  action: string,
  link: string,
) {
  const [title, body, cta, url] = [subject, description, action, link].map(
    escapeHtml,
  );
  const fallback =
    locale === "vi"
      ? "Nếu nút không hoạt động, hãy mở liên kết sau:"
      : "If the button does not work, open this link:";
  return `<!DOCTYPE html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0">
<tr><td style="padding:24px 28px 0;font-size:18px;font-weight:700;color:#d84c32">TaskFlow</td></tr>
<tr><td style="padding:16px 28px 0"><h1 style="margin:0;font-size:20px;line-height:28px;color:#0f172a">${title}</h1></td></tr>
<tr><td style="padding:12px 28px 0;font-size:15px;line-height:24px;color:#334155">${body}</td></tr>
<tr><td style="padding:24px 28px"><a href="${url}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px">${cta}</a></td></tr>
<tr><td style="padding:0 28px 24px;font-size:13px;line-height:20px;color:#64748b">${escapeHtml(fallback)}<br><a href="${url}" style="color:#2563eb;word-break:break-all">${url}</a></td></tr>
</table></td></tr></table></body></html>`;
}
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
  const [subject, description, action] = emailCopy[locale][kind];
  return {
    to,
    key,
    subject,
    text: `${description}\n${link}`,
    html: renderEmailHtml(locale, subject, description, action, link),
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
