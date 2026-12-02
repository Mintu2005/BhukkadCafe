import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import type { Order, OrderStatus } from '@/lib/types';
import {
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  PAYMENT_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '@/lib/types';
import { getStoredOrderTokens, normalizeOrder, getOrderTrackingSteps, getActiveStepIndex } from '@/lib/order-utils';
import { useCart } from '@/lib/cart-context';
import type { PageId } from '@/components/BottomNav';
import {
  ClipboardList,
  ChevronRight,
  Clock,
  ShoppingBag,
  Utensils,
  Truck,
  Loader2,
  ArrowRight,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Banknote,
  Search,
  Receipt,
  Phone,
  Package,
  Bell,
  ChefHat,
  ArrowLeft,
} from 'lucide-react';
import { getWhatsAppUrl } from '@/lib/whatsapp';
import { CAFE_CONTACT } from '@/lib/cafe-contact';

interface OrdersPageProps {
  onNavigate: (page: PageId, params?: Record<string, unknown>) => void;
  onTrackOrder: (order: Order | null) => void;
  trackOrder?: Order | null;
}

const STATUS_BADGES: Record<string, string> = {
  pending: 'text-gold-400 bg-gold-400/10 border-gold-400/20',
  confirmed: 'text-cream-300 bg-cream-400/10 border-cream-400/20',
  accepted: 'text-cream-300 bg-cream-400/10 border-cream-400/20',
  preparing: 'text-cream-400 bg-cream-400/15 border-cream-400/30',
  ready: 'text-green-400 bg-green-400/10 border-green-400/20',
  out_for_delivery: 'text-blue-400 bg-blue-400/10 border-blue-400/20',
  delivered: 'text-charcoal-300 bg-charcoal-700/60 border-charcoal-700',
  completed: 'text-charcoal-300 bg-charcoal-700/60 border-charcoal-700',
  rejected: 'text-rust-400 bg-rust-400/10 border-rust-400/20',
  cancelled: 'text-rust-400 bg-rust-400/10 border-rust-400/20',
};

export default function OrdersPage({ onNavigate, onTrackOrder, trackOrder }: OrdersPageProps) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const { addToCart } = useCart();

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    const tokens = getStoredOrderTokens();
    const sessionToken = typeof window !== 'undefined' ? sessionStorage.getItem('last_view_token') : null;
    const allTokens = Array.from(new Set([...(sessionToken ? [sessionToken] : []), ...tokens]));

    if (allTokens.length === 0) {
      setOrders([]);
      setLoading(false);
      return;
    }

    try {
      const orderPromises = allTokens.map(async (token) => {
        try {
          const { data, error } = await supabase.rpc('get_order_by_token', { p_view_token: token });
          if (!error && data) {
            const resp = Array.isArray(data) ? data[0] : data;
            if (resp && resp.order) {
              const o = resp.order;
              const items = resp.items || [];
              const raw = {
                ...o,
                order_items: items.map((it: any, idx: number) => ({
                  id: `${it.menu_item_id}-${idx}`,
                  order_id: o.id,
                  menu_item_id: it.menu_item_id,
                  item_name: it.item_name,
                  price: it.unit_price,
                  quantity: it.quantity,
                })),
                status_history: resp.history || [],
              };
              return normalizeOrder(raw);
            }
          }
        } catch {
          // ignore individual token error
        }
        return null;
      });

      const results = await Promise.all(orderPromises);
      const validOrders = results.filter((o): o is Order => o !== null);
      // Sort newest first
      validOrders.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      setOrders(validOrders);
    } catch {
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  // If trackOrder is active, show the tracking view
  if (trackOrder) {
    return <TrackOrderView order={trackOrder} onBack={() => onTrackOrder(null)} onNavigate={onNavigate} />;
  }

  const handleReorder = (order: Order) => {
    if (!order.order_items || order.order_items.length === 0) return;
    for (const item of order.order_items) {
      addToCart(
        {
          id: item.menu_item_id || String(Math.random()),
          category_id: null,
          name: item.item_name,
          description: null,
          price: Number(item.price),
          image_url: null,
          is_popular: false,
          is_available: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
        item.quantity
      );
    }
    onNavigate('cart');
  };

  const filteredOrders = searchQuery.trim()
    ? orders.filter(
        (o) =>
          o.order_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
          o.mobile_number.includes(searchQuery.replace(/\D/g, '')) ||
          o.customer_name.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : orders;

  return (
    <div className="animate-fade-in pb-28 md:pb-12 touch-pan-y">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-4">
        <div className="flex items-center justify-between mb-2">
          <div>
            <h1 className="font-heading font-bold text-2xl sm:text-3xl text-cream-50">My Orders</h1>
            <p className="text-charcoal-400 text-xs sm:text-sm mt-0.5">Track active orders & view order history</p>
          </div>
          <button
            onClick={fetchOrders}
            className="text-xs text-cream-400 hover:text-cream-300 font-medium bg-charcoal-800 px-3 py-1.5 rounded-full border border-charcoal-700/50 transition-colors"
          >
            Refresh
          </button>
        </div>

        {/* Search Bar */}
        <div className="relative my-4">
          <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-charcoal-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by order number or mobile..."
            className="w-full bg-charcoal-800 text-cream-50 placeholder-charcoal-500 text-sm rounded-full pl-11 pr-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
          />
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 size={30} className="animate-spin text-cream-400" />
            <p className="text-charcoal-400 text-xs">Loading your orders...</p>
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="text-center py-16">
            <div className="w-20 h-20 rounded-full bg-charcoal-800 flex items-center justify-center mx-auto mb-4 border border-charcoal-700/40">
              <ClipboardList size={32} className="text-charcoal-500" />
            </div>
            <h3 className="font-heading font-semibold text-cream-50 text-lg">No orders found</h3>
            <p className="text-charcoal-400 text-xs sm:text-sm mt-1 mb-6">
              {searchQuery ? 'No orders match your search query.' : 'Your placed orders will automatically appear here.'}
            </p>
            <button
              onClick={() => onNavigate('menu')}
              className="inline-flex items-center gap-2 bg-cream-400 text-charcoal-900 font-bold text-sm px-6 py-3 rounded-full hover:bg-cream-300 transition-colors shadow-lg shadow-cream-400/10"
            >
              Browse Menu
              <ArrowRight size={16} strokeWidth={2.5} />
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredOrders.map((order) => {
              const itemCount = order.order_items?.reduce((sum, oi) => sum + oi.quantity, 0) ?? 0;
              const date = new Date(order.created_at);
              const dateStr = date.toLocaleDateString('en-IN', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              });
              const timeStr = date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
              const isDelivered = order.status === 'delivered' || order.status === 'completed';

              return (
                <div
                  key={order.id}
                  className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/40 hover:border-charcoal-600 transition-all shadow-md shadow-black/20"
                >
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-heading font-bold text-base sm:text-lg text-cream-50">
                          {order.order_number}
                        </span>
                        <span
                          className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                            STATUS_BADGES[order.status] || 'text-charcoal-300 bg-charcoal-700'
                          }`}
                        >
                          {ORDER_STATUS_LABELS[order.status] || order.status}
                        </span>
                      </div>
                      <p className="text-charcoal-400 text-xs mt-0.5">
                        {dateStr} at {timeStr} • {ORDER_TYPE_LABELS[order.order_type]}
                      </p>
                    </div>

                    <div className="text-right">
                      <span className="font-heading font-extrabold text-base sm:text-lg text-gold-300">
                        ₹{order.total.toFixed(2)}
                      </span>
                      <p className="text-[11px] text-charcoal-400">
                        {order.payment_method === 'qr' ? 'UPI QR' : 'Cash'}
                      </p>
                    </div>
                  </div>

                  {/* Items summary */}
                  <div className="bg-charcoal-900/70 rounded-xl p-3 mb-3 border border-charcoal-700/40 text-xs">
                    <div className="text-charcoal-200 line-clamp-2">
                      {order.order_items && order.order_items.length > 0 ? (
                        order.order_items.map((oi, i) => (
                          <span key={oi.id || i}>
                            {oi.quantity}x {oi.item_name}
                            {i < (order.order_items?.length || 0) - 1 ? ', ' : ''}
                          </span>
                        ))
                      ) : (
                        <span className="text-charcoal-400">Order items</span>
                      )}
                    </div>
                    {order.order_type === 'delivery' && order.delivery_address && (
                      <p className="text-charcoal-400 text-[11px] mt-1.5 truncate">
                        Deliver to: {order.delivery_address}
                      </p>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-charcoal-700/40">
                    <button
                      onClick={() => handleReorder(order)}
                      className="text-xs text-cream-300 hover:text-cream-100 flex items-center gap-1.5 font-medium py-1.5 px-3 rounded-lg hover:bg-charcoal-700/50 transition-colors"
                    >
                      <RotateCcw size={13} />
                      Reorder Items
                    </button>

                    <button
                      onClick={() => onTrackOrder(order)}
                      className="bg-cream-400 hover:bg-cream-300 text-charcoal-900 text-xs font-bold px-4 py-2 rounded-full flex items-center gap-1.5 transition-all active:scale-95 shadow-md shadow-cream-400/10"
                    >
                      {isDelivered ? 'View Receipt' : 'Live Track'}
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// Sub-component: Live Track View for a specific order
function TrackOrderView({
  order,
  onBack,
  onNavigate,
}: {
  order: Order;
  onBack: () => void;
  onNavigate: (page: PageId) => void;
}) {
  const [currentOrder, setCurrentOrder] = useState<Order>(order);
  const steps = getOrderTrackingSteps(currentOrder.order_type);
  const currentStepIndex = getActiveStepIndex(currentOrder.status, steps);
  const isDelivered = currentOrder.status === 'delivered' || currentOrder.status === 'completed';

  useEffect(() => {
    // Live update poller
    const checkStatus = async () => {
      try {
        const viewToken = (order as any).view_token || sessionStorage.getItem('last_view_token') || order.id;
        const { data } = await supabase.rpc('get_order_by_token', { p_view_token: viewToken });
        if (data) {
          const resp = Array.isArray(data) ? data[0] : data;
          if (resp?.order) {
            setCurrentOrder(
              normalizeOrder({
                ...resp.order,
                order_items: resp.items || [],
                status_history: resp.history || [],
              })
            );
          }
        }
      } catch {
        // ignore
      }
    };
    checkStatus();
    const interval = setInterval(checkStatus, 5000);
    return () => clearInterval(interval);
  }, [order.id]);

  const STATUS_ICONS: Record<string, typeof Clock> = {
    pending: Clock,
    confirmed: CheckCircle2,
    accepted: CheckCircle2,
    preparing: ChefHat,
    ready: Bell,
    out_for_delivery: Truck,
    delivered: Package,
    completed: Package,
  };

  return (
    <div className="animate-fade-in pb-28 md:pb-12 touch-pan-y">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-4">
        <button
          onClick={onBack}
          className="flex items-center gap-1.5 text-charcoal-300 hover:text-cream-200 text-sm font-medium mb-4 transition-colors"
        >
          <ArrowLeft size={16} />
          Back to All Orders
        </button>

        <div className="bg-charcoal-800 rounded-2xl p-5 border border-charcoal-700/40 mb-4 shadow-lg shadow-black/20">
          <div className="flex items-center justify-between mb-4 pb-3 border-b border-charcoal-700/50">
            <div>
              <span className="text-xs text-charcoal-400">Tracking Order</span>
              <h1 className="font-heading font-extrabold text-2xl text-cream-400">{currentOrder.order_number}</h1>
            </div>
            <span
              className={`text-xs font-semibold px-3 py-1 rounded-full border ${
                STATUS_BADGES[currentOrder.status] || 'text-charcoal-300 bg-charcoal-700'
              }`}
            >
              {ORDER_STATUS_LABELS[currentOrder.status] || currentOrder.status}
            </span>
          </div>

          {/* Timeline */}
          <div className="space-y-0 pl-1 mb-4">
            {steps.map((stepStatus, index) => {
              const IconComp = STATUS_ICONS[stepStatus] || Clock;
              const isCompleted = index < currentStepIndex || (index === currentStepIndex && isDelivered);
              const isCurrent = index === currentStepIndex && !isDelivered;
              const isLast = index === steps.length - 1;

              return (
                <div key={stepStatus} className="flex items-start gap-3.5">
                  <div className="flex flex-col items-center">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                        isCompleted
                          ? 'bg-cream-400 text-charcoal-900'
                          : isCurrent
                          ? 'bg-cream-400/20 text-cream-400 ring-2 ring-cream-400'
                          : 'bg-charcoal-900 text-charcoal-600 border border-charcoal-700'
                      }`}
                    >
                      <IconComp size={16} />
                    </div>
                    {!isLast && (
                      <div className={`w-0.5 h-7 ${isCompleted ? 'bg-cream-400' : 'bg-charcoal-700/60'}`} />
                    )}
                  </div>
                  <div className="pt-1.5 pb-3">
                    <p
                      className={`text-sm font-heading font-semibold ${
                        isCompleted ? 'text-cream-200' : isCurrent ? 'text-cream-50 font-bold' : 'text-charcoal-500'
                      }`}
                    >
                      {ORDER_STATUS_LABELS[stepStatus] || stepStatus}
                    </p>
                    {isCurrent && <p className="text-cream-400 text-[11px] mt-0.5">In progress...</p>}
                  </div>
                </div>
              );
            })}
          </div>

          {/* WhatsApp & Call */}
          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-charcoal-700/40">
            <button
              onClick={() => window.open(getWhatsAppUrl(currentOrder), '_blank')}
              className="bg-green-600 hover:bg-green-700 text-white font-medium text-xs py-2.5 px-3 rounded-xl transition-colors flex items-center justify-center gap-1.5"
            >
              📱 WhatsApp Receipt
            </button>
            <a
              href={`tel:${CAFE_CONTACT.phone}`}
              className="bg-charcoal-900 hover:bg-charcoal-700 text-cream-200 font-medium text-xs py-2.5 px-3 rounded-xl border border-charcoal-700 transition-colors flex items-center justify-center gap-1.5"
            >
              <Phone size={13} className="text-cream-400" />
              Call Cafe
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
