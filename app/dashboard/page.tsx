import ClientWhatsAppSetup from "@/app/components/ClientWhatsAppSetup";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export default async function ClientDashboardPage() {
  const cookieStore = await cookies();
  const tenantIdCookie = cookieStore.get("tenantId")?.value;

  if (!tenantIdCookie) {
    redirect("/login");
  }

  const tenantId = parseInt(tenantIdCookie);

  return (
    <div className="flex-1 flex flex-col w-full h-full">
      {/* 🟢 Render the Chat UI exactly as before */}
      <ClientWhatsAppSetup tenantId={tenantId} />
    </div>
  );
}