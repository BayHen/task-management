"use client";
import { ManagementShell } from "@/components/management-shell";
import { AnalyticsDashboard } from "@/components/analytics-dashboard";
import { EmptyState } from "@/components/ui/patterns";
import { enterpriseText } from "@/lib/enterprise-text";
import { usePreferences } from "@/lib/store";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function DashboardPage() {
  const { locale } = usePreferences();
  const ui = enterpriseText[locale];
  return (
    <ManagementShell title="overview">
      {({ wid, role, t }) =>
        wid ? (
          <>
            <p className="page-description">{ui.overviewDescription}</p>
            <div id="analytics">
              <AnalyticsDashboard
                key={wid}
                wid={wid}
                locale={locale}
                role={role}
              />
            </div>
          </>
        ) : (
          <EmptyState
            title={t.empty}
            actions={
              <Button asChild>
                <Link href="/workspaces">{t.createWorkspace}</Link>
              </Button>
            }
          />
        )
      }
    </ManagementShell>
  );
}
