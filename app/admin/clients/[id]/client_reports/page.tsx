"use client";

import { useEffect, useState, useMemo } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  ChevronLeft, RefreshCw, Loader2, Users, Megaphone,
  Plus, Trash2, Send, CheckSquare, Square, X, Search,
  Calendar, ClipboardList, Eye, Clock, UserPlus, History, ChevronRight, ListOrdered
} from "lucide-react";
import { toast, Toaster } from "sonner";
import { fetchClientSpecialEvents } from "../../../../actions/client";
import { getClientStoredTemplates } from "../../../../actions/whatsapp-actions";
import { launchCampaignAction, getCampaignLogsAction } from "../../../../actions/campaign-actions";
import { getCampaignGroups, createCampaignGroup, deleteCampaignGroupDb, updateGroupMembers } from "../../../../actions/group-actions";

export default function CampaignManagerPage() {
  const { id } = useParams();

  // --- STATE: Data ---
  const [contacts, setContacts] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [campaignLogs, setCampaignLogs] = useState<any[]>([]);

  // --- STATE: UI & Toggles ---
  const [activeTab, setActiveTab] = useState<"contacts" | "groups">("contacts");
  const [listType, setListType] = useState<"client_list" | "enquiry">("client_list");
  const [enquiryDate, setEnquiryDate] = useState<string>("");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [viewDetailsData, setViewDetailsData] = useState<any>(null);

  // --- STATE: Group Selection & Management ---
  const [selectedContacts, setSelectedContacts] = useState<Set<number>>(new Set());
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [groupSaveMode, setGroupSaveMode] = useState<"new" | "existing">("new");
  const [newGroupName, setNewGroupName] = useState("");
  const [selectedExistingGroupId, setSelectedExistingGroupId] = useState<number | "">("");
  const [isSavingGroup, setIsSavingGroup] = useState(false);
  const [viewingGroup, setViewingGroup] = useState<any>(null);

  // --- STATE: Campaign Scheduling & Logs ---
  const [isCampaignModalOpen, setIsCampaignModalOpen] = useState(false);
  const [isLogsModalOpen, setIsLogsModalOpen] = useState(false);
  const [selectedCampaignRun, setSelectedCampaignRun] = useState<any>(null);
  const [activeCampaignGroup, setActiveCampaignGroup] = useState<any>(null);
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [scheduleType, setScheduleType] = useState<"now" | "scheduled">("now");
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [isLaunching, setIsLaunching] = useState(false);

  // --- DATA LOADING ---
  const loadData = async (showRefreshSpinner = false, currentListType = listType, currentDate = enquiryDate) => {
    if (!id) return;
    if (showRefreshSpinner) setIsRefreshing(true);
    else setIsLoading(true);

    const [eventsResult, templatesResult, groupsResult, logsResult] = await Promise.all([
      fetchClientSpecialEvents(id as string, currentListType, currentDate),
      getClientStoredTemplates(id as string),
      getCampaignGroups(id as string),
      getCampaignLogsAction(id as string)
    ]);

    // 🟢 FIXED: Force TypeScript to treat the PHP API response as 'any' to stop the crash
    const evtData: any = eventsResult;
    const isEventsSuccess = evtData?.success === true || evtData?.status === "success";

    if (isEventsSuccess) {
      setContacts(evtData?.data || []);
      if (showRefreshSpinner) toast.success(`${currentListType === "enquiry" ? "Enquiries" : "Clients"} refreshed!`);
      setSelectedContacts(new Set());
    } else {
      toast.error(evtData?.error || evtData?.message || "Failed to load CRM events.");
    }

    if (templatesResult.success) setTemplates(templatesResult.templates.filter((t: any) => t.status === "APPROVED"));
    if (groupsResult.success) setGroups(groupsResult.groups || []);
    if (logsResult && logsResult.success) setCampaignLogs(logsResult.logs || []);

    setIsLoading(false);
    setIsRefreshing(false);
  };

  useEffect(() => { loadData(); }, [id]);

  const handleListToggle = (type: "client_list" | "enquiry") => {
    setListType(type);
    loadData(true, type, type === "enquiry" ? enquiryDate : "");
  };

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newDate = e.target.value;
    setEnquiryDate(newDate);
    loadData(true, "enquiry", newDate);
  };

  // --- GROUPING LOGIC FOR FRONTEND ---
  const campaignRuns = useMemo(() => {
    const runs: Record<string, any> = {};
    campaignLogs.forEach(log => {
      const timeKey = new Date(log.created_at).toISOString().slice(0, 16);
      const key = `${log.group_name}_${log.template_name}_${timeKey}`;

      if (!runs[key]) {
        runs[key] = {
          id: key,
          group_name: log.group_name,
          template_name: log.template_name,
          created_at: log.created_at,
          logs: [],
          sentCount: 0,
          failCount: 0
        };
      }
      runs[key].logs.push(log);
      if (log.status === "SENT") runs[key].sentCount++;
      else runs[key].failCount++;
    });

    return Object.values(runs).sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [campaignLogs]);


  // --- SELECTION LOGIC ---
  const toggleSelection = (index: number) => {
    const newSet = new Set(selectedContacts);
    if (newSet.has(index)) newSet.delete(index);
    else newSet.add(index);
    setSelectedContacts(newSet);
  };

  const toggleAll = () => {
    if (selectedContacts.size === filteredContacts.length) setSelectedContacts(new Set());
    else setSelectedContacts(new Set(filteredContacts.map((_, i) => i)));
  };

  // --- GROUP CREATION & MERGING LOGIC ---
  const handleSaveToGroup = async () => {
    if (groupSaveMode === "new" && !newGroupName.trim()) return toast.error("Group name is required.");
    if (groupSaveMode === "existing" && !selectedExistingGroupId) return toast.error("Please select an existing group.");

    setIsSavingGroup(true);
    const selectedData = Array.from(selectedContacts).map(index => filteredContacts[index]);

    if (groupSaveMode === "new") {
      const result = await createCampaignGroup(id as string, newGroupName, selectedData);
      if (result.success) {
        setGroups([result.group, ...groups]);
        toast.success(`Group "${newGroupName}" created!`);
        setIsGroupModalOpen(false);
        setNewGroupName("");
        setSelectedContacts(new Set());
        setActiveTab("groups");
      } else toast.error(result.error || "Failed to save group.");
    } else {
      const existingGroup = groups.find(g => g.id === Number(selectedExistingGroupId));
      if (!existingGroup) return setIsSavingGroup(false);

      const existingPhones = new Set(existingGroup.members.map((m: any) => {
        const d = m.data && typeof m.data === 'object' ? m.data : m;
        return d.phone || d.cont;
      }));

      const freshMembers = selectedData.filter(m => {
        const d = m.data && typeof m.data === 'object' ? m.data : m;
        const phone = d.phone || d.cont;
        return phone && !existingPhones.has(phone);
      });

      if (freshMembers.length === 0) {
        toast.info("All selected contacts are already in this group!");
        setIsGroupModalOpen(false);
        setIsSavingGroup(false);
        return;
      }

      const finalMembers = [...existingGroup.members, ...freshMembers];
      const result = await updateGroupMembers(existingGroup.id, finalMembers);

      if (result.success) {
        setGroups(groups.map(g => g.id === existingGroup.id ? { ...g, members: finalMembers } : g));
        toast.success(`Added ${freshMembers.length} new contacts to "${existingGroup.name}"!`);
        setIsGroupModalOpen(false);
        setSelectedContacts(new Set());
      } else toast.error(result.error || "Failed to update group.");
    }

    setIsSavingGroup(false);
  };

  const deleteGroup = async (groupId: number) => {
    if (!confirm("Are you sure you want to delete this segment?")) return;
    const toastId = toast.loading("Deleting group...");
    const res = await deleteCampaignGroupDb(groupId);
    if (res.success) {
      setGroups(groups.filter(g => g.id !== groupId));
      toast.success("Group deleted.", { id: toastId });
      if (viewingGroup?.id === groupId) setViewingGroup(null);
    } else toast.error("Failed to delete.", { id: toastId });
  };

  const removeMemberFromGroup = async (groupId: number, memberIndex: number) => {
    const group = groups.find(g => g.id === groupId);
    if (!group) return;

    const updatedMembers = [...group.members];
    updatedMembers.splice(memberIndex, 1);

    const res = await updateGroupMembers(groupId, updatedMembers);
    if (res.success) {
      setGroups(groups.map(g => g.id === groupId ? { ...g, members: updatedMembers } : g));
      if (viewingGroup && viewingGroup.id === groupId) setViewingGroup({ ...viewingGroup, members: updatedMembers });
      toast.success("Contact removed from group.");
    } else toast.error("Failed to remove contact.");
  };

  // --- CAMPAIGN LAUNCH ---
  const handleLaunchCampaign = async () => {
    if (!selectedTemplate) return toast.error("Please select a template first.");
    if (scheduleType === "scheduled" && (!scheduleDate || !scheduleTime)) return toast.error("Please select both a date and time to schedule.");

    setIsLaunching(true);
    const toastId = toast.loading(scheduleType === "now" ? "Sending messages..." : "Scheduling campaign...");

    try {
      const campaignPayload = {
        tenantId: id as string,
        groupName: activeCampaignGroup.name,
        templateName: selectedTemplate,
        scheduleType: scheduleType,
        scheduleDate: scheduleDate,
        scheduleTime: scheduleTime,
        members: activeCampaignGroup.members.map((m: any) => (m.data && typeof m.data === 'object' ? m.data : m))
      };

      const result = await launchCampaignAction(campaignPayload);

      if (result.success) {
        if (scheduleType === "scheduled") {
          toast.success(`📅 Campaign scheduled!`, { id: toastId });
        } else {
          toast.success(`🚀 Campaign launched! ${result.sentCount} messages sent.`, { id: toastId });
          loadData();
        }

        setIsCampaignModalOpen(false);
        setSelectedTemplate("");
      } else toast.error(result.error || "Failed to launch campaign.", { id: toastId });
    } catch (error: any) {
      toast.error("Something went wrong.", { id: toastId });
    } finally {
      setIsLaunching(false);
    }
  };

  const filteredContacts = contacts.filter(c => {
    const data = (c.data && typeof c.data === 'object') ? c.data : c;
    const searchStr = `${data.name || ""} ${data.phone || ""} ${c.business_name || ""} ${data.enquiry || ""}`.toLowerCase();
    return searchStr.includes(searchTerm.toLowerCase());
  });

  return (
    <main className="min-h-screen bg-[#f8fafc] text-slate-900 font-sans antialiased w-full pb-20">
      <Toaster position="top-center" richColors />

      <div className="w-full px-4 sm:px-6 lg:px-8 py-8">

        <nav className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-widest text-slate-400 mb-6">
          <Link href="/admin/clients" className="hover:text-blue-600 flex items-center gap-1 transition-colors">
            <ChevronLeft size={16} /> Clients
          </Link>
          <span>/</span>
          <span className="text-slate-900 font-black">Campaign Manager</span>
        </nav>

        <header className="mb-6 flex flex-col xl:flex-row xl:justify-between xl:items-end gap-6">
          <div>
            <h1 className="text-3xl font-black text-slate-900 uppercase tracking-tight">Audience & Campaigns</h1>
            <p className="text-[13px] text-slate-500 mt-2 font-medium">
              Manage CRM lists, build target groups, and launch WhatsApp campaigns.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-3 w-full xl:w-auto">
            <div className="flex items-center bg-slate-200/60 p-1 rounded-lg w-full sm:w-auto">
              <button
                onClick={() => handleListToggle("client_list")}
                className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2 rounded-md text-[13px] font-bold uppercase tracking-widest transition-all ${listType === "client_list" ? "bg-white text-indigo-600 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
              >
                <Users size={14} /> Client List
              </button>
              <button
                onClick={() => handleListToggle("enquiry")}
                className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2 rounded-md text-[13px] font-bold uppercase tracking-widest transition-all ${listType === "enquiry" ? "bg-white text-indigo-600 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
              >
                <ClipboardList size={14} /> Enquiry List
              </button>
            </div>

            {listType === "enquiry" && (
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 focus-within:border-indigo-500 transition-colors w-full sm:w-auto">
                <Calendar size={14} className="text-slate-400" />
                <input
                  type="date"
                  className="text-[13px] text-slate-600 outline-none w-full sm:w-[125px] bg-transparent cursor-pointer font-medium"
                  value={enquiryDate}
                  onChange={handleDateChange}
                />
              </div>
            )}

            <button
              onClick={() => loadData(true)}
              disabled={isRefreshing || isLoading}
              className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50 text-[13px] font-bold px-5 py-2 rounded-lg shadow-sm transition-all uppercase tracking-widest flex items-center justify-center gap-2 w-full sm:w-auto h-[38px]"
            >
              <RefreshCw size={14} className={isRefreshing ? "animate-spin" : ""} />
              Sync CRM
            </button>
          </div>
        </header>

        <div className="flex gap-6 border-b border-slate-200 mb-6 mt-4">
          <button
            onClick={() => setActiveTab("contacts")}
            className={`pb-3 text-[13px] font-black uppercase tracking-widest transition-colors flex items-center gap-2 ${activeTab === "contacts" ? "text-indigo-600 border-b-2 border-indigo-600" : "text-slate-400 hover:text-slate-600"}`}
          >
            <Users size={16} /> Contact Selector
          </button>
          <button
            onClick={() => setActiveTab("groups")}
            className={`pb-3 text-[13px] font-black uppercase tracking-widest transition-colors flex items-center gap-2 ${activeTab === "groups" ? "text-indigo-600 border-b-2 border-indigo-600" : "text-slate-400 hover:text-slate-600"}`}
          >
            <Megaphone size={16} /> Segments & Campaigns
          </button>
        </div>

        {/* --- CONTACTS TAB --- */}
        {activeTab === "contacts" && (
          <div className="w-full border border-slate-200 rounded-lg overflow-hidden bg-white shadow-sm">
            <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row justify-between items-center gap-4">
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded px-3 py-2 w-full sm:w-[320px]">
                <Search size={14} className="text-slate-400" />
                <input
                  type="text"
                  placeholder="Search names, phones, details..."
                  className="text-[13px] text-slate-600 outline-none w-full bg-transparent font-medium"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>

              {selectedContacts.size > 0 && (
                <div className="flex items-center gap-4 animate-in fade-in slide-in-from-right-4 w-full sm:w-auto justify-end">
                  <span className="text-[12px] font-bold text-indigo-600 bg-indigo-50 px-3 py-1.5 rounded border border-indigo-100">
                    {selectedContacts.size} Selected
                  </span>
                  <button
                    onClick={() => setIsGroupModalOpen(true)}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold px-4 py-2 rounded transition-all uppercase tracking-wider flex items-center gap-2 shadow-sm"
                  >
                    <UserPlus size={14} /> Add to Segment
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse whitespace-nowrap">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-black uppercase tracking-widest text-slate-400 bg-white">
                    <th className="px-4 py-4 w-10">
                      <button onClick={toggleAll} className="text-slate-400 hover:text-indigo-600">
                        {selectedContacts.size === filteredContacts.length && filteredContacts.length > 0 ? <CheckSquare size={16} className="text-indigo-600" /> : <Square size={16} />}
                      </button>
                    </th>
                    <th className="px-4 py-4">Name</th>
                    <th className="px-4 py-4">Contact</th>
                    <th className="px-4 py-4">Email</th>
                    <th className="px-4 py-4">Address</th>
                    <th className="px-4 py-4">DOB</th>
                    <th className="px-4 py-4">Anniversary</th>
                    <th className="px-4 py-4">Source</th>
                    <th className="px-4 py-4">Created At</th>
                  </tr>
                </thead>
                <tbody className="text-[13px] font-medium text-slate-600">
                  {isLoading ? (
                    <tr><td colSpan={12} className="py-20 text-center text-slate-400"><Loader2 className="animate-spin mx-auto text-indigo-500 mb-2" size={28} /> Fetching CRM Data...</td></tr>
                  ) : filteredContacts.length > 0 ? (
                    filteredContacts.map((event, index) => {
                      const data = (event.data && typeof event.data === 'object') ? event.data : event;
                      const isSelected = selectedContacts.has(index);
                      const createdAt = data.created_at ? data.created_at.split(' ')[0] : "-";

                      return (
                        <tr key={index}
                          onClick={() => toggleSelection(index)}
                          className={`border-b border-slate-50 hover:bg-slate-50 cursor-pointer transition-colors ${isSelected ? 'bg-indigo-50/30' : ''}`}
                        >
                          <td className="px-4 py-4 text-slate-400">
                            {isSelected ? <CheckSquare size={16} className="text-indigo-600" /> : <Square size={16} />}
                          </td>
                          <td className="px-4 py-4 font-bold text-slate-800">{data.name || "-"}</td>
                          <td className="px-4 py-4 font-mono">{data.phone || "-"}</td>
                          <td className="px-4 py-4">{data.email || "-"}</td>
                          <td className="px-4 py-4 max-w-[150px] truncate">{data.address || "-"}</td>
                          <td className="px-4 py-4">{data.dob || "-"}</td>
                          <td className="px-4 py-4">{data.anniversary || "-"}</td>
                          <td className="px-4 py-4">
                            {data.source ? (
                              <span className="bg-emerald-50 text-emerald-700 border border-emerald-100 px-2 py-0.5 rounded text-[10px] uppercase tracking-wider font-bold">
                                {data.source}
                              </span>
                            ) : "-"}
                          </td>
                          <td className="px-4 py-4">{createdAt}</td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr><td colSpan={12} className="py-16 text-center text-slate-400">No {listType === "enquiry" ? "enquiries" : "contacts"} found.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* --- GROUPS & CAMPAIGNS TAB --- */}
        {activeTab === "groups" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {groups.length === 0 ? (
              <div className="col-span-full py-24 text-center border border-dashed border-slate-300 rounded-lg bg-slate-50">
                <Megaphone size={40} className="mx-auto text-slate-300 mb-4" />
                <h3 className="text-lg font-bold text-slate-700">No Segments Created Yet</h3>
                <p className="text-sm text-slate-500 mt-1 mb-4">Select contacts from the Contact Selector tab to create your first segment.</p>
                <button onClick={() => setActiveTab("contacts")} className="text-indigo-600 font-bold text-sm hover:underline">Go to Contact Selector &rarr;</button>
              </div>
            ) : (
              groups.map((group) => {
                const groupHistory = campaignRuns.filter(run => run.group_name === group.name);

                return (
                  <div key={group.id} className="bg-white border border-slate-200 rounded-lg shadow-sm flex flex-col h-full hover:shadow-md transition-shadow overflow-hidden">
                    <div className="p-6 pb-4">
                      <div className="flex justify-between items-start mb-2">
                        <h3 className="text-lg font-black text-slate-800 line-clamp-1" title={group.name}>{group.name}</h3>
                        <button onClick={() => deleteGroup(group.id)} className="text-slate-300 hover:text-red-500 transition-colors">
                          <Trash2 size={16} />
                        </button>
                      </div>
                      <p className="text-[13px] font-bold text-slate-500 mb-4 flex items-center gap-1.5">
                        <Users size={14} className="text-indigo-500" /> {group.members.length} Audience Members
                      </p>

                      <button
                        onClick={() => setViewingGroup(group)}
                        className="text-[12px] text-slate-600 font-bold border border-slate-200 hover:bg-slate-50 px-3 py-1.5 rounded-md flex items-center gap-2 w-full justify-center transition-colors"
                      >
                        <Eye size={14} /> View Members
                      </button>
                    </div>

                    <div className="px-6 pb-4 flex-1 flex flex-col">
                      <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                        <History size={12} /> Campaign History
                      </h4>

                      {groupHistory.length === 0 ? (
                        <p className="text-[11px] text-slate-400 italic bg-slate-50 p-3 rounded border border-dashed border-slate-200 flex-1 flex items-center justify-center">
                          No campaigns sent yet.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-[140px] overflow-y-auto pr-1 flex-1">
                          {groupHistory.map(run => (
                            <button
                              key={run.id}
                              onClick={() => { setSelectedCampaignRun(run); setIsLogsModalOpen(true); }}
                              className="w-full text-left bg-slate-50 hover:bg-indigo-50 border border-slate-100 hover:border-indigo-200 p-2.5 rounded-md flex justify-between items-center group transition-colors"
                            >
                              <div className="overflow-hidden pr-2">
                                <p className="text-[12px] font-bold text-slate-700 group-hover:text-indigo-700 truncate">{run.template_name}</p>
                                <p className="text-[10px] text-slate-500 mt-0.5">{new Date(run.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</p>
                              </div>
                              <ChevronRight className="text-slate-300 group-hover:text-indigo-500 shrink-0" size={14} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-4 bg-slate-50 border-t border-slate-100 mt-auto">
                      <button
                        onClick={() => {
                          setActiveCampaignGroup(group);
                          setIsCampaignModalOpen(true);
                        }}
                        className="w-full bg-[#10b981] hover:bg-[#059669] text-white text-[12px] font-black px-4 py-3 rounded transition-all uppercase tracking-widest flex justify-center items-center gap-2 shadow-sm"
                      >
                        <Send size={14} /> Launch Campaign
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

      </div>

      {/* =========================================
          MODAL: CAMPAIGN LOGS 
      ============================================= */}
      {isLogsModalOpen && selectedCampaignRun && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-end z-[70]">
          <div className="bg-white h-full w-full max-w-xl shadow-2xl border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-300">
            <div className="p-5 border-b border-slate-100 flex justify-between items-start bg-indigo-600">
              <div>
                <h2 className="text-sm font-black text-white uppercase tracking-widest flex items-center gap-2">
                  <ListOrdered size={16} className="text-indigo-200" /> Delivery Logs
                </h2>
                <p className="text-indigo-200 text-[12px] font-medium mt-1">
                  Template: <strong className="text-white">{selectedCampaignRun.template_name}</strong>
                </p>
              </div>
              <button onClick={() => setIsLogsModalOpen(false)} className="text-indigo-200 hover:text-white bg-indigo-700/50 p-1.5 rounded-full">
                <X size={18} />
              </button>
            </div>

            <div className="flex bg-slate-50 border-b border-slate-200 px-5 py-3 gap-6">
              <div className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                Total: <span className="text-slate-800">{selectedCampaignRun.logs.length}</span>
              </div>
              <div className="text-[11px] font-black uppercase tracking-widest text-green-600">
                Delivered: <span>{selectedCampaignRun.sentCount}</span>
              </div>
              <div className="text-[11px] font-black uppercase tracking-widest text-red-500">
                Failed: <span>{selectedCampaignRun.failCount}</span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 bg-slate-50/50">
              <div className="space-y-2">
                {selectedCampaignRun.logs.map((log: any) => (
                  <div key={log.id} className="bg-white border border-slate-200 p-3.5 rounded-lg shadow-sm">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-bold text-slate-800">{log.recipient_name || "Unknown"}</p>
                        <p className="text-[11px] font-mono text-slate-500 mt-0.5">{log.recipient_phone}</p>
                      </div>
                      <div className="text-right">
                        <span className={`text-[10px] font-bold uppercase tracking-widest px-2 py-1 rounded ${log.status === "SENT" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                          {log.status === "SENT" ? "Delivered" : "Failed"}
                        </span>
                        <p className="text-[10px] text-slate-400 mt-1.5">{new Date(log.created_at).toLocaleTimeString()}</p>
                      </div>
                    </div>
                    {log.status !== "SENT" && (
                      <div className="mt-3 text-[11px] text-red-600 bg-red-50 p-2.5 rounded border border-red-100 font-medium">
                        Error: {log.status.replace("FAILED: ", "")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================
          MODAL: VIEW GROUP MEMBERS
      ============================================= */}
      {viewingGroup && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl border border-slate-100 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h2 className="text-sm font-black text-slate-800 uppercase tracking-widest flex items-center gap-2">
                <Users size={16} className="text-indigo-600" /> {viewingGroup.name} ({viewingGroup.members.length})
              </h2>
              <button onClick={() => setViewingGroup(null)} className="text-slate-400 hover:text-slate-700">
                <X size={18} />
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto">
              {viewingGroup.members.length === 0 ? (
                <div className="p-10 text-center text-slate-400 text-sm font-medium">This group is empty.</div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="bg-white sticky top-0 border-b border-slate-100 shadow-sm z-10">
                    <tr className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                      <th className="px-6 py-3">Name</th>
                      <th className="px-6 py-3">Phone</th>
                      <th className="px-6 py-3 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="text-[13px] font-medium text-slate-600">
                    {viewingGroup.members.map((member: any, index: number) => {
                      const d = member.data && typeof member.data === 'object' ? member.data : member;
                      return (
                        <tr key={index} className="border-b border-slate-50 hover:bg-slate-50">
                          <td className="px-6 py-3 text-slate-800 font-bold">{d.name || "N/A"}</td>
                          <td className="px-6 py-3 font-mono">{d.phone || d.cont || "N/A"}</td>
                          <td className="px-6 py-3 text-right">
                            <button
                              onClick={() => removeMemberFromGroup(viewingGroup.id, index)}
                              className="text-slate-300 hover:text-red-500 transition-colors p-1"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            <div className="p-4 border-t border-slate-100 bg-white flex justify-end">
              <button onClick={() => setViewingGroup(null)} className="bg-slate-200 hover:bg-slate-300 text-slate-700 px-6 py-2 rounded text-[12px] font-black uppercase tracking-widest transition-colors">
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================
          MODAL: ADD TO SEGMENT
      ============================================= */}
      {isGroupModalOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md border border-slate-100 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h2 className="text-sm font-black text-slate-800 uppercase tracking-widest flex items-center gap-2">
                <Users size={16} className="text-indigo-600" /> Save Audience Segment
              </h2>
              <button onClick={() => setIsGroupModalOpen(false)} className="text-slate-400 hover:text-slate-700"><X size={18} /></button>
            </div>

            <div className="p-6">
              <div className="flex gap-6 mb-6">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    className="w-4 h-4 text-indigo-600 accent-indigo-600 cursor-pointer"
                    checked={groupSaveMode === "new"}
                    onChange={() => setGroupSaveMode("new")}
                  />
                  <span className="text-[13px] font-bold text-slate-700">Create New Segment</span>
                </label>

                <label className={`flex items-center gap-2 ${groups.length === 0 ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}>
                  <input
                    type="radio"
                    className="w-4 h-4 text-indigo-600 accent-indigo-600 cursor-pointer"
                    checked={groupSaveMode === "existing"}
                    onChange={() => setGroupSaveMode("existing")}
                    disabled={groups.length === 0}
                  />
                  <span className="text-[13px] font-bold text-slate-700">Add to Existing</span>
                </label>
              </div>

              {groupSaveMode === "new" ? (
                <div className="animate-in fade-in">
                  <label className="block text-[12px] font-bold text-slate-500 uppercase tracking-widest mb-2">New Segment Name</label>
                  <input
                    type="text"
                    autoFocus
                    className="w-full border border-slate-300 rounded p-3 text-[14px] outline-none focus:border-indigo-500 font-medium text-slate-800"
                    placeholder="e.g. Diwali Offers VIP"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                  />
                </div>
              ) : (
                <div className="animate-in fade-in">
                  <label className="block text-[12px] font-bold text-slate-500 uppercase tracking-widest mb-2">Select Target Segment</label>
                  <select
                    className="w-full border border-slate-300 rounded p-3 text-[14px] outline-none focus:border-indigo-500 font-medium text-slate-800"
                    value={selectedExistingGroupId}
                    onChange={(e) => setSelectedExistingGroupId(Number(e.target.value))}
                  >
                    <option value="">-- Choose Segment --</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>{g.name} ({g.members.length} members)</option>
                    ))}
                  </select>
                </div>
              )}

              <p className="text-[12px] text-indigo-600 mt-5 flex items-center gap-1.5 bg-indigo-50 p-2.5 rounded border border-indigo-100 font-bold">
                <CheckSquare size={14} /> Ready to add {selectedContacts.size} selected contacts.
              </p>
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
              <button onClick={() => setIsGroupModalOpen(false)} className="px-4 py-2 text-[12px] font-bold text-slate-500 hover:text-slate-800 uppercase tracking-widest">Cancel</button>
              <button
                onClick={handleSaveToGroup}
                disabled={isSavingGroup}
                className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-5 py-2 rounded text-[12px] font-bold uppercase tracking-widest shadow-sm flex items-center gap-2"
              >
                {isSavingGroup ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {groupSaveMode === "new" ? "Create Segment" : "Merge Contacts"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================
          MODAL: LAUNCH CAMPAIGN
      ============================================= */}
      {isCampaignModalOpen && activeCampaignGroup && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg border border-slate-100 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-emerald-500">
              <h2 className="text-sm font-black text-white uppercase tracking-widest flex items-center gap-2">
                <Megaphone size={16} /> New Campaign
              </h2>
              <button onClick={() => setIsCampaignModalOpen(false)} className="text-emerald-100 hover:text-white"><X size={18} /></button>
            </div>

            <div className="p-6">
              <div className="mb-5 bg-slate-50 border border-slate-200 p-4 rounded-lg">
                <p className="text-[11px] font-black text-slate-400 uppercase tracking-widest mb-1">Target Audience</p>
                <p className="text-[14px] font-bold text-slate-800">{activeCampaignGroup.name} <span className="text-emerald-600">({activeCampaignGroup.members.length} Contacts)</span></p>
              </div>

              <div className="mb-5">
                <label className="block text-[12px] font-bold text-slate-500 uppercase tracking-widest mb-2">Select WhatsApp Template</label>
                {templates.length === 0 ? (
                  <div className="p-3 border border-amber-200 bg-amber-50 text-amber-700 text-[13px] rounded">
                    No APPROVED templates found. Go to Settings to create and approve templates with Meta first.
                  </div>
                ) : (
                  <select
                    className="w-full border border-slate-300 rounded p-3 text-[14px] outline-none focus:border-emerald-500 font-medium text-slate-800 cursor-pointer"
                    value={selectedTemplate}
                    onChange={(e) => setSelectedTemplate(e.target.value)}
                  >
                    <option value="">-- Choose an approved template --</option>
                    {templates.map(t => (
                      <option key={t.id} value={t.name}>{t.name.toUpperCase()}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="border-t border-slate-100 pt-5">
                <label className="block text-[12px] font-bold text-slate-500 uppercase tracking-widest mb-3">Delivery Timing</label>

                <div className="flex gap-4 mb-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      className="w-4 h-4 text-emerald-500 accent-emerald-500 cursor-pointer"
                      checked={scheduleType === "now"}
                      onChange={() => setScheduleType("now")}
                    />
                    <span className="text-[13px] font-bold text-slate-700 flex items-center gap-1.5"><Send size={14} /> Send Immediately</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      className="w-4 h-4 text-emerald-500 accent-emerald-500 cursor-pointer"
                      checked={scheduleType === "scheduled"}
                      onChange={() => setScheduleType("scheduled")}
                    />
                    <span className="text-[13px] font-bold text-slate-700 flex items-center gap-1.5"><Clock size={14} /> Schedule for Later</span>
                  </label>
                </div>

                {scheduleType === "scheduled" && (
                  <div className="flex gap-3 animate-in fade-in slide-in-from-top-2">
                    <div className="flex-1">
                      <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Date</label>
                      <input
                        type="date"
                        min={new Date().toISOString().split('T')[0]}
                        className="w-full border border-slate-300 rounded p-2 text-[13px] outline-none focus:border-emerald-500 font-medium text-slate-800"
                        value={scheduleDate}
                        onChange={(e) => setScheduleDate(e.target.value)}
                      />
                    </div>
                    <div className="flex-1">
                      <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Time</label>
                      <input
                        type="time"
                        className="w-full border border-slate-300 rounded p-2 text-[13px] outline-none focus:border-emerald-500 font-medium text-slate-800"
                        value={scheduleTime}
                        onChange={(e) => setScheduleTime(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="p-5 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
              <button onClick={() => setIsCampaignModalOpen(false)} className="px-4 py-2 text-[12px] font-bold text-slate-500 hover:text-slate-800 uppercase tracking-widest">Cancel</button>
              <button
                onClick={handleLaunchCampaign}
                disabled={!selectedTemplate || isLaunching}
                className="bg-[#10b981] hover:bg-[#059669] disabled:opacity-50 disabled:cursor-not-allowed text-white px-6 py-2 rounded text-[12px] font-black uppercase tracking-widest flex items-center gap-2 shadow-sm"
              >
                {isLaunching ? <Loader2 size={14} className="animate-spin" /> : scheduleType === "now" ? <Send size={14} /> : <Clock size={14} />}
                {isLaunching ? "Launching..." : scheduleType === "now" ? "Send Now" : "Schedule Campaign"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}