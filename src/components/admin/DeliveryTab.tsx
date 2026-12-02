import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import type { Order, OrderStatus } from '@/lib/types';
import { normalizeOrder, encodeOrderMetadata, parseOrderMetadata } from '@/lib/order-utils';
import {
  Truck,
  CheckCircle2,
  Clock,
  Phone,
  User,
  MapPin,
  Calendar,
  Search,
  Loader2,
  AlertCircle,
  PackageCheck,
  Send,
  Compass,
} from 'lucide-react';

interface DeliveryTabProps {
  addToast: (m: string) => void;
}

export default function DeliveryTab({ addToast }: DeliveryTabProps) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'active' | 'ready' | 'out_for_delivery' | 'delivered'>('active');
  const [search, setSearch] = useState('');
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  // Delivery partner assignment inputs per order
  const [riderInputs, setRiderInputs] = useState<Record<string, { name: string; phone: string }>>({});

  const fetchOrders = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('*, order_items(*)')
        .eq('order_type', 'delivery')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!error && data) {
        setOrders(data.map((o: any) => normalizeOrder(o)));
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrders();

    const channel = supabase.channel('admin_delivery_channel');
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
      fetchOrders();
    });
    channel.subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchOrders]);

  const handleUpdateDeliveryStatus = async (
    order: Order,
    newStatus: 'out_for_delivery' | 'delivered',
    collectCash = false
  ) => {
    setActionLoadingId(order.id);
    try {
      const rider = riderInputs[order.id] || {
        name: order.delivery_partner_name || 'Cafe Staff',
        phone: order.delivery_partner_phone || '',
      };

      const updates: Record<string, unknown> = {
        status: newStatus,
        delivery_partner_name: rider.name.trim() || 'Cafe Staff',
        delivery_partner_phone: rider.phone.trim() || null,
        updated_at: new Date().toISOString(),
      };

      if (newStatus === 'out_for_delivery') {
        updates.assigned_at = new Date().toISOString();
      }
      if (newStatus === 'delivered') {
        updates.delivered_at = new Date().toISOString();
        if (collectCash || order.payment_method === 'cod') {
          updates.payment_status = 'paid';
        }
      }

      let { error } = await supabase.from('orders').update(updates).eq('id', order.id);

      // Fallback: If native delivery columns have not been migrated yet, update base status and pack metadata
      if (error && (error.message?.includes('delivery_partner_name') || error.message?.includes('column'))) {
        const { meta, cleanInstructions } = parseOrderMetadata(order.special_instructions);
        const updatedMeta = {
          ...(meta || {}),
          delivery_partner_name: rider.name.trim() || 'Cafe Staff',
          delivery_partner_phone: rider.phone.trim() || null,
          ...(newStatus === 'out_for_delivery' ? { assigned_at: new Date().toISOString() } : {}),
          ...(newStatus === 'delivered' ? { delivered_at: new Date().toISOString() } : {}),
          ...((newStatus === 'delivered' && (collectCash || order.payment_method === 'cod')) ? { payment_status: 'paid' as any } : {}),
        };
        const packed = encodeOrderMetadata(updatedMeta, cleanInstructions);
        const fallbackRes = await supabase
          .from('orders')
          .update({
            status: newStatus,
            special_instructions: packed,
            updated_at: new Date().toISOString(),
          })
          .eq('id', order.id);
        error = fallbackRes.error;
      }

      if (error) throw error;

      addToast(
        newStatus === 'out_for_delivery'
          ? `Order #${order.order_number} is now Out for Delivery!`
          : `Order #${order.order_number} marked Delivered!`
      );

      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, ...(updates as any) } : o))
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to update delivery status');
    } finally {
      setActionLoadingId(null);
    }
  };

  const filteredOrders = orders.filter((o) => {
    if (filter === 'active') {
      if (o.status !== 'ready' && o.status !== 'out_for_delivery') return false;
    } else if (filter !== 'delivered') {
      if (o.status !== filter) return false;
    } else {
      if (o.status !== 'delivered') return false;
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        o.order_number.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.mobile_number.includes(q) ||
        (o.delivery_address && o.delivery_address.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const readyCount = orders.filter((o) => o.status === 'ready').length;
  const outCount = orders.filter((o) => o.status === 'out_for_delivery').length;

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Banner & Stats */}
      <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="font-heading font-bold text-lg text-cream-50 flex items-center gap-2">
              <Truck size={20} className="text-cream-400" />
              Delivery Management
            </h2>
            <p className="text-charcoal-400 text-xs mt-0.5">
              Assign staff, dispatch food, and track live deliveries in Kandaghat & nearby areas
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="bg-charcoal-900 border border-charcoal-700 px-3 py-1.5 rounded-xl text-cream-300 font-semibold">
              🛵 {readyCount} Ready to Dispatch
            </span>
            <span className="bg-charcoal-900 border border-charcoal-700 px-3 py-1.5 rounded-xl text-blue-300 font-semibold">
              📦 {outCount} On the Way
            </span>
          </div>
        </div>

        {/* Filter Pills */}
        <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2">
          {[
            { id: 'active' as const, label: 'Active Deliveries', count: readyCount + outCount },
            { id: 'ready' as const, label: 'Ready for Dispatch', count: readyCount },
            { id: 'out_for_delivery' as const, label: 'Out for Delivery', count: outCount },
            { id: 'delivered' as const, label: 'Completed Deliveries' },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                filter === f.id
                  ? 'bg-cream-400 text-charcoal-900'
                  : 'bg-charcoal-900 text-charcoal-300 hover:text-cream-200 border border-charcoal-700/60'
              }`}
            >
              {f.label}
              {f.count !== undefined && f.count > 0 && (
                <span className="bg-rust-500 text-white text-[10px] px-1.5 py-0.2 rounded-full font-bold">
                  {f.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative mt-2">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-charcoal-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by order #, customer, address, or phone..."
            className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-xs rounded-xl pl-9 pr-4 py-2.5 border border-charcoal-700/60 focus:border-cream-400/50 focus:outline-none"
          />
        </div>
      </div>

      {/* Orders List */}
      <div className="space-y-4">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 size={28} className="animate-spin text-charcoal-500" />
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="bg-charcoal-800 rounded-2xl p-12 text-center border border-charcoal-700/30">
            <Truck size={36} className="text-charcoal-500 mx-auto mb-2" />
            <p className="font-heading font-semibold text-cream-100 text-base">No delivery orders found</p>
            <p className="text-charcoal-400 text-xs mt-1">
              New delivery orders will automatically appear here once marked Ready in the kitchen.
            </p>
          </div>
        ) : (
          filteredOrders.map((order) => {
            const isReady = order.status === 'ready';
            const isOut = order.status === 'out_for_delivery';
            const isDelivered = order.status === 'delivered';
            const isLoading = actionLoadingId === order.id;
            const rider = riderInputs[order.id] || {
              name: order.delivery_partner_name || '',
              phone: order.delivery_partner_phone || '',
            };

            return (
              <div
                key={order.id}
                className={`bg-charcoal-800 rounded-2xl p-4 sm:p-5 border transition-all ${
                  isOut
                    ? 'border-blue-400/50 shadow-md shadow-blue-500/5'
                    : isReady
                    ? 'border-cream-400/40 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/30'
                }`}
              >
                {/* Header */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-charcoal-700/40 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="font-heading font-bold text-base text-cream-50">{order.order_number}</span>
                    <span
                      className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                        isOut
                          ? 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                          : isReady
                          ? 'bg-green-500/15 text-green-300 border-green-500/30'
                          : 'bg-charcoal-700 text-charcoal-300 border-charcoal-600'
                      }`}
                    >
                      {isOut ? 'OUT FOR DELIVERY' : isReady ? 'READY FOR DISPATCH' : 'DELIVERED'}
                    </span>
                    <span className="text-xs text-charcoal-400">
                      {new Date(order.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  <div className="text-right">
                    <span className="font-heading font-extrabold text-base sm:text-lg text-gold-300">
                      ₹{order.total.toFixed(2)}
                    </span>
                    <span className="text-[11px] text-charcoal-400 ml-1.5">
                      ({order.payment_method === 'qr' ? 'UPI' : 'COD'})
                    </span>
                  </div>
                </div>

                {/* Customer & Address Details */}
                <div className="bg-charcoal-900/70 rounded-xl p-3 border border-charcoal-700/40 space-y-2 mb-3 text-xs">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-medium text-cream-100">
                      <User size={13} className="text-charcoal-400" />
                      <span>{order.customer_name}</span>
                    </div>
                    <a
                      href={`tel:${order.mobile_number}`}
                      className="bg-charcoal-800 hover:bg-charcoal-700 text-cream-300 px-2.5 py-1 rounded-lg border border-charcoal-700 flex items-center gap-1 transition-colors"
                    >
                      <Phone size={11} className="text-cream-400" />
                      {order.mobile_number}
                    </a>
                  </div>

                  <div className="flex items-start gap-1.5 text-charcoal-300">
                    <MapPin size={13} className="text-cream-400 flex-shrink-0 mt-0.5" />
                    <span className="leading-relaxed font-normal">
                      <strong>Address:</strong> {order.delivery_address || 'No address provided'}
                      {order.landmark && <span className="block text-charcoal-400">Landmark: {order.landmark}</span>}
                    </span>
                  </div>

                  {order.delivery_instructions && (
                    <p className="text-charcoal-400 italic pl-4">Note: "{order.delivery_instructions}"</p>
                  )}
                </div>

                {/* Items */}
                <div className="text-xs text-charcoal-300 mb-3 line-clamp-2">
                  <span className="font-semibold text-charcoal-400">Food Items: </span>
                  {order.order_items?.map((it) => `${it.quantity}x ${it.item_name}`).join(', ')}
                </div>

                {/* Staff Assignment & Actions */}
                {!isDelivered && (
                  <div className="pt-3 border-t border-charcoal-700/40 space-y-3">
                    {/* Delivery Person input */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-charcoal-400 mb-1">Delivery Person Name</label>
                        <input
                          type="text"
                          value={rider.name}
                          onChange={(e) =>
                            setRiderInputs((prev) => ({
                              ...prev,
                              [order.id]: { ...rider, name: e.target.value },
                            }))
                          }
                          placeholder="e.g. Ramesh"
                          className="w-full bg-charcoal-900 text-cream-50 text-xs rounded-xl px-3 py-2 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-charcoal-400 mb-1">Rider Mobile Number</label>
                        <input
                          type="tel"
                          value={rider.phone}
                          onChange={(e) =>
                            setRiderInputs((prev) => ({
                              ...prev,
                              [order.id]: { ...rider, phone: e.target.value },
                            }))
                          }
                          placeholder="e.g. 9816000000"
                          className="w-full bg-charcoal-900 text-cream-50 text-xs rounded-xl px-3 py-2 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {isReady && (
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => handleUpdateDeliveryStatus(order, 'out_for_delivery')}
                          className="bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold px-4 py-2 rounded-xl transition-all shadow-md shadow-blue-600/20 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isLoading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                          Dispatch / Mark Out for Delivery
                        </button>
                      )}

                      {isOut && (
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => handleUpdateDeliveryStatus(order, 'delivered', order.payment_method === 'cod')}
                          className="bg-green-600 hover:bg-green-500 text-white text-xs font-bold px-5 py-2 rounded-xl transition-all shadow-md shadow-green-600/20 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isLoading ? <Loader2 size={13} className="animate-spin" /> : <PackageCheck size={14} />}
                          Mark as Delivered {order.payment_method === 'cod' ? '(Collect Cash)' : ''}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isDelivered && (
                  <div className="pt-2 border-t border-charcoal-700/40 flex items-center justify-between text-xs text-green-400">
                    <span className="flex items-center gap-1">
                      <CheckCircle2 size={14} />
                      Delivered successfully by {order.delivery_partner_name || 'Cafe Staff'}
                    </span>
                    <span className="text-charcoal-400 text-[11px]">
                      {order.delivered_at
                        ? new Date(order.delivered_at).toLocaleTimeString('en-IN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : 'Done'}
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
