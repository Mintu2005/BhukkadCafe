import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import type { Order, PaymentStatus, CafePaymentSettings } from '@/lib/types';
import {
  fetchPaymentSettings,
  updatePaymentSettings,
  uploadPaymentQrImage,
  DEFAULT_PAYMENT_SETTINGS,
} from '@/lib/payment-settings-service';
import { normalizeOrder, encodeOrderMetadata, parseOrderMetadata } from '@/lib/order-utils';
import {
  Banknote,
  QrCode,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  ExternalLink,
  Copy,
  Check,
  Upload,
  Loader2,
  AlertCircle,
  X,
  Settings,
  Truck,
  User,
  Phone,
  Calendar,
} from 'lucide-react';

interface PaymentsTabProps {
  addToast: (m: string) => void;
}

type PaymentFilter = 'all' | 'verification_pending' | 'verified' | 'rejected' | 'cod_pending' | 'paid' | 'settings';

export default function PaymentsTab({ addToast }: PaymentsTabProps) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<PaymentFilter>('verification_pending');
  const [search, setSearch] = useState('');
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  // UTR Copy state
  const [copiedUtrId, setCopiedUtrId] = useState<string | null>(null);

  // Reject Reason Modal
  const [rejectModalOrder, setRejectModalOrder] = useState<Order | null>(null);
  const [rejectReason, setRejectReason] = useState('Payment not received in bank account');

  // QR Settings State
  const [settings, setSettings] = useState<CafePaymentSettings>(DEFAULT_PAYMENT_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [qrUploadLoading, setQrUploadLoading] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);

  const fetchOrders = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('*, order_items(*)')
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
    fetchPaymentSettings().then((s) => setSettings(s));

    // Realtime channel for order payment updates
    const channel = supabase.channel('admin_payments_channel');
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
      fetchOrders();
    });
    channel.subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchOrders]);

  const handleVerify = async (orderId: string, isCod = false) => {
    setActionLoadingId(orderId);
    try {
      const targetStatus: PaymentStatus = isCod ? 'paid' : 'verified';
      const order = orders.find((o) => o.id === orderId);

      // 1. Try hardened database RPC first
      const { error: rpcError } = await supabase.rpc('admin_verify_payment', {
        p_order_id: orderId,
        p_action: 'verify',
        p_rejection_reason: null,
        p_utr_number: order?.utr_number || null,
      });

      let error = rpcError;

      // 2. Fall back to direct table update if migration RPC is not yet registered
      if (rpcError && (rpcError.message?.includes('function') || rpcError.message?.includes('does not exist') || rpcError.code === 'PGRST202')) {
        const directRes = await supabase
          .from('orders')
          .update({
            payment_status: targetStatus,
            payment_verified_at: new Date().toISOString(),
            payment_rejection_reason: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', orderId);
        error = directRes.error;
      }

      // 3. Fallback: If migration 20261031200000 has not been run yet, update structured metadata in special_instructions
      if (error && error.message?.includes('payment_status')) {
        const { meta, cleanInstructions } = parseOrderMetadata(order?.special_instructions);
        const updatedMeta = {
          ...(meta || {}),
          payment_status: targetStatus,
        };
        const packed = encodeOrderMetadata(updatedMeta, cleanInstructions);
        const fallbackRes = await supabase
          .from('orders')
          .update({
            special_instructions: packed,
            updated_at: new Date().toISOString(),
          })
          .eq('id', orderId);
        error = fallbackRes.error;
      }

      if (error) throw error;

      addToast(isCod ? 'Cash payment marked as Paid' : 'QR Payment Verified Successfully!');
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, payment_status: targetStatus } : o))
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to verify payment');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleReject = async () => {
    if (!rejectModalOrder) return;
    const orderId = rejectModalOrder.id;
    setActionLoadingId(orderId);
    try {
      const cleanReason = rejectReason.trim() || 'Invalid transaction reference';

      // 1. Try hardened database RPC first
      const { error: rpcError } = await supabase.rpc('admin_verify_payment', {
        p_order_id: orderId,
        p_action: 'reject',
        p_rejection_reason: cleanReason,
        p_utr_number: null,
      });

      let error = rpcError;

      // 2. Fall back to direct table update if migration RPC is not yet registered
      if (rpcError && (rpcError.message?.includes('function') || rpcError.message?.includes('does not exist') || rpcError.code === 'PGRST202')) {
        const directRes = await supabase
          .from('orders')
          .update({
            payment_status: 'rejected',
            payment_rejection_reason: cleanReason,
            updated_at: new Date().toISOString(),
          })
          .eq('id', orderId);
        error = directRes.error;
      }

      // 3. Fallback: If migration 20261031200000 has not been run yet, update structured metadata in special_instructions
      if (error && error.message?.includes('payment_status')) {
        const { meta, cleanInstructions } = parseOrderMetadata(rejectModalOrder.special_instructions);
        const updatedMeta = {
          ...(meta || {}),
          payment_status: 'rejected' as PaymentStatus,
        };
        const packed = encodeOrderMetadata(updatedMeta, cleanInstructions);
        const fallbackRes = await supabase
          .from('orders')
          .update({
            special_instructions: packed,
            updated_at: new Date().toISOString(),
          })
          .eq('id', orderId);
        error = fallbackRes.error;
      }

      if (error) throw error;

      addToast('Payment marked as Rejected');
      setOrders((prev) =>
        prev.map((o) =>
          o.id === orderId
            ? { ...o, payment_status: 'rejected', payment_rejection_reason: rejectReason.trim() }
            : o
        )
      );
      setRejectModalOrder(null);
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to reject payment');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCopyUtr = (orderId: string, utr: string) => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(utr);
      setCopiedUtrId(orderId);
      setTimeout(() => setCopiedUtrId(null), 2000);
      addToast('UTR copied to clipboard');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      let finalQrUrl = settings.qr_image_url;

      if (qrFile) {
        setQrUploadLoading(true);
        const { url, error: uploadErr } = await uploadPaymentQrImage(qrFile);
        setQrUploadLoading(false);
        if (uploadErr || !url) throw new Error(uploadErr || 'Failed to upload QR image');
        finalQrUrl = url;
      }

      const res = await updatePaymentSettings({
        upi_id: settings.upi_id.trim(),
        merchant_name: settings.merchant_name.trim(),
        delivery_charge: Number(settings.delivery_charge),
        free_delivery_above: settings.free_delivery_above ? Number(settings.free_delivery_above) : null,
        qr_image_url: finalQrUrl,
      });

      if (!res.success) throw new Error(res.error);

      setSettings((prev) => ({ ...prev, qr_image_url: finalQrUrl }));
      setQrFile(null);
      addToast('Payment & QR settings updated successfully!');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to update settings');
    } finally {
      setSavingSettings(false);
    }
  };

  const pendingVerificationCount = orders.filter(
    (o) => o.payment_method === 'qr' && o.payment_status === 'verification_pending'
  ).length;

  const filteredOrders = orders.filter((o) => {
    if (filter !== 'all' && filter !== 'settings') {
      if (o.payment_status !== filter) return false;
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      const matchNumber = o.order_number.toLowerCase().includes(q);
      const matchCustomer = o.customer_name.toLowerCase().includes(q);
      const matchPhone = o.mobile_number.includes(q);
      const matchUtr = o.utr_number ? o.utr_number.toLowerCase().includes(q) : false;
      return matchNumber || matchCustomer || matchPhone || matchUtr;
    }
    return true;
  });

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Header & Sub-Navigation */}
      <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="font-heading font-bold text-lg text-cream-50 flex items-center gap-2">
              <Banknote size={20} className="text-cream-400" />
              Payment Verification & Settings
            </h2>
            <p className="text-charcoal-400 text-xs mt-0.5">
              Verify customer UPI transaction references (UTR) and configure cafe UPI/QR details
            </p>
          </div>

          <button
            onClick={() => setFilter(filter === 'settings' ? 'verification_pending' : 'settings')}
            className={`flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl border transition-colors ${
              filter === 'settings'
                ? 'bg-cream-400 text-charcoal-900 border-cream-400'
                : 'bg-charcoal-900 text-cream-200 border-charcoal-700 hover:border-cream-400/40'
            }`}
          >
            <Settings size={14} />
            {filter === 'settings' ? 'Back to Payments' : 'Configure UPI / QR'}
          </button>
        </div>

        {filter !== 'settings' && (
          <>
            {/* Filter Pills */}
            <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2">
              {[
                { id: 'verification_pending' as PaymentFilter, label: 'Pending QR Approval', count: pendingVerificationCount },
                { id: 'verified' as PaymentFilter, label: 'Verified (QR)' },
                { id: 'cod_pending' as PaymentFilter, label: 'COD (Pending)' },
                { id: 'paid' as PaymentFilter, label: 'Paid & Collected' },
                { id: 'rejected' as PaymentFilter, label: 'Rejected' },
                { id: 'all' as PaymentFilter, label: 'All Orders' },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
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
                placeholder="Search by order #, customer name, mobile, or UTR number..."
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-xs rounded-xl pl-9 pr-4 py-2.5 border border-charcoal-700/60 focus:border-cream-400/50 focus:outline-none"
              />
            </div>
          </>
        )}
      </div>

      {/* VIEW: QR & PAYMENT CONFIGURATION */}
      {filter === 'settings' ? (
        <div className="bg-charcoal-800 rounded-2xl p-5 border border-charcoal-700/30 max-w-2xl mx-auto space-y-5 animate-slide-up">
          <div>
            <h3 className="font-heading font-bold text-cream-50 text-base flex items-center gap-2">
              <QrCode size={18} className="text-gold-400" />
              Cafe UPI & QR Code Settings
            </h3>
            <p className="text-charcoal-400 text-xs mt-0.5">
              Customers will see these UPI details and QR code on the checkout page when selecting "Pay Using QR".
            </p>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div>
              <label className="block text-charcoal-200 text-xs font-medium mb-1">Cafe UPI ID (VPA) *</label>
              <input
                type="text"
                value={settings.upi_id}
                onChange={(e) => setSettings({ ...settings, upi_id: e.target.value })}
                placeholder="e.g. 8544723922@upi or bhukkadcafe@okaxis"
                required
                className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-4 py-2.5 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none font-mono"
              />
            </div>

            <div>
              <label className="block text-charcoal-200 text-xs font-medium mb-1">Merchant Display Name *</label>
              <input
                type="text"
                value={settings.merchant_name}
                onChange={(e) => setSettings({ ...settings, merchant_name: e.target.value })}
                placeholder="e.g. Bhukkad Cafe"
                required
                className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-4 py-2.5 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-charcoal-200 text-xs font-medium mb-1">Standard Delivery Fee (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={settings.delivery_charge}
                  onChange={(e) => setSettings({ ...settings, delivery_charge: Number(e.target.value) })}
                  className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-4 py-2.5 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-charcoal-200 text-xs font-medium mb-1">Free Delivery Above (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={settings.free_delivery_above ?? ''}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      free_delivery_above: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  placeholder="e.g. 300"
                  className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-4 py-2.5 border border-charcoal-700 focus:border-cream-400/50 focus:outline-none"
                />
              </div>
            </div>

            {/* QR Image Upload */}
            <div>
              <label className="block text-charcoal-200 text-xs font-medium mb-1.5">Cafe UPI QR Code Image</label>
              <div className="flex items-center gap-4">
                <div className="w-24 h-24 bg-white rounded-xl p-1.5 border border-charcoal-700 flex items-center justify-center flex-shrink-0 shadow-md">
                  {qrFile ? (
                    <img
                      src={URL.createObjectURL(qrFile)}
                      alt="New QR"
                      className="w-full h-full object-contain rounded-lg"
                    />
                  ) : settings.qr_image_url ? (
                    <img
                      src={settings.qr_image_url}
                      alt="Current QR"
                      className="w-full h-full object-contain rounded-lg"
                    />
                  ) : (
                    <div className="text-center p-1">
                      <QrCode size={40} className="text-charcoal-800 mx-auto" />
                      <span className="text-[9px] text-charcoal-600 block">Default QR</span>
                    </div>
                  )}
                </div>

                <div className="flex-1">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    id="qr-upload-input"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.[0]) setQrFile(e.target.files[0]);
                    }}
                  />
                  <label
                    htmlFor="qr-upload-input"
                    className="inline-flex items-center gap-1.5 bg-charcoal-900 hover:bg-charcoal-700 text-cream-200 text-xs font-medium px-4 py-2 rounded-xl border border-charcoal-700 cursor-pointer transition-colors"
                  >
                    <Upload size={14} />
                    Choose New QR Image
                  </label>
                  <p className="text-[11px] text-charcoal-400 mt-1.5">
                    Upload a square QR code image exported from your GPay Business, PhonePe, or Paytm Soundbox.
                  </p>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-charcoal-700/50 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setFilter('verification_pending')}
                className="bg-charcoal-700 hover:bg-charcoal-600 text-cream-200 text-xs font-semibold px-4 py-2.5 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSettings || qrUploadLoading}
                className="bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-xs sm:text-sm px-6 py-2.5 rounded-xl transition-colors disabled:opacity-60 flex items-center gap-2"
              >
                {savingSettings || qrUploadLoading ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    Saving Settings...
                  </>
                ) : (
                  'Save Payment Settings'
                )}
              </button>
            </div>
          </form>
        </div>
      ) : (
        /* VIEW: PAYMENTS LIST */
        <div className="space-y-3">
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 size={28} className="animate-spin text-charcoal-500" />
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="bg-charcoal-800 rounded-2xl p-12 text-center border border-charcoal-700/30">
              <Banknote size={36} className="text-charcoal-500 mx-auto mb-2" />
              <p className="font-heading font-semibold text-cream-100 text-base">No orders matching this filter</p>
              <p className="text-charcoal-400 text-xs mt-1">
                {filter === 'verification_pending'
                  ? 'All QR payments have been verified! Great job.'
                  : 'No payment records found.'}
              </p>
            </div>
          ) : (
            filteredOrders.map((order) => {
              const isQr = order.payment_method === 'qr';
              const isPending = order.payment_status === 'verification_pending';
              const isVerified = order.payment_status === 'verified';
              const isRejected = order.payment_status === 'rejected';
              const isCodPending = order.payment_status === 'cod_pending';
              const isPaid = order.payment_status === 'paid';
              const isLoading = actionLoadingId === order.id;

              return (
                <div
                  key={order.id}
                  className={`bg-charcoal-800 rounded-2xl p-4 sm:p-5 border transition-all ${
                    isPending
                      ? 'border-gold-400/50 shadow-lg shadow-gold-500/5 bg-charcoal-800/95'
                      : 'border-charcoal-700/30'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-3 pb-3 border-b border-charcoal-700/40">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-heading font-bold text-base text-cream-50">{order.order_number}</span>
                        {isQr ? (
                          <span className="bg-gold-400/15 text-gold-300 text-[10px] font-bold px-2 py-0.5 rounded-full border border-gold-400/30 flex items-center gap-1">
                            <QrCode size={11} />
                            Pay Using QR
                          </span>
                        ) : (
                          <span className="bg-cream-400/15 text-cream-300 text-[10px] font-bold px-2 py-0.5 rounded-full border border-cream-400/30 flex items-center gap-1">
                            <Banknote size={11} />
                            Cash on Delivery
                          </span>
                        )}

                        {/* Status Badge */}
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            isVerified || isPaid
                              ? 'bg-green-500/15 text-green-300 border-green-500/30'
                              : isPending || isCodPending
                              ? 'bg-gold-500/15 text-gold-300 border-gold-400/30'
                              : 'bg-rust-500/15 text-rust-300 border-rust-500/30'
                          }`}
                        >
                          {isVerified
                            ? 'VERIFIED'
                            : isPaid
                            ? 'PAID'
                            : isPending
                            ? 'VERIFICATION PENDING'
                            : isCodPending
                            ? 'COD PENDING'
                            : 'REJECTED'}
                        </span>
                      </div>

                      <p className="text-charcoal-400 text-xs mt-1">
                        {new Date(order.created_at).toLocaleString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                    </div>

                    <div className="text-left sm:text-right">
                      <div className="font-heading font-extrabold text-xl text-gold-300">
                        ₹{order.total.toFixed(2)}
                      </div>
                      <span className="text-xs text-charcoal-400">
                        Subtotal: ₹{order.subtotal.toFixed(2)}
                        {order.delivery_charge ? ` + Delivery: ₹${order.delivery_charge}` : ''}
                      </span>
                    </div>
                  </div>

                  {/* Customer & Location */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-charcoal-300 mb-3">
                    <div className="flex items-center gap-1.5">
                      <User size={13} className="text-charcoal-400 flex-shrink-0" />
                      <span className="font-medium text-cream-100">{order.customer_name}</span>
                      <a
                        href={`tel:${order.mobile_number}`}
                        className="text-cream-400 hover:underline flex items-center gap-1 ml-1"
                      >
                        <Phone size={11} />
                        {order.mobile_number}
                      </a>
                    </div>

                    <div>
                      {order.order_type === 'delivery' ? (
                        <span className="truncate block">🛵 {order.delivery_address || 'Delivery Address'}</span>
                      ) : order.order_type === 'dine_in' ? (
                        <span>🍽️ Table: {order.table_number || 'N/A'}</span>
                      ) : (
                        <span>🛍️ Takeaway (Self-Pickup)</span>
                      )}
                    </div>
                  </div>

                  {/* UPI Reference & Verification Details */}
                  {isQr && (
                    <div className="bg-charcoal-900/80 rounded-xl p-3 border border-charcoal-700/50 mb-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-gold-400/10 border border-gold-400/30 flex items-center justify-center text-gold-300 flex-shrink-0">
                          <QrCode size={20} />
                        </div>
                        <div>
                          <span className="text-[10px] text-charcoal-400 uppercase tracking-wider block font-medium">
                            UPI Reference (UTR / Transaction ID)
                          </span>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="font-mono text-sm font-bold text-gold-300 tracking-wider">
                              {order.utr_number || 'Not provided'}
                            </span>
                            {order.utr_number && (
                              <button
                                type="button"
                                onClick={() => handleCopyUtr(order.id, order.utr_number!)}
                                className="bg-charcoal-800 hover:bg-charcoal-700 text-charcoal-300 hover:text-cream-200 p-1.5 rounded-lg border border-charcoal-700 transition-colors"
                                title="Copy UTR Number"
                              >
                                {copiedUtrId === order.id ? (
                                  <Check size={12} className="text-green-400" />
                                ) : (
                                  <Copy size={12} />
                                )}
                              </button>
                            )}
                          </div>
                          <span className="text-[10px] text-charcoal-400">
                            Verify receipt of ₹{order.total.toFixed(2)} in merchant UPI/bank statement
                          </span>
                        </div>
                      </div>

                      {/* Rejection reason if any */}
                      {isRejected && order.payment_rejection_reason && (
                        <div className="text-xs text-rust-300 bg-rust-500/10 px-3 py-1.5 rounded-lg border border-rust-500/20">
                          Reason: {order.payment_rejection_reason}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Actions Bar */}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    {/* QR Actions */}
                    {isQr && isPending && (
                      <>
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => setRejectModalOrder(order)}
                          className="bg-rust-500/15 hover:bg-rust-500/25 text-rust-300 border border-rust-500/40 text-xs font-semibold px-4 py-2 rounded-xl transition-colors flex items-center gap-1.5"
                        >
                          <XCircle size={14} />
                          Reject Payment
                        </button>

                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => handleVerify(order.id, false)}
                          className="bg-green-600 hover:bg-green-500 text-white text-xs font-bold px-5 py-2 rounded-xl transition-all shadow-md shadow-green-600/20 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isLoading ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          Verify Payment
                        </button>
                      </>
                    )}

                    {/* COD Actions */}
                    {!isQr && isCodPending && (
                      <button
                        type="button"
                        disabled={isLoading}
                        onClick={() => handleVerify(order.id, true)}
                        className="bg-green-600 hover:bg-green-500 text-white text-xs font-bold px-4 py-2 rounded-xl transition-all shadow-md shadow-green-600/20 flex items-center gap-1.5"
                      >
                        {isLoading ? <Loader2 size={14} className="animate-spin" /> : <Banknote size={14} />}
                        Cash Collected — Mark Paid
                      </button>
                    )}

                    {(isVerified || isPaid) && (
                      <span className="text-xs text-green-400 flex items-center gap-1 font-medium">
                        <Check size={14} />
                        Payment Settled
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="relative max-w-md w-full bg-charcoal-900 rounded-3xl border border-rust-500/40 p-5 shadow-2xl space-y-4">
            <div>
              <h3 className="font-heading font-bold text-rust-300 text-base">Reject UPI Payment</h3>
              <p className="text-charcoal-400 text-xs mt-1">
                Order #{rejectModalOrder.order_number} — Total ₹{rejectModalOrder.total}
              </p>
              {rejectModalOrder.utr_number && (
                <p className="text-charcoal-300 font-mono text-xs mt-0.5">
                  UTR: {rejectModalOrder.utr_number}
                </p>
              )}
            </div>

            <div>
              <label className="block text-charcoal-200 text-xs font-medium mb-1.5">Reason for Rejection *</label>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Explain why payment could not be verified (e.g. UTR not found in bank account)..."
                className="w-full bg-charcoal-950 text-cream-50 text-xs rounded-xl p-3 border border-charcoal-700 focus:border-rust-400 focus:outline-none"
              />
            </div>

            <div className="flex gap-2.5 justify-end">
              <button
                type="button"
                onClick={() => setRejectModalOrder(null)}
                className="bg-charcoal-800 hover:bg-charcoal-700 text-cream-200 text-xs font-semibold px-4 py-2.5 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReject}
                className="bg-rust-600 hover:bg-rust-500 text-white text-xs font-bold px-5 py-2.5 rounded-xl transition-colors shadow-md shadow-rust-600/30"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
