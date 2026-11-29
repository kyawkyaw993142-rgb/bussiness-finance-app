
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://kyawkyaw993142-rgb.github.io",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const respond = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });

  try {
    if (req.method !== "POST") {
      return respond({ error: "Method not allowed" }, 405);
    }

    // Check login token
    const authHeader = req.headers.get("Authorization");

    if (!authHeader?.startsWith("Bearer ")) {
      return respond({ error: "Login required" }, 401);
    }

    const token = authHeader.slice(7);

    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!url || !anonKey || !serviceKey) {
      return respond({ error: "Server configuration missing" }, 500);
    }

    // Verify logged-in user
    const authClient = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data: userData, error: userError } =
      await authClient.auth.getUser(token);

    if (userError || !userData.user) {
      return respond({ error: "Invalid login session" }, 401);
    }

    const user = userData.user;

    // Read form data
    const { businessId, staffId, pin } = await req.json();

    const cleanId = String(staffId ?? "").trim().toLowerCase();
    const cleanPin = String(pin ?? "").trim();
    const cleanBusinessId = String(businessId ?? "").trim();

    if (!cleanBusinessId) {
      return respond({ error: "Business ID is required" }, 400);
    }

    if (!/^[a-z0-9_-]{3,30}$/.test(cleanId)) {
      return respond({ error: "Invalid Staff ID" }, 400);
    }

    if (!/^\d{6}$/.test(cleanPin)) {
      return respond({ error: "PIN must be 6 digits" }, 400);
    }

    // Admin connection
    const admin = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    // Verify business owner
    const { data: membership, error: memberError } = await admin
      .from("business_members")
      .select("role, active")
      .eq("business_id", cleanBusinessId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (memberError) {
      return respond({
        error: "Membership check failed",
        details: memberError.message,
      }, 500);
    }

    if (
      !membership ||
      membership.role !== "owner" ||
      membership.active !== true
    ) {
      return respond({ error: "Only owner can create staff" }, 403);
    }

    // Check globally unique Staff ID
    const { data: existing, error: checkError } = await admin
      .from("business_members")
      .select("id")
      .ilike("staff_id", cleanId)
      .limit(1);

    if (checkError) {
      return respond({
        error: "Staff ID check failed",
        details: checkError.message,
      }, 500);
    }

    if (existing && existing.length > 0) {
      return respond({ error: "Staff ID already exists" }, 409);
    }

    // Create login account
    const staffEmail =
      `staff-${cleanBusinessId}-${cleanId}@staff.businessfinance.app`;

    const { data: created, error: createError } =
      await admin.auth.admin.createUser({
        email: staffEmail,
        password: cleanPin,
        email_confirm: true,
        user_metadata: {
          staff_id: cleanId,
          business_id: cleanBusinessId,
        },
      });

    if (createError || !created.user) {
      return respond({
        error: "Staff login creation failed",
        details: createError?.message,
      }, 400);
    }

    // Add staff membership
    const { error: insertError } = await admin
      .from("business_members")
      .insert({
        business_id: cleanBusinessId,
        user_id: created.user.id,
        role: "staff",
        active: true,
        staff_id: cleanId,
      });

    if (insertError) {
      await admin.auth.admin.deleteUser(created.user.id);

      return respond({
        error: "Staff registration failed",
        details: insertError.message,
      }, 400);
    }

    return respond({
      success: true,
      message: "Staff account created successfully",
      staffId: cleanId,
    });

  } catch (error) {
    return respond({
      error: "Server error",
      details: error instanceof Error ? error.message : String(error),
    }, 500);
  }
});
