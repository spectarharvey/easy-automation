"use client";

import { useState, useEffect } from "react";
import { checkWriteAccess } from "../../actions/auth";
import {
  Plus, Database, Loader2, ScanLine, Wrench, Eraser
} from "lucide-react";
import { toast, Toaster } from "sonner";
import {
  discoverVariablesFromEvents,
  seedSystemVariables,
  cleanupClaimedRawKeys
} from "../../actions/variable-actions";

import MergeSuggestions from "./MergeSuggestions";
import MasterMappingBoard from "./MasterMappingBoard";

export default function DictionaryPage() {
  const [discovering, setDiscovering] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [hasWriteAccess, setHasWriteAccess] = useState(false);
  // bump this to force the board to reload after discover/seed/merge
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    checkWriteAccess().then(setHasWriteAccess);
  }, []);

  const refreshBoard = () => setRefreshKey((k) => k + 1);

  // Auto-discover all variables per industry from the events table.
  // Re-run anytime new CRM keys appear - it upserts, never duplicates,
  // and never touches your curated masters/aliases.
  const handleDiscover = async () => {
    if (!confirm("Scan ALL events and auto-populate variables per industry?\nThis reads the entire events table (can take a moment).")) return;
    setDiscovering(true);
    const res = await discoverVariablesFromEvents();
    setDiscovering(false);
    if (res.success) {
      const perInd = res.uniqueKeysPerIndustry
        ? Object.entries(res.uniqueKeysPerIndustry).map(([k, n]) => `${k}: ${n}`).join(" \u00b7 ")
        : "";
      toast.success(`Scanned ${res.scanned} events \u00b7 added ${res.created} new variables.`);
      if (perInd) toast.message("Unique keys per industry", { description: perInd });
      refreshBoard();
    } else {
      toast.error(res.error || "Discovery failed.");
    }
  };

  // Seed the two SYSTEM variables (Business Name + Business Phone) into
  // every industry as ready-made masters. Safe to run multiple times.
  const handleSeed = async () => {
    setSeeding(true);
    const res = await seedSystemVariables();
    setSeeding(false);
    if (res.success) {
      toast.success(`Seeded system variables (Business Name + Phone) \u00b7 ${res.created} rows ensured.`);
      refreshBoard();
    } else {
      toast.error(res.error || "Seed failed.");
    }
  };

  // One-time cleanup: remove raw rows whose key is already an alias/master_key
  // of a master in the same industry (clears pre-fix duplicates).
  const handleCleanup = async () => {
    if (!confirm("Remove duplicate raw keys that are already aliases of a master?\nThis only deletes unassigned rows already claimed by a master \u2014 masters are untouched.")) return;
    setCleaning(true);
    const res = await cleanupClaimedRawKeys();
    setCleaning(false);
    if (res.success) {
      toast.success(`Cleanup done \u00b7 removed ${res.removed} duplicate raw key(s).`);
      refreshBoard();
    } else {
      toast.error(res.error || "Cleanup failed.");
    }
  };

  return (
    <div className="min-h-screen bg-[#0a0a0c] text-white p-6 md:p-10">
      <Toaster position="top-right" theme="dark" />

      {/* Header */}
      <div className="max-w-7xl mx-auto mb-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-400 to-indigo-500 bg-clip-text text-transparent flex items-center gap-3">
            <Database className="w-8 h-8 text-blue-500" />
            Dynamic Data Dictionary
          </h1>
          <p className="text-gray-400 mt-2">
            Build industry masters, then drag raw CRM keys onto them as aliases. Only masters become pickable in template mappings.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <MergeSuggestions onMerged={refreshBoard} />

          {hasWriteAccess && (
            <>
              {/* Seed system variables (Business Name + Phone) into all industries */}
              <button
                onClick={handleSeed}
                disabled={seeding}
                className="flex items-center gap-2 bg-teal-600 hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl font-medium transition-all shadow-lg shadow-teal-900/20 active:scale-95 disabled:opacity-50"
                title="Add Business Name + Business Phone as ready-made masters for every industry"
              >
                {seeding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Wrench className="w-5 h-5" />}
                {seeding ? "Seeding\u2026" : "Seed System Variables"}
              </button>

              {/* One-time cleanup of duplicate raw keys already folded into masters */}
              <button
                onClick={handleCleanup}
                disabled={cleaning}
                className="flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-2.5 rounded-xl font-medium transition-all shadow-lg shadow-rose-900/20 active:scale-95 disabled:opacity-50"
                title="Remove unassigned keys that are already aliases of a master"
              >
                {cleaning ? <Loader2 className="w-5 h-5 animate-spin" /> : <Eraser className="w-5 h-5" />}
                {cleaning ? "Cleaning\u2026" : "Clean Duplicates"}
              </button>

              {/* Re-collect / discover raw keys per industry */}
              <button
                onClick={handleDiscover}
                disabled={discovering}
                className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-2.5 rounded-xl font-medium transition-all shadow-lg shadow-indigo-900/20 active:scale-95 disabled:opacity-50"
              >
                {discovering ? <Loader2 className="w-5 h-5 animate-spin" /> : <ScanLine className="w-5 h-5" />}
                {discovering ? "Scanning Events\u2026" : "Auto-Discover from Events"}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Master Mapping Board - the only working surface now */}
      <div className="max-w-7xl mx-auto">
        <MasterMappingBoard key={refreshKey} />
      </div>
    </div>
  );
}