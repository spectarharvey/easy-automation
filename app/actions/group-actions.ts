"use server";

import { prisma } from "@/lib/prisma";

export async function getCampaignGroups(tenantId: string | number) {
    const id = Number(tenantId);
    try {
        const groups = await prisma.campaign_group.findMany({ 
            where: { tenant_id: id },
            orderBy: { created_at: 'desc' }
        });
        // Parse the members string back into a JSON array for the frontend
        return { 
            success: true, 
            groups: groups.map(g => ({ ...g, members: JSON.parse(g.members || "[]") })) 
        };
    } catch(e: any) { 
        return { success: false, error: e.message }; 
    }
}

export async function createCampaignGroup(tenantId: string | number, name: string, members: any[]) {
    const id = Number(tenantId);
    try {
        const newGroup = await prisma.campaign_group.create({
            data: { 
                tenant_id: id, 
                name: name, 
                members: JSON.stringify(members) 
            }
        });
        return { success: true, group: { ...newGroup, members: JSON.parse(newGroup.members) } };
    } catch(e: any) { 
        return { success: false, error: e.message }; 
    }
}

export async function deleteCampaignGroupDb(groupId: number) {
    try {
        await prisma.campaign_group.delete({ where: { id: groupId } });
        return { success: true };
    } catch(e: any) { 
        return { success: false, error: e.message }; 
    }
}

export async function updateGroupMembers(groupId: number, members: any[]) {
    try {
        await prisma.campaign_group.update({
            where: { id: groupId },
            data: { members: JSON.stringify(members) }
        });
        return { success: true };
    } catch(e: any) { 
        return { success: false, error: e.message }; 
    }
}