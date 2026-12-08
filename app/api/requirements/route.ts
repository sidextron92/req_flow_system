import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, STORAGE_BUCKET } from "@/lib/supabase";
import { toDBType } from "@/lib/requirement-type.map";
import { formTextLength, matchesFormTextLength } from "@/lib/form-data";

const AUDIO_BUCKET = "reqflow_audio";
const EXTRACTION_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

// GET /api/requirements?userId=123
export async function GET(req: NextRequest) {
  const userId = req.nextUrl.searchParams.get("userId");
  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from("requirements")
    .select(`
      id, type, status, label_name, label_id, is_generic,
      category_id, category_name, expiry_date,
      notes, remarks, qty_required, expected_price, attachments, comment_log, created_at, updated_at,
      assigned_to_user_id, assigned_date, products_suggested_count, parent_requirement_id,
      assignee:users!requirements_assigned_to_user_id_fkey ( name ),
      requirement_products ( id, product_id, product_name, notes )
    `)
    .eq("created_by", userId)
    .neq("status", "DRAFT")
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data });
}

// POST /api/requirements
// multipart/form-data with fields + image files
export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-reqflow-request-id") ?? crypto.randomUUID();
  const startedAt = Date.now();
  const log = (event: string, details: Record<string, unknown> = {}) => {
    console.info("[requirements:create]", JSON.stringify({ requestId, event, ...details }));
  };

  log("request_received", {
    contentLength: req.headers.get("content-length"),
    userAgent: req.headers.get("user-agent"),
  });

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (error) {
    console.error("[requirements:create]", JSON.stringify({
      requestId,
      event: "form_parse_failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    return NextResponse.json(
      { error: `The upload was interrupted before it reached the server. Reference: ${requestId}` },
      { status: 400 }
    );
  }

  const userId      = formData.get("userId") as string;
  const typeRaw     = formData.get("type") as string;   // UI value e.g. "New Label"
  const notesRaw    = formData.get("notes") as string | null;
  const labelName   = formData.get("labelName") as string | null;
  const labelId     = formData.get("labelId") as string | null;
  const categoryId  = formData.get("categoryId") as string | null;
  const categoryName = formData.get("categoryName") as string | null;
  const expiryDate  = formData.get("expiryDate") as string | null;
  const remarks     = formData.get("remarks") as string | null;
  const isGeneric   = formData.get("isGeneric") === "true";
  const expectedImageCountRaw = formData.get("clientImageCount");
  const expectedNotesLengthRaw = formData.get("clientNotesLength");
  const expectedImageCount = expectedImageCountRaw === null ? null : Number(expectedImageCountRaw);
  const expectedNotesLength = expectedNotesLengthRaw === null ? null : Number(expectedNotesLengthRaw);
  const imageFiles = formData.getAll("images") as File[];

  log("form_parsed", {
    userId,
    type: typeRaw,
    imageCount: imageFiles.length,
    expectedImageCount,
    notesLength: notesRaw?.length ?? 0,
    normalizedNotesLength: formTextLength(notesRaw ?? ""),
    expectedNotesLength,
    imageSizes: imageFiles.map((file) => file.size),
    imageTypes: imageFiles.map((file) => file.type),
  });

  // Products — sent as JSON string
  const productsRaw = formData.get("products") as string | null;
  const products: { product_id?: string; product_name: string; notes?: string }[] =
    productsRaw ? JSON.parse(productsRaw) : [];

  if (!userId || !typeRaw) {
    return NextResponse.json({ error: "userId and type are required" }, { status: 400 });
  }

  if (
    (expectedImageCount !== null && Number.isInteger(expectedImageCount) && expectedImageCount !== imageFiles.length) ||
    (expectedNotesLength !== null && Number.isInteger(expectedNotesLength) && !matchesFormTextLength(notesRaw ?? "", expectedNotesLength))
  ) {
    console.error("[requirements:create]", JSON.stringify({
      requestId,
      event: "incomplete_form_data",
      expectedImageCount,
      receivedImageCount: imageFiles.length,
      expectedNotesLength,
      receivedNotesLength: notesRaw?.length ?? 0,
      normalizedNotesLength: formTextLength(notesRaw ?? ""),
    }));
    return NextResponse.json(
      { error: `The upload was incomplete. Check your connection and retry. Reference: ${requestId}` },
      { status: 400 }
    );
  }

  // Map UI type → DB enum
  const type = toDBType(typeRaw);

  if (isGeneric && type !== "NEW_VARIETY") {
    return NextResponse.json(
      { error: "Generic requirements are only supported for New Variety" },
      { status: 400 }
    );
  }

  const { data: creator, error: creatorError } = await supabaseAdmin.from("users")
    .select("role").eq("id", userId).single();
  if (creatorError) return NextResponse.json({ error: creatorError.message }, { status: creatorError.code === "PGRST116" ? 404 : 500 });
  if (creator.role === "bijnisTrader") {
    const hasNotes = typeof notesRaw === "string" && notesRaw.trim().length > 0;
    const hasImage = imageFiles.some(file => file instanceof File && file.size > 0 && EXTRACTION_IMAGE_TYPES.has(file.type));
    let hasProductImage = false;
    if (type === "RESTOCK") {
      try {
        const raw = formData.get("productImages");
        const productImages = typeof raw === "string" ? JSON.parse(raw) : null;
        hasProductImage = products.some(product => product.product_id && typeof productImages?.[product.product_id] === "string" && /^https?:\/\//i.test(productImages[product.product_id]));
      } catch { /* Malformed image metadata cannot satisfy the submission requirement. */ }
    }
    const hasRemarks = type === "RESTOCK" && typeof remarks === "string" && remarks.trim().length > 0;
    if (!hasNotes && !hasImage && !hasProductImage && !hasRemarks) {
      return NextResponse.json({ error: type === "RESTOCK"
        ? "Please add remarks or select a product with an image before submitting."
        : "Please add notes or at least one image before submitting." }, { status: 400 });
    }
  }

  // ── Upload images to Supabase Storage (parallel) ───────────
  const attachments: { url: string; file_name: string; storage_path: string }[] = [];

  if (imageFiles.some((file) => !EXTRACTION_IMAGE_TYPES.has(file.type))) {
    return NextResponse.json(
      { error: "Unsupported image format. Please upload JPEG, PNG, GIF, or WEBP files." },
      { status: 400 }
    );
  }

  const imageUploadResults = await Promise.all(
    imageFiles.map(async (file) => {
      const ext = file.name.split(".").pop();
      const storagePath = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const buffer = Buffer.from(await file.arrayBuffer());

      const { error: uploadError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET)
        .upload(storagePath, buffer, { contentType: file.type, upsert: false });

      if (uploadError) return { error: uploadError.message };

      const { data: urlData } = supabaseAdmin.storage
        .from(STORAGE_BUCKET)
        .getPublicUrl(storagePath);

      return { attachment: { url: urlData.publicUrl, file_name: file.name, storage_path: storagePath } };
    })
  );

  for (const result of imageUploadResults) {
    if ("error" in result) {
      console.error("[requirements:create]", JSON.stringify({
        requestId,
        event: "image_upload_failed",
        error: result.error,
      }));
      return NextResponse.json({ error: `Image upload failed: ${result.error}` }, { status: 500 });
    }
    attachments.push(result.attachment);
  }

  // ── Attach product images (Restock manual flow) ────────────
  const productImagesRaw = formData.get("productImages") as string | null;
  if (productImagesRaw) {
    try {
      const productImages: Record<string, string> = JSON.parse(productImagesRaw);
      for (const [productId, url] of Object.entries(productImages)) {
        if (url) {
          attachments.push({
            url,
            file_name: `Product ${productId}`,
            storage_path: `product-image:${productId}`,
          });
        }
      }
    } catch {
      // Ignore malformed productImages JSON
    }
  }

  // ── Upload voice note + transcribe ─────────────────────────
  const voiceNoteFile = formData.get("voiceNote") as File | null;
  let voiceStoragePath: string | null = null;
  let voicePublicUrl: string | null = null;

  if (voiceNoteFile && voiceNoteFile.size > 0) {
    const ext = voiceNoteFile.name.split(".").pop() ?? "webm";
    voiceStoragePath = `${userId}/voice/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    const arrayBuffer = await voiceNoteFile.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { error: voiceUploadError } = await supabaseAdmin.storage
      .from(AUDIO_BUCKET)
      .upload(voiceStoragePath, buffer, { contentType: voiceNoteFile.type, upsert: false });

    if (voiceUploadError) {
      return NextResponse.json({ error: `Voice note upload failed: ${voiceUploadError.message}` }, { status: 500 });
    }

    const { data: voiceUrlData } = supabaseAdmin.storage
      .from(AUDIO_BUCKET)
      .getPublicUrl(voiceStoragePath);

    voicePublicUrl = voiceUrlData.publicUrl;

    // Add to attachments so it's visible alongside images
    attachments.push({
      url: voicePublicUrl,
      file_name: voiceNoteFile.name,
      storage_path: `audio:${voiceStoragePath}`,   // prefix so re-extract knows which bucket
    });

  }

  // ── Insert requirement ─────────────────────────────────────
  const { data: req_, error: reqError } = await supabaseAdmin
    .from("requirements")
    .insert({
      type,
      notes:         notesRaw     || null,
      label_name:    labelName    || null,
      label_id:      labelId      || null,
      is_generic:    isGeneric,
      category_id:   categoryId   || null,
      category_name: categoryName || null,
      expiry_date:   expiryDate   || null,
      remarks:       remarks      || null,
      attachments,
      created_by:    parseInt(userId, 10),
      updated_by:    parseInt(userId, 10),
    })
    .select("id")
    .single();

  if (reqError) {
    console.error("[requirements:create]", JSON.stringify({
      requestId,
      event: "requirement_insert_failed",
      error: reqError.message,
    }));
    return NextResponse.json({ error: reqError.message }, { status: 500 });
  }

  const requirementId = req_.id;

  // ── Insert products (Restock supports multiple) ────────────
  if (products.length > 0) {
    const rows = products.map((p) => ({
      requirement_id: requirementId,
      product_id:     p.product_id || null,
      product_name:   p.product_name,
      notes:          p.notes || null,
    }));

    const { error: prodError } = await supabaseAdmin
      .from("requirement_products")
      .insert(rows);

    if (prodError) {
      console.error("[requirements:create]", JSON.stringify({
        requestId,
        event: "products_insert_failed",
        requirementId,
        error: prodError.message,
      }));
      return NextResponse.json({ error: prodError.message }, { status: 500 });
    }
  }

  log("completed", {
    requirementId,
    attachmentCount: attachments.length,
    durationMs: Date.now() - startedAt,
  });

  return NextResponse.json(
    {
      data: {
        id:            requirementId,
        request_id:    requestId,
        // Image paths are plain strings; voice path is prefixed with "audio:"
        storage_paths: attachments.map((a) => a.storage_path),
      },
    },
    { status: 201 }
  );
}
