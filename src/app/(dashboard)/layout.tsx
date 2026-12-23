import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { Sidebar } from "@/components/layout/sidebar";
import { MainContainer } from "@/components/layout/main-container";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // The proxy only sees that a cookie exists; this is where it is checked. No role means the
  // account was deactivated or its role deleted. Every API route still does its own check.
  const session = await auth();
  if (!session?.user?.role) redirect("/login");

  return (
    <div className="flex flex-col lg:flex-row lg:h-dvh min-h-dvh lg:overflow-hidden">
      <Sidebar />
      <main className="relative flex-1 min-w-0 lg:overflow-y-auto bg-paper-100">
        <MainContainer role={session.user.role} permissions={session.user.permissions}>
          {children}
        </MainContainer>
      </main>
    </div>
  );
}
