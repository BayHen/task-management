import { notFound } from "next/navigation";
import { AccountPage } from "@/components/account-profile";
export default async function Page({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (
    ![
      "settings",
      "security",
      "preferences",
      "appearance",
      "recent",
      "tasks",
      "projects",
      "activity",
    ].includes(section)
  )
    notFound();
  return <AccountPage section={section} />;
}
