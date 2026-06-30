"use client";
import { useState } from "react";
// We will write the server action directly in this file for a quick one-time run!
import { forceResetPasswords } from "./reset-action";

export default function SetupPage() {
  const [status, setStatus] = useState("Waiting...");

  const handleRunScript = async () => {
    setStatus("Resetting passwords... please wait.");
    try {
      const result = await forceResetPasswords();
      setStatus(result);
    } catch (err: any) {
      setStatus(`❌ System Failed: ${err.message}`);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
      <div className="bg-white p-10 rounded-xl shadow-md text-center max-w-lg border border-slate-200">
        <h1 className="text-2xl font-bold mb-4 text-slate-800">Force Password Reset</h1>
        <p className="text-slate-500 mb-8">This will reset ALL Customer accounts to use the password: <strong>EasyK2026!</strong></p>
        
        <button
          onClick={handleRunScript}
          className="bg-red-600 hover:bg-red-700 text-white font-bold py-3 px-6 rounded-lg transition-colors w-full"
        >
          Reset All Passwords
        </button>
        
        <div className="mt-6 p-4 bg-slate-100 rounded text-slate-700 font-mono text-sm">
          {status}
        </div>
      </div>
    </div>
  );
}