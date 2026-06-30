"use client";

import { useState } from "react";
import { Settings, Save, Loader2, KeyRound } from "lucide-react";
import { toast, Toaster } from "sonner";
import { updateClientPassword } from "@/app/actions/client-settings";

export default function ClientSettingsPage() {
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    if (formData.get("newPassword") !== formData.get("confirmPassword")) {
      toast.error("New passwords do not match!");
      setIsLoading(false);
      return;
    }

    try {
      const res = await updateClientPassword(formData);
      if (res?.success) {
        toast.success("Password updated successfully!");
        (e.target as HTMLFormElement).reset();
      } else {
        toast.error(res?.error || "Update failed.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex-1 w-full h-full p-8 overflow-y-auto custom-scrollbar">
      <Toaster position="top-center" richColors />
      <div className="max-w-2xl mx-auto">

        <header className="mb-8">
          <h1 className="text-3xl font-black text-[#e9edef] uppercase tracking-tight flex items-center gap-3">
            <Settings size={28} className="text-[#00a884]" /> Account Settings
          </h1>
          <p className="text-[14px] text-[#8696a0] mt-2 font-medium">
            Manage your account security and authentication credentials.
          </p>
        </header>

        <div className="bg-[#1c2b33] border border-[#222e35] rounded-xl overflow-hidden shadow-lg animate-in fade-in slide-in-from-bottom-4">
          <div className="bg-[#202c33] px-6 py-4 border-b border-[#222e35] flex items-center gap-3">
            <KeyRound size={18} className="text-[#00a884]" />
            <h2 className="text-[15px] font-bold text-[#e9edef] uppercase tracking-wider">Change Password</h2>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-5">
            <div>
              <label className="block text-[12px] font-bold text-[#8696a0] uppercase tracking-widest mb-2">Current Password</label>
              <input
                type="password"
                name="oldPassword"
                required
                className="w-full bg-[#0b141a] border border-[#374045] rounded-lg p-3 text-[14px] text-[#e9edef] outline-none focus:border-[#00a884] transition-colors"
                placeholder="Enter current password"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label className="block text-[12px] font-bold text-[#8696a0] uppercase tracking-widest mb-2">New Password</label>
                <input
                  type="password"
                  name="newPassword"
                  required
                  className="w-full bg-[#0b141a] border border-[#374045] rounded-lg p-3 text-[14px] text-[#e9edef] outline-none focus:border-[#00a884] transition-colors"
                  placeholder="New password (min 6 chars)"
                />
              </div>
              <div>
                <label className="block text-[12px] font-bold text-[#8696a0] uppercase tracking-widest mb-2">Confirm New Password</label>
                <input
                  type="password"
                  name="confirmPassword"
                  required
                  className="w-full bg-[#0b141a] border border-[#374045] rounded-lg p-3 text-[14px] text-[#e9edef] outline-none focus:border-[#00a884] transition-colors"
                  placeholder="Type new password again"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-[#222e35] flex justify-end">
              <button
                type="submit"
                disabled={isLoading}
                className="bg-[#00a884] hover:bg-[#00d998] disabled:opacity-50 text-[#111b21] px-6 py-2.5 rounded-lg text-[13px] font-black uppercase tracking-widest shadow-sm flex items-center gap-2 transition-colors"
              >
                {isLoading ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {isLoading ? "Saving..." : "Update Password"}
              </button>
            </div>
          </form>
        </div>

      </div>
    </div>
  );
}