"use client";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

export function AnalyticsChart({
  data,
  kind,
}: {
  data: { name: string; count: number; fill?: string }[];
  kind: "bar" | "line" | "donut";
}) {
  return (
    <div className="analytics-chart" aria-hidden="true">
      <ResponsiveContainer width="100%" height={220}>
        {kind === "line" ? (
          <LineChart data={data}>
            <XAxis dataKey="name" tick={{ fill: "var(--secondary)" }} />
            <YAxis allowDecimals={false} tick={{ fill: "var(--secondary)" }} />
            <Tooltip
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                color: "var(--foreground)",
              }}
              labelStyle={{ color: "var(--foreground)" }}
              itemStyle={{ color: "var(--foreground)" }}
            />
            <Line
              dataKey="count"
              stroke="var(--primary)"
              isAnimationActive={false}
              connectNulls={false}
            />
          </LineChart>
        ) : kind === "donut" ? (
          <PieChart>
            <Tooltip
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                color: "var(--foreground)",
              }}
              labelStyle={{ color: "var(--foreground)" }}
              itemStyle={{ color: "var(--foreground)" }}
            />
            <Pie
              data={data}
              dataKey="count"
              nameKey="name"
              innerRadius={50}
              outerRadius={80}
              fill="var(--primary)"
              isAnimationActive={false}
            />
          </PieChart>
        ) : (
          <BarChart data={data}>
            <XAxis dataKey="name" tick={{ fill: "var(--secondary)" }} />
            <YAxis allowDecimals={false} tick={{ fill: "var(--secondary)" }} />
            <Tooltip
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                color: "var(--foreground)",
              }}
              labelStyle={{ color: "var(--foreground)" }}
              itemStyle={{ color: "var(--foreground)" }}
            />
            <Bar
              dataKey="count"
              fill="var(--primary)"
              isAnimationActive={false}
            />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
