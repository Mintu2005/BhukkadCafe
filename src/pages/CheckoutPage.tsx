import { useState, useEffect, useMemo } from 'react';
import { useCart } from '@/lib/cart-context';
import { supabase } from '@/lib/supabase';
import { useCafeStatus } from '@/lib/cafe-status-service';
import {
  fetchPaymentSettings,
  DEFAULT_PAYMENT_SETTINGS,
} from '@/lib/payment-settings-service';
import { encodeOrderMetadata, saveOrderToken } from '@/lib/order-utils';
import type { OrderType, Order, PaymentMethod, CafePaymentSettings } from '@/lib/types';
import type { PageId } from '@/components/BottomNav';
import {
  ArrowLeft,
  User,
  Phone,
  Utensils,
  ShoppingBag,
  Truck,
  MessageSquare,
  Loader2,
  CheckCircle2,
  MapPin,
  QrCode,
  Banknote,
  Copy,
  Check,
  ExternalLink,
  AlertCircle,
  Compass,
  Smartphone,
  Info,
} from 'lucide-react';

export type UpiAppChoice = 'gpay' | 'phonepe' | 'paytm' | 'other';

interface CheckoutPageProps {
  onNavigate: (page: PageId, params?: Record<string, unknown>) => void;
  onOrderPlaced: (order: Order) => void;
}

export default function CheckoutPage({ onNavigate, onOrderPlaced }: CheckoutPageProps) {
  const { items, getSubtotal, clearCart } = useCart();
  const { isOpen: isCafeOpen } = useCafeStatus();

  // Form State
  const [customerName, setCustomerName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [orderType, setOrderType] = useState<OrderType>('delivery');
  const [tableNumber, setTableNumber] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [landmark, setLandmark] = useState('');
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState('');

  // Payment State (ONLY TWO: qr, cod)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('qr');
  const [selectedUpiApp, setSelectedUpiApp] = useState<UpiAppChoice>('gpay');
  const [utrNumber, setUtrNumber] = useState('');
  const [appOpened, setAppOpened] = useState(false);
  const [showQrFallback, setShowQrFallback] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);

  // Settings & calculations
  const [paymentSettings, setPaymentSettings] = useState<CafePaymentSettings>(DEFAULT_PAYMENT_SETTINGS);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    fetchPaymentSettings().then((s) => setPaymentSettings(s));
  }, []);

  const subtotal = getSubtotal();

  // Delivery charge calculation based on payment settings
  const deliveryCharge = useMemo(() => {
    if (orderType !== 'delivery') return 0;
    if (paymentSettings.free_delivery_above && subtotal >= paymentSettings.free_delivery_above) {
      return 0;
    }
    return paymentSettings.delivery_charge || 30;
  }, [orderType, subtotal, paymentSettings]);

  const finalTotal = subtotal + deliveryCharge;

  // Device detection (mobile vs desktop)
  const isMobile = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  }, []);

  if (items.length === 0) {
    return (
      <div className="animate-fade-in min-h-[70vh] flex flex-col items-center justify-center px-6 pb-28 md:pb-12">
        <p className="text-charcoal-400 text-sm mb-4">Your cart is empty</p>
        <button
          onClick={() => onNavigate('menu')}
          className="bg-cream-400 text-charcoal-900 font-bold text-sm px-6 py-3 rounded-full hover:bg-cream-300 transition-colors"
        >
          Browse Menu
        </button>
      </div>
    );
  }

  const handleCopyUpi = () => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(paymentSettings.upi_id);
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 2000);
    }
  };

  // Build UPI deep link for chosen application
  const getUpiDeepLink = (app: UpiAppChoice) => {
    const params = new URLSearchParams({
      pa: paymentSettings.upi_id,
      pn: paymentSettings.merchant_name,
      am: finalTotal.toFixed(2),
      cu: 'INR',
      tn: 'Bhukkad Cafe Order',
    }).toString();

    switch (app) {
      case 'gpay':
        return `tez://upi/pay?${params}`;
      case 'phonepe':
        return `phonepe://pay?${params}`;
      case 'paytm':
        return `paytmmp://pay?${params}`;
      case 'other':
      default:
        return `upi://pay?${params}`;
    }
  };

  const genericUpiLink = useMemo(() => {
    const params = new URLSearchParams({
      pa: paymentSettings.upi_id,
      pn: paymentSettings.merchant_name,
      am: finalTotal.toFixed(2),
      cu: 'INR',
      tn: 'Bhukkad Cafe Order',
    }).toString();
    return `upi://pay?${params}`;
  }, [paymentSettings.upi_id, paymentSettings.merchant_name, finalTotal]);

  const handleLaunchUpi = (app: UpiAppChoice) => {
    setSelectedUpiApp(app);
    setAppOpened(true);
    const link = getUpiDeepLink(app);
    window.location.href = link;
  };

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!customerName.trim() || customerName.trim().length < 2) {
      errs.customerName = 'Please enter your full name';
    }

    const cleanPhone = mobileNumber.replace(/\D/g, '');
    if (!cleanPhone) {
      errs.mobileNumber = 'Please enter your mobile number';
    } else if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      errs.mobileNumber = 'Enter a valid 10-digit Indian mobile number (e.g. 9876543210)';
    }

    if (orderType === 'dine_in' && !tableNumber.trim()) {
      errs.tableNumber = 'Please enter your table number';
    }

    if (orderType === 'delivery') {
      if (!deliveryAddress.trim() || deliveryAddress.trim().length < 5) {
        errs.deliveryAddress = 'Please enter complete delivery address (House/Flat, Street, Area)';
      }
    }

    if (paymentMethod === 'qr') {
      const cleanUtr = utrNumber.trim().replace(/\s/g, '');
      if (!cleanUtr) {
        errs.utrNumber = 'Please enter the 12-digit UPI Reference / UTR Number from your payment';
      } else if (!/^[0-9A-Za-z]{8,22}$/.test(cleanUtr)) {
        errs.utrNumber = 'Enter a valid 12-digit transaction reference / UTR number (e.g. 430123456789)';
      }
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async () => {
    if (!isCafeOpen) {
      setErrors({
        submit: 'Bhukkad Cafe is currently closed and is not accepting orders.',
      });
      return;
    }
    if (!validate()) {
      window.scrollTo({ top: 300, behavior: 'smooth' });
      return;
    }

    setSubmitting(true);
    setErrors({});

    try {
      const cleanUtr = paymentMethod === 'qr' ? utrNumber.trim().replace(/\s/g, '') : null;

      // 1. Prepare structured metadata for backward compatibility
      const meta = {
        delivery_address: orderType === 'delivery' ? deliveryAddress.trim() : null,
        landmark: orderType === 'delivery' && landmark.trim() ? landmark.trim() : null,
        delivery_instructions: orderType === 'delivery' && deliveryInstructions.trim() ? deliveryInstructions.trim() : null,
        payment_method: paymentMethod,
        payment_status: (paymentMethod === 'qr' ? 'verification_pending' : 'cod_pending') as any,
        payment_screenshot_url: null,
        utr_number: cleanUtr,
        delivery_charge: deliveryCharge,
      };

      const packedInstructions = encodeOrderMetadata(meta, specialInstructions);

      // 2. Build payload for server-side RPC create_order_secure
      const payload: Record<string, unknown> = {
        customer_name: customerName.trim(),
        mobile_number: mobileNumber.replace(/\D/g, ''),
        order_type: orderType,
        table_number: orderType === 'dine_in' ? tableNumber.trim() : null,
        delivery_address: orderType === 'delivery' ? deliveryAddress.trim() : null,
        landmark: orderType === 'delivery' && landmark.trim() ? landmark.trim() : null,
        delivery_instructions: orderType === 'delivery' && deliveryInstructions.trim() ? deliveryInstructions.trim() : null,
        special_instructions: packedInstructions,
        payment_method: paymentMethod,
        payment_screenshot_url: null,
        utr_number: cleanUtr,
        items: items.map((ci) => ({
          menu_item_id: ci.menuItem.id,
          quantity: ci.quantity,
        })),
      };

      const { data, error } = await supabase.rpc('create_order_secure', { p_payload: payload });
      if (error) throw error;

      const row = Array.isArray(data) ? data[0] : data;
      if (!row || !row.order_id || !row.view_token) {
        throw new Error('Server returned an unexpected order response.');
      }

      // 3. Save view_token to localStorage & session for guest tracking and history
      saveOrderToken(String(row.view_token));

      const placeholderOrder: Partial<Order> = {
        id: row.order_id,
        order_number: row.order_number || 'BC-ORDER',
        view_token: String(row.view_token),
      };

      clearCart();
      onOrderPlaced(placeholderOrder as Order);
    } catch (err) {
      setErrors({
        submit: err instanceof Error ? err.message : 'Failed to place order. Please check connection and try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="animate-fade-in pb-28 md:pb-12 touch-pan-y">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-4">
        {/* Back button */}
        <button
          onClick={() => onNavigate('cart')}
          className="flex items-center gap-1.5 text-charcoal-300 hover:text-cream-200 text-sm font-medium mb-4 transition-colors"
        >
          <ArrowLeft size={16} />
          Back to Cart
        </button>

        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="font-heading font-bold text-2xl sm:text-3xl text-cream-50">Checkout</h1>
            <p className="text-charcoal-400 text-xs sm:text-sm mt-0.5">Complete your details to place order</p>
          </div>
          <span className="bg-charcoal-800 text-cream-300 text-xs font-semibold px-3 py-1.5 rounded-full border border-charcoal-700/50">
            {items.reduce((s, i) => s + i.quantity, 0)} Items
          </span>
        </div>

        <div className="space-y-5">
          {/* 1. Customer Details */}
          <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-4 flex items-center gap-2">
              <User size={18} className="text-cream-400" />
              1. Customer Details
            </h2>

            <div className="space-y-4">
              <div>
                <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Full Name *</label>
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Enter your name"
                  className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                />
                {errors.customerName && <p className="text-rust-400 text-xs mt-1">{errors.customerName}</p>}
              </div>

              <div>
                <label className="block text-charcoal-200 text-sm font-medium mb-1.5 flex items-center gap-1.5">
                  <Phone size={14} />
                  Mobile Number *
                </label>
                <div className="flex items-center gap-2">
                  <span className="bg-charcoal-900 text-charcoal-300 text-sm font-medium px-3.5 py-3 rounded-xl border border-charcoal-700/50 flex-shrink-0">
                    +91
                  </span>
                  <input
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value)}
                    placeholder="10-digit mobile number"
                    maxLength={10}
                    className="flex-1 min-w-0 bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                  />
                </div>
                {errors.mobileNumber && <p className="text-rust-400 text-xs mt-1">{errors.mobileNumber}</p>}
              </div>
            </div>
          </div>

          {/* 2. Order Type: Delivery / Takeaway / Dine In */}
          <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-3 flex items-center gap-2">
              <ShoppingBag size={18} className="text-cream-400" />
              2. Order Type
            </h2>
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={() => setOrderType('delivery')}
                className={`flex flex-col items-center gap-2 p-3 sm:p-4 rounded-xl border-2 transition-all duration-200 ${
                  orderType === 'delivery'
                    ? 'border-cream-400 bg-cream-400/10 text-cream-50 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/50 text-charcoal-300 hover:border-charcoal-600 bg-charcoal-900/50'
                }`}
              >
                <Truck size={22} className={orderType === 'delivery' ? 'text-cream-400' : 'text-charcoal-400'} />
                <span className="font-heading font-semibold text-xs sm:text-sm">Delivery</span>
              </button>

              <button
                type="button"
                onClick={() => setOrderType('takeaway')}
                className={`flex flex-col items-center gap-2 p-3 sm:p-4 rounded-xl border-2 transition-all duration-200 ${
                  orderType === 'takeaway'
                    ? 'border-cream-400 bg-cream-400/10 text-cream-50 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/50 text-charcoal-300 hover:border-charcoal-600 bg-charcoal-900/50'
                }`}
              >
                <ShoppingBag size={22} className={orderType === 'takeaway' ? 'text-cream-400' : 'text-charcoal-400'} />
                <span className="font-heading font-semibold text-xs sm:text-sm">Takeaway</span>
              </button>

              <button
                type="button"
                onClick={() => setOrderType('dine_in')}
                className={`flex flex-col items-center gap-2 p-3 sm:p-4 rounded-xl border-2 transition-all duration-200 ${
                  orderType === 'dine_in'
                    ? 'border-cream-400 bg-cream-400/10 text-cream-50 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/50 text-charcoal-300 hover:border-charcoal-600 bg-charcoal-900/50'
                }`}
              >
                <Utensils size={22} className={orderType === 'dine_in' ? 'text-cream-400' : 'text-charcoal-400'} />
                <span className="font-heading font-semibold text-xs sm:text-sm">Dine In</span>
              </button>
            </div>

            {/* Delivery Fields */}
            {orderType === 'delivery' && (
              <div className="mt-4 space-y-3.5 animate-slide-down border-t border-charcoal-700/40 pt-4">
                <div>
                  <label className="block text-charcoal-200 text-sm font-medium mb-1.5 flex items-center gap-1.5">
                    <MapPin size={14} className="text-cream-400" />
                    Delivery Address *
                  </label>
                  <textarea
                    rows={2}
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="House / Flat No., Building, Street, Area name"
                    className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors resize-none"
                  />
                  {errors.deliveryAddress && <p className="text-rust-400 text-xs mt-1">{errors.deliveryAddress}</p>}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-charcoal-200 text-sm font-medium mb-1.5 flex items-center gap-1.5">
                      <Compass size={14} />
                      Nearby Landmark
                    </label>
                    <input
                      type="text"
                      value={landmark}
                      onChange={(e) => setLandmark(e.target.value)}
                      placeholder="e.g. Near Bus Stand / SBI Bank"
                      className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Delivery Notes</label>
                    <input
                      type="text"
                      value={deliveryInstructions}
                      onChange={(e) => setDeliveryInstructions(e.target.value)}
                      placeholder="e.g. Ring bell, Leave at gate"
                      className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                    />
                  </div>
                </div>

                <div className="bg-charcoal-900/60 rounded-xl p-3 border border-charcoal-700/40 flex items-center justify-between text-xs text-charcoal-300">
                  <span>Standard Delivery: ₹{paymentSettings.delivery_charge}</span>
                  {paymentSettings.free_delivery_above && (
                    <span className="text-cream-400 font-medium">
                      Free delivery on orders above ₹{paymentSettings.free_delivery_above}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Dine-in Field */}
            {orderType === 'dine_in' && (
              <div className="mt-4 animate-slide-down border-t border-charcoal-700/40 pt-4">
                <label className="block text-charcoal-200 text-sm font-medium mb-1.5 flex items-center gap-1.5">
                  <MapPin size={14} />
                  Table Number *
                </label>
                <input
                  type="text"
                  value={tableNumber}
                  onChange={(e) => setTableNumber(e.target.value)}
                  placeholder="e.g. Table 4"
                  className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                />
                {errors.tableNumber && <p className="text-rust-400 text-xs mt-1">{errors.tableNumber}</p>}
              </div>
            )}
          </div>

          {/* 3. Cooking Instructions */}
          <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-2 flex items-center gap-2">
              <MessageSquare size={18} className="text-cream-400" />
              Special Instructions <span className="text-charcoal-400 font-normal text-xs">(Optional)</span>
            </h2>
            <textarea
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder="Any special requests? e.g. Less spicy, extra sauce, no onion, etc."
              rows={2}
              className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors resize-none"
            />
          </div>

          {/* 4. Payment Method — ONLY TWO: Direct UPI / QR or Cash on Delivery */}
          <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-3 flex items-center gap-2">
              <Banknote size={18} className="text-cream-400" />
              3. Payment Method
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
              {/* Option 1: Direct UPI / QR */}
              <button
                type="button"
                onClick={() => setPaymentMethod('qr')}
                className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${
                  paymentMethod === 'qr'
                    ? 'border-cream-400 bg-cream-400/10 text-cream-50 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/50 text-charcoal-300 hover:border-charcoal-600 bg-charcoal-900/50'
                }`}
              >
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 ${
                    paymentMethod === 'qr' ? 'bg-cream-400 text-charcoal-900' : 'bg-charcoal-700 text-charcoal-300'
                  }`}
                >
                  <Smartphone size={20} />
                </div>
                <div>
                  <h3 className="font-heading font-semibold text-sm text-cream-50">Pay via UPI App / QR</h3>
                  <p className="text-charcoal-400 text-xs mt-0.5">Google Pay, PhonePe, Paytm, or any UPI app</p>
                  <span className="inline-block mt-1 text-[10px] bg-gold-400/15 text-gold-300 px-2 py-0.5 rounded-full font-medium">
                    Fast & Direct UPI
                  </span>
                </div>
              </button>

              {/* Option 2: Cash on Delivery */}
              <button
                type="button"
                onClick={() => setPaymentMethod('cod')}
                className={`flex items-start gap-3 p-4 rounded-xl border-2 text-left transition-all ${
                  paymentMethod === 'cod'
                    ? 'border-cream-400 bg-cream-400/10 text-cream-50 shadow-md shadow-cream-400/5'
                    : 'border-charcoal-700/50 text-charcoal-300 hover:border-charcoal-600 bg-charcoal-900/50'
                }`}
              >
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 ${
                    paymentMethod === 'cod' ? 'bg-cream-400 text-charcoal-900' : 'bg-charcoal-700 text-charcoal-300'
                  }`}
                >
                  <Banknote size={20} />
                </div>
                <div>
                  <h3 className="font-heading font-semibold text-sm text-cream-50">
                    {orderType === 'dine_in' ? 'Pay Cash at Table' : 'Cash on Delivery (COD)'}
                  </h3>
                  <p className="text-charcoal-400 text-xs mt-0.5">
                    {orderType === 'dine_in' ? 'Pay cash after dining' : 'Pay in cash when food is delivered'}
                  </p>
                  <span className="inline-block mt-1 text-[10px] bg-cream-400/15 text-cream-300 px-2 py-0.5 rounded-full font-medium">
                    Cash Payment
                  </span>
                </div>
              </button>
            </div>

            {/* Direct UPI Payment Interactive Panel */}
            {paymentMethod === 'qr' && (
              <div className="bg-charcoal-900 rounded-2xl p-4 sm:p-5 border border-gold-400/30 space-y-4 animate-slide-down">
                {/* Header: Amount and Merchant Info */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-charcoal-800">
                  <div>
                    <span className="text-charcoal-400 text-xs uppercase tracking-wider">Payable Amount</span>
                    <div className="text-2xl sm:text-3xl font-heading font-extrabold text-gold-300">
                      ₹{finalTotal.toFixed(2)}
                    </div>
                  </div>

                  <div className="text-left sm:text-right">
                    <div className="text-xs text-charcoal-400">
                      Merchant: <span className="text-cream-100 font-semibold">{paymentSettings.merchant_name}</span>
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="bg-charcoal-800 text-cream-300 text-xs font-mono px-2.5 py-1 rounded-lg border border-charcoal-700 truncate max-w-[200px]">
                        {paymentSettings.upi_id}
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyUpi}
                        className="bg-charcoal-800 hover:bg-charcoal-700 text-charcoal-300 hover:text-cream-200 p-1.5 rounded-lg border border-charcoal-700 transition-colors"
                        title="Copy Cafe UPI ID"
                      >
                        {copiedUpi ? <Check size={14} className="text-green-400" /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* 1. UPI App Selector */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-cream-100 text-xs sm:text-sm font-semibold flex items-center gap-1.5">
                      <Smartphone size={16} className="text-gold-400" />
                      1. Choose UPI App to Pay
                    </label>

                    {/* Toggle QR code view */}
                    <button
                      type="button"
                      onClick={() => setShowQrFallback((prev) => !prev)}
                      className="text-xs text-gold-300 hover:text-gold-200 underline font-medium flex items-center gap-1 transition-colors"
                    >
                      <QrCode size={14} />
                      {showQrFallback ? 'Hide QR Code' : 'Scan via QR Code'}
                    </button>
                  </div>

                  {/* 4 App Buttons */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {/* Google Pay */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUpiApp('gpay');
                        handleLaunchUpi('gpay');
                      }}
                      className={`p-3 rounded-xl border text-center transition-all ${
                        selectedUpiApp === 'gpay'
                          ? 'border-gold-400 bg-gold-400/10 text-cream-50 shadow-md ring-1 ring-gold-400/50'
                          : 'border-charcoal-700 bg-charcoal-800 hover:border-charcoal-600 text-charcoal-300'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-full bg-charcoal-900 border border-charcoal-700 flex items-center justify-center mx-auto mb-1.5 font-bold text-xs text-blue-400">
                        G
                      </div>
                      <span className="text-xs font-semibold block">Google Pay</span>
                      <span className="text-[10px] text-charcoal-400 block mt-0.5">Tez Intent</span>
                    </button>

                    {/* PhonePe */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUpiApp('phonepe');
                        handleLaunchUpi('phonepe');
                      }}
                      className={`p-3 rounded-xl border text-center transition-all ${
                        selectedUpiApp === 'phonepe'
                          ? 'border-gold-400 bg-gold-400/10 text-cream-50 shadow-md ring-1 ring-gold-400/50'
                          : 'border-charcoal-700 bg-charcoal-800 hover:border-charcoal-600 text-charcoal-300'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-full bg-charcoal-900 border border-charcoal-700 flex items-center justify-center mx-auto mb-1.5 font-bold text-xs text-purple-400">
                        Pe
                      </div>
                      <span className="text-xs font-semibold block">PhonePe</span>
                      <span className="text-[10px] text-charcoal-400 block mt-0.5">Direct Intent</span>
                    </button>

                    {/* Paytm */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUpiApp('paytm');
                        handleLaunchUpi('paytm');
                      }}
                      className={`p-3 rounded-xl border text-center transition-all ${
                        selectedUpiApp === 'paytm'
                          ? 'border-gold-400 bg-gold-400/10 text-cream-50 shadow-md ring-1 ring-gold-400/50'
                          : 'border-charcoal-700 bg-charcoal-800 hover:border-charcoal-600 text-charcoal-300'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-full bg-charcoal-900 border border-charcoal-700 flex items-center justify-center mx-auto mb-1.5 font-bold text-xs text-cyan-400">
                        P
                      </div>
                      <span className="text-xs font-semibold block">Paytm</span>
                      <span className="text-[10px] text-charcoal-400 block mt-0.5">Paytm Intent</span>
                    </button>

                    {/* Other UPI App */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUpiApp('other');
                        handleLaunchUpi('other');
                      }}
                      className={`p-3 rounded-xl border text-center transition-all ${
                        selectedUpiApp === 'other'
                          ? 'border-gold-400 bg-gold-400/10 text-cream-50 shadow-md ring-1 ring-gold-400/50'
                          : 'border-charcoal-700 bg-charcoal-800 hover:border-charcoal-600 text-charcoal-300'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-full bg-charcoal-900 border border-charcoal-700 flex items-center justify-center mx-auto mb-1.5 font-bold text-xs text-emerald-400">
                        UPI
                      </div>
                      <span className="text-xs font-semibold block">Other UPI App</span>
                      <span className="text-[10px] text-charcoal-400 block mt-0.5">BHIM / Any App</span>
                    </button>
                  </div>

                  {/* Primary Pay Button */}
                  <div className="pt-1">
                    <a
                      href={getUpiDeepLink(selectedUpiApp)}
                      onClick={() => setAppOpened(true)}
                      className="w-full bg-gold-400 hover:bg-gold-300 text-charcoal-950 font-heading font-bold text-sm py-3 px-4 rounded-xl transition-all shadow-md flex items-center justify-center gap-2"
                    >
                      <ExternalLink size={16} />
                      Pay ₹{finalTotal.toFixed(2)} via{' '}
                      {selectedUpiApp === 'gpay'
                        ? 'Google Pay'
                        : selectedUpiApp === 'phonepe'
                        ? 'PhonePe'
                        : selectedUpiApp === 'paytm'
                        ? 'Paytm'
                        : 'UPI App'}
                    </a>
                  </div>

                  {/* Fallback link if app didn't open */}
                  <div className="flex flex-wrap items-center justify-between text-xs text-charcoal-400 px-1 gap-2">
                    <span>App did not open automatically?</span>
                    <a
                      href={genericUpiLink}
                      onClick={() => setAppOpened(true)}
                      className="text-cream-300 hover:underline inline-flex items-center gap-1 font-medium"
                    >
                      <ExternalLink size={12} />
                      Try Generic UPI Link
                    </a>
                  </div>
                </div>

                {/* QR Code Presentation (Always visible on desktop or when toggled) */}
                {(!isMobile || showQrFallback) && (
                  <div className="bg-charcoal-950/70 rounded-xl p-4 border border-charcoal-700/60 flex flex-col sm:flex-row items-center gap-4 animate-fade-in">
                    <div className="w-36 h-36 bg-white rounded-xl p-2 flex items-center justify-center shadow-md flex-shrink-0">
                      {paymentSettings.qr_image_url ? (
                        <img
                          src={paymentSettings.qr_image_url}
                          alt="Bhukkad Cafe UPI QR"
                          className="w-full h-full object-contain rounded-lg"
                        />
                      ) : (
                        <div className="text-center p-2 flex flex-col items-center justify-center">
                          <QrCode size={70} className="text-charcoal-900 mb-1" />
                          <span className="text-[9px] font-bold text-charcoal-800 uppercase tracking-wider">
                            BHUKKAD CAFE
                          </span>
                          <span className="text-[8px] text-charcoal-600">Scan via UPI App</span>
                        </div>
                      )}
                    </div>

                    <div className="text-center sm:text-left text-xs space-y-1.5 flex-1 min-w-0">
                      <p className="font-heading font-semibold text-cream-100 text-sm">
                        Scan & Pay Using Any UPI App
                      </p>
                      <p className="text-charcoal-400 leading-relaxed">
                        Open Google Pay, PhonePe, Paytm, or BHIM on your phone and scan this QR code to complete
                        payment of <strong className="text-gold-300">₹{finalTotal.toFixed(2)}</strong>.
                      </p>
                      <p className="text-charcoal-400">
                        Merchant: <span className="text-cream-200 font-medium">{paymentSettings.merchant_name}</span>
                      </p>
                    </div>
                  </div>
                )}

                {/* 2. UTR Submission Field (No screenshot upload!) */}
                <div className="border-t border-charcoal-800 pt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="block text-cream-50 text-xs sm:text-sm font-semibold">
                      2. Enter UPI Reference / UTR Number *
                    </label>
                    {appOpened && (
                      <span className="text-[11px] text-green-400 flex items-center gap-1 font-medium">
                        <Check size={12} /> App Opened
                      </span>
                    )}
                  </div>

                  <input
                    type="text"
                    value={utrNumber}
                    onChange={(e) => setUtrNumber(e.target.value)}
                    placeholder="Enter 12-digit UTR (e.g. 430123456789)"
                    maxLength={22}
                    className="w-full bg-charcoal-950 text-cream-50 placeholder-charcoal-600 text-sm font-mono rounded-xl px-4 py-3 border border-charcoal-700/60 focus:border-gold-400/50 focus:outline-none transition-colors"
                  />
                  {errors.utrNumber && <p className="text-rust-400 text-xs mt-1">{errors.utrNumber}</p>}

                  <p className="text-[11px] text-charcoal-400 leading-relaxed">
                    💡 You can find the 12-digit UTR / UPI Transaction ID in your payment details screen in GPay,
                    PhonePe, or Paytm after completing the payment.
                  </p>

                  {/* Verification Pending Assurance */}
                  <div className="bg-gold-400/10 border border-gold-400/25 rounded-xl p-3 flex items-start gap-2.5">
                    <Info size={16} className="text-gold-400 flex-shrink-0 mt-0.5" />
                    <p className="text-gold-200 text-xs leading-relaxed">
                      Your order will be created with <strong>Payment Verification Pending</strong>. Bhukkad Cafe
                      kitchen staff verifies the UTR number in our merchant bank account before food preparation.
                      Payment screenshot upload is no longer required.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {paymentMethod === 'cod' && (
              <div className="bg-charcoal-900/60 rounded-xl p-3.5 border border-charcoal-700/40 text-xs text-charcoal-300 leading-relaxed flex items-center gap-2.5">
                <Banknote size={18} className="text-cream-400 flex-shrink-0" />
                <span>
                  Please keep exact cash of <strong>₹{finalTotal.toFixed(2)}</strong> ready when receiving your order.
                </span>
              </div>
            )}
          </div>

          {/* 5. Order & Price Summary */}
          <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
            <h2 className="font-heading font-semibold text-cream-50 text-base mb-3">Order Summary</h2>
            <div className="space-y-2 max-h-48 overflow-y-auto scrollbar-hide mb-3 divide-y divide-charcoal-700/30">
              {items.map((ci) => (
                <div key={ci.menuItem.id} className="pt-2 first:pt-0 flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="bg-charcoal-700 text-cream-300 text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center flex-shrink-0">
                      {ci.quantity}
                    </span>
                    <span className="text-charcoal-200 truncate">{ci.menuItem.name}</span>
                  </div>
                  <span className="text-charcoal-300 flex-shrink-0 font-medium">
                    ₹{ci.menuItem.price * ci.quantity}
                  </span>
                </div>
              ))}
            </div>

            <div className="border-t border-charcoal-700/50 pt-3 space-y-1.5 text-sm">
              <div className="flex justify-between text-charcoal-300">
                <span>Subtotal</span>
                <span>₹{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-charcoal-300">
                <span>Delivery Charge</span>
                <span>
                  {orderType !== 'delivery' ? (
                    <span className="text-charcoal-400">N/A</span>
                  ) : deliveryCharge === 0 ? (
                    <span className="text-green-400 font-semibold">FREE</span>
                  ) : (
                    `₹${deliveryCharge.toFixed(2)}`
                  )}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-charcoal-700/40">
                <span className="text-cream-50 font-heading font-bold text-base">Final Payable</span>
                <span className="text-cream-400 font-heading font-extrabold text-xl">₹{finalTotal.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Cafe Closed Warning Banner */}
          {!isCafeOpen && (
            <div className="bg-rust-500/15 border border-rust-500/40 rounded-2xl p-4 text-center">
              <p className="text-rust-300 font-heading font-semibold text-sm sm:text-base">
                Bhukkad Cafe is currently closed and is not accepting orders.
              </p>
              <p className="text-charcoal-400 text-xs mt-1">Please check back during regular operating hours.</p>
            </div>
          )}

          {/* Error message */}
          {errors.submit && (
            <div className="bg-rust-500/15 border border-rust-500/40 rounded-xl p-3 text-rust-300 text-xs sm:text-sm">
              {errors.submit}
            </div>
          )}

          {/* Place Order Button */}
          <button
            onClick={handleSubmit}
            disabled={submitting || !isCafeOpen}
            className="w-full bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-base py-4 rounded-full transition-all duration-200 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-lg shadow-cream-400/10"
          >
            {submitting ? (
              <>
                <Loader2 size={20} className="animate-spin" />
                Placing Your Order...
              </>
            ) : !isCafeOpen ? (
              <>Cafe is Currently Closed</>
            ) : (
              <>
                <CheckCircle2 size={20} strokeWidth={2.5} />
                Place Order — ₹{finalTotal.toFixed(2)}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
