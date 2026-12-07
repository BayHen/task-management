import { EmailService } from "./email.service";
import { Env } from "./config";
import { transactionalMail } from "./email-templates";

export type DeliveryMessage = {
  to: string;
  link: string;
  key: string;
  locale?: "vi" | "en";
};
export interface NotificationProvider<Message = DeliveryMessage> {
  readonly channel: "EMAIL";
  available(): boolean;
  send(message: Message): Promise<string>;
}

export class EmailNotificationProvider implements NotificationProvider {
  readonly channel = "EMAIL";
  constructor(
    private readonly email: EmailService,
    private readonly env?: Env,
  ) {}
  available() {
    return this.email.available();
  }
  send(message: DeliveryMessage) {
    if (this.env)
      return this.email.send(
        transactionalMail(
          this.env,
          "notification",
          message.locale ?? "vi",
          message.to,
          message.link,
          message.key,
        ),
      );
    return this.email.send({
      to: message.to,
      subject: "TaskFlow notification",
      text: `You have a new TaskFlow notification. Open ${message.link} to view it.`,
      key: message.key,
    });
  }
}
