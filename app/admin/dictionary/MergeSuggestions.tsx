"use client";

import { useState } from "react";
import { GitMerge, Loader2, X, AlertTriangle, CheckCircle2, Search } from "lucide-react";
import { toast } from "sonner";
import { suggestVariableMerges, mergeVariables } from "../../actions/variable-actions";

interface Props {
    // called after a successful merge so the parent page can re-fetch its list
    onMerged: () => void;
}

export default function MergeSuggestions({ onMerged }: Props) {
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [merging, setMerging] = useState<string | null>(null);
    const [groups, setGroups] = useState<any[]>([]);

    // per-group UI state: which member is the chosen master, which are checked dupes
    const [chosenMaster, setChosenMaster] = useState<Record<string, number>>({});
    const [checkedDupes, setCheckedDupes] = useState<Record<string, Set<number>>>({});

    const scan = async () => {
        setOpen(true);
        setLoading(true);
        const res = await suggestVariableMerges(); // all industries
        setLoading(false);
        if (!res.success) {
            toast.error(res.error || "Scan failed");
            return;
        }
        setGroups(res.suggestions || []);

        // default: first member = master, all others checked as dupes
        const cm: Record<string, number> = {};
        const cd: Record<string, Set<number>> = {};
        for (const g of res.suggestions || []) {
            cm[g.id] = g.members[0].id;
            cd[g.id] = new Set(g.members.slice(1).map((m: any) => m.id));
        }
        setChosenMaster(cm);
        setCheckedDupes(cd);

        if ((res.suggestions || []).length === 0) {
            toast.success("No duplicate candidates found. Your dictionary is clean!");
        }
    };

    const setMaster = (groupId: string, memberId: number) => {
        setChosenMaster((prev) => ({ ...prev, [groupId]: memberId }));
        // a master can't also be a checked dupe
        setCheckedDupes((prev) => {
            const next = new Set(prev[groupId] || []);
            next.delete(memberId);
            return { ...prev, [groupId]: next };
        });
    };

    const toggleDupe = (groupId: string, memberId: number) => {
        setCheckedDupes((prev) => {
            const next = new Set(prev[groupId] || []);
            next.has(memberId) ? next.delete(memberId) : next.add(memberId);
            return { ...prev, [groupId]: next };
        });
    };

    const doMerge = async (group: any) => {
        const masterId = chosenMaster[group.id];
        const dupeIds = [...(checkedDupes[group.id] || [])];
        if (!masterId || dupeIds.length === 0) {
            toast.error("Pick a master and at least one duplicate to fold in.");
            return;
        }
        setMerging(group.id);
        const res = await mergeVariables(masterId, dupeIds);
        setMerging(null);
        if (res.success) {
            toast.success(`Merged ${res.mergedCount} into "${res.master}".`);
            // remove this group from the list locally
            setGroups((prev) => prev.filter((g) => g.id !== group.id));
            onMerged(); // tell parent to refresh
        } else {
            toast.error(res.error || "Merge failed");
        }
    };

    return (
        <>
            <button
                onClick={scan}
                className="flex items-center gap-2 bg-fuchsia-600 hover:bg-fuchsia-700 text-white px-5 py-2.5 rounded-xl font-medium transition-all shadow-lg shadow-fuchsia-900/20 active:scale-95"
            >
                <GitMerge className="w-5 h-5" />
                Find &amp; Merge Duplicates
            </button>

            {open && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
                    <div className="bg-[#16161a] border border-[#2a2a32] rounded-3xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col shadow-2xl">
                        {/* header */}
                        <div className="flex items-center justify-between p-6 border-b border-[#2a2a32]">
                            <h2 className="text-xl font-bold flex items-center gap-2 text-gray-100">
                                <GitMerge className="w-5 h-5 text-fuchsia-400" />
                                Review Suggested Merges
                            </h2>
                            <button
                                onClick={() => setOpen(false)}
                                className="p-2 rounded-xl hover:bg-[#25252d] text-gray-400 hover:text-white transition-all"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* body */}
                        <div className="p-6 overflow-y-auto space-y-5">
                            {loading ? (
                                <div className="py-16 flex flex-col items-center gap-4 text-gray-500">
                                    <Loader2 className="w-10 h-10 animate-spin text-fuchsia-500" />
                                    <p>Scanning for duplicates…</p>
                                </div>
                            ) : groups.length === 0 ? (
                                <div className="py-16 flex flex-col items-center gap-4 text-gray-500">
                                    <CheckCircle2 className="w-12 h-12 text-emerald-600" />
                                    <p>No duplicate candidates. Nothing to merge.</p>
                                </div>
                            ) : (
                                groups.map((g) => {
                                    const isHigh = g.confidence === "high";
                                    return (
                                        <div key={g.id} className="bg-[#0a0a0c] border border-[#2a2a32] rounded-2xl p-5">
                                            <div className="flex items-center gap-2 mb-3 flex-wrap">
                                                <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border bg-gray-800 text-gray-300 border-gray-700">
                                                    {g.industry}
                                                </span>
                                                <span
                                                    className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border flex items-center gap-1 ${isHigh
                                                        ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/20"
                                                        : "bg-amber-500/10 text-amber-300 border-amber-500/20"
                                                        }`}
                                                >
                                                    {isHigh ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                                                    {g.confidence} confidence
                                                </span>
                                                <span className="text-xs text-gray-500">{g.reason}</span>
                                            </div>

                                            {/* members: radio = master, checkbox = fold in */}
                                            <div className="space-y-2">
                                                <div className="grid grid-cols-[auto_auto_1fr] gap-x-3 text-[10px] uppercase tracking-wider text-gray-600 px-1">
                                                    <span>Master</span>
                                                    <span>Fold in</span>
                                                    <span>Variable</span>
                                                </div>
                                                {g.members.map((m: any) => {
                                                    const isMaster = chosenMaster[g.id] === m.id;
                                                    const isChecked = checkedDupes[g.id]?.has(m.id) || false;
                                                    return (
                                                        <div key={m.id} className="grid grid-cols-[auto_auto_1fr] gap-x-3 items-center py-1.5">
                                                            <input
                                                                type="radio"
                                                                name={`master-${g.id}`}
                                                                checked={isMaster}
                                                                onChange={() => setMaster(g.id, m.id)}
                                                                className="accent-fuchsia-500 w-4 h-4 cursor-pointer"
                                                            />
                                                            <input
                                                                type="checkbox"
                                                                checked={isChecked}
                                                                disabled={isMaster}
                                                                onChange={() => toggleDupe(g.id, m.id)}
                                                                className="accent-blue-500 w-4 h-4 cursor-pointer disabled:opacity-30"
                                                            />
                                                            <div className="min-w-0">
                                                                <code className="text-blue-400 text-sm font-mono">{m.master_key}</code>
                                                                <span className="text-gray-500 text-xs ml-2">{m.label}</span>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            <div className="flex justify-end mt-4">
                                                <button
                                                    onClick={() => doMerge(g)}
                                                    disabled={merging === g.id}
                                                    className="flex items-center gap-2 bg-fuchsia-600 hover:bg-fuchsia-700 text-white text-sm font-semibold px-4 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-50"
                                                >
                                                    {merging === g.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitMerge className="w-4 h-4" />}
                                                    Merge into master
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {/* footer */}
                        <div className="p-4 border-t border-[#2a2a32] text-center">
                            <p className="text-[11px] text-gray-600">
                                Merging folds the duplicate keys into the master's <span className="text-gray-400">aliases</span> and deletes the duplicate rows. High-confidence = identical formatting. Low-confidence = verify they mean the same thing.
                            </p>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}