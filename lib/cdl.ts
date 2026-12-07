import { supabaseAdmin } from "@/lib/supabase";
import { sendPushNotification } from "@/lib/push.service";

export async function getCDLReviewCategories(userId: number, creatorId: number) {
  const { data: creator, error: creatorError } = await supabaseAdmin.from("users")
    .select("darkstore_id").eq("id", creatorId).single();
  if (creatorError) throw new Error(creatorError.message);
  if (creator.darkstore_id == null) return [];

  const [mappings, categories] = await Promise.all([
    supabaseAdmin.from("cdl_assignments").select("supercategory_id")
      .eq("cdl_user_id", userId).eq("warehouse_id", String(creator.darkstore_id)),
    supabaseAdmin.from("categories").select("*"),
  ]);
  if (mappings.error) throw new Error(mappings.error.message);
  if (categories.error) throw new Error(categories.error.message);
  const supercategories = new Set((mappings.data ?? []).map(mapping => String(mapping.supercategory_id)));
  return (categories.data ?? []).filter(category => {
    const supercategoryId = category.supercategory_id ?? category.super_category_id ?? category.supercategoryid ?? category.superCategoryId;
    return supercategoryId != null && supercategories.has(String(supercategoryId));
  }).map(category => ({ id: category.id as string, name: (category.category_name ?? category.name) as string }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function notifyCDLAction(data: Record<string, unknown>, action: string) {
  const directRestock = data.type === "RESTOCK" && data.status === "OPEN";
  const recipients = new Set<number>();
  if (data.notify_user_id) recipients.add(Number(data.notify_user_id));
  if (action === "APPROVE" && data.status === "OPEN" && data.creator_id) recipients.add(Number(data.creator_id));
  await Promise.all([...recipients].map(async userId => {
    try {
      await sendPushNotification(userId, {
        title: directRestock ? "Restock requirement assigned" : data.status === "CDL_REJECTED" ? "Requirement rejected by CDL" : data.status === "OPEN" ? "Requirement approved" : "Requirement awaiting CDL review",
        body: directRestock ? "A restock requirement has been assigned to you." : data.status === "CDL_REJECTED" ? "Open the requirement to view the rejection reason." : data.status === "OPEN" ? "The requirement has been released to supply." : "A requirement is ready for your review.",
        url: `/requirements/${data.id}?userId=${userId}`,
      });
    } catch (error) { console.error("CDL notification failed", error); }
  }));
}

export async function cdlAction(id: string, userId: number, action: string, data: unknown, updatedAt?: string) {
  return supabaseAdmin.rpc("cdl_requirement_action", {
    p_id: id, p_user: userId, p_action: action, p_data: data,
    p_expected_updated_at: updatedAt ?? null,
  });
}
