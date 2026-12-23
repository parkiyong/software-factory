import {
  ActivityIcon,
  DollarSignIcon,
  FolderGit2Icon,
  HeartPulseIcon,
  HomeIcon,
  InboxIcon,
  KanbanSquareIcon,
  ListChecksIcon,
  SettingsIcon,
} from "lucide-react";

export interface NavItem {
  label: string;
  href: string;
  Icon: typeof HomeIcon;
  badgeKey?: "inbox";
  hideWhenSetupDone?: boolean;
  fallbackFor?: readonly string[];
}

export interface NavGroup {
  label: string;
  items: readonly NavItem[];
}

export const NAV: readonly NavGroup[] = [
  {
    label: "Work",
    items: [
      { label: "Home", href: "/", Icon: HomeIcon },
      { label: "Inbox", href: "/inbox", Icon: InboxIcon, badgeKey: "inbox" },
      { label: "Jobs", href: "/jobs", Icon: KanbanSquareIcon },
      { label: "Activity", href: "/activity", Icon: ActivityIcon },
    ],
  },
  {
    label: "Insight",
    items: [
      { label: "Spend", href: "/spend", Icon: DollarSignIcon },
      { label: "Health", href: "/health", Icon: HeartPulseIcon },
    ],
  },
  {
    label: "Configure",
    items: [
      { label: "Repositories", href: "/repos", Icon: FolderGit2Icon },
      { label: "Settings", href: "/settings", Icon: SettingsIcon, fallbackFor: ["/setup"] },
      { label: "Setup", href: "/setup", Icon: ListChecksIcon, hideWhenSetupDone: true },
    ],
  },
];

export function matchActiveNav(pathname: string, setupDone: boolean): string | null {
  const candidates: Array<{ href: string; match: string; isFallback: boolean }> = [];
  for (const group of NAV) {
    for (const item of group.items) {
      if (item.hideWhenSetupDone && setupDone) continue;
      if (pathname === item.href || (item.href !== "/" && pathname.startsWith(`${item.href}/`))) {
        candidates.push({ href: item.href, match: item.href, isFallback: false });
      }
      if (item.fallbackFor) {
        for (const fb of item.fallbackFor) {
          if (pathname === fb || pathname.startsWith(`${fb}/`)) {
            candidates.push({ href: item.href, match: fb, isFallback: true });
          }
        }
      }
    }
  }
  candidates.sort((a, b) => {
    if (a.isFallback !== b.isFallback) return a.isFallback ? 1 : -1;
    return b.match.length - a.match.length;
  });
  return candidates[0]?.href ?? null;
}
