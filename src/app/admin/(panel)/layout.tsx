import Link from "next/link";
import { LogoutButton } from "@/components/admin/widgets";
import { testToolsEnabled } from "@/lib/prepare/freeze";

export const metadata = { title: "Study admin" };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const nav = [
    ["/admin", "Participants"],
    ["/admin/prepare", "Prepare shopping sessions"],
    ["/admin/translations", "Translations"],
    ["/admin/monitor", "Live monitor"],
    ["/admin/export", "Export"],
    ["/preview?category=grains", "Shop preview"],
  ];
  return (
    <div className="min-h-screen bg-[#f5f6f8] text-[#1c2430]">
      {testToolsEnabled() && <div className="bg-[#7d2a1c] px-6 py-1.5 text-center text-sm font-bold tracking-wide text-white">TEST MODE: ALLOW_TEST_TOOLS is on. Never use this deployment for the real study.</div>}
      <header className="border-b border-[#dfe3e8] bg-white">
        <div className="mx-auto flex max-w-7xl items-center gap-6 px-6 py-3">
          <span className="font-bold">Study admin</span>
          <nav className="flex gap-1">
            {nav.map(([href, label]) => (
              <Link key={href} href={href!} className="rounded-md px-3 py-1.5 text-sm font-medium text-[#566070] hover:bg-[#f0f2f5] hover:text-[#1c2430]">
                {label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto">
            <LogoutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-6 py-6">{children}</main>
    </div>
  );
}
