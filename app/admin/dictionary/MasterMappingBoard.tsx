"use client";

import { useState, useEffect, useCallback } from "react";
import {
    Loader2, Plus, X, GripVertical, Search, Layers,
    ArrowRight, Trash2, Sparkles, PackageOpen, Check, Edit2
} from "lucide-react";
import { toast } from "sonner";
import {
    getMappingBoard,
    createMasterVariable,
    assignAliasToMaster,
    unassignAlias,
    deleteMasterVariable,
    demoteMasterToRaw,
    updateMasterVariable,
} from "../../actions/variable-actions";

const INDUSTRY_OPTIONS = ["Gym", "Salon", "Pet Clinic", "Aesthetic Clinic", "Car Detailing"];

const industryAccent = (ind: string) => {
    switch (ind) {
        case "Gym": return "emerald";
        case "Salon": return "pink";
        case "Pet Clinic": return "purple";
        case "Aesthetic Clinic": return "blue";
        case "Car Detailing": return "amber";
        default: return "gray";
    }
};

interface RawVar { id: number; master_key: string; label: string; category: string; industry: string; aliases: string[]; }

export default function MasterMappingBoard() {
    const [industry, setIndustry] = useState<string>("Gym");
    const [loading, setLoading] = useState(false);
    const [masters, setMasters] = useState<RawVar[]>([]);
    const [unassigned, setUnassigned] = useState<RawVar[]>([]);
    const [search, setSearch] = useState("");
    const [dragId, setDragId] = useState<number | null>(null);
    const [overMasterId, setOverMasterId] = useState<number | null>(null);
    const [overNewZone, setOverNewZone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [newMasterKey, setNewMasterKey] = useState("");
    // inline edit state for a master's label
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editLabel, setEditLabel] = useState("");
    // search box for the masters column
    const [masterSearch, setMasterSearch] = useState("");

    const load = useCallback(async () => {
        setLoading(true);
        const res = await getMappingBoard(industry);
        setLoading(false);
        if (res.success) {
            setMasters(res.masters || []);
            setUnassigned(res.unassigned || []);
        } else {
            toast.error(res.error || "Failed to load board");
        }
    }, [industry]);

    useEffect(() => { load(); }, [load]);

    // ── Drag handlers ────────────────────────────────────────────────────────
    const onDragStart = (id: number) => setDragId(id);
    const onDragEnd = () => { setDragId(null); setOverMasterId(null); setOverNewZone(false); };

    const dropOnMaster = async (masterId: number) => {
        if (dragId == null || dragId === masterId) { onDragEnd(); return; }
        setBusy(true);
        const res = await assignAliasToMaster(masterId, dragId);
        setBusy(false);
        onDragEnd();
        if (res.success) { toast.success("Alias added to master"); load(); }
        else toast.error(res.error || "Assign failed");
    };

    const dropOnNewZone = async () => {
        if (dragId == null) { onDragEnd(); return; }
        const raw = unassigned.find((u) => u.id === dragId);
        onDragEnd();
        if (!raw) return;
        setBusy(true);
        const res = await createMasterVariable({
            industry,
            master_key: raw.master_key,
            label: raw.label,
            category: "General",
            fromRawId: raw.id,
        });
        setBusy(false);
        if (res.success) { toast.success(`Created master "${raw.label}"`); load(); }
        else toast.error(res.error || "Create failed");
    };

    const handleUnassign = async (masterId: number, alias: string) => {
        setBusy(true);
        const res = await unassignAlias(masterId, alias);
        setBusy(false);
        if (res.success) { toast.success("Alias returned to pool"); load(); }
        else toast.error(res.error || "Unassign failed");
    };

    const handleCreateBlank = async () => {
        const key = newMasterKey.trim();
        if (!key) { toast.error("Enter a master key first"); return; }
        setBusy(true);
        const res = await createMasterVariable({ industry, master_key: key, category: "General" });
        setBusy(false);
        if (res.success) { setNewMasterKey(""); toast.success(`Created master "${key}"`); load(); }
        else toast.error(res.error || "Create failed");
    };

    const handleDeleteMaster = async (id: number, label: string) => {
        const m = masters.find((x) => x.id === id);
        const aliasCount = m?.aliases.length || 0;
        const msg = aliasCount > 0
            ? `Demote master "${label}"? It returns to the unassigned pool as a raw key, and its ${aliasCount} alias(es) are split back out too. Nothing is deleted.`
            : `Demote master "${label}"? It returns to the unassigned pool as a raw key. Nothing is deleted.`;
        if (!confirm(msg)) return;
        setBusy(true);
        const res = await demoteMasterToRaw(id);
        setBusy(false);
        if (res.success) { toast.success("Master demoted to a raw key"); load(); }
        else toast.error(res.error || "Demote failed");
    };

    // ── Inline rename of a master's display label ────────────────────────────
    const startEdit = (m: RawVar) => {
        setEditingId(m.id);
        setEditLabel(m.label);
    };
    const cancelEdit = () => {
        setEditingId(null);
        setEditLabel("");
    };
    const saveEdit = async (id: number) => {
        const label = editLabel.trim();
        if (!label) { toast.error("Name can't be empty"); return; }
        setBusy(true);
        const res = await updateMasterVariable(id, { label });
        setBusy(false);
        if (res.success) {
            toast.success("Master renamed");
            cancelEdit();
            load();
        } else {
            toast.error(res.error || "Rename failed");
        }
    };

    const filteredUnassigned = unassigned.filter((u) =>
        u.master_key.toLowerCase().includes(search.toLowerCase()) ||
        u.label.toLowerCase().includes(search.toLowerCase())
    );

    const filteredMasters = masters.filter((m) =>
        m.master_key.toLowerCase().includes(masterSearch.toLowerCase()) ||
        m.label.toLowerCase().includes(masterSearch.toLowerCase()) ||
        m.aliases.some((a) => a.toLowerCase().includes(masterSearch.toLowerCase()))
    );

    const accent = industryAccent(industry);

    return (
        <div className="bg-[#0d0d10] border border-[#2a2a32] rounded-3xl p-6 shadow-2xl">
            {/* Header: industry switcher */}
            <div className="flex items-center justify-between gap-4 mb-6 flex-wrap">
                <div className="flex items-center gap-3">
                    <Layers className="w-6 h-6 text-blue-400" />
                    <h2 className="text-xl font-bold text-gray-100">Master Mapping Board</h2>
                    <span className="text-xs text-gray-500">drag a raw key onto a master to make it an alias</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    {INDUSTRY_OPTIONS.map((ind) => (
                        <button
                            key={ind}
                            onClick={() => setIndustry(ind)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${industry === ind
                                ? "bg-blue-600 border-blue-500 text-white"
                                : "bg-[#16161a] border-[#2a2a32] text-gray-400 hover:border-blue-500/50"
                                }`}
                        >
                            {ind}
                        </button>
                    ))}
                </div>
            </div>

            {loading ? (
                <div className="py-24 flex flex-col items-center gap-4 text-gray-500">
                    <Loader2 className="w-10 h-10 animate-spin text-blue-500" />
                    <p>Loading {industry} variables…</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

                    {/* ── LEFT: MASTERS ─────────────────────────────────────────── */}
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-gray-300 uppercase tracking-wider">
                                Master Variables ({masters.length})
                            </h3>
                        </div>

                        {/* create blank master */}
                        <div className="flex gap-2">
                            <input
                                value={newMasterKey}
                                onChange={(e) => setNewMasterKey(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && handleCreateBlank()}
                                placeholder="new master key e.g. invoice_url"
                                className="flex-1 bg-[#0a0a0c] border border-[#2a2a32] focus:border-blue-500/50 rounded-xl py-2.5 px-4 outline-none text-sm placeholder:text-gray-700"
                            />
                            <button
                                onClick={handleCreateBlank}
                                disabled={busy}
                                className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-4 rounded-xl text-sm font-medium disabled:opacity-50"
                            >
                                <Plus className="w-4 h-4" /> Master
                            </button>
                        </div>

                        {/* search masters */}
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-600" />
                            <input
                                value={masterSearch}
                                onChange={(e) => setMasterSearch(e.target.value)}
                                placeholder="search masters & their aliases…"
                                className="w-full bg-[#0a0a0c] border border-[#2a2a32] focus:border-blue-500/50 rounded-xl py-2.5 pl-10 pr-4 outline-none text-sm placeholder:text-gray-700"
                            />
                        </div>

                        {/* master cards (drop zones) */}
                        <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
                            {filteredMasters.length === 0 && (
                                <p className="text-gray-600 text-sm py-6 text-center border border-dashed border-[#2a2a32] rounded-2xl">
                                    {masters.length === 0
                                        ? "No masters yet. Create one above, or drag a raw key into the green zone below."
                                        : "No masters match your search."}
                                </p>
                            )}

                            {filteredMasters.map((m) => {
                                const isOver = overMasterId === m.id;
                                return (
                                    <div
                                        key={m.id}
                                        onDragOver={(e) => { e.preventDefault(); setOverMasterId(m.id); }}
                                        onDragLeave={() => setOverMasterId((cur) => (cur === m.id ? null : cur))}
                                        onDrop={() => dropOnMaster(m.id)}
                                        className={`rounded-2xl border p-4 transition-all ${isOver
                                            ? "border-blue-400 bg-blue-500/10 ring-2 ring-blue-500/30"
                                            : "border-[#2a2a32] bg-[#16161a]"
                                            }`}
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0 flex-1">
                                                {editingId === m.id ? (
                                                    <input
                                                        autoFocus
                                                        value={editLabel}
                                                        onChange={(e) => setEditLabel(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key === "Enter") saveEdit(m.id);
                                                            if (e.key === "Escape") cancelEdit();
                                                        }}
                                                        className="w-full bg-[#0a0a0c] border border-blue-500/50 rounded-lg py-1.5 px-3 outline-none text-gray-100 font-semibold text-sm"
                                                    />
                                                ) : (
                                                    <h4 className="font-semibold text-gray-100 truncate">{m.label}</h4>
                                                )}
                                                <code className="text-blue-400 text-xs font-mono">{m.master_key}</code>
                                            </div>

                                            <div className="flex items-center gap-1 shrink-0">
                                                {editingId === m.id ? (
                                                    <>
                                                        <button
                                                            onClick={() => saveEdit(m.id)}
                                                            disabled={busy}
                                                            className="p-1.5 rounded-lg hover:bg-emerald-500/10 text-gray-500 hover:text-emerald-400 transition-all disabled:opacity-50"
                                                            title="Save name"
                                                        >
                                                            <Check className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            onClick={cancelEdit}
                                                            className="p-1.5 rounded-lg hover:bg-gray-500/10 text-gray-500 hover:text-gray-300 transition-all"
                                                            title="Cancel"
                                                        >
                                                            <X className="w-4 h-4" />
                                                        </button>
                                                    </>
                                                ) : (
                                                    <>
                                                        <button
                                                            onClick={() => startEdit(m)}
                                                            className="p-1.5 rounded-lg hover:bg-blue-500/10 text-gray-500 hover:text-blue-400 transition-all"
                                                            title="Rename master"
                                                        >
                                                            <Edit2 className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            onClick={() => handleDeleteMaster(m.id, m.label)}
                                                            className="p-1.5 rounded-lg hover:bg-amber-500/10 text-gray-500 hover:text-amber-400 transition-all"
                                                            title="Demote to raw key (returns to unassigned, nothing deleted)"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </div>

                                        {/* aliases — one per line */}
                                        <div className="mt-3 flex flex-col gap-2">
                                            {m.aliases.length === 0 ? (
                                                <span className="text-[11px] text-gray-600 italic">
                                                    {isOver ? "drop to add as alias" : "no aliases — drag raw keys here"}
                                                </span>
                                            ) : (
                                                m.aliases.map((a) => (
                                                    <span
                                                        key={a}
                                                        className="group flex w-full items-center justify-between gap-1 bg-[#0a0a0c] border border-[#2a2a32] rounded-lg pl-3 pr-1.5 py-1.5 text-xs font-mono text-gray-300"
                                                    >
                                                        <span className="truncate">{a}</span>
                                                        <button
                                                            onClick={() => handleUnassign(m.id, a)}
                                                            className="p-0.5 rounded hover:bg-red-500/20 text-gray-600 hover:text-red-400 shrink-0"
                                                            title="Return to pool"
                                                        >
                                                            <X className="w-3 h-3" />
                                                        </button>
                                                    </span>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* ── RIGHT: UNASSIGNED RAW KEYS ────────────────────────────── */}
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-gray-300 uppercase tracking-wider">
                                Unassigned Keys ({unassigned.length})
                            </h3>
                            {busy && <Loader2 className="w-4 h-4 animate-spin text-blue-400" />}
                        </div>

                        {/* search */}
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-600" />
                            <input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="filter raw keys…"
                                className="w-full bg-[#0a0a0c] border border-[#2a2a32] focus:border-blue-500/50 rounded-xl py-2.5 pl-10 pr-4 outline-none text-sm placeholder:text-gray-700"
                            />
                        </div>

                        {/* "drop to create new master" zone */}
                        <div
                            onDragOver={(e) => { e.preventDefault(); setOverNewZone(true); }}
                            onDragLeave={() => setOverNewZone(false)}
                            onDrop={dropOnNewZone}
                            className={`rounded-2xl border-2 border-dashed p-4 text-center text-xs transition-all ${overNewZone
                                ? "border-emerald-400 bg-emerald-500/10 text-emerald-300"
                                : "border-[#2a2a32] text-gray-600"
                                }`}
                        >
                            <Sparkles className="w-4 h-4 inline mr-1 -mt-0.5" />
                            Drop a key here to promote it into a brand-new master
                        </div>

                        {/* raw chips — one per line */}
                        <div className="flex flex-col gap-2 max-h-[52vh] overflow-y-auto pr-1">
                            {filteredUnassigned.length === 0 ? (
                                <div className="w-full py-10 flex flex-col items-center gap-2 text-gray-600">
                                    <PackageOpen className="w-8 h-8" />
                                    <p className="text-sm">
                                        {unassigned.length === 0
                                            ? `All ${industry} keys are mapped 🎉`
                                            : "No keys match your filter"}
                                    </p>
                                </div>
                            ) : (
                                filteredUnassigned.map((u) => (
                                    <div
                                        key={u.id}
                                        draggable
                                        onDragStart={() => onDragStart(u.id)}
                                        onDragEnd={onDragEnd}
                                        className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 cursor-grab active:cursor-grabbing select-none transition-all ${dragId === u.id
                                            ? "opacity-40 border-blue-500 bg-blue-500/10"
                                            : "border-[#2a2a32] bg-[#16161a] hover:border-blue-500/50 hover:bg-[#1c1c22]"
                                            }`}
                                        title={u.master_key}
                                    >
                                        <GripVertical className="w-4 h-4 text-gray-600 shrink-0" />
                                        <span className="text-sm text-gray-200 flex-1 truncate">{u.label}</span>
                                        <code className="text-[10px] text-gray-600 font-mono shrink-0">{u.master_key}</code>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* progress footer */}
            {!loading && (
                <div className="mt-6 pt-4 border-t border-[#2a2a32] flex items-center justify-between text-xs text-gray-500">
                    <span>
                        {industry}: {masters.length} masters · {unassigned.length} keys still unassigned
                    </span>
                    {unassigned.length === 0 && masters.length > 0 && (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                            <Check className="w-3.5 h-3.5" /> fully mapped
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}