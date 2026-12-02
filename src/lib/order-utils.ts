import type { Order, OrderStatus, OrderType, PaymentMethod, PaymentStatus, OrderStatusHistory } from './types';
import { ORDER_STATUS_STEPS_DELIVERY, ORDER_STATUS_STEPS_PICKUP } from './types';

const TOKENS_STORAGE_KEY = 'bhukkad_order_tokens';

export interface StructuredOrderMetadata {
  view_token?: string | null;
  delivery_address?: string | null;
  landmark?: string | null;
  delivery_instructions?: string | null;
  payment_method?: PaymentMethod;
  payment_status?: PaymentStatus;
  payment_screenshot_url?: string | null;
  utr_number?: string | null;
  delivery_charge?: number;
  delivery_partner_name?: string | null;
  delivery_partner_phone?: string | null;
  assigned_at?: string | null;
  delivered_at?: string | null;
  user_note?: string | null;
}

const META_PREFIX = '[[BHUKKAD_META:';
const META_SUFFIX = ']]';

/**
 * Encodes extended metadata into special_instructions safely so it is preserved
 * across all database versions without schema conflicts.
 */
export function encodeOrderMetadata(meta: StructuredOrderMetadata, userNote?: string | null): string {
  const metaJson = JSON.stringify(meta);
  const prefix = `${META_PREFIX}${metaJson}${META_SUFFIX}`;
  if (userNote && userNote.trim()) {
    return `${prefix}\n${userNote.trim()}`;
  }
  return prefix;
}

/**
 * Decodes metadata from special_instructions and merges into the Order object.
 */
export function parseOrderMetadata(rawInstructions?: string | null): {
  meta: StructuredOrderMetadata | null;
  cleanInstructions: string | null;
} {
  if (!rawInstructions) return { meta: null, cleanInstructions: null };

  const startIdx = rawInstructions.indexOf(META_PREFIX);
  const endIdx = rawInstructions.indexOf(META_SUFFIX);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    try {
      const jsonStr = rawInstructions.slice(startIdx + META_PREFIX.length, endIdx);
      const meta = JSON.parse(jsonStr) as StructuredOrderMetadata;
      const cleanInstructions = rawInstructions.slice(endIdx + META_SUFFIX.length).trim() || null;
      return { meta, cleanInstructions };
    } catch {
      return { meta: null, cleanInstructions: rawInstructions };
    }
  }

  return { meta: null, cleanInstructions: rawInstructions };
}

/**
 * Normalizes an order by reconciling native database columns with parsed instructions metadata.
 */
export function normalizeOrder(raw: any): Order {
  const { meta, cleanInstructions } = parseOrderMetadata(raw.special_instructions);

  const orderType: OrderType = raw.order_type === 'delivery' ? 'delivery' : raw.order_type === 'dine_in' ? 'dine_in' : 'takeaway';
  const paymentMethod: PaymentMethod = raw.payment_method || meta?.payment_method || (raw.utr_number || meta?.utr_number ? 'qr' : 'cod');
  
  let paymentStatus: PaymentStatus = raw.payment_status || meta?.payment_status || (paymentMethod === 'qr' ? 'verification_pending' : 'cod_pending');

  const deliveryCharge = Number(raw.delivery_charge ?? meta?.delivery_charge ?? (orderType === 'delivery' ? 30 : 0));
  const subtotal = Number(raw.subtotal ?? 0);
  const total = Number(raw.total ?? (subtotal + deliveryCharge));

  const status: OrderStatus = raw.status || 'pending';

  return {
    id: raw.id,
    order_number: raw.order_number || 'BC-0000',
    view_token: raw.view_token || meta?.view_token || null,
    customer_name: raw.customer_name || 'Valued Guest',
    mobile_number: raw.mobile_number || '',
    order_type: orderType,
    table_number: raw.table_number || null,
    delivery_address: raw.delivery_address || meta?.delivery_address || null,
    landmark: raw.landmark || meta?.landmark || null,
    delivery_instructions: raw.delivery_instructions || meta?.delivery_instructions || null,
    special_instructions: cleanInstructions,
    status,
    payment_method: paymentMethod,
    payment_status: paymentStatus,
    payment_screenshot_url: raw.payment_screenshot_url || meta?.payment_screenshot_url || null,
    utr_number: raw.utr_number || meta?.utr_number || null,
    payment_rejection_reason: raw.payment_rejection_reason || null,
    payment_verified_at: raw.payment_verified_at || null,
    delivery_partner_name: raw.delivery_partner_name || meta?.delivery_partner_name || null,
    delivery_partner_phone: raw.delivery_partner_phone || meta?.delivery_partner_phone || null,
    assigned_at: raw.assigned_at || meta?.assigned_at || null,
    delivered_at: raw.delivered_at || meta?.delivered_at || null,
    subtotal,
    delivery_charge: deliveryCharge,
    total,
    estimated_minutes: raw.estimated_minutes ?? 25,
    created_at: raw.created_at || new Date().toISOString(),
    updated_at: raw.updated_at || new Date().toISOString(),
    order_items: raw.order_items || [],
    status_history: raw.status_history || [],
  };
}

/**
 * Stores view token in customer's local list so they have persistent order history.
 */
export function saveOrderToken(token: string) {
  if (typeof window === 'undefined' || !token) return;
  try {
    sessionStorage.setItem('last_view_token', token);
    const existing = getStoredOrderTokens();
    const updated = [token, ...existing.filter((t) => t !== token)].slice(0, 50);
    localStorage.setItem(TOKENS_STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn('[OrderUtils] Failed to persist order token:', err);
  }
}

export function getStoredOrderTokens(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(TOKENS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Returns tracking steps based on order type (Delivery vs Takeaway/Dine-in).
 */
export function getOrderTrackingSteps(orderType: OrderType): OrderStatus[] {
  return orderType === 'delivery' ? ORDER_STATUS_STEPS_DELIVERY : ORDER_STATUS_STEPS_PICKUP;
}

/**
 * Returns the active step index for a given status.
 */
export function getActiveStepIndex(status: OrderStatus, steps: OrderStatus[]): number {
  if (status === 'accepted') {
    // map accepted to confirmed if steps has confirmed
    const confirmedIdx = steps.indexOf('confirmed');
    if (confirmedIdx !== -1) return confirmedIdx;
  }
  if (status === 'completed' && steps.includes('delivered')) {
    return steps.indexOf('delivered');
  }
  return steps.indexOf(status);
}
