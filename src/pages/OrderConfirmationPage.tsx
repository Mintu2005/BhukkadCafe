import { useEffect, useState, useCallback, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import type { Order, OrderStatus } from '@/lib/types';
import {
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  PAYMENT_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '@/lib/types';
import { getOrderTrackingSteps, getActiveStepIndex, normalizeOrder } from '@/lib/order-utils';
import type { PageId } from '@/components/BottomNav';
import {
  CheckCircle2,
  Clock,
  Receipt,
  ArrowRight,
  Loader2,
  XCircle,
  ShoppingBag,
  ChefHat,
  Bell,
  Package,
  Truck,
  MapPin,
  Phone,
  Banknote,
  AlertCircle,
  Check,
  User,
  ExternalLink,
} from 'lucide-react';
import { getWhatsAppUrl } from '@/lib/whatsapp';
import { CAFE_CONTACT, formatCafePhoneNumber } from '@/lib/cafe-contact';

interface OrderConfirmationPageProps {
  order: Order;
  onNavigate: (page: PageId) => void;
  onTrackOrder: (order: Order | null) => void;
}

const STATUS_ICONS: Record<string, typeof CheckCircle2> = {
  pending: Clock,
  confirmed: CheckCircle2,
  accepted: CheckCircle2,
  preparing: ChefHat,
  ready: Bell,
  out_for_delivery: Truck,
  delivered: Package,
  completed: Package,
  rejected: XCircle,
  cancelled: XCircle,
};

export default function OrderConfirmationPage({ order, onNavigate, onTrackOrder }: OrderConfirmationPageProps) {
  const [currentOrder, setCurrentOrder] = useState<Order>(() => normalizeOrder(order));
  const [loading, setLoading] = useState(false);
  const [isLiveConnected, setIsLiveConnected] = useState(false);
  const orderIdRef = useRef(order.id);

  const fetchFullOrder = useCallback(async () => {
    try {
      const viewToken = (currentOrder as any).view_token || sessionStorage.getItem('last_view_token') || order.id;
      if (!viewToken) return;

      const { data, error } = await supabase.rpc('get_order_by_token', { p_view_token: viewToken });
      if (error || !data) return;

      const resp = Array.isArray(data) ? data[0] : data;
      if (!resp || !resp.order) return;

      const o = resp.order;
      const items = resp.items || [];
      const history = resp.history || [];

      const rawCombined = {
        ...o,
        order_items: items.map((it: any, idx: number) => ({
          id: `${it.menu_item_id || 'item'}-${idx}`,
          order_id: o.id,
          menu_item_id: it.menu_item_id,
          item_name: it.item_name,
          price: it.unit_price,
          quantity: it.quantity,
        })),
        status_history: history,
      };

      setCurrentOrder(normalizeOrder(rawCombined));
    } catch {
      // silent retry on network hiccups
    }
  }, [currentOrder, order.id]);

  // Initial fetch
  useEffect(() => {
    fetchFullOrder();
  }, [fetchFullOrder]);

  // Realtime subscription + Polling fallback
  useEffect(() => {
    const orderId = order.id;
    if (!orderId) return;

    // 1. WebSocket channel subscription
    const channel = supabase.channel(`customer_order_track_${orderId}`);
    channel
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` },
        (payload: { new?: Partial<Order> }) => {
          if (payload.new) {
            setCurrentOrder((prev) => normalizeOrder({ ...prev, ...payload.new }));
          }
        }
      )
      .subscribe((status: string) => {
        setIsLiveConnected(status === 'SUBSCRIBED');
      });

    // 2. Safe 5-second polling fallback
    const interval = setInterval(fetchFullOrder, 5000);

    return () => {
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [order.id, fetchFullOrder]);

  const steps = getOrderTrackingSteps(currentOrder.order_type);
  const currentStepIndex = getActiveStepIndex(currentOrder.status, steps);
  const isRejected = currentOrder.status === 'rejected' || currentOrder.status === 'cancelled';
  const isDelivered = currentOrder.status === 'delivered' || currentOrder.status === 'completed';

  return (
    <div className="animate-fade-in pb-28 md:pb-12 touch-pan-y">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-4">
        {/* Realtime Live Indicator */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-green-500"></span>
            </span>
            <span className="text-xs text-charcoal-400 font-medium">Live Order Tracking</span>
          </div>
          <span className="text-xs text-charcoal-400 font-mono">
            {new Date(currentOrder.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>

        {/* Top Header Banner */}
        {!isRejected ? (
          <div className="text-center mb-6 animate-scale-in">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-cream-400 flex items-center justify-center mx-auto mb-3 shadow-xl shadow-cream-400/20">
              <CheckCircle2 size={36} className="text-charcoal-900 sm:w-11 sm:h-11" strokeWidth={2.5} />
            </div>
            <h1 className="font-heading font-bold text-2xl sm:text-3xl text-cream-50 mb-1">
              {isDelivered ? 'Order Delivered!' : 'Order Placed Successfully!'}
            </h1>
            <p className="text-charcoal-300 text-xs sm:text-sm">
              {isDelivered
                ? 'Thank you for ordering with Bhukkad Cafe!'
                : 'Your order has been sent to our kitchen.'}
            </p>
          </div>
        ) : (
          <div className="text-center mb-6">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-rust-500/20 flex items-center justify-center mx-auto mb-3 border border-rust-500/40">
              <XCircle size={36} className="text-rust-400" />
            </div>
            <h1 className="font-heading font-bold text-2xl sm:text-3xl text-cream-50 mb-1">Order {currentOrder.status}</h1>
            <p className="text-rust-300 text-xs sm:text-sm">
              {currentOrder.payment_rejection_reason || 'Unfortunately, this order could not be fulfilled.'}
            </p>
          </div>
        )}

        {/* Order Identifier Card */}
        <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/40 mb-4 shadow-lg shadow-black/20">
          <div className="flex items-center justify-between pb-3 border-b border-charcoal-700/50 mb-3">
            <div className="flex items-center gap-2">
              <Receipt size={18} className="text-cream-400" />
              <span className="text-charcoal-300 text-sm font-medium">Order Number</span>
            </div>
            <span className="font-heading font-extrabold text-xl sm:text-2xl text-cream-400 tracking-wide">
              {currentOrder.order_number}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:gap-3 text-center">
            <div className="bg-charcoal-900/90 rounded-xl py-2.5 px-1.5 border border-charcoal-700/40">
              <p className="text-charcoal-400 text-[11px] mb-0.5">Order Type</p>
              <p className="text-cream-50 font-semibold text-xs sm:text-sm capitalize truncate">
                {ORDER_TYPE_LABELS[currentOrder.order_type] || currentOrder.order_type}
              </p>
            </div>
            <div className="bg-charcoal-900/90 rounded-xl py-2.5 px-1.5 border border-charcoal-700/40">
              <p className="text-charcoal-400 text-[11px] mb-0.5">Estimated Time</p>
              <p className="text-cream-400 font-bold text-xs sm:text-sm truncate">
                {isDelivered ? 'Completed' : `~${currentOrder.estimated_minutes} mins`}
              </p>
            </div>
            <div className="bg-charcoal-900/90 rounded-xl py-2.5 px-1.5 border border-charcoal-700/40">
              <p className="text-charcoal-400 text-[11px] mb-0.5">Total Amount</p>
              <p className="text-gold-300 font-bold text-xs sm:text-sm">₹{currentOrder.total.toFixed(2)}</p>
            </div>
          </div>
        </div>

        {/* Payment Status Notification Banner */}
        <div className="mb-4">
          {currentOrder.payment_method === 'qr' && (
            <>
              {currentOrder.payment_status === 'verification_pending' && (
                <div className="bg-gold-500/15 border border-gold-400/40 rounded-2xl p-4 flex items-start gap-3">
                  <Clock size={20} className="text-gold-400 flex-shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h3 className="font-heading font-semibold text-gold-300 text-sm">
                      UPI Payment Verification Pending
                    </h3>
                    <p className="text-charcoal-300 text-xs mt-0.5 leading-relaxed">
                      We have received your transaction reference (UTR:{' '}
                      <span className="font-mono text-cream-200">{currentOrder.utr_number || 'Submitted'}</span>). Cafe
                      staff is verifying the payment in our merchant bank account.
                    </p>
                  </div>
                </div>
              )}

              {currentOrder.payment_status === 'verified' && (
                <div className="bg-green-500/15 border border-green-500/40 rounded-2xl p-4 flex items-start gap-3">
                  <CheckCircle2 size={20} className="text-green-400 flex-shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h3 className="font-heading font-semibold text-green-300 text-sm">Payment Verified!</h3>
                    <p className="text-charcoal-300 text-xs mt-0.5 leading-relaxed">
                      Your UPI payment of ₹{currentOrder.total.toFixed(2)} has been successfully verified by the cafe.
                    </p>
                  </div>
                </div>
              )}

              {currentOrder.payment_status === 'rejected' && (
                <div className="bg-rust-500/15 border border-rust-500/40 rounded-2xl p-4 flex items-start gap-3">
                  <AlertCircle size={20} className="text-rust-400 flex-shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h3 className="font-heading font-semibold text-rust-300 text-sm">UPI Payment Rejected</h3>
                    <p className="text-charcoal-300 text-xs mt-0.5 leading-relaxed">
                      {currentOrder.payment_rejection_reason ||
                        'The cafe was unable to verify this transaction with our bank account. Please pay cash upon arrival or contact the cafe.'}
                    </p>
                  </div>
                </div>
              )}
            </>
          )}

          {currentOrder.payment_method === 'cod' && (
            <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/50 flex items-start gap-3">
              <Banknote size={20} className="text-cream-400 flex-shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="font-heading font-semibold text-cream-50 text-sm">
                  {currentOrder.payment_status === 'paid' ? 'Cash Paid & Collected' : 'Cash on Delivery'}
                </h3>
                <p className="text-charcoal-300 text-xs mt-0.5">
                  {currentOrder.payment_status === 'paid'
                    ? 'Payment of ₹' + currentOrder.total.toFixed(2) + ' was received.'
                    : `Please pay ₹${currentOrder.total.toFixed(2)} in cash when your order is delivered.`}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Live Step-by-Step Progress Timeline */}
        {!isRejected && (
          <div className="bg-charcoal-800 rounded-2xl p-5 border border-charcoal-700/30 mb-4 shadow-lg shadow-black/20">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-5 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Clock size={18} className="text-cream-400" />
                Live Order Progress
              </span>
              <span className="text-xs text-cream-400/90 font-mono capitalize">
                Status: {ORDER_STATUS_LABELS[currentOrder.status] || currentOrder.status}
              </span>
            </h2>

            <div className="space-y-0 pl-1">
              {steps.map((stepStatus, index) => {
                const IconComponent = STATUS_ICONS[stepStatus] || Clock;
                const isCompleted = index < currentStepIndex || (index === currentStepIndex && isDelivered);
                const isCurrent = index === currentStepIndex && !isDelivered;
                const isLast = index === steps.length - 1;

                return (
                  <div key={stepStatus} className="flex items-start gap-3.5">
                    <div className="flex flex-col items-center">
                      <div
                        className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center transition-all duration-300 ${
                          isCompleted
                            ? 'bg-cream-400 text-charcoal-900 shadow-md shadow-cream-400/20'
                            : isCurrent
                            ? 'bg-cream-400/20 text-cream-400 ring-2 ring-cream-400 ring-offset-2 ring-offset-charcoal-800 animate-pulse'
                            : 'bg-charcoal-900 text-charcoal-600 border border-charcoal-700/60'
                        }`}
                      >
                        <IconComponent size={18} strokeWidth={2.5} />
                      </div>
                      {!isLast && (
                        <div
                          className={`w-0.5 h-7 transition-colors duration-300 ${
                            isCompleted ? 'bg-cream-400' : 'bg-charcoal-700/60'
                          }`}
                        />
                      )}
                    </div>
                    <div className="pt-1.5 pb-3 min-w-0">
                      <span
                        className={`font-heading font-semibold text-xs sm:text-sm block ${
                          isCompleted ? 'text-cream-200' : isCurrent ? 'text-cream-50 font-bold' : 'text-charcoal-500'
                        }`}
                      >
                        {ORDER_STATUS_LABELS[stepStatus] || stepStatus}
                      </span>
                      {isCurrent && (
                        <p className="text-cream-400 text-[11px] mt-0.5 flex items-center gap-1 font-medium">
                          <span className="w-1.5 h-1.5 rounded-full bg-cream-400 animate-ping" />
                          In progress right now...
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Delivery / Table Details Card */}
        <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30 mb-4">
          <h2 className="font-heading font-semibold text-cream-50 text-base mb-3 flex items-center gap-2">
            <MapPin size={18} className="text-cream-400" />
            {currentOrder.order_type === 'delivery'
              ? 'Delivery Information'
              : currentOrder.order_type === 'dine_in'
              ? 'Table Service'
              : 'Pickup Information'}
          </h2>

          <div className="space-y-2 text-xs sm:text-sm">
            <div className="flex items-start gap-2 text-charcoal-200">
              <User size={15} className="text-charcoal-400 flex-shrink-0 mt-0.5" />
              <span>
                <strong>{currentOrder.customer_name}</strong> ({currentOrder.mobile_number})
              </span>
            </div>

            {currentOrder.order_type === 'delivery' && (
              <>
                <div className="flex items-start gap-2 text-charcoal-200">
                  <MapPin size={15} className="text-cream-400 flex-shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    {currentOrder.delivery_address || 'Address provided at checkout'}
                    {currentOrder.landmark && (
                      <span className="block text-charcoal-400 text-xs mt-0.5">
                        Landmark: {currentOrder.landmark}
                      </span>
                    )}
                  </span>
                </div>
                {currentOrder.delivery_instructions && (
                  <p className="text-charcoal-400 text-xs italic pl-6">
                    Note: "{currentOrder.delivery_instructions}"
                  </p>
                )}
                {currentOrder.delivery_partner_name && (
                  <div className="mt-2 pt-2 border-t border-charcoal-700/40 flex items-center justify-between bg-charcoal-900/60 p-2.5 rounded-xl">
                    <div className="flex items-center gap-2">
                      <Truck size={16} className="text-cream-400" />
                      <div>
                        <p className="text-cream-100 font-semibold text-xs">
                          Rider: {currentOrder.delivery_partner_name}
                        </p>
                        {currentOrder.delivery_partner_phone && (
                          <p className="text-[11px] text-charcoal-400">{currentOrder.delivery_partner_phone}</p>
                        )}
                      </div>
                    </div>
                    {currentOrder.delivery_partner_phone && (
                      <a
                        href={`tel:${currentOrder.delivery_partner_phone}`}
                        className="bg-cream-400/20 hover:bg-cream-400/30 text-cream-300 text-xs font-semibold px-3 py-1.5 rounded-lg border border-cream-400/30 flex items-center gap-1 transition-colors"
                      >
                        <Phone size={12} />
                        Call Rider
                      </a>
                    )}
                  </div>
                )}
              </>
            )}

            {currentOrder.order_type === 'dine_in' && currentOrder.table_number && (
              <div className="flex items-center gap-2 text-charcoal-200">
                <span className="text-cream-400 font-bold">Table:</span>
                <span>{currentOrder.table_number}</span>
              </div>
            )}

            {currentOrder.order_type === 'takeaway' && (
              <p className="text-charcoal-300 text-xs">
                Please collect your order at the main counter when ready. (Paraw area, Main Bazar, Kandaghat)
              </p>
            )}
          </div>
        </div>

        {/* Ordered Food Items Breakdown */}
        <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30 mb-4">
          <h2 className="font-heading font-semibold text-cream-50 text-base mb-3 flex items-center gap-2">
            <ShoppingBag size={18} className="text-cream-400" />
            Food Items
          </h2>

          <div className="space-y-2 divide-y divide-charcoal-700/30">
            {currentOrder.order_items?.map((oi) => (
              <div key={oi.id} className="pt-2 first:pt-0 flex items-center justify-between text-xs sm:text-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="bg-charcoal-700 text-cream-300 text-xs font-bold rounded-full w-5 h-5 sm:w-6 sm:h-6 flex items-center justify-center flex-shrink-0">
                    {oi.quantity}
                  </span>
                  <span className="text-charcoal-200 truncate">{oi.item_name}</span>
                </div>
                <span className="text-charcoal-300 flex-shrink-0 font-medium">
                  ₹{(Number(oi.price) * (oi.quantity ?? 1)).toFixed(2)}
                </span>
              </div>
            ))}
          </div>

          <div className="border-t border-charcoal-700/50 pt-3 mt-3 space-y-1.5 text-xs sm:text-sm">
            <div className="flex justify-between text-charcoal-400">
              <span>Subtotal</span>
              <span>₹{currentOrder.subtotal.toFixed(2)}</span>
            </div>
            {currentOrder.delivery_charge !== undefined && currentOrder.delivery_charge > 0 && (
              <div className="flex justify-between text-charcoal-400">
                <span>Delivery Charge</span>
                <span>₹{currentOrder.delivery_charge.toFixed(2)}</span>
              </div>
            )}
            <div className="border-t border-charcoal-700/50 pt-2 flex justify-between">
              <span className="text-cream-50 font-heading font-bold text-sm sm:text-base">Total</span>
              <span className="text-cream-400 font-heading font-extrabold text-base sm:text-lg">
                ₹{currentOrder.total.toFixed(2)}
              </span>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="space-y-3">
          <button
            onClick={() => {
              const url = getWhatsAppUrl(currentOrder);
              window.open(url, '_blank');
            }}
            className="w-full bg-green-600 hover:bg-green-700 text-white font-heading font-semibold text-sm py-3.5 rounded-full transition-colors flex items-center justify-center gap-2 shadow-md shadow-green-600/20"
          >
            📱 Send Receipt to WhatsApp
          </button>

          <a
            href={`tel:${CAFE_CONTACT.phone}`}
            className="w-full bg-charcoal-800 hover:bg-charcoal-700 text-cream-200 font-medium text-sm py-3 rounded-full transition-colors border border-charcoal-700/60 flex items-center justify-center gap-2"
          >
            <Phone size={16} className="text-cream-400" />
            Contact Cafe Support ({formatCafePhoneNumber()})
          </a>

          <button
            onClick={() => onNavigate('menu')}
            className="w-full bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-sm sm:text-base py-3.5 rounded-full transition-all duration-200 active:scale-95 flex items-center justify-center gap-2 shadow-lg shadow-cream-400/10"
          >
            Order More Food
            <ArrowRight size={18} strokeWidth={2.5} />
          </button>
        </div>
      </div>
    </div>
  );
}
