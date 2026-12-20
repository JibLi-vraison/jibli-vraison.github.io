import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const PROJECT_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
const SERVICE_ROLE_KEY = SECRET_KEYS.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const PUBLISHABLE_KEYS = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
const PUBLISHABLE_KEY = PUBLISHABLE_KEYS.default ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const admin = createClient(PROJECT_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const allowedOrigins = new Set(["https://jibli-vraison.github.io"]);
const corsHeaders = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://jibli-vraison.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

function json(data: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
function fail(message: string, status = 400, origin: string | null = null) {
  return json({ error: message }, status, origin);
}
function str(v: unknown, max = 160): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function validPhone(v: string) { return /^[+0-9 ()-]{8,20}$/.test(v); }
function randomHex(bytes = 32) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function currentMoroccoHour() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Casablanca", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  return Number(parts.find((p) => p.type === "hour")?.value ?? "0");
}
async function getServerDrivingDistanceKm(
  pickupLat: number, pickupLng: number, destinationLat: number, destinationLng: number,
): Promise<number> {
  const apiKey = Deno.env.get("GOOGLE_MAPS_API_KEY") ?? "";
  if (!apiKey) throw new Error("Server route service is not configured");
  const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "routes.distanceMeters",
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: pickupLat, longitude: pickupLng } } },
      destination: { location: { latLng: { latitude: destinationLat, longitude: destinationLng } } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_UNAWARE",
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    // Do not return Google's raw response: it may contain configuration details.
    throw new Error("Could not calculate the route. Please try again.");
  }
  const result = await response.json();
  const meters = Number(result?.routes?.[0]?.distanceMeters);
  if (!Number.isFinite(meters) || meters <= 0) {
    throw new Error("No driving route found between these locations.");
  }
  return meters / 1000;
}
function calculatePrice(distance: number) {
  if (!Number.isFinite(distance) || distance <= 0) {
    throw new Error("Invalid route distance");
  }
  const billedKm = Math.ceil(distance);
  let price: number;
  if (billedKm <= 4) price = 20;
  else if (billedKm <= 9) price = 20 + billedKm;
  else if (billedKm === 10) price = 35;
  else price = 35 + 2 * (billedKm - 10);
  return { price, tariff: "standard", billed_km: billedKm };
}
async function requirePublishable(req: Request) {
  const key = req.headers.get("apikey") ?? "";
  if (!PUBLISHABLE_KEY || key !== PUBLISHABLE_KEY) throw new Error("Invalid application key");
}
async function requireUser(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) throw new Error("Authentication required");
  const userClient = createClient(PROJECT_URL, PUBLISHABLE_KEY, {
    global: { headers: { Authorization: auth } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) throw new Error("Invalid or expired session");
  const { data: profile, error: profileError } = await admin
    .from("profiles").select("id, role, display_name, active").eq("id", data.user.id).maybeSingle();
  if (profileError || !profile || !profile.active) throw new Error("Account is inactive or not configured");
  return { user: data.user, profile };
}
async function requireRole(req: Request, role: "admin" | "courier") {
  const context = await requireUser(req);
  if (context.profile.role !== role && context.profile.role !== "admin") {
    throw new Error("Not authorized");
  }
  return context;
}
async function recordEvent(orderId: string, actor: string | null, event: string, oldStatus: string | null, newStatus: string | null, note = "") {
  const { error } = await admin.from("order_events").insert({
    order_id: orderId, actor_user_id: actor, event_type: event,
    old_status: oldStatus, new_status: newStatus, note: note || null,
  });
  if (error) throw error;
}
async function handle(req: Request, origin: string | null) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return fail("Method not allowed", 405, origin);
  if (!origin || !allowedOrigins.has(origin)) return fail("Origin not allowed", 403, origin);
  if (!PROJECT_URL || !SERVICE_ROLE_KEY || !PUBLISHABLE_KEY) return fail("Backend configuration incomplete", 500, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return fail("Invalid JSON body", 400, origin); }
  const action = str(body.action, 40);

  try {
    if (action === "create_order") {
      await requirePublishable(req);
      const sender_name = str(body.sender_name, 100);
      const sender_phone = str(body.sender_phone, 24);
      const receiver_name = str(body.receiver_name, 100);
      const receiver_phone = str(body.receiver_phone, 24);
      const pickup_label = str(body.pickup_label, 240);
      const destination_label = str(body.destination_label, 240);
      const parcel_category = str(body.parcel_category, 60);
      const parcel_description = str(body.parcel_description, 500);
      const handover_method = str(body.handover_method, 40) || "Devant le bâtiment";
      const notes = str(body.notes, 500);
      const pickup_lat = Number(body.pickup_lat);
      const pickup_lng = Number(body.pickup_lng);
      const destination_lat = Number(body.destination_lat);
      const destination_lng = Number(body.destination_lng);
      if (!sender_name || !receiver_name || !pickup_label || !destination_label || !parcel_category || !parcel_description || !["Devant le bâtiment", "À votre porte"].includes(handover_method)) {
        return fail("Please complete all required fields", 422, origin);
      }
      if (!validPhone(sender_phone) || !validPhone(receiver_phone)) return fail("Invalid phone number", 422, origin);
      if (body.parcel_declared_legal !== true || body.terms_accepted !== true) {
        return fail("Parcel declaration and terms acceptance are required", 422, origin);
      }
      const coords = [pickup_lat, pickup_lng, destination_lat, destination_lng];
      if (!coords.every(Number.isFinite) || Math.abs(pickup_lat) > 90 || Math.abs(destination_lat) > 90 ||
          Math.abs(pickup_lng) > 180 || Math.abs(destination_lng) > 180) {
        return fail("Valid pickup and destination coordinates are required", 422, origin);
      }
      let distance: number;
      try {
        distance = await getServerDrivingDistanceKm(pickup_lat, pickup_lng, destination_lat, destination_lng);
      } catch (routeError) {
        const message = routeError instanceof Error ? routeError.message : "Could not calculate the route.";
        return fail(message, 502, origin);
      }
      const { price, tariff } = calculatePrice(distance);
      const trackingToken = randomHex(32);
      const qrToken = randomHex(32);
      const publicCode = "JB" + new Date().toISOString().slice(2, 10).replaceAll("-", "") + randomHex(3).slice(0, 6).toUpperCase();
      const { data: order, error } = await admin.from("orders").insert({
        public_code: publicCode, status: "new",
        sender_name, sender_phone, receiver_name, receiver_phone,
        pickup_label, pickup_lat, pickup_lng, destination_label, destination_lat, destination_lng,
        parcel_category, parcel_description, handover_method, notes: notes || null, parcel_declared_legal: true, terms_accepted: true,
        distance_km: distance, price_mad: price,
        client_tracking_token_hash: await sha256(trackingToken),
        qr_token_hash: await sha256(qrToken),
      }).select("id, public_code, status, price_mad, distance_km, created_at").single();
      if (error || !order) throw error ?? new Error("Could not create order");
      await recordEvent(order.id, null, "created", null, "new");
      return json({ order, tracking_token: trackingToken, qr_token: qrToken, tariff }, 201, origin);
    }

    if (action === "track_order") {
      await requirePublishable(req);
      const code = str(body.public_code, 32);
      const token = str(body.tracking_token, 128);
      if (!code || !token) return fail("Tracking code and token are required", 422, origin);
      const { data, error } = await admin.from("orders")
        .select("public_code,status,pickup_label,destination_label,distance_km,price_mad,created_at,confirmed_at,assigned_at,picked_up_at,delivered_at")
        .eq("public_code", code).eq("client_tracking_token_hash", await sha256(token)).maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order not found", 404, origin);
      return json({ order: data }, 200, origin);
    }

    if (action === "admin_list_orders") {
      const { profile } = await requireRole(req, "admin");
      const { data, error } = await admin.from("orders")
        .select("id,public_code,status,sender_name,sender_phone,receiver_name,receiver_phone,pickup_label,pickup_lat,pickup_lng,destination_label,destination_lat,destination_lng,parcel_category,parcel_description,handover_method,notes,distance_km,price_mad,assigned_courier_id,created_at,confirmed_at,assigned_at,picked_up_at,delivered_at,cancelled_at,assigned_courier:profiles!orders_assigned_courier_id_fkey(id,display_name,phone)")
        .order("created_at", { ascending: false }).limit(300);
      if (error) throw error;
      return json({ orders: data }, 200, origin);
    }

    if (action === "admin_create_courier") {
      await requireRole(req, "admin");
      const email = str(body.email, 254).toLowerCase();
      const password = str(body.temporary_password, 128);
      const displayName = str(body.display_name, 100);
      const phone = str(body.phone, 24);
      if (!email.includes("@") || !email.includes(".") || password.length < 10 || !displayName || !validPhone(phone)) {
        return fail("Provide a valid email, a temporary password of at least 10 characters, a name and a valid phone", 422, origin);
      }
      const { data, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { display_name: displayName },
      });
      if (error || !data.user) throw error ?? new Error("Could not create courier account");
      const { error: profileError } = await admin.from("profiles")
        .update({ display_name: displayName, phone, active: true })
        .eq("id", data.user.id);
      if (profileError) throw profileError;
      return json({ courier: { id: data.user.id, email, display_name: displayName, phone, active: true } }, 201, origin);
    }

    if (action === "admin_list_couriers") {
      await requireRole(req, "admin");
      const { data, error } = await admin.from("profiles")
        .select("id,display_name,phone,active,created_at").eq("role", "courier").order("created_at");
      if (error) throw error;
      return json({ couriers: data }, 200, origin);
    }

    if (action === "admin_delete_order") {
      await requireRole(req, "admin");
      const orderId = str(body.order_id, 64);
      if (!orderId) return fail("Order ID is required", 422, origin);
      const { data, error } = await admin.from("orders")
        .delete().eq("id", orderId).select("id,public_code").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order not found", 404, origin);
      return json({ deleted: true, order: data }, 200, origin);
    }

    if (action === "admin_update_order") {
      const { user, profile } = await requireRole(req, "admin");
      const orderId = str(body.order_id, 64);
      const nextStatus = str(body.status, 24);
      const note = str(body.note, 300);
      if (!orderId || !["confirmed", "refused", "cancelled"].includes(nextStatus)) {
        return fail("Invalid order transition", 422, origin);
      }
      const { data: before, error: readError } = await admin.from("orders").select("id,status").eq("id", orderId).maybeSingle();
      if (readError || !before) return fail("Order not found", 404, origin);
      const allowed: Record<string, string[]> = {
        new: ["confirmed", "refused", "cancelled"],
        confirmed: ["cancelled"],
        assigned: ["cancelled"],
        to_pickup: ["cancelled"],
      };
      if (!(allowed[before.status] ?? []).includes(nextStatus)) return fail("Transition not allowed", 409, origin);
      const patch: Record<string, unknown> = { status: nextStatus };
      if (nextStatus === "confirmed") patch.confirmed_at = new Date().toISOString();
      if (nextStatus === "cancelled") patch.cancelled_at = new Date().toISOString();
      const { data, error } = await admin.from("orders").update(patch).eq("id", orderId).eq("status", before.status)
        .select("id,public_code,status").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order changed; refresh and retry", 409, origin);
      await recordEvent(orderId, user.id, "status_changed", before.status, nextStatus, note);
      return json({ order: data }, 200, origin);
    }

    if (action === "admin_force_order_status") {
      const { user } = await requireRole(req, "admin");
      const orderId = str(body.order_id, 64);
      const nextStatus = str(body.status, 24);
      const note = str(body.note, 300) || "Correction manuelle par l’administrateur";
      const allowedStatuses = ["new", "confirmed", "refused", "assigned", "to_pickup", "in_delivery", "delivered", "cancelled"];
      if (!orderId || !allowedStatuses.includes(nextStatus)) return fail("Invalid order status", 422, origin);
      const { data: before, error: readError } = await admin.from("orders")
        .select("id,status,picked_up_at").eq("id", orderId).maybeSingle();
      if (readError || !before) return fail("Order not found", 404, origin);
      if (before.status === nextStatus) return json({ order: before, unchanged: true }, 200, origin);
      const patch: Record<string, unknown> = { status: nextStatus };
      if (nextStatus === "assigned" || nextStatus === "to_pickup" || nextStatus === "confirmed" || nextStatus === "new") {
        patch.picked_up_at = null;
      } else if (nextStatus === "in_delivery" && !before.picked_up_at) {
        patch.picked_up_at = new Date().toISOString();
      }
      if (nextStatus === "confirmed") patch.confirmed_at = new Date().toISOString();
      if (nextStatus === "cancelled") patch.cancelled_at = new Date().toISOString();
      if (nextStatus === "delivered") patch.delivered_at = new Date().toISOString();
      const { data, error } = await admin.from("orders").update(patch)
        .eq("id", orderId).eq("status", before.status)
        .select("id,public_code,status,picked_up_at").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order changed; refresh and retry", 409, origin);
      await recordEvent(orderId, user.id, "admin_manual_status_correction", before.status, nextStatus, note);
      return json({ order: data }, 200, origin);
    }

    if (action === "admin_assign_courier") {
      const { user } = await requireRole(req, "admin");
      const orderId = str(body.order_id, 64);
      const courierId = str(body.courier_id, 64);
      if (!orderId || !courierId) return fail("Order and courier are required", 422, origin);
      const { data: courier, error: courierError } = await admin.from("profiles")
        .select("id,role,active").eq("id", courierId).maybeSingle();
      if (courierError || !courier || courier.role !== "courier" || !courier.active) return fail("Courier is not active", 422, origin);
      const { data: before, error: readError } = await admin.from("orders").select("id,status").eq("id", orderId).maybeSingle();
      if (readError || !before) return fail("Order not found", 404, origin);
      if (!["confirmed", "assigned"].includes(before.status)) return fail("Only confirmed orders can be assigned", 409, origin);
      const { data, error } = await admin.from("orders").update({
        assigned_courier_id: courierId, status: "assigned", assigned_at: new Date().toISOString(),
      }).eq("id", orderId).eq("status", before.status).select("id,public_code,status,assigned_courier_id").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order changed; refresh and retry", 409, origin);
      await recordEvent(orderId, user.id, "courier_assigned", before.status, "assigned");
      return json({ order: data }, 200, origin);
    }

    if (action === "admin_set_courier_active") {
      await requireRole(req, "admin");
      const courierId = str(body.courier_id, 64);
      if (!courierId || typeof body.active !== "boolean") return fail("Courier and active state are required", 422, origin);
      const { data, error } = await admin.from("profiles").update({ active: body.active })
        .eq("id", courierId).eq("role", "courier").select("id,display_name,active").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Courier not found", 404, origin);
      return json({ courier: data }, 200, origin);
    }

    if (action === "courier_list_orders") {
      const { user, profile } = await requireRole(req, "courier");
      if (profile.role !== "courier") return fail("Courier account required", 403, origin);
      const { data, error } = await admin.from("orders")
        .select("id,public_code,status,sender_name,sender_phone,receiver_name,receiver_phone,pickup_label,pickup_lat,pickup_lng,destination_label,destination_lat,destination_lng,parcel_category,parcel_description,handover_method,notes,price_mad,distance_km,created_at,assigned_at,picked_up_at")
        .eq("assigned_courier_id", user.id).in("status", ["assigned", "to_pickup", "in_delivery"])
        .order("assigned_at", { ascending: false });
      if (error) throw error;
      return json({ orders: data }, 200, origin);
    }

    if (action === "courier_start_delivery") {
      const { user, profile } = await requireRole(req, "courier");
      if (profile.role !== "courier") return fail("Courier account required", 403, origin);
      const orderId = str(body.order_id, 64);
      if (!orderId) return fail("Order is required", 422, origin);
      const { data, error } = await admin.from("orders").update({
        status: "to_pickup",
      }).eq("id", orderId).eq("assigned_courier_id", user.id).eq("status", "assigned")
        .select("id,public_code,status").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order not assigned or already updated", 409, origin);
      await recordEvent(orderId, user.id, "courier_heading_to_pickup", "assigned", "to_pickup");
      return json({ order: data }, 200, origin);
    }

    if (action === "courier_confirm_pickup") {
      const { user, profile } = await requireRole(req, "courier");
      if (profile.role !== "courier") return fail("Courier account required", 403, origin);
      const orderId = str(body.order_id, 64);
      if (!orderId) return fail("Order is required", 422, origin);
      const { data, error } = await admin.from("orders").update({
        status: "in_delivery", picked_up_at: new Date().toISOString(),
      }).eq("id", orderId).eq("assigned_courier_id", user.id).eq("status", "to_pickup")
        .select("id,public_code,status,picked_up_at").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Order is not awaiting pickup or has already been updated", 409, origin);
      await recordEvent(orderId, user.id, "parcel_picked_up", "to_pickup", "in_delivery");
      return json({ order: data }, 200, origin);
    }

    if (action === "courier_complete_delivery") {
      const { user, profile } = await requireRole(req, "courier");
      if (profile.role !== "courier") return fail("Courier account required", 403, origin);
      const orderId = str(body.order_id, 64);
      const qrToken = str(body.qr_token, 128);
      if (!orderId || !qrToken) return fail("Order and QR token are required", 422, origin);
      const tokenHash = await sha256(qrToken);
      const { data, error } = await admin.from("orders").update({
        status: "delivered", delivered_at: new Date().toISOString(),
        qr_token_hash: await sha256(randomHex(32)),
      }).eq("id", orderId).eq("assigned_courier_id", user.id).eq("status", "in_delivery")
        .eq("qr_token_hash", tokenHash).select("id,public_code,status,delivered_at").maybeSingle();
      if (error) throw error;
      if (!data) return fail("QR invalid, already used, or order not assigned to you", 409, origin);
      await recordEvent(orderId, user.id, "delivered_by_qr", "in_delivery", "delivered");
      return json({ order: data }, 200, origin);
    }

    return fail("Unknown action", 404, origin);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unexpected server error";
    const status = message === "Authentication required" || message === "Invalid or expired session" ? 401
      : message === "Not authorized" || message === "Account is inactive or not configured" ? 403 : 400;
    return fail(message, status, origin);
  }
}

Deno.serve((req: Request) => handle(req, req.headers.get("origin")));
