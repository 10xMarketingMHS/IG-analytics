// Social, Ads and Team: sidebar items that each stand for a row of tabs
// (components/section-tabs.tsx), so the sidebar stays short.
//   Social — Pipeline (Social work) → Scheduling → Library (the posts, /posts) → Analytics
//   Ads    — Tracker (every finished ad, numbered) → Pipeline (Ads work) → Performance
//   Team   — Goals → Pods → Leaderboard → My Team (the people who lead others) → Report (admins)
// The pages keep their own addresses, so old links still open the right tab;
// the Pipeline is one page, told which work to show by ?type=.

import type { PageKey } from "@/lib/page-access";

export type SectionKey = "social" | "ads" | "team";
export type SectionTab = {
  key: string; label: string; to: string; desc: string;
  // its page in Page access (lib/page-access.ts)
  page: PageKey;
  // who sees the tab: everyone, this month's schedulers and the leads, the Managers and TLs,
  // My Team's people (the admins and whoever leads others), or the admins alone
  access?: "scheduler" | "uploads" | "myTeam" | "admin";
};

export const SECTIONS: Record<SectionKey, { title: string; tabs: SectionTab[] }> = {
  social: {
    title: "Social",
    tabs: [
      { key: "pipeline", label: "Pipeline", to: "/metrics?type=social", page: "socialPipeline", desc: "Every reel, carousel and post in production. Stages are read-only here — move work on the Task Board." },
      { key: "scheduling", label: "Scheduling", to: "/scheduling", page: "scheduling", access: "scheduler", desc: "Approved reels, carousels and posts: set the post date, then paste each link" },
      { key: "posts", label: "Library", to: "/posts", page: "posts", desc: "Every post, planned and published, with its numbers — replaces the Manual Entry sheet" },
      { key: "analytics", label: "Analytics", to: "/analytics", page: "analytics", desc: "Content performance across your channels and platforms" },
    ],
  },
  ads: {
    title: "Ads",
    tabs: [
      // the tracker replaces the VSL Ads Tracker sheet, and Uploads with it (its page key stays "uploads")
      { key: "tracker", label: "Tracker", to: "/ad-tracker", page: "uploads", desc: "Every finished ad, numbered — replaces the VSL Ads Tracker sheet" },
      { key: "pipeline", label: "Pipeline", to: "/metrics?type=ad", page: "adsPipeline", desc: "Every ad in production, team by team. Stages are read-only here — move work on the Task Board." },
      { key: "performance", label: "Performance", to: "/ads-performance", page: "adsPerformance", desc: "Every ad, its results, and how each editor and team is doing" },
    ],
  },
  team: {
    title: "Team",
    tabs: [
      { key: "goals", label: "Goals", to: "/goals-board", page: "goals", desc: "This month's goals by content type, and how far along they are" },
      { key: "pods", label: "Pods", to: "/pods", page: "pods", desc: "How the team is organised, month by month" },
      { key: "leaderboard", label: "Leaderboard", to: "/leaderboard", page: "leaderboard", desc: "Editor performance & rankings from published posts" },
      { key: "myteam", label: "My Team", to: "/my-team", page: "myTeam", access: "myTeam", desc: "Your team: each person's day and history, attendance, leave and the roster" },
      { key: "report", label: "Report", to: "/report", page: "goals", access: "admin", desc: "The tactical meeting deck for each review, ready to download" },
    ],
  },
};

// Which section and tab a page is, or null for a page outside them.
export function sectionOf(pathname: string, search: string): { section: SectionKey; tab: SectionTab } | null {
  const tab = (s: SectionKey, key: string) => ({ section: s, tab: SECTIONS[s].tabs.find((t) => t.key === key)! });
  if (pathname === "/metrics") return new URLSearchParams(search).get("type") === "ad" ? tab("ads", "pipeline") : tab("social", "pipeline");
  if (pathname === "/scheduling") return tab("social", "scheduling");
  if (pathname === "/posts") return tab("social", "posts");
  if (pathname === "/ad-tracker" || pathname === "/ad-uploads") return tab("ads", "tracker");
  if (pathname === "/ads-performance") return tab("ads", "performance");
  if (pathname === "/analytics") return tab("social", "analytics");
  if (pathname === "/goals-board") return tab("team", "goals");
  if (pathname === "/pods") return tab("team", "pods");
  if (pathname === "/leaderboard") return tab("team", "leaderboard");
  if (pathname === "/my-team") return tab("team", "myteam");
  if (pathname === "/report") return tab("team", "report");
  return null;
}
