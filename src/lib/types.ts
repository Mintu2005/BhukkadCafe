export interface Category {
  id: string;
  name: string;
  slug: string;
  display_order: number;
  icon: string | null;
  created_at: string;
}

export interface MenuItem {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  is_popular: boolean;
  is_available: boolean;
  display_order: number;
  created_at: string;
  category?: Category | null;
}

export interface OrderItem {
  id: string;
  order_id: string;
  menu_item_id: string | null;
  item_name: string;
  price: number;
  quantity: number;
}

export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';

export type PaymentMethod = 'qr' | 'cod';

export type PaymentStatus =
  | 'verification_pending'
  | 'verified'
  | 'rejected'
  | 'cod_pending'
  | 'paid';

export interface OrderStatusHistory {
  id: string;
  order_id: string;
  old_status: string | null;
  new_status: string;
  changed_by?: string | null;
  note?: string | null;
  created_at: string;
}

export interface Order {
  id: string;
  order_number: string;
  view_token?: string | null;
  customer_name: string;
  mobile_number: string;
  order_type: OrderType;
  table_number?: string | null;
  delivery_address?: string | null;
  landmark?: string | null;
  delivery_instructions?: string | null;
  special_instructions?: string | null;
  status: OrderStatus;
  payment_method?: PaymentMethod;
  payment_status?: PaymentStatus;
  payment_screenshot_url?: string | null;
  utr_number?: string | null;
  payment_rejection_reason?: string | null;
  payment_verified_at?: string | null;
  delivery_partner_name?: string | null;
  delivery_partner_phone?: string | null;
  assigned_at?: string | null;
  delivered_at?: string | null;
  subtotal: number;
  delivery_charge?: number;
  total: number;
  estimated_minutes: number;
  created_at: string;
  updated_at: string;
  order_items?: OrderItem[];
  status_history?: OrderStatusHistory[];
}

export interface CartItem {
  menuItem: MenuItem;
  quantity: number;
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  accepted: 'Accepted',
  preparing: 'Preparing',
  ready: 'Ready',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  delivery: 'Delivery',
  takeaway: 'Takeaway',
  dine_in: 'Dine In',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  qr: 'Pay Using QR',
  cod: 'Cash on Delivery',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  verification_pending: 'Verification Pending',
  verified: 'Payment Verified',
  rejected: 'Payment Rejected',
  cod_pending: 'Cash on Delivery (Pending)',
  paid: 'Paid',
};

// Tracking step timelines
export const ORDER_STATUS_STEPS_DELIVERY: OrderStatus[] = [
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
  'delivered',
];

export const ORDER_STATUS_STEPS_PICKUP: OrderStatus[] = [
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'completed',
];

// Fallback steps array for backward compatibility
export const ORDER_STATUS_STEPS: OrderStatus[] = [
  'pending',
  'accepted',
  'preparing',
  'ready',
  'completed',
];

export interface CafePaymentSettings {
  id: string;
  upi_id: string;
  merchant_name: string;
  qr_image_url: string | null;
  delivery_charge: number;
  free_delivery_above: number | null;
  is_active: boolean;
  updated_at?: string;
}

// RPC responses
export interface CreateOrderResponse {
  order_id: string;
  view_token: string;
  order_number?: string;
}

export interface GetOrderByTokenResponse {
  order: {
    id: string;
    order_number: string;
    customer_name: string;
    mobile_number: string;
    order_type: OrderType;
    table_number?: string | null;
    delivery_address?: string | null;
    landmark?: string | null;
    delivery_instructions?: string | null;
    special_instructions?: string | null;
    subtotal: number;
    delivery_charge?: number;
    total: number;
    status: OrderStatus;
    payment_method?: PaymentMethod;
    payment_status?: PaymentStatus;
    payment_screenshot_url?: string | null;
    utr_number?: string | null;
    payment_rejection_reason?: string | null;
    delivery_partner_name?: string | null;
    delivery_partner_phone?: string | null;
    estimated_minutes: number;
    created_at: string;
    updated_at: string;
    assigned_at?: string | null;
    delivered_at?: string | null;
  };
  items: Array<{
    menu_item_id: string;
    item_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  history?: OrderStatusHistory[];
  payment_settings?: Partial<CafePaymentSettings>;
}

export interface Offer {
  id: string;
  title: string;
  description: string | null;
  original_price: number | null;
  offer_price: number;
  discount_text: string | null;
  image_url: string | null;
  is_active: boolean;
  is_today_special: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface OfferSettings {
  show_today_offers: boolean;
}
