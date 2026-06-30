"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  Loader2, ChevronDown, Search, Filter, ChevronLeft,
  Activity, AlertCircle, CheckCircle, Clock, Zap
} from "lucide-react";
import { toast, Toaster } from "sonner";
import {
  getMasterEventsAction,
  getEventCoverageForType
} from "../../actions/automation-logic";

export default function EventCoveragePage() {
  const [masterEvents, setMasterEvents] = useState<any[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<string>("");
  const [coverageData, setCoverageData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [industryFilter, setIndustryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [showEventDropdown, setShowEventDropdown] = useState(false);
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);
  const [showIndustryDropdown, setShowIndustryDropdown] = useState(false);

  useEffect(() => {
    getMasterEventsAction().then(setMasterEvents).catch(() => toast.error("Failed to load events"));
    const close = () => {
      setShowEventDropdown(false);
      setShowStatusDropdown(false);
      setShowIndustryDropdown(false);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  useEffect(() => {
    if (!selectedEvent) { setCoverageData([]); return; }
    setLoading(true);
    getEventCoverageForType(selectedEvent).then(res => {
      if (res.success) setCoverageData(res.clients || []);
      else toast.error(res.error || "Failed to load coverage");
      setLoading(false);
    });
  }, [selectedEvent]);

  const industries = useMemo(() => {
    const set = new Set<string>();
    coverageData.forEach(c => { if (c.industry && c.industry !== "Unknown") set.add(c.industry); });
    return Array.from(set).sort();
  }, [coverageData]);

  const filtered = useMemo(() => {
    return coverageData.filter(c => {
      if (industryFilter !== "all" && c.industry !== industryFilter) return false;
      if (statusFilter === "active" && !c.anyActive) return false;
      if (statusFilter === "inactive" && c.anyActive) return false;
      if (statusFilter === "silent" && (!c.anyActive || c.eventsLast7d > 0)) return false;
      if (statusFilter === "healthy" && (!c.anyActive || c.eventsLast7d === 0)) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        if (!c.client_name.toLowerCase().includes(q) && !String(c.client_id).includes(q)) return false;
      }
      return true;
    });
  }, [coverageData, statusFilter, industryFilter, searchQuery]);

  const statusOptions = [
    { value: "all", label: "All clients with this rule" },
    { value: "active", label: "Active rules only" },
    { value: "inactive", label: "Inactive rules only" },
    { value: "silent", label: "⚠ Silent — no events in 7 days" },
    { value: "healthy", label: "✓ Healthy — events firing" }
  ];

  const fmtRelative = (d: any) => {
    if (!d) return "Never";
    const ms = Date.now() - new Date(d).getTime();
    const min = Math.floor(ms / 60000);
    const hr = Math.floor(min / 60);
    const day = Math.floor(hr / 24);
    if (min < 1) return "Just now";
    if (min < 60) return `${min}m ago`;
    if (hr < 24) return `${hr}h ago`;
    return `${day}d ago`;
  };

  const summary = useMemo(() => ({
    healthy: coverageData.filter(c => c.anyActive && c.eventsLast7d > 0).length,
    silent: coverageData.filter(c => c.anyActive && c.eventsLast7d === 0).length,
    inactive: coverageData.filter(c => !c.anyActive).length
  }), [coverageData]);

  return (
    <main className="min-h-screen bg-slate-50">
      <Toaster position="top-right" />
      <div className="max-w-7xl mx-auto p-6">

        {/* Header */}
        <div className="mb-6">
          <Link href="/admin/clients" className="text-[12px] text-slate-500 hover:text-slate-700 flex items-center gap-1 mb-2">
            <ChevronLeft size={14} /> Back to Clients
          </Link>
          <h1 className="text-2xl font-bold text-slate-800">Event Coverage</h1>
          <p className="text-sm text-slate-500 mt-1">
            See which clients have rules configured for each event — and which ones are silently dead.
          </p>
        </div>

        {/* Filters */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 mb-6 shadow-sm">
          <div className="flex flex-wrap gap-3 items-center">

            <div className="relative" onClick={e => e.stopPropagation()}>
              <button
                onClick={() => setShowEventDropdown(!showEventDropdown)}
                className="flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-2 rounded text-[13px] font-bold text-blue-700 hover:bg-blue-100 min-w-[240px] justify-between"
              >
                <span className="flex items-center gap-2 truncate">
                  <Activity size={14} />
                  {selectedEvent || "Select Event Type..."}
                </span>
                <ChevronDown size={14} className={showEventDropdown ? "rotate-180" : ""} />
              </button>
              {showEventDropdown && (
                <div className="absolute left-0 top-full mt-1 w-[280px] max-h-[400px] overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl z-50 py-1">
                  {masterEvents.length === 0 ? (
                    <div className="px-3 py-2 text-[12px] text-slate-400">Loading events...</div>
                  ) : masterEvents.map((e: any) => (
                    <button
                      key={e.id || e.event_label}
                      onClick={() => { setSelectedEvent(e.event_label); setShowEventDropdown(false); }}
                      className={`w-full text-left px-3 py-2 text-[12px] hover:bg-slate-50 ${selectedEvent === e.event_label ? "bg-blue-50 text-blue-700 font-bold" : "text-slate-700"}`}
                    >
                      {e.event_label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {selectedEvent && (
              <div className="relative" onClick={e => e.stopPropagation()}>
                <button
                  onClick={() => setShowStatusDropdown(!showStatusDropdown)}
                  className="flex items-center gap-2 bg-white border border-slate-300 px-3 py-2 rounded text-[12px] font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Filter size={12} />
                  {statusOptions.find(o => o.value === statusFilter)?.label}
                  <ChevronDown size={12} />
                </button>
                {showStatusDropdown && (
                  <div className="absolute left-0 top-full mt-1 w-[280px] bg-white border border-slate-200 rounded-lg shadow-xl z-50 py-1">
                    {statusOptions.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => { setStatusFilter(opt.value); setShowStatusDropdown(false); }}
                        className={`w-full text-left px-3 py-2 text-[12px] hover:bg-slate-50 ${statusFilter === opt.value ? "bg-blue-50 text-blue-700 font-bold" : "text-slate-700"}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {selectedEvent && industries.length > 0 && (
              <div className="relative" onClick={e => e.stopPropagation()}>
                <button
                  onClick={() => setShowIndustryDropdown(!showIndustryDropdown)}
                  className="flex items-center gap-2 bg-white border border-slate-300 px-3 py-2 rounded text-[12px] font-bold text-slate-700 hover:bg-slate-50"
                >
                  Industry: {industryFilter === "all" ? "All" : industryFilter}
                  <ChevronDown size={12} />
                </button>
                {showIndustryDropdown && (
                  <div className="absolute left-0 top-full mt-1 w-[200px] bg-white border border-slate-200 rounded-lg shadow-xl z-50 py-1">
                    <button
                      onClick={() => { setIndustryFilter("all"); setShowIndustryDropdown(false); }}
                      className={`w-full text-left px-3 py-2 text-[12px] hover:bg-slate-50 ${industryFilter === "all" ? "bg-blue-50 text-blue-700 font-bold" : "text-slate-700"}`}
                    >
                      All industries
                    </button>
                    {industries.map(ind => (
                      <button
                        key={ind}
                        onClick={() => { setIndustryFilter(ind); setShowIndustryDropdown(false); }}
                        className={`w-full text-left px-3 py-2 text-[12px] hover:bg-slate-50 ${industryFilter === ind ? "bg-blue-50 text-blue-700 font-bold" : "text-slate-700"}`}
                      >
                        {ind}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {selectedEvent && (
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                <input
                  type="text"
                  placeholder="Search by name or ID..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="w-full border border-slate-300 rounded pl-7 pr-3 py-2 text-[12px] outline-none focus:border-blue-500"
                />
              </div>
            )}

          </div>
        </div>

        {/* Summary */}
        {selectedEvent && !loading && coverageData.length > 0 && (
          <div className="mb-4 flex items-center gap-3 flex-wrap">
            <div className="text-[13px] text-slate-700">
              Showing <strong className="font-bold text-slate-800">{filtered.length}</strong> of{" "}
              <strong className="font-bold text-slate-800">{coverageData.length}</strong>
            </div>
            <span className="inline-flex items-center gap-1 bg-green-100 text-green-700 px-2 py-0.5 rounded border border-green-200 text-[11px] font-bold">
              <CheckCircle size={10} /> {summary.healthy} healthy
            </span>
            <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-700 px-2 py-0.5 rounded border border-amber-200 text-[11px] font-bold">
              <AlertCircle size={10} /> {summary.silent} silent
            </span>
            <span className="inline-flex items-center gap-1 bg-slate-100 text-slate-600 px-2 py-0.5 rounded border border-slate-200 text-[11px] font-bold">
              {summary.inactive} inactive
            </span>
          </div>
        )}

        {/* Results */}
        {!selectedEvent ? (
          <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
            <Activity className="mx-auto text-slate-300 mb-3" size={40} />
            <p className="text-[14px] font-bold text-slate-700">Pick an event type to see coverage</p>
            <p className="text-[12px] text-slate-500 mt-1">The dropdown above lists every event the system knows about.</p>
          </div>
        ) : loading ? (
          <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
            <Loader2 className="mx-auto animate-spin text-blue-500 mb-3" size={32} />
            <p className="text-[13px] text-slate-500">Loading coverage data...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
            <AlertCircle className="mx-auto text-slate-300 mb-3" size={32} />
            <p className="text-[13px] text-slate-600">
              {coverageData.length === 0
                ? `No clients have a rule for "${selectedEvent}".`
                : "No clients match the current filters."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map(c => {
              const isSilent = c.anyActive && c.eventsLast7d === 0;
              const isHealthy = c.anyActive && c.eventsLast7d > 0;

              return (
                <Link
                  key={c.client_id}
                  href={`/admin/clients/${c.client_id}/automation`}
                  className={`block bg-white border-2 rounded-lg p-3 hover:shadow-md transition-all
                    ${isSilent ? "border-amber-200 hover:border-amber-400" :
                      isHealthy ? "border-green-200 hover:border-green-400" :
                      "border-slate-200 hover:border-slate-400"}`}
                >
                  <div className="flex items-start justify-between mb-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-[13px] text-slate-800 truncate">{c.client_name}</div>
                      <div className="text-[10px] text-slate-400 font-mono">#{c.client_id}</div>
                    </div>
                    <div className="shrink-0 ml-2">
                      {!c.anyActive ? (
                        <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-bold uppercase">Inactive</span>
                      ) : isSilent ? (
                        <span className="text-[9px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-bold uppercase border border-amber-200">⚠ Silent</span>
                      ) : (
                        <span className="text-[9px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-bold uppercase border border-green-200">✓ Healthy</span>
                      )}
                    </div>
                  </div>

                  <div className="text-[10px] mb-2">
                    <span className="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">{c.industry}</span>
                  </div>

                  <div className="space-y-1 mt-2 pt-2 border-t border-slate-100">
                    {c.rules.map((r: any, i: number) => (
                      <div key={i} className="flex items-center gap-2 text-[10px]">
                        <span className={`px-1.5 py-0.5 rounded font-bold ${
                          r.channel === "WhatsApp" ? "bg-blue-100 text-blue-700" :
                          r.channel === "Unofficial WA" ? "bg-green-100 text-green-700" :
                          r.channel === "SMS" ? "bg-sky-100 text-sky-700" :
                          r.channel === "Email" ? "bg-indigo-100 text-indigo-700" :
                          "bg-slate-100 text-slate-700"
                        }`}>
                          {r.channel}
                        </span>
                        <span className={r.is_active ? "text-slate-700" : "text-slate-400 line-through"}>
                          {r.delay_value || 0} {r.delay_unit || "Min"} {r.delay_type || "After"}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between mt-3 pt-2 border-t border-slate-100">
                    <span className="text-[10px] text-slate-500 flex items-center gap-1">
                      <Zap size={9} />
                      {c.eventsLast7d} event{c.eventsLast7d === 1 ? "" : "s"} (7d)
                    </span>
                    <span className="text-[10px] text-slate-500 flex items-center gap-1">
                      <Clock size={9} />
                      {fmtRelative(c.lastEventAt)}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}

      </div>
    </main>
  );
}
