import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import { useCafeStatus } from '@/lib/cafe-status-service';
import { initPushNotifications, unregisterAdminPushToken } from '@/lib/push-notifications';
import type { Order, OrderStatus, MenuItem, Category, OrderItem, Offer } from '@/lib/types';
import type { Session, AuthChangeEvent, User } from '@supabase/supabase-js';
import { ORDER_STATUS_LABELS } from '@/lib/types';
import {
  fetchAllOffers,
  fetchTodayOffersSetting,
  updateTodayOffersSetting,
  createOffer,
  updateOffer,
  deleteOffer,
  uploadOfferImage,
} from '@/lib/offers-service';
import {
  LayoutDashboard,
  ShoppingBag,
  UtensilsCrossed,
  LogOut,
  Plus,
  Edit2,
  Trash2,
  X,
  Check,
  Clock,
  ChefHat,
  Bell,
  BellRing,
  Volume2,
  Package,
  Loader2,
  TrendingUp,
  AlertCircle,
  Search,
  Eye,
  BarChart as BarChartIcon,
  Upload,
  RefreshCw,
  Flame,
  Tag,
  Percent,
  Truck,
  Banknote,
} from 'lucide-react';
import { orderAlertPlayer, showBrowserOrderNotification } from '@/lib/order-alert-sound';
import NewOrderAlertModal from '@/components/NewOrderAlertModal';
import PaymentsTab from '@/components/admin/PaymentsTab';
import DeliveryTab from '@/components/admin/DeliveryTab';
import { normalizeOrder } from '@/lib/order-utils';

type AdminTab = 'overview' | 'orders' | 'delivery' | 'payments' | 'menu' | 'categories' | 'offers' | 'analytics';
type AdminView = 'loading' | 'login' | 'dashboard' | 'unauthorized';

const STATUS_FLOW: OrderStatus[] = [
  'pending',
  'confirmed',
  'accepted',
  'preparing',
  'ready',
  'out_for_delivery',
  'delivered',
  'completed',
];

const STATUS_COLORS: Record<string, string> = {
  pending: 'text-gold-400 bg-gold-400/10 border-gold-400/30',
  confirmed: 'text-cream-400 bg-cream-400/10 border-cream-400/30',
  accepted: 'text-cream-400 bg-cream-400/10 border-cream-400/30',
  preparing: 'text-cream-400 bg-cream-400/10 border-cream-400/30',
  ready: 'text-green-400 bg-green-400/10 border-green-400/30',
  out_for_delivery: 'text-blue-400 bg-blue-400/10 border-blue-400/30',
  delivered: 'text-charcoal-300 bg-charcoal-700/50 border-charcoal-700',
  completed: 'text-charcoal-300 bg-charcoal-700/50 border-charcoal-700',
  rejected: 'text-rust-400 bg-rust-400/10 border-rust-400/30',
  cancelled: 'text-rust-400 bg-rust-400/10 border-rust-400/30',
};

async function verifyAdminUser(user: User | null | undefined): Promise<boolean> {
  if (!user) return false;

  // 1. Check app_metadata role (preserves existing admins configured via JWT/metadata)
  const role = (user.app_metadata as Record<string, unknown> | undefined)?.role;
  if (typeof role === 'string' && role.toLowerCase() === 'admin') {
    return true;
  }

  // 2. Check public.admins table (by user_id or email)
  try {
    if (user.id) {
      const { data, error } = await supabase
        .from('admins')
        .select('user_id')
        .eq('user_id', user.id)
        .limit(1);

      if (!error && data && data.length > 0) {
        return true;
      }
    }

    const email = user.email?.trim();
    if (email) {
      const { data, error } = await supabase
        .from('admins')
        .select('email')
        .ilike('email', email)
        .limit(1);

      if (!error && data && data.length > 0) {
        return true;
      }
    }
  } catch (err) {
    console.error('Failed to verify admin status from public.admins:', err);
  }

  return false;
}

export default function AdminDashboard() {
  const [view, setView] = useState<AdminView>('loading');
  const [tab, setTab] = useState<AdminTab>('overview');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [toasts, setToasts] = useState<Array<{ id: string; message: string }>>([]);

  const addToast = useCallback((message: string) => {
    const id = String(Date.now()) + Math.random().toString(36).slice(2, 7);
    setToasts((t) => [...t, { id, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500);
  }, []);

  const checkSessionRole = useCallback(async (session: Session | null) => {
    if (!session?.user) {
      localStorage.removeItem('bhukkad_last_view');
      setView((prev) => (prev === 'unauthorized' ? 'unauthorized' : 'login'));
      return;
    }
    const isAdmin = await verifyAdminUser(session.user);
    if (isAdmin) {
      localStorage.setItem('bhukkad_last_view', 'admin');
      setView('dashboard');
    } else {
      localStorage.removeItem('bhukkad_last_view');
      setView('unauthorized');
    }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }: { data: { session: Session | null } | null }) => {
      checkSessionRole(data?.session ?? null);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event: AuthChangeEvent, session: Session | null) => {
      checkSessionRole(session);
    });
    return () => sub.subscription.unsubscribe();
  }, [checkSessionRole]);

  useEffect(() => {
    if (view === 'dashboard') {
      initPushNotifications().catch((err) => {
        console.error('[AdminDashboard] Failed to init push notifications:', err);
      });
    }
  }, [view]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginLoading(true);
    setLoginError('');
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) {
      setLoginError(error.message);
      setLoginLoading(false);
      return;
    }
    if (data?.session?.user) {
      const isAdmin = await verifyAdminUser(data.session.user);
      if (!isAdmin) {
        await supabase.auth.signOut();
        localStorage.removeItem('bhukkad_last_view');
        setView('unauthorized');
        setLoginError('Access denied: You do not have administrator privileges.');
      } else {
        localStorage.setItem('bhukkad_last_view', 'admin');
        window.location.hash = 'admin';
        setView('dashboard');
      }
    }
    setLoginLoading(false);
  };

  // Global Cafe Open/Closed Status
  const { isOpen: isCafeOpen, toggleStatus: toggleCafeStatus } = useCafeStatus();
  const [togglingCafeStatus, setTogglingCafeStatus] = useState(false);

  const handleToggleCafeStatus = async () => {
    setTogglingCafeStatus(true);
    try {
      await toggleCafeStatus();
      addToast(
        !isCafeOpen
          ? '🟢 Cafe is now OPEN — Accepting Orders'
          : '🔴 Cafe is now CLOSED — Orders Disabled'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to update cafe status');
    } finally {
      setTogglingCafeStatus(false);
    }
  };

  // Real-time Order Alert State
  const [unhandledOrders, setUnhandledOrders] = useState<Order[]>([]);
  const [isAlertModalOpen, setIsAlertModalOpen] = useState(false);
  const [currentAlertIndex, setCurrentAlertIndex] = useState(0);
  const [alertActionLoadingId, setAlertActionLoadingId] = useState<string | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState(false);

  const unhandledOrderIds = useMemo(() => new Set(unhandledOrders.map((o) => o.id)), [unhandledOrders]);

  // Manual & automatic audio context unlock
  const handleUnlockAudio = useCallback(async () => {
    const success = await orderAlertPlayer.unlock();
    if (success) setAudioUnlocked(true);
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onUserInteraction = async () => {
      const success = await orderAlertPlayer.unlock();
      if (success) {
        setAudioUnlocked(true);
        window.removeEventListener('click', onUserInteraction);
        window.removeEventListener('keydown', onUserInteraction);
      }
    };
    window.addEventListener('click', onUserInteraction);
    window.addEventListener('keydown', onUserInteraction);
    return () => {
      window.removeEventListener('click', onUserInteraction);
      window.removeEventListener('keydown', onUserInteraction);
    };
  }, []);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      orderAlertPlayer.cleanup();
    };
  }, []);

  const handledOrderIdsRef = useRef<Set<string>>(new Set());
  const activeAlertingOrderIdsRef = useRef<Set<string>>(new Set());

  // Central trigger for new order alert & ringing
  const triggerNewOrderAlert = useCallback((order: Order) => {
    if (!order || !order.id) return;
    if (handledOrderIdsRef.current.has(order.id)) {
      return;
    }
    // Prevent re-triggering alert if already actively alerting
    if (activeAlertingOrderIdsRef.current.has(order.id)) {
      return;
    }
    activeAlertingOrderIdsRef.current.add(order.id);

    console.log('[Realtime Alert] Triggering alert for order:', order.order_number, order);
    setUnhandledOrders((prev) => {
      if (prev.some((o) => o.id === order.id)) return prev;
      return [order, ...prev];
    });
    setIsAlertModalOpen(true);
    setCurrentAlertIndex(0);

    // Start continuous ring
    orderAlertPlayer.startRinging();

    // Browser notification
    showBrowserOrderNotification(order);

    addToast(`🔔 New Order #${order.order_number} received!`);
  }, [addToast]);

  // Polling fallback to guarantee pending orders are detected even if WebSocket drops or table publication is pending
  useEffect(() => {
    if (view !== 'dashboard') return;

    const checkPendingOrders = async () => {
      try {
        const { data, error } = await supabase
          .from('orders')
          .select('*, order_items(*)')
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(20);

        if (!error && data && data.length > 0) {
          for (const order of data as Order[]) {
            if (!handledOrderIdsRef.current.has(order.id) && !activeAlertingOrderIdsRef.current.has(order.id)) {
              console.log('[Realtime Alert] Poller detected unhandled pending order:', order.order_number);
              triggerNewOrderAlert(order);
            }
          }
        }
      } catch (err) {
        console.warn('[Realtime Alert] Pending orders check failed:', err);
      }
    };

    // Run immediately on dashboard load
    checkPendingOrders();
    const pollInterval = setInterval(checkPendingOrders, 5000);
    return () => clearInterval(pollInterval);
  }, [view, triggerNewOrderAlert]);

  // Global Real-time Subscription for incoming orders
  useEffect(() => {
    if (view !== 'dashboard') return;

    console.log('[Realtime] Initializing admin_dashboard_orders_channel...');
    const channel = supabase.channel('admin_dashboard_orders_channel');

    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'orders' },
      async (payload: { new?: Order }) => {
        console.log('[Realtime] Received INSERT payload:', payload);
        const newRow = payload.new;
        if (!newRow || !newRow.id) {
          console.warn('[Realtime] INSERT event had no valid new row');
          return;
        }

        console.log('[Realtime] Fetching complete order for id:', newRow.id);
        let completeOrder: Order = newRow;
        try {
          const { data: fullOrder, error: fetchErr } = await supabase
            .from('orders')
            .select('*, order_items(*)')
            .eq('id', newRow.id)
            .maybeSingle();

          if (fetchErr) {
            console.error('[Realtime] Error fetching complete order with items:', fetchErr);
          } else if (fullOrder) {
            completeOrder = fullOrder as Order;
            console.log('[Realtime] Fetched complete order:', completeOrder);
          }
        } catch (queryErr) {
          console.error('[Realtime] Exception querying order details:', queryErr);
        }

        if (completeOrder.status === 'pending') {
          triggerNewOrderAlert(completeOrder);
        } else {
          console.log('[Realtime] Order status is not pending, skipping alert:', completeOrder.status);
        }
      }
    );

    channel.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'orders' },
      (payload: { new?: Partial<Order> }) => {
        console.log('[Realtime] Received UPDATE payload:', payload);
        const updated = payload.new;
        if (!updated?.id) return;

        // Requirement: Stop ringing ONLY when order is ACCEPTED or REJECTED
        if (updated.status === 'accepted' || updated.status === 'rejected') {
          handledOrderIdsRef.current.add(updated.id);
          activeAlertingOrderIdsRef.current.delete(updated.id);
          setUnhandledOrders((prev) => {
            if (!prev.some((o) => o.id === updated.id)) return prev;
            const next = prev.filter((o) => o.id !== updated.id);
            if (next.length === 0) {
              orderAlertPlayer.stopRinging();
              setIsAlertModalOpen(false);
            }
            return next;
          });
        }
      }
    );

    channel.subscribe((status: string, err?: Error) => {
      console.log('[Realtime] Subscription status:', status);
      if (err) {
        console.error('[Realtime] Subscription error:', err);
      }
    });

    return () => {
      console.log('[Realtime] Removing admin_dashboard_orders_channel...');
      supabase.removeChannel(channel);
    };
  }, [view, triggerNewOrderAlert]);

  // Alert Modal Accept / Reject actions
  const handleAlertAccept = async (orderId: string) => {
    setAlertActionLoadingId(orderId);
    handledOrderIdsRef.current.add(orderId);
    activeAlertingOrderIdsRef.current.delete(orderId);
    try {
      const { error } = await supabase.from('orders').update({ status: 'accepted' }).eq('id', orderId);
      if (error) throw error;

      addToast('Order accepted');
      setUnhandledOrders((prev) => {
        if (!prev.some((o) => o.id === orderId)) return prev;
        const next = prev.filter((o) => o.id !== orderId);
        if (next.length === 0) {
          orderAlertPlayer.stopRinging();
          setIsAlertModalOpen(false);
        } else {
          setCurrentAlertIndex((i) => Math.min(i, next.length - 1));
        }
        return next;
      });
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to accept order');
    } finally {
      setAlertActionLoadingId(null);
    }
  };

  const handleAlertReject = async (orderId: string) => {
    setAlertActionLoadingId(orderId);
    handledOrderIdsRef.current.add(orderId);
    activeAlertingOrderIdsRef.current.delete(orderId);
    try {
      const { error } = await supabase.from('orders').update({ status: 'rejected' }).eq('id', orderId);
      if (error) throw error;

      addToast('Order rejected');
      setUnhandledOrders((prev) => {
        if (!prev.some((o) => o.id === orderId)) return prev;
        const next = prev.filter((o) => o.id !== orderId);
        if (next.length === 0) {
          orderAlertPlayer.stopRinging();
          setIsAlertModalOpen(false);
        } else {
          setCurrentAlertIndex((i) => Math.min(i, next.length - 1));
        }
        return next;
      });
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to reject order');
    } finally {
      setAlertActionLoadingId(null);
    }
  };

  const handleLogout = async () => {
    orderAlertPlayer.stopRinging();
    setUnhandledOrders([]);
    setIsAlertModalOpen(false);
    localStorage.removeItem('bhukkad_last_view');
    window.location.hash = '';
    await unregisterAdminPushToken().catch(console.error);
    await supabase.auth.signOut();
    setView('login');
  };

  if (view === 'loading') {
    return (
      <div className="min-h-screen bg-charcoal-950 flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-cream-400 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (view === 'unauthorized') {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-charcoal-950">
        <div className="w-full max-w-md text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-rust-500/10 border border-rust-500/30 mb-4">
            <AlertCircle size={32} className="text-rust-400" />
          </div>
          <h1 className="font-heading font-bold text-2xl text-cream-50">Access Denied</h1>
          <p className="text-charcoal-400 text-sm mt-2 mb-6">
            Your account does not have administrator privileges. Only verified administrators can access this dashboard.
          </p>
          <div className="space-y-3">
            <button
              type="button"
              onClick={handleLogout}
              className="w-full bg-charcoal-800 hover:bg-charcoal-700 text-cream-200 font-medium text-sm py-3 rounded-xl transition-colors border border-charcoal-700/50"
            >
              Sign Out &amp; Return to Login
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.hash = '';
                window.location.reload();
              }}
              className="block w-full text-center text-cream-400 hover:text-cream-300 text-sm font-medium py-2 transition-colors"
            >
              ← Back to Cafe Menu
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (view === 'login') {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-charcoal-950">
        <div className="w-full max-w-sm">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-gradient-to-br from-cream-400 to-gold-600 mb-4">
              <LayoutDashboard size={32} className="text-charcoal-900" />
            </div>
            <h1 className="font-heading font-bold text-2xl text-cream-50">Admin Dashboard</h1>
            <p className="text-charcoal-400 text-sm mt-1">Bhukkad Cafe Management</p>
          </div>

          <form onSubmit={handleLogin} className="bg-charcoal-800 rounded-2xl p-6 border border-charcoal-700/30 space-y-4">
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter admin email"
                required
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                required
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>

            {loginError && (
              <div className="bg-rust-500/10 border border-rust-500/30 rounded-xl p-3 text-rust-300 text-sm flex items-center gap-2">
                <AlertCircle size={16} />
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loginLoading}
              className="w-full bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-base py-3 rounded-xl transition-all duration-200 active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {loginLoading ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  Signing in...
                </>
              ) : (
                'Sign In'
              )}
            </button>
          </form>

          <p className="text-charcoal-500 text-xs text-center mt-4">
            Admin access only. Contact your administrator for credentials.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-charcoal-950 w-full max-w-full overflow-x-hidden relative">
      {/* Top bar */}
      <header className="sticky top-0 z-40 bg-charcoal-900/90 backdrop-blur-lg border-b border-charcoal-700/50">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-cream-400 to-gold-600 flex items-center justify-center flex-shrink-0">
              <span className="font-display text-charcoal-900 text-sm">B</span>
            </div>
            <span className="font-heading font-bold text-cream-50 text-xs sm:text-sm">Bhukkad Admin</span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3">
            {/* Global Cafe Open / Closed Status Toggle */}
            <button
              onClick={handleToggleCafeStatus}
              disabled={togglingCafeStatus}
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-xs font-semibold transition-all active:scale-95 border flex-shrink-0 disabled:opacity-50 ${
                isCafeOpen
                  ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border-emerald-500/40 shadow-sm shadow-emerald-950'
                  : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 border-rose-500/40 shadow-sm shadow-rose-950'
              }`}
              title="Click to toggle Cafe Open / Closed ordering status"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isCafeOpen ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'
                }`}
              />
              <span className="hidden sm:inline">
                {isCafeOpen ? '🟢 OPEN — Accepting Orders' : '🔴 CLOSED — Orders Disabled'}
              </span>
              <span className="sm:hidden font-bold">
                {isCafeOpen ? '🟢 OPEN' : '🔴 CLOSED'}
              </span>
            </button>

            {/* Audio Alert Status / Unlock Button */}
            {!audioUnlocked ? (
              <button
                onClick={handleUnlockAudio}
                className="flex items-center gap-1.5 bg-gold-400/20 hover:bg-gold-400/30 text-gold-300 border border-gold-400/40 px-2 sm:px-3 py-1 rounded-full text-xs font-semibold transition-colors flex-shrink-0"
                title="Click to enable sound alerts for new incoming orders"
              >
                <BellRing size={13} />
                <span className="hidden sm:inline">Enable Order Alerts</span>
                <span className="sm:hidden">Alerts</span>
              </button>
            ) : (
              <div
                className="flex items-center gap-1.5 text-cream-400/80 text-xs font-medium px-2 sm:px-2.5 py-1 rounded-full bg-charcoal-800 border border-charcoal-700/40 flex-shrink-0"
                title="Audio alerts are active"
              >
                <Volume2 size={13} className="text-green-400" />
                <span className="hidden sm:inline text-charcoal-300">Alerts Active</span>
              </div>
            )}

            <button
              onClick={handleLogout}
              className="flex items-center gap-1 sm:gap-1.5 text-charcoal-300 hover:text-rust-400 text-xs sm:text-sm font-medium transition-colors px-2 py-1 rounded-lg flex-shrink-0"
            >
              <LogOut size={15} />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Persistent Ringing Alert Banner when popup is minimized */}
      {unhandledOrders.length > 0 && !isAlertModalOpen && (
        <div className="sticky top-14 z-35 bg-gradient-to-r from-rust-600 via-gold-600 to-rust-600 text-white px-3 sm:px-4 py-2 text-xs sm:text-sm font-bold flex flex-wrap items-center justify-between gap-2 shadow-lg shadow-black/50 border-b border-gold-400/40">
          <div className="flex items-center gap-2 min-w-0">
            <BellRing size={15} className="flex-shrink-0 animate-bounce" />
            <span className="truncate">
              🔔 {unhandledOrders.length} New Order{unhandledOrders.length > 1 ? 's' : ''} Pending Review
            </span>
          </div>
          <button
            onClick={() => setIsAlertModalOpen(true)}
            className="bg-charcoal-900/90 hover:bg-charcoal-900 text-cream-200 text-xs px-3 py-1 rounded-full font-heading font-bold transition-colors border border-cream-400/30 flex-shrink-0"
          >
            Review & Accept/Reject
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="sticky top-14 z-30 bg-charcoal-900/90 backdrop-blur-lg border-b border-charcoal-700/30 w-full">
        <div className="max-w-6xl mx-auto px-2 sm:px-6 flex gap-1 overflow-x-auto scrollbar-hide">
          {[
            { id: 'overview' as AdminTab, label: 'Overview', icon: TrendingUp },
            { id: 'orders' as AdminTab, label: 'Orders', icon: ShoppingBag },
            { id: 'delivery' as AdminTab, label: 'Delivery', icon: Truck },
            { id: 'payments' as AdminTab, label: 'Payments & QR', icon: Banknote },
            { id: 'menu' as AdminTab, label: 'Menu', icon: UtensilsCrossed },
            { id: 'categories' as AdminTab, label: 'Categories', icon: Package },
            { id: 'offers' as AdminTab, label: 'Offers & Specials', icon: Flame },
            { id: 'analytics' as AdminTab, label: 'Analytics', icon: BarChartIcon },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 text-xs sm:text-sm font-medium border-b-2 transition-all duration-200 flex-shrink-0 whitespace-nowrap ${
                  tab === t.id
                    ? 'border-cream-400 text-cream-400'
                    : 'border-transparent text-charcoal-400 hover:text-cream-200'
                }`}
              >
                <Icon size={15} />
                {t.label}
                {t.id === 'orders' && unhandledOrders.length > 0 && (
                  <span className="bg-rust-500 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded-full inline-flex items-center justify-center min-w-[18px] leading-none">
                    {unhandledOrders.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6 w-full">
        {tab === 'overview' && <OverviewTab addToast={addToast} unhandledCount={unhandledOrders.length} />}
        {tab === 'orders' && (
          <OrdersTab
            addToast={addToast}
            unhandledOrderIds={unhandledOrderIds}
            onNewOrderDetected={triggerNewOrderAlert}
            onOrderStatusChange={(orderId, status) => {
              if (status === 'accepted' || status === 'rejected') {
                handledOrderIdsRef.current.add(orderId);
                activeAlertingOrderIdsRef.current.delete(orderId);
                setUnhandledOrders((prev) => {
                  if (!prev.some((o) => o.id === orderId)) return prev;
                  const next = prev.filter((o) => o.id !== orderId);
                  if (next.length === 0) {
                    orderAlertPlayer.stopRinging();
                    setIsAlertModalOpen(false);
                  }
                  return next;
                });
              }
            }}
          />
        )}
        {tab === 'delivery' && <DeliveryTab addToast={addToast} />}
        {tab === 'payments' && <PaymentsTab addToast={addToast} />}
        {tab === 'menu' && <MenuTab addToast={addToast} />}
        {tab === 'categories' && <CategoryTab addToast={addToast} />}
        {tab === 'offers' && <OffersTab addToast={addToast} />}
        {tab === 'analytics' && <AnalyticsTab />}
      </div>

      {/* Real-time New Order Alert Modal */}
      {isAlertModalOpen && unhandledOrders.length > 0 && (
        <NewOrderAlertModal
          orders={unhandledOrders}
          currentIndex={currentAlertIndex}
          onNext={() => setCurrentAlertIndex((i) => (i + 1) % unhandledOrders.length)}
          onPrev={() => setCurrentAlertIndex((i) => (i - 1 + unhandledOrders.length) % unhandledOrders.length)}
          onAccept={handleAlertAccept}
          onReject={handleAlertReject}
          onMinimize={() => setIsAlertModalOpen(false)}
          actionLoadingId={alertActionLoadingId}
        />
      )}
    </div>
  );
}

// =============== ANALYTICS ===============
import { LineChart, Line, BarChart as ReBarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from 'recharts';

function AnalyticsTab() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderItems, setOrderItems] = useState<Array<OrderItem & { menu_item?: MenuItem | null }>>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [range, setRange] = useState<'today' | '7' | '30' | 'month' | 'custom'>('7');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');

  const getRangeDates = useCallback((): { from: Date; to: Date } => {
    const now = new Date();
    let from = new Date();
    let to = new Date();
    if (range === 'today') {
      from.setHours(0, 0, 0, 0);
      to.setHours(23, 59, 59, 999);
    } else if (range === '7') {
      from = new Date(now);
      from.setDate(now.getDate() - 6);
      from.setHours(0, 0, 0, 0);
      to.setHours(23, 59, 59, 999);
    } else if (range === '30') {
      from = new Date(now);
      from.setDate(now.getDate() - 29);
      from.setHours(0, 0, 0, 0);
      to.setHours(23, 59, 59, 999);
    } else if (range === 'month') {
      from = new Date(now.getFullYear(), now.getMonth(), 1);
      to = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    } else if (range === 'custom' && customFrom && customTo) {
      from = new Date(customFrom);
      from.setHours(0, 0, 0, 0);
      to = new Date(customTo);
      to.setHours(23, 59, 59, 999);
    }
    return { from, to };
  }, [range, customFrom, customTo]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // determine date range
      const now = new Date();
      let from = new Date();
      let to = new Date();
      if (range === 'today') {
        from.setHours(0, 0, 0, 0);
        to.setHours(23, 59, 59, 999);
      } else if (range === '7') {
        from.setDate(now.getDate() - 6);
        from.setHours(0, 0, 0, 0);
        to.setHours(23, 59, 59, 999);
      } else if (range === '30') {
        from.setDate(now.getDate() - 29);
        from.setHours(0, 0, 0, 0);
        to.setHours(23, 59, 59, 999);
      } else if (range === 'month') {
        from = new Date(now.getFullYear(), now.getMonth(), 1);
        to = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      } else if (range === 'custom' && customFrom && customTo) {
        from = new Date(customFrom);
        to = new Date(customTo);
        to.setHours(23, 59, 59, 999);
      }

      // fetch all orders within range (we'll compute completed/rejected counts locally)
      const { data: ordersRes, error: ordersErr } = await supabase
        .from('orders')
        .select('*')
        .gte('created_at', from.toISOString())
        .lte('created_at', to.toISOString())
        .order('created_at', { ascending: true });
      if (ordersErr) throw ordersErr;
      const ordersData = (ordersRes ?? []) as Order[];
      setOrders(ordersData);

      // fetch order_items for completed orders only (used for top items and category performance)
      const completedIds = ordersData.filter((o) => o.status === 'completed').map((o) => o.id);
      let itemsData: Array<OrderItem & { menu_item?: MenuItem | null }> = [];
      if (completedIds.length > 0) {
        const { data: itemsRes, error: itemsErr } = await supabase
          .from('order_items')
          .select('*, menu_item:menu_items(id,name,category_id,price)')
          .in('order_id', completedIds);
        if (itemsErr) throw itemsErr;
        itemsData = (itemsRes ?? []) as Array<OrderItem & { menu_item?: MenuItem | null }>;
      }
      setOrderItems(itemsData);

      const { data: cats, error: catErr } = await supabase.from('categories').select('*');
      if (catErr) throw catErr;
      setCategories(cats ?? []);
    } catch (err: unknown) {
      const msg = err && typeof err === 'object' && 'message' in err ? (err as any).message : String(err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // compute metrics
  const totalOrders = orders.length;
  const completedOrders = orders.filter((o) => o.status === 'completed').length;
  const rejectedOrders = orders.filter((o) => o.status === 'rejected').length;
  const totalRevenue = orders.filter((o) => o.status === 'completed').reduce((s, o) => s + Number(o.total || 0), 0);
  const avgOrderValue = completedOrders ? totalRevenue / completedOrders : 0;
  const completionRate = totalOrders ? (completedOrders / totalOrders) * 100 : 0;
  const rejectionRate = totalOrders ? (rejectedOrders / totalOrders) * 100 : 0;

  // top items
  const itemMap = new Map<string, { name: string; qty: number; revenue: number }>();
  orderItems.forEach((it) => {
    const key = it.menu_item?.id ?? it.menu_item_id ?? it.item_name;
    const name = it.menu_item?.name ?? it.item_name;
    const qty = Number(it.quantity ?? 0);
    const unitPrice = Number(it.menu_item?.price ?? it.price ?? 0);
    const revenue = unitPrice * qty;
    const existing = itemMap.get(key) ?? { name, qty: 0, revenue: 0 };
    existing.qty += qty;
    existing.revenue += revenue;
    itemMap.set(String(key), existing);
  });
  const topItems = Array.from(itemMap.values()).sort((a, b) => b.qty - a.qty).slice(0, 10);

  // category performance
  const catMap = new Map<string, { name: string; qty: number; revenue: number }>();
  orderItems.forEach((it) => {
    const catId = it.menu_item?.category_id ?? 'uncategorized';
    const qty = Number(it.quantity ?? 0);
    const unitPrice = Number(it.menu_item?.price ?? it.price ?? 0);
    const revenue = unitPrice * qty;
    const key = String(catId);
    const catName = catId !== 'uncategorized' ? (categories.find((c) => c.id === catId)?.name ?? 'Unknown') : 'Uncategorized';
    const existing = catMap.get(key) ?? { name: catName, qty: 0, revenue: 0 };
    existing.qty += qty;
    existing.revenue += revenue;
    catMap.set(key, existing);
  });
  const categoryPerformance = Array.from(catMap.values()).sort((a, b) => b.revenue - a.revenue);

  // revenue and orders over time (daily buckets between from/to)
  const { from: bucketFrom, to: bucketTo } = getRangeDates();
  const msPerDay = 24 * 3600 * 1000;
  const daysCount = Math.max(1, Math.ceil((bucketTo.setHours(0, 0, 0, 0) - bucketFrom.setHours(0, 0, 0, 0)) / msPerDay) + 1);
  const dayBuckets = new Map<string, { date: string; revenue: number; orders: number }>();
  for (let i = 0; i < daysCount; i++) {
    const d = new Date(bucketFrom.getTime() + i * msPerDay);
    const label = d.toLocaleDateString();
    dayBuckets.set(label, { date: label, revenue: 0, orders: 0 });
  }
  // ordersOverTime: count all orders per day
  orders.forEach((o) => {
    const label = new Date(o.created_at).toLocaleDateString();
    const b = dayBuckets.get(label) ?? { date: label, revenue: 0, orders: 0 };
    b.orders += 1;
    dayBuckets.set(label, b);
  });
  // revenue over time: use completed orders totals
  orders.filter((o) => o.status === 'completed').forEach((o) => {
    const label = new Date(o.created_at).toLocaleDateString();
    const b = dayBuckets.get(label) ?? { date: label, revenue: 0, orders: 0 };
    b.revenue += Number(o.total || 0);
    dayBuckets.set(label, b);
  });
  const revenueOverTime = Array.from(dayBuckets.values());

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={28} className="animate-spin text-charcoal-500" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-20 text-rust-300">Error loading analytics: {error}</div>
    );
  }

  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex flex-col lg:flex-row gap-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 flex-1">
          <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
            <p className="text-charcoal-400 text-xs">Revenue (completed)</p>
            <p className="font-heading font-bold text-2xl text-cream-50">₹{totalRevenue.toFixed(2)}</p>
            <p className="text-charcoal-400 text-xs">Range: {range === 'custom' ? `${customFrom} → ${customTo}` : range}</p>
          </div>
          <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
            <p className="text-charcoal-400 text-xs">Total Orders</p>
            <p className="font-heading font-bold text-2xl text-cream-50">{totalOrders}</p>
            <p className="text-charcoal-400 text-xs">All statuses</p>
          </div>
          <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
            <p className="text-charcoal-400 text-xs">Completed</p>
            <p className="font-heading font-bold text-2xl text-cream-50">{completedOrders}</p>
            <p className="text-charcoal-400 text-xs">Rate: {completionRate.toFixed(1)}%</p>
          </div>
          <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
            <p className="text-charcoal-400 text-xs">Rejected</p>
            <p className="font-heading font-bold text-2xl text-cream-50">{rejectedOrders}</p>
            <p className="text-charcoal-400 text-xs">Rate: {rejectionRate.toFixed(1)}%</p>
          </div>
        </div>

        <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30 lg:w-1/3">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-heading font-semibold text-cream-50">Top Items</h3>
            <div className="text-charcoal-400 text-xs">Top {topItems.length}</div>
          </div>
          <div className="mb-3 grid grid-cols-2 gap-2">
            <div className="bg-charcoal-900 rounded-xl p-2 text-center">
              <div className="text-charcoal-400 text-xs">Avg Order Value</div>
              <div className="font-heading font-bold text-cream-50">₹{avgOrderValue.toFixed(2)}</div>
            </div>
            <div className="bg-charcoal-900 rounded-xl p-2 text-center">
              <div className="text-charcoal-400 text-xs">Top Category</div>
              <div className="font-heading font-bold text-cream-50">{categoryPerformance[0]?.name ?? '—'}</div>
            </div>
          </div>
          {topItems.length === 0 ? (
            <div className="text-charcoal-400 text-sm py-6 text-center">No items sold in range</div>
          ) : (
            <div className="space-y-2">
              {topItems.map((t, idx) => (
                <div key={idx} className="flex items-center justify-between">
                  <div>
                    <div className="text-cream-50 text-sm font-medium">{t.name}</div>
                    <div className="text-charcoal-400 text-xs">{t.qty} sold</div>
                  </div>
                  <div className="text-cream-400 font-bold">₹{t.revenue.toFixed(2)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-3">
        <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
          <h4 className="font-heading font-semibold text-cream-50 mb-2">Revenue Over Time</h4>
          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <LineChart data={revenueOverTime}>
                <CartesianGrid strokeDasharray="3 3" stroke="#2b2b2b" />
                <XAxis dataKey="date" tick={{ fill: '#cbd5e1' }} />
                <YAxis tick={{ fill: '#cbd5e1' }} />
                <Tooltip />
                <Line type="monotone" dataKey="revenue" stroke="#FBBF24" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
          <h4 className="font-heading font-semibold text-cream-50 mb-2">Orders Over Time</h4>
          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <ReBarChart data={revenueOverTime}>
                <CartesianGrid strokeDasharray="3 3" stroke="#2b2b2b" />
                <XAxis dataKey="date" tick={{ fill: '#cbd5e1' }} />
                <YAxis tick={{ fill: '#cbd5e1' }} />
                <Tooltip />
                <Bar dataKey="orders" fill="#34D399" />
              </ReBarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-3">
        <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
          <h4 className="font-heading font-semibold text-cream-50 mb-2">Category Performance</h4>
          {categoryPerformance.length === 0 ? (
            <div className="text-charcoal-400 text-sm py-6 text-center">No category data</div>
          ) : (
            <div style={{ width: '100%', height: 300 }}>
              <ResponsiveContainer>
                <ReBarChart data={categoryPerformance} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="#2b2b2b" />
                  <XAxis type="number" tick={{ fill: '#cbd5e1' }} />
                  <YAxis type="category" dataKey="name" tick={{ fill: '#cbd5e1' }} />
                  <Tooltip />
                  <Bar dataKey="revenue" fill="#60A5FA" />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/30">
          <h4 className="font-heading font-semibold text-cream-50 mb-2">Top Items (Revenue)</h4>
          {topItems.length === 0 ? (
            <div className="text-charcoal-400 text-sm py-6 text-center">No sales</div>
          ) : (
            <div style={{ width: '100%', height: 300 }}>
              <ResponsiveContainer>
                <ReBarChart data={topItems} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="#2b2b2b" />
                  <XAxis type="number" tick={{ fill: '#cbd5e1' }} />
                  <YAxis type="category" dataKey="name" tick={{ fill: '#cbd5e1' }} />
                  <Tooltip />
                  <Bar dataKey="revenue" fill="#F472B6" />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// =============== OVERVIEW ===============
function OverviewTab({ addToast, unhandledCount = 0 }: { addToast?: (m: string) => void; unhandledCount?: number }) {
  const [stats, setStats] = useState({
    totalOrders: 0,
    pendingOrders: 0,
    todayRevenue: 0,
    totalItems: 0,
  });
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchStats = async () => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const [ordersRes, pendingRes, itemsRes, recentRes] = await Promise.all([
        supabase.from('orders').select('*').neq('status', 'rejected'),
        supabase.from('orders').select('id').in('status', ['pending', 'accepted', 'confirmed', 'preparing', 'ready', 'out_for_delivery']),
        supabase.from('menu_items').select('id', { count: 'exact', head: true }),
        supabase
          .from('orders')
          .select('*, order_items(*)')
          .order('created_at', { ascending: false })
          .limit(5),
      ]);

      const rawOrders: Order[] = (ordersRes.data ?? []).map((o: any) => normalizeOrder(o));
      const todayRevenue = rawOrders
        .filter((o: Order) => {
          const d = new Date(o.created_at);
          if (d < today) return false;
          // Accounting Rule: Do NOT count unverified QR payments as collected revenue
          if (o.payment_method === 'qr' && o.payment_status !== 'verified') return false;
          if (
            o.payment_method === 'cod' &&
            o.payment_status !== 'paid' &&
            o.status !== 'delivered' &&
            o.status !== 'completed'
          )
            return false;
          return true;
        })
        .reduce((sum: number, o: Order) => sum + Number(o.total || 0), 0);

      setStats({
        totalOrders: rawOrders.length ?? 0,
        pendingOrders: pendingRes.data?.length ?? 0,
        todayRevenue,
        totalItems: itemsRes.count ?? 0,
      });
      setRecentOrders((recentRes.data ?? []).map((o: any) => normalizeOrder(o)));
      setLoading(false);
    };
    fetchStats();
  }, [unhandledCount]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={28} className="animate-spin text-charcoal-500" />
      </div>
    );
  }

  const statCards = [
    { label: 'Total Orders', value: stats.totalOrders, icon: ShoppingBag, color: 'text-cream-400' },
    { label: 'Active Orders', value: stats.pendingOrders, icon: Clock, color: 'text-gold-400' },
    { label: "Today's Revenue", value: `\u20B9${stats.todayRevenue}`, icon: TrendingUp, color: 'text-green-400' },
    { label: 'Menu Items', value: stats.totalItems, icon: UtensilsCrossed, color: 'text-cream-400' },
  ];

  return (
    <div className="animate-fade-in space-y-6">
      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {statCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/30">
              <div className={`w-10 h-10 rounded-xl bg-charcoal-700 flex items-center justify-center mb-3`}>
                <Icon size={20} className={stat.color} />
              </div>
              <p className="text-charcoal-400 text-xs sm:text-sm">{stat.label}</p>
              <p className="font-heading font-bold text-xl sm:text-2xl text-cream-50 mt-0.5">{stat.value}</p>
            </div>
          );
        })}
      </div>

      {/* Recent orders */}
      <div className="bg-charcoal-800 rounded-2xl p-5 border border-charcoal-700/30">
        <h2 className="font-heading font-semibold text-cream-50 text-base mb-4">Recent Orders</h2>
        {recentOrders.length === 0 ? (
          <p className="text-charcoal-400 text-sm text-center py-6">No orders yet</p>
        ) : (
          <div className="space-y-2">
            {recentOrders.map((order) => (
              <div key={order.id} className="flex items-center justify-between py-2 border-b border-charcoal-700/30 last:border-0">
                <div>
                  <span className="font-heading font-bold text-cream-50 text-sm">{order.order_number}</span>
                  <span className="text-charcoal-400 text-xs ml-2">{order.customer_name}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-cream-400 font-bold text-sm">&#8377;{order.total}</span>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full border ${STATUS_COLORS[order.status]}`}>
                    {ORDER_STATUS_LABELS[order.status]}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// =============== ORDERS ===============
function OrdersTab({
  addToast,
  unhandledOrderIds,
  onOrderStatusChange,
  onNewOrderDetected,
}: {
  addToast: (m: string) => void;
  unhandledOrderIds?: Set<string>;
  onOrderStatusChange?: (orderId: string, status: OrderStatus) => void;
  onNewOrderDetected?: (order: Order) => void;
}) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<OrderStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatingIds, setUpdatingIds] = useState<Record<string, boolean>>({});
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  const onNewOrderDetectedRef = useRef(onNewOrderDetected);
  onNewOrderDetectedRef.current = onNewOrderDetected;
  const addToastRef = useRef(addToast);
  addToastRef.current = addToast;

  const fetchOrders = useCallback(async (isInitial = false) => {
    setError(null);
    if (isInitial) {
      setLoading(true);
    }
    let query = supabase
      .from('orders')
      .select('*, order_items(*)')
      .order('created_at', { ascending: false })
      .limit(100);
    if (filter !== 'all') {
      query = query.eq('status', filter);
    }
    const { data, error } = await query;
    if (error) {
      setError(error.message || 'Failed to fetch orders');
    }
    if (data) {
      setOrders(data.map((o: any) => normalizeOrder(o)));
    }
    setLoading(false);
  }, [filter]);

  useEffect(() => {
    fetchOrders(true);
    const interval = setInterval(() => fetchOrders(false), 10000);
    // subscribe to new orders via realtime
    const channel = supabase.channel('orders_list_channel');
    channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, async (payload: { new?: Order }) => {
      const newRow = payload.new;
      if (newRow) {
        addToastRef.current(`New order ${newRow.order_number}`);
        setOrders((prev) => (prev.find((o) => o.id === newRow.id) ? prev : [newRow as Order, ...prev]));
        if (newRow.status === 'pending' && onNewOrderDetectedRef.current) {
          try {
            const { data: fullOrder } = await supabase
              .from('orders')
              .select('*, order_items(*)')
              .eq('id', newRow.id)
              .maybeSingle();
            onNewOrderDetectedRef.current((fullOrder as Order) || newRow);
          } catch {
            onNewOrderDetectedRef.current(newRow);
          }
        }
      }
    });
    // listen for updates to keep status in sync
    channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders' }, (payload: { new?: Partial<Order> }) => {
      const newRow = payload.new;
      if (newRow?.id) {
        setOrders((prev) => prev.map((o) => (o.id === newRow.id ? { ...o, ...(newRow as Order) } : o)));
      }
    });
    channel.subscribe();
    return () => {
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [fetchOrders]);

  const updateStatus = async (orderId: string, status: OrderStatus) => {
    // Prevent moving backward from final states
    const current = orders.find((o) => o.id === orderId);
    if (!current) return;
    if (current.status === 'completed' || current.status === 'rejected') return;

    // optimistic update
    setUpdatingIds((m) => ({ ...m, [orderId]: true }));
    const prev = orders;
    setOrders((prevList) => prevList.map((o) => (o.id === orderId ? { ...o, status } : o)));

    // Notify parent to stop ringing if accepted or rejected
    if (status === 'accepted' || status === 'rejected') {
      onOrderStatusChange?.(orderId, status);
    }

    try {
      const { error } = await supabase.from('orders').update({ status }).eq('id', orderId);
      if (error) throw error;
      if (selectedOrder?.id === orderId) {
        setSelectedOrder((prev) => (prev ? { ...prev, status } : null));
      }
      addToast(`Order ${orderId} moved to ${ORDER_STATUS_LABELS[status]}`);
    } catch (err) {
      // revert
      setOrders(prev);
      addToast(`Failed to update order ${orderId}`);
    } finally {
      setUpdatingIds((m) => {
        const copy = { ...m };
        delete copy[orderId];
        return copy;
      });
    }
  };

  const filterTabs: { value: OrderStatus | 'all'; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'pending', label: 'Pending' },
    { value: 'accepted', label: 'Accepted' },
    { value: 'preparing', label: 'Preparing' },
    { value: 'ready', label: 'Ready' },
    { value: 'out_for_delivery', label: 'Out for Delivery' },
    { value: 'delivered', label: 'Delivered' },
    { value: 'completed', label: 'Completed' },
    { value: 'rejected', label: 'Rejected' },
  ];

  return (
    <div className="animate-fade-in">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 mb-4">
        <div className="flex-1 min-w-0">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by order ID, customer, or phone..."
            className="w-full bg-charcoal-800 text-cream-50 placeholder-charcoal-500 text-xs sm:text-sm rounded-full px-4 py-2.5 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
          />
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <input
            type="date"
            aria-label="Start date"
            className="flex-1 sm:flex-none bg-charcoal-800 text-cream-50 text-xs sm:text-sm rounded-xl px-2.5 py-2 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
            onChange={(e) => setDateFrom(e.target.value || null)}
          />
          <span className="text-charcoal-500 text-xs">to</span>
          <input
            type="date"
            aria-label="End date"
            className="flex-1 sm:flex-none bg-charcoal-800 text-cream-50 text-xs sm:text-sm rounded-xl px-2.5 py-2 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
            onChange={(e) => setDateTo(e.target.value || null)}
          />
        </div>
      </div>
      {/* Filter tabs */}
      <div className="flex gap-2 overflow-x-auto scrollbar-hide mb-4 -mx-1 px-1 sm:mx-0 sm:px-0">
        {filterTabs.map((ft) => (
          <button
            key={ft.value}
            onClick={() => setFilter(ft.value)}
            className={`flex-shrink-0 px-3 sm:px-4 py-1.5 rounded-full text-xs sm:text-sm font-medium transition-all duration-200 ${
              filter === ft.value
                ? 'bg-cream-400 text-charcoal-900'
                : 'bg-charcoal-800 text-charcoal-300 hover:bg-charcoal-700 border border-charcoal-700/50'
            }`}
          >
            {ft.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 size={28} className="animate-spin text-charcoal-500" />
        </div>
      ) : orders.length === 0 ? (
        <div className="text-center py-16">
          <div className="w-16 h-16 rounded-full bg-charcoal-800 flex items-center justify-center mx-auto mb-3">
            <ShoppingBag size={28} className="text-charcoal-500" />
          </div>
          <p className="text-charcoal-400 text-sm">No orders found</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {(
            // client-side filtering & search
            orders.filter((o) => {
              const q = search.trim().toLowerCase();
              if (q) {
                return (
                  o.order_number.toLowerCase().includes(q) ||
                  o.customer_name.toLowerCase().includes(q) ||
                  (o.mobile_number && o.mobile_number.includes(q))
                );
              }
              if (filter !== 'all' && o.status !== filter) return false;
              if (dateFrom) {
                const from = new Date(dateFrom);
                const created = new Date(o.created_at);
                if (created < from) return false;
              }
              if (dateTo) {
                const to = new Date(dateTo);
                to.setHours(23, 59, 59, 999);
                const created = new Date(o.created_at);
                if (created > to) return false;
              }
              return true;
            })
          ).map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              onStatusChange={updateStatus}
              onView={() => setSelectedOrder(order)}
              disabled={!!updatingIds[order.id]}
              isUnhandled={unhandledOrderIds?.has(order.id)}
            />
          ))}
        </div>
      )}

      {/* Order detail modal */}
      {selectedOrder && (
        <OrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} />
      )}
    </div>
  );
}

function OrderCard({
  order,
  onStatusChange,
  onView,
  disabled = false,
  isUnhandled = false,
}: {
  order: Order;
  onStatusChange: (id: string, status: OrderStatus) => void;
  onView: () => void;
  disabled?: boolean;
  isUnhandled?: boolean;
}) {
  const itemCount = order.order_items?.reduce((sum, oi) => sum + oi.quantity, 0) ?? 0;
  const time = new Date(order.created_at).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const nextStatus = STATUS_FLOW[STATUS_FLOW.indexOf(order.status) + 1];

  return (
    <div
      className={`bg-charcoal-800 rounded-2xl p-4 border transition-all duration-200 ${
        isUnhandled
          ? 'border-gold-400/80 shadow-lg shadow-gold-500/10 ring-1 ring-gold-400/40'
          : 'border-charcoal-700/30'
      }`}
    >
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="font-heading font-bold text-cream-50 text-base">{order.order_number}</span>
            {isUnhandled && (
              <span className="bg-rust-500 text-white text-[10px] font-extrabold px-2 py-0.5 rounded-full flex items-center gap-1 shadow">
                <BellRing size={10} /> NEW
              </span>
            )}
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full border ${STATUS_COLORS[order.status]}`}>
              {ORDER_STATUS_LABELS[order.status]}
            </span>
          </div>
          <p className="text-charcoal-400 text-xs">
            {time} • {order.customer_name} • +91 {order.mobile_number}
          </p>
        </div>
        <button
          onClick={onView}
          className="text-charcoal-400 hover:text-cream-300 transition-colors"
        >
          <Eye size={18} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs text-charcoal-300 mb-2">
        <span className="flex items-center gap-1 font-medium text-cream-200">
          {order.order_type === 'delivery' ? (
            <Truck size={13} className="text-cream-400" />
          ) : order.order_type === 'dine_in' ? (
            <UtensilsCrossed size={13} className="text-cream-400" />
          ) : (
            <Package size={13} className="text-cream-400" />
          )}
          {order.order_type === 'delivery'
            ? 'Delivery'
            : order.order_type === 'dine_in'
            ? `Dine In${order.table_number ? ` • Table ${order.table_number}` : ''}`
            : 'Takeaway'}
        </span>

        <span>•</span>
        <span>{itemCount} item{itemCount !== 1 ? 's' : ''}</span>
        <span>•</span>
        <span className="text-gold-300 font-bold">₹{order.total}</span>

        {/* Payment Badge */}
        <span
          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ml-auto ${
            order.payment_status === 'verified' || order.payment_status === 'paid'
              ? 'bg-green-500/15 text-green-300 border-green-500/30'
              : order.payment_status === 'rejected'
              ? 'bg-rust-500/15 text-rust-300 border-rust-500/30'
              : 'bg-gold-500/15 text-gold-300 border-gold-400/30'
          }`}
        >
          {order.payment_method === 'qr' ? 'UPI QR' : 'COD'} •{' '}
          {order.payment_status === 'verified'
            ? 'VERIFIED'
            : order.payment_status === 'paid'
            ? 'PAID'
            : order.payment_status === 'rejected'
            ? 'REJECTED'
            : 'PENDING'}
        </span>
      </div>

      {order.order_type === 'delivery' && order.delivery_address && (
        <p className="text-charcoal-300 text-xs mb-2 truncate">
          <span className="text-charcoal-400">Address: </span>
          {order.delivery_address}
          {order.landmark ? ` (Near ${order.landmark})` : ''}
        </p>
      )}

      {order.order_items && order.order_items.length > 0 && (
        <p className="text-charcoal-400 text-xs mb-3 truncate">
          {order.order_items.map((oi) => `${oi.quantity}× ${oi.item_name}`).join(', ')}
        </p>
      )}

      {order.special_instructions && (
        <p className="text-gold-400/80 text-xs mb-3 italic">"{order.special_instructions}"</p>
      )}

      {/* Action buttons */}
      {order.status !== 'completed' && order.status !== 'delivered' && order.status !== 'rejected' && (
        <div className="flex gap-2 flex-wrap">
          {(() => {
            const actions: { label: string; status: OrderStatus; icon?: React.ReactNode } | null =
              order.status === 'pending'
                ? { label: 'Accept', status: 'accepted', icon: <Check size={14} strokeWidth={3} /> }
                : order.status === 'accepted' || (order.status as string) === 'confirmed'
                ? { label: 'Start Preparing', status: 'preparing', icon: <ChefHat size={14} /> }
                : order.status === 'preparing'
                ? { label: 'Mark Ready', status: 'ready', icon: <Bell size={14} /> }
                : order.status === 'ready'
                ? order.order_type === 'delivery'
                  ? { label: 'Dispatch (Out for Delivery)', status: 'out_for_delivery', icon: <Truck size={14} /> }
                  : { label: 'Complete Order', status: 'completed', icon: <Package size={14} /> }
                : order.status === 'out_for_delivery'
                ? { label: 'Mark Delivered', status: 'delivered', icon: <Package size={14} /> }
                : null;

            return (
              <>
                {actions && (
                  <button
                    onClick={() => onStatusChange(order.id, actions.status)}
                    disabled={disabled}
                    className={`flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-full transition-colors ${
                      disabled ? 'opacity-60 cursor-not-allowed' : 'bg-cream-400 hover:bg-cream-300 text-charcoal-900'
                    }`}
                  >
                    {actions.icon}
                    {actions.label}
                  </button>
                )}

                <button
                  onClick={() => onStatusChange(order.id, 'rejected')}
                  disabled={disabled}
                  className={`flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-full transition-colors ${
                    disabled ? 'opacity-60 cursor-not-allowed' : 'bg-rust-500/20 hover:bg-rust-500/30 text-rust-400'
                  }`}
                >
                  <X size={14} strokeWidth={3} />
                  Cancel / Reject
                </button>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}

function OrderDetailModal({ order, onClose }: { order: Order; onClose: () => void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', handler);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handler);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-charcoal-950/80 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg max-h-[85vh] overflow-y-auto bg-charcoal-800 rounded-t-3xl sm:rounded-3xl animate-slide-up scrollbar-hide">
        <div className="sticky top-0 bg-charcoal-800 p-4 border-b border-charcoal-700/30 flex items-center justify-between">
          <div>
            <h2 className="font-heading font-bold text-lg text-cream-50">{order.order_number}</h2>
            <div className="text-charcoal-400 text-xs">{new Date(order.created_at).toLocaleString()}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${STATUS_COLORS[order.status]}`}>
              {ORDER_STATUS_LABELS[order.status]}
            </span>
          </div>
          <button onClick={onClose} className="text-charcoal-400 hover:text-cream-200">
            <X size={20} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs sm:text-sm bg-charcoal-900/60 p-3 rounded-2xl border border-charcoal-700/40">
            <div>
              <p className="text-charcoal-400 text-xs">Customer</p>
              <p className="text-cream-50 font-medium">{order.customer_name}</p>
            </div>
            <div>
              <p className="text-charcoal-400 text-xs">Mobile</p>
              <p className="text-cream-50 font-medium">+91 {order.mobile_number}</p>
            </div>
            <div>
              <p className="text-charcoal-400 text-xs">Order Type</p>
              <p className="text-cream-50 font-medium capitalize">
                {order.order_type === 'delivery'
                  ? 'Delivery'
                  : order.order_type === 'dine_in'
                  ? 'Dine In'
                  : 'Takeaway'}
              </p>
            </div>
            {order.table_number && (
              <div>
                <p className="text-charcoal-400 text-xs">Table</p>
                <p className="text-cream-50 font-medium">{order.table_number}</p>
              </div>
            )}
            <div>
              <p className="text-charcoal-400 text-xs">Payment Method</p>
              <p className="text-cream-50 font-medium uppercase">{order.payment_method || 'COD'}</p>
            </div>
            <div>
              <p className="text-charcoal-400 text-xs">Payment Status</p>
              <p className="text-gold-300 font-semibold uppercase">{order.payment_status || 'PENDING'}</p>
            </div>
          </div>

          {order.order_type === 'delivery' && (
            <div className="bg-charcoal-900/60 p-3 rounded-2xl border border-charcoal-700/40 text-xs space-y-1">
              <p className="text-cream-200 font-semibold">Delivery Address:</p>
              <p className="text-charcoal-300">{order.delivery_address || 'Not specified'}</p>
              {order.landmark && <p className="text-charcoal-400">Landmark: {order.landmark}</p>}
              {order.delivery_instructions && (
                <p className="text-charcoal-400 italic">Instructions: {order.delivery_instructions}</p>
              )}
            </div>
          )}

          {order.utr_number && (
            <div className="bg-charcoal-900/60 p-3 rounded-2xl border border-charcoal-700/40 text-xs">
              <span className="text-charcoal-400">UPI Reference / UTR: </span>
              <span className="font-mono font-bold text-gold-300">{order.utr_number}</span>
            </div>
          )}

          {/* Items */}
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-charcoal-300 uppercase tracking-wider">Ordered Items</h4>
            {order.order_items?.map((oi) => (
              <div key={oi.id} className="flex items-center justify-between text-sm bg-charcoal-900 rounded-xl p-2.5">
                <div className="flex items-center gap-2">
                  <span className="bg-charcoal-700 text-cream-300 text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center">
                    {oi.quantity}
                  </span>
                  <div>
                    <div className="text-cream-100">{oi.item_name}</div>
                    <div className="text-charcoal-400 text-xs">₹{oi.price.toFixed(2)} each</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-charcoal-200 font-medium">₹{(oi.price * oi.quantity).toFixed(2)}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-charcoal-700/50 pt-3 space-y-1 text-sm">
            <div className="flex justify-between text-charcoal-400 text-xs">
              <span>Subtotal</span>
              <span>₹{order.subtotal.toFixed(2)}</span>
            </div>
            {order.delivery_charge && order.delivery_charge > 0 ? (
              <div className="flex justify-between text-charcoal-400 text-xs">
                <span>Delivery Charge</span>
                <span>₹{order.delivery_charge.toFixed(2)}</span>
              </div>
            ) : null}
            <div className="flex justify-between pt-1 border-t border-charcoal-700/40">
              <span className="text-cream-50 font-heading font-bold">Total</span>
              <span className="text-cream-400 font-heading font-extrabold text-lg">₹{order.total.toFixed(2)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// =============== CATEGORIES MANAGEMENT ===============
function CategoryTab({ addToast }: { addToast: (m: string) => void }) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchCategories = useCallback(async () => {
    const { data } = await supabase.from('categories').select('*').order('display_order');
    setCategories(data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={28} className="animate-spin text-charcoal-500" />
      </div>
    );
  }

  return (
    <div className="animate-fade-in space-y-4">
      <div className="grid gap-3">
        {categories.map((c) => (
          <div key={c.id} className="bg-charcoal-800 rounded-xl p-4 flex items-center justify-between border border-charcoal-700/30">
            <div className="flex items-center gap-3">
              <span className="text-xl">{c.icon || '🍔'}</span>
              <div>
                <h3 className="font-heading font-semibold text-cream-50 text-sm">{c.name}</h3>
                <p className="text-charcoal-400 text-xs">/{c.slug}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// =============== MENU MANAGEMENT ===============
function MenuTab({ addToast }: { addToast: (m: string) => void }) {
  const [items, setItems] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  const fetchItems = useCallback(async () => {
    const [itemsRes, catRes] = await Promise.all([
      supabase.from('menu_items').select('*, category:categories(*)').order('display_order'),
      supabase.from('categories').select('*').order('display_order'),
    ]);
    setItems((itemsRes.data ?? []) as MenuItem[]);
    setCategories(catRes.data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchItems();
    const onCats = () => fetchItems();
    window.addEventListener('categoriesUpdated', onCats);
    return () => window.removeEventListener('categoriesUpdated', onCats);
  }, [fetchItems]);

  const toggleAvailability = async (item: MenuItem) => {
    const newVal = !item.is_available;
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, is_available: newVal } : i)));
    const { error } = await supabase.from('menu_items').update({ is_available: newVal }).eq('id', item.id);
    if (error) {
      // revert on error
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, is_available: item.is_available } : i)));
      addToast(`Failed to update availability for ${item.name}`);
    } else {
      addToast(`${item.name} is now ${newVal ? 'Available' : 'Out of Stock'}`);
    }
  };

  const deleteItem = async (item: MenuItem) => {
    // check for references in historical order_items
    const { data: refs, error: refErr } = await supabase.from('order_items').select('id').eq('menu_item_id', item.id).limit(1);
    if (refErr) {
      addToast('Failed to check item references');
      return;
    }
    if (refs && refs.length > 0) {
      // cannot safely hard-delete without affecting historical orders
      if (!confirm(`Item "${item.name}" is referenced by past orders. Delete is unsafe. Mark as unavailable instead?`)) return;
      await toggleAvailability({ ...item, is_available: false });
      return;
    }
    if (!confirm(`Delete "${item.name}"? This cannot be undone.`)) return;
    setItems((prev) => prev.filter((i) => i.id !== item.id));
    const { error } = await supabase.from('menu_items').delete().eq('id', item.id);
    if (error) {
      addToast(`Failed to delete ${item.name}`);
      // refetch to restore UI
      fetchItems();
    } else {
      addToast(`${item.name} deleted`);
    }
  };

  const filteredItems = items.filter((i) => {
    const q = search.trim().toLowerCase();
    if (q) {
      if (!i.name.toLowerCase().includes(q) && !(i.category?.name ?? '').toLowerCase().includes(q)) return false;
    }
    if (categoryFilter !== 'all' && i.category_id !== categoryFilter) return false;
    return true;
  });

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={28} className="animate-spin text-charcoal-500" />
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      {/* Search & Add */}
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 mb-4">
        <div className="relative flex-1 min-w-[170px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-charcoal-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search menu items..."
            className="w-full bg-charcoal-800 text-cream-50 placeholder-charcoal-500 text-xs sm:text-sm rounded-full pl-9 pr-4 py-2 sm:py-2.5 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
          />
        </div>
        <div className="flex items-center gap-2">
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="bg-charcoal-800 text-cream-50 text-xs sm:text-sm rounded-xl px-2.5 py-2 border border-charcoal-700/50 focus:outline-none">
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <button
            onClick={() => setShowAddForm(true)}
            className="flex items-center gap-1.5 bg-cream-400 hover:bg-cream-300 text-charcoal-900 text-xs sm:text-sm font-bold px-3 sm:px-4 py-2 sm:py-2.5 rounded-full transition-colors flex-shrink-0"
          >
            <Plus size={16} strokeWidth={3} />
            <span>Add Item</span>
          </button>
        </div>
      </div>

      {/* Items list */}
      <div className="space-y-2">
        {filteredItems.map((item) => (
          <div key={item.id} className="bg-charcoal-800 rounded-xl p-3 flex items-center gap-2.5 sm:gap-3 border border-charcoal-700/30">
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden flex-shrink-0 bg-charcoal-700">
              {item.image_url && (
                <img src={item.image_url} alt={item.name} className="w-full h-full object-cover" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-heading font-semibold text-cream-50 text-xs sm:text-sm truncate">{item.name}</h3>
              <p className="text-charcoal-400 text-[11px] sm:text-xs">{item.category?.name ?? 'Uncategorized'}</p>
              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                <span className="text-cream-400 font-bold text-xs sm:text-sm">&#8377;{item.price}</span>
                {item.is_popular && (
                  <span className="text-gold-400 text-[10px] sm:text-xs font-medium">★ Popular</span>
                )}
                <button
                  onClick={() => toggleAvailability(item)}
                  className={`text-[10px] sm:text-xs font-medium px-2 py-0.5 rounded-full transition-colors ${
                    item.is_available
                      ? 'text-green-400 bg-green-400/10'
                      : 'text-rust-400 bg-rust-400/10'
                  }`}
                >
                  {item.is_available ? 'Available' : 'Unavailable'}
                </button>
                <button
                  onClick={async () => {
                    const newVal = !item.is_popular;
                    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, is_popular: newVal } : i)));
                    const { error } = await supabase.from('menu_items').update({ is_popular: newVal }).eq('id', item.id);
                    if (error) {
                      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, is_popular: item.is_popular } : i)));
                      addToast(`Failed to update popular flag for ${item.name}`);
                    } else {
                      addToast(`${item.name} is ${newVal ? 'Popular' : 'Not popular'}`);
                    }
                  }}
                  className={`text-[10px] sm:text-xs font-medium px-2 py-0.5 rounded-full transition-colors ${
                    item.is_popular ? 'text-gold-400 bg-gold-400/10' : 'text-charcoal-300 bg-charcoal-700/10'
                  }`}
                >
                  {item.is_popular ? '★ Popular' : 'Mark Popular'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button
                onClick={() => setEditingItem(item)}
                className="w-8 h-8 rounded-lg bg-charcoal-700 text-charcoal-300 hover:text-cream-300 flex items-center justify-center transition-colors"
              >
                <Edit2 size={15} />
              </button>
              <button
                onClick={() => deleteItem(item)}
                className="w-8 h-8 rounded-lg bg-charcoal-700 text-charcoal-300 hover:text-rust-400 flex items-center justify-center transition-colors"
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Edit/Add modal */}
      {(editingItem || showAddForm) && (
        <MenuItemForm
          item={editingItem}
          categories={categories}
          onClose={() => {
            setEditingItem(null);
            setShowAddForm(false);
          }}
          onSaved={() => {
            setEditingItem(null);
            setShowAddForm(false);
            fetchItems();
          }}
        />
      )}
    </div>
  );
}

function MenuItemForm({
  item,
  categories,
  onClose,
  onSaved,
}: {
  item: MenuItem | null;
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [price, setPrice] = useState(item ? String(item.price) : '');
  const [categoryId, setCategoryId] = useState(item?.category_id ?? (categories[0]?.id ?? ''));
  const [isPopular, setIsPopular] = useState(item?.is_popular ?? false);
  const [isAvailable, setIsAvailable] = useState(item?.is_available ?? true);
  const [displayOrder, setDisplayOrder] = useState(item ? String(item.display_order ?? 0) : '0');

  // Manual image upload state
  const [previewUrl, setPreviewUrl] = useState<string | null>(item?.image_url || null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imageRemoved, setImageRemoved] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [saving, setSaving] = useState(false);
  const [savingStatus, setSavingStatus] = useState('Saving...');
  const [error, setError] = useState('');

  // Clean up object URLs on unmount or URL change
  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImageError(null);

    // Validate MIME type
    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (!validTypes.includes(file.type)) {
      setImageError('Only JPEG, PNG, WebP, and GIF images are supported.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Validate file size (max 5MB)
    const MAX_SIZE = 5 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
      setImageError('Image size must be less than 5MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }

    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);
    setSelectedFile(file);
    setImageRemoved(false);
  };

  const handleRemoveImage = () => {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setImageRemoved(true);
    setImageError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavingStatus('Saving...');
    setError('');

    // validation
    const parsedPrice = parseFloat(price);
    if (!name.trim()) {
      setError('Name is required');
      setSaving(false);
      return;
    }
    if (Number.isNaN(parsedPrice) || !isFinite(parsedPrice) || parsedPrice < 0) {
      setError('Price must be a valid non-negative number');
      setSaving(false);
      return;
    }

    try {
      let finalImageUrl: string | null = item?.image_url ?? null;

      if (selectedFile) {
        setSavingStatus('Uploading image...');
        const fileExt = selectedFile.name.split('.').pop()?.toLowerCase() || 'jpg';
        const sanitizedExt = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(fileExt) ? fileExt : 'jpg';
        const fileName = `item_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${sanitizedExt}`;
        const filePath = `menu-items/${fileName}`;

        const { error: uploadError } = await supabase.storage
          .from('menu-images')
          .upload(filePath, selectedFile, {
            cacheControl: '3600',
            upsert: false,
          });

        if (uploadError) {
          throw new Error(
            uploadError.message.includes('row-level security') || uploadError.message.includes('policy')
              ? "Storage permission denied. Ensure your user has app_metadata.role = 'admin' and you have logged in recently."
              : `Image upload failed: ${uploadError.message}`
          );
        }

        const { data: urlData } = supabase.storage
          .from('menu-images')
          .getPublicUrl(filePath);

        if (!urlData?.publicUrl) {
          throw new Error('Failed to retrieve public image URL after upload.');
        }

        finalImageUrl = urlData.publicUrl;
      } else if (imageRemoved) {
        finalImageUrl = null;
      }

      setSavingStatus('Saving menu item...');

      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        price: parsedPrice,
        image_url: finalImageUrl,
        category_id: categoryId || null,
        is_popular: isPopular,
        is_available: isAvailable,
        display_order: parseInt(displayOrder) || 0,
      };

      if (item) {
        const { error: err } = await supabase.from('menu_items').update(payload).eq('id', item.id);
        if (err) throw err;
      } else {
        const { error: err } = await supabase.from('menu_items').insert(payload);
        if (err) throw err;
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save item');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-charcoal-950/80 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg max-h-[90vh] overflow-y-auto bg-charcoal-800 rounded-t-3xl sm:rounded-3xl animate-slide-up scrollbar-hide">
        <div className="sticky top-0 bg-charcoal-800 p-4 border-b border-charcoal-700/30 flex items-center justify-between z-10">
          <h2 className="font-heading font-bold text-lg text-cream-50">
            {item ? 'Edit Item' : 'Add Menu Item'}
          </h2>
          <button onClick={onClose} className="text-charcoal-400 hover:text-cream-200">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-4 space-y-4">
          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
            />
          </div>

          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors resize-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Price (&#8377;)</label>
              <input
                type="number"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required
                min="0"
                step="1"
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Display Order</label>
              <input
                type="number"
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
                min="0"
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
          </div>

          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Category</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.icon} {cat.name}
                </option>
              ))}
            </select>
          </div>

          {/* Food Image Upload & Preview */}
          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Food Image</label>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={handleFileChange}
              className="hidden"
            />

            {previewUrl ? (
              <div className="space-y-3">
                <div className="relative rounded-2xl overflow-hidden bg-charcoal-900 border border-charcoal-700/50 aspect-video max-h-52 flex items-center justify-center">
                  <img
                    src={previewUrl}
                    alt={name || 'Food preview'}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      const target = e.currentTarget as HTMLImageElement;
                      target.src = 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=600&auto=format&fit=crop&q=80';
                    }}
                  />
                  {selectedFile && (
                    <span className="absolute top-2 right-2 bg-cream-400 text-charcoal-900 text-xs font-bold px-2.5 py-1 rounded-full shadow">
                      New Image Selected
                    </span>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 flex items-center justify-center gap-2 bg-charcoal-700 hover:bg-charcoal-600 text-cream-100 text-sm font-medium py-2.5 px-4 rounded-xl transition-colors border border-charcoal-600/50"
                  >
                    <RefreshCw size={15} />
                    Change Image
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    className="flex items-center justify-center gap-2 bg-rust-500/15 hover:bg-rust-500/25 text-rust-300 text-sm font-medium py-2.5 px-4 rounded-xl transition-colors border border-rust-500/30"
                  >
                    <Trash2 size={15} />
                    Remove Image
                  </button>
                </div>
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="group border-2 border-dashed border-charcoal-700 hover:border-cream-400/60 rounded-2xl p-6 text-center cursor-pointer transition-all duration-200 bg-charcoal-900/40 hover:bg-charcoal-900/70"
              >
                <div className="w-12 h-12 rounded-xl bg-charcoal-800 group-hover:bg-cream-400/10 text-charcoal-400 group-hover:text-cream-400 flex items-center justify-center mx-auto mb-3 transition-colors">
                  <Upload size={22} />
                </div>
                <p className="text-sm font-semibold text-cream-200 mb-1">Click to upload food image</p>
                <p className="text-xs text-charcoal-400 mb-3">JPEG, PNG, WebP or GIF (max 5MB)</p>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-2 bg-charcoal-700 hover:bg-charcoal-600 text-cream-200 text-xs font-semibold px-4 py-2 rounded-lg transition-colors"
                >
                  <Upload size={14} />
                  Upload Image
                </button>
              </div>
            )}

            {imageError && (
              <p className="text-rust-400 text-xs mt-2 flex items-center gap-1">
                <AlertCircle size={13} className="flex-shrink-0" />
                {imageError}
              </p>
            )}
          </div>

          <div className="flex gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isPopular}
                onChange={(e) => setIsPopular(e.target.checked)}
                className="w-4 h-4 accent-cream-400"
              />
              <span className="text-cream-200 text-sm">Popular</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isAvailable}
                onChange={(e) => setIsAvailable(e.target.checked)}
                className="w-4 h-4 accent-cream-400"
              />
              <span className="text-cream-200 text-sm">Available</span>
            </label>
          </div>

          {error && (
            <div className="bg-rust-500/10 border border-rust-500/30 rounded-xl p-3 text-rust-300 text-sm">
              {error}
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 bg-charcoal-700 hover:bg-charcoal-600 text-cream-50 font-medium text-sm py-3 rounded-xl transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-sm py-3 rounded-xl transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  {savingStatus}
                </>
              ) : (
                'Save'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =============== OFFERS & TODAY SPECIAL MANAGEMENT ===============
function OffersTab({ addToast }: { addToast: (m: string) => void }) {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [showTodayOffers, setShowTodayOffers] = useState(true);
  const [settingUpdating, setSettingUpdating] = useState(false);
  const [editingOffer, setEditingOffer] = useState<Offer | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [search, setSearch] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    const [offersRes, settingRes] = await Promise.all([
      fetchAllOffers(),
      fetchTodayOffersSetting(true),
    ]);

    setOffers(offersRes.data);
    setShowTodayOffers(settingRes);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleToggleMasterSwitch = async () => {
    setSettingUpdating(true);
    const newVal = !showTodayOffers;
    const res = await updateTodayOffersSetting(newVal);
    setSettingUpdating(false);

    if (res.success) {
      setShowTodayOffers(newVal);
      addToast(
        newVal
          ? "Today's Offers ENABLED. Active offers now show on customer Home Page."
          : "Switched to 'No Offers Today'. Home Page now displays the clean No Offers state."
      );
    } else {
      addToast(res.error || 'Failed to update setting');
    }
  };

  const handleToggleActive = async (offer: Offer) => {
    const newVal = !offer.is_active;
    setOffers((prev) =>
      prev.map((o) => (o.id === offer.id ? { ...o, is_active: newVal } : o))
    );
    const res = await updateOffer(offer.id, { is_active: newVal });
    if (res.error) {
      // Revert on error
      setOffers((prev) =>
        prev.map((o) => (o.id === offer.id ? { ...o, is_active: offer.is_active } : o))
      );
      addToast(`Failed to update status for ${offer.title}`);
    } else {
      addToast(`"${offer.title}" is now ${newVal ? 'Active' : 'Inactive'}`);
    }
  };

  const handleToggleToday = async (offer: Offer) => {
    const newVal = !offer.is_today_special;
    setOffers((prev) =>
      prev.map((o) => (o.id === offer.id ? { ...o, is_today_special: newVal } : o))
    );
    const res = await updateOffer(offer.id, { is_today_special: newVal });
    if (res.error) {
      // Revert on error
      setOffers((prev) =>
        prev.map((o) => (o.id === offer.id ? { ...o, is_today_special: offer.is_today_special } : o))
      );
      addToast(`Failed to update Today's Special flag for ${offer.title}`);
    } else {
      addToast(`"${offer.title}" ${newVal ? 'marked as' : 'removed from'} Today's Special`);
    }
  };

  const handleDelete = async (offer: Offer) => {
    if (!confirm(`Delete offer "${offer.title}"? This cannot be undone.`)) return;

    setOffers((prev) => prev.filter((o) => o.id !== offer.id));
    const res = await deleteOffer(offer.id);
    if (res.error) {
      addToast(`Failed to delete "${offer.title}"`);
      loadData();
    } else {
      addToast(`Offer "${offer.title}" deleted`);
    }
  };

  const filteredOffers = offers.filter((o) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      o.title.toLowerCase().includes(q) ||
      (o.description && o.description.toLowerCase().includes(q)) ||
      (o.discount_text && o.discount_text.toLowerCase().includes(q))
    );
  });

  return (
    <div className="animate-fade-in space-y-6">
      {/* 1. Master "No Offers Today" / "Show Today's Offers" Card */}
      <div className="bg-charcoal-800 rounded-2xl p-4 sm:p-5 border border-charcoal-700/50 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Flame size={20} className={showTodayOffers ? 'text-cream-400' : 'text-charcoal-500'} />
              <h2 className="font-heading font-bold text-base sm:text-lg text-cream-50">
                Today's Special Visibility
              </h2>
            </div>
            <p className="text-charcoal-300 text-xs sm:text-sm max-w-xl">
              {showTodayOffers
                ? "Active Today's Special offers are currently visible to customers on the Home Page."
                : "Master switch is set to 'No Offers Today'. Customers see the clean No Offers state on the Home Page without deleting your offers."}
            </p>
          </div>

          <div className="flex items-center gap-3 flex-shrink-0">
            <span
              className={`text-xs font-bold px-3 py-1 rounded-full border ${
                showTodayOffers
                  ? 'bg-green-500/10 text-green-400 border-green-500/30'
                  : 'bg-gold-500/10 text-gold-400 border-gold-500/30'
              }`}
            >
              {showTodayOffers ? 'Showing Offers' : 'No Offers Today'}
            </span>
            <button
              onClick={handleToggleMasterSwitch}
              disabled={settingUpdating}
              className={`px-4 py-2 rounded-full font-heading font-bold text-xs sm:text-sm transition-all duration-200 active:scale-95 disabled:opacity-60 flex items-center gap-1.5 shadow ${
                showTodayOffers
                  ? 'bg-charcoal-700 hover:bg-charcoal-600 text-cream-200 border border-charcoal-600'
                  : 'bg-cream-400 hover:bg-cream-300 text-charcoal-900'
              }`}
            >
              {settingUpdating ? (
                <Loader2 size={14} className="animate-spin" />
              ) : showTodayOffers ? (
                'Set "No Offers Today"'
              ) : (
                "Enable Today's Offers"
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 2. Controls & Search */}
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-charcoal-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search offers by title or discount..."
            className="w-full bg-charcoal-800 text-cream-50 placeholder-charcoal-500 text-xs sm:text-sm rounded-full pl-9 pr-4 py-2 sm:py-2.5 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
          />
        </div>

        <button
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-1.5 bg-cream-400 hover:bg-cream-300 text-charcoal-900 text-xs sm:text-sm font-heading font-bold px-4 py-2 sm:py-2.5 rounded-full transition-all duration-200 active:scale-95 flex-shrink-0 shadow"
        >
          <Plus size={16} strokeWidth={3} />
          <span>Add New Offer</span>
        </button>
      </div>

      {/* 3. Offers List */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 size={28} className="animate-spin text-charcoal-500" />
        </div>
      ) : filteredOffers.length === 0 ? (
        <div className="bg-charcoal-800 rounded-2xl p-10 border border-charcoal-700/30 text-center">
          <div className="w-14 h-14 rounded-full bg-charcoal-700 flex items-center justify-center mx-auto mb-3 text-cream-400">
            <Flame size={26} />
          </div>
          <h3 className="font-heading font-semibold text-cream-50 text-base mb-1">
            {search ? 'No matching offers' : 'No offers created yet'}
          </h3>
          <p className="text-charcoal-400 text-xs sm:text-sm max-w-sm mx-auto mb-4">
            {search
              ? 'Try changing your search keywords.'
              : 'Create special deals, discounts, or combo offers to display on the Home Page.'}
          </p>
          {!search && (
            <button
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 bg-cream-400 hover:bg-cream-300 text-charcoal-900 text-xs sm:text-sm font-bold px-4 py-2 rounded-full transition-colors"
            >
              <Plus size={15} strokeWidth={3} />
              Create First Offer
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:gap-4">
          {filteredOffers.map((offer) => (
            <div
              key={offer.id}
              className="bg-charcoal-800 rounded-2xl p-4 border border-charcoal-700/40 hover:border-charcoal-600/60 transition-all flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4"
            >
              {/* Image / Icon */}
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-charcoal-700 flex-shrink-0 flex items-center justify-center">
                {offer.image_url ? (
                  <img src={offer.image_url} alt={offer.title} className="w-full h-full object-cover" />
                ) : (
                  <Flame size={24} className="text-cream-400" />
                )}
              </div>

              {/* Offer Details */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                  <h3 className="font-heading font-bold text-cream-50 text-sm sm:text-base leading-snug">
                    {offer.title}
                  </h3>
                  {offer.discount_text && (
                    <span className="bg-rust-500/20 border border-rust-500/40 text-rust-300 text-[10px] font-bold px-2 py-0.5 rounded-full">
                      {offer.discount_text}
                    </span>
                  )}
                </div>

                {offer.description && (
                  <p className="text-charcoal-300 text-xs line-clamp-2 mb-2">
                    {offer.description}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-cream-400 font-heading font-bold text-sm sm:text-base">
                    ₹{offer.offer_price}
                  </span>
                  {offer.original_price != null && offer.original_price > offer.offer_price && (
                    <span className="text-charcoal-500 line-through text-xs">
                      ₹{offer.original_price}
                    </span>
                  )}

                  <span className="text-charcoal-600">•</span>

                  {/* Active Toggle Button */}
                  <button
                    onClick={() => handleToggleActive(offer)}
                    className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border transition-colors ${
                      offer.is_active
                        ? 'bg-green-500/10 text-green-400 border-green-500/30 hover:bg-green-500/20'
                        : 'bg-charcoal-700/60 text-charcoal-400 border-charcoal-600 hover:text-cream-200'
                    }`}
                  >
                    {offer.is_active ? '● Active' : '○ Inactive'}
                  </button>

                  {/* Today's Special Toggle Button */}
                  <button
                    onClick={() => handleToggleToday(offer)}
                    className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border transition-colors ${
                      offer.is_today_special
                        ? 'bg-gold-500/10 text-gold-400 border-gold-500/30 hover:bg-gold-500/20'
                        : 'bg-charcoal-700/60 text-charcoal-400 border-charcoal-600 hover:text-cream-200'
                    }`}
                  >
                    {offer.is_today_special ? '★ Today Special' : 'Standard Offer'}
                  </button>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-1.5 self-end sm:self-center flex-shrink-0">
                <button
                  onClick={() => setEditingOffer(offer)}
                  className="w-9 h-9 rounded-xl bg-charcoal-700 text-charcoal-300 hover:text-cream-200 hover:bg-charcoal-600 flex items-center justify-center transition-colors"
                  title="Edit Offer"
                >
                  <Edit2 size={16} />
                </button>
                <button
                  onClick={() => handleDelete(offer)}
                  className="w-9 h-9 rounded-xl bg-charcoal-700 text-charcoal-300 hover:text-rust-400 hover:bg-rust-500/10 flex items-center justify-center transition-colors"
                  title="Delete Offer"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 4. Add / Edit Modal */}
      {(showAddModal || editingOffer) && (
        <OfferForm
          offer={editingOffer}
          onClose={() => {
            setShowAddModal(false);
            setEditingOffer(null);
          }}
          onSaved={() => {
            setShowAddModal(false);
            setEditingOffer(null);
            loadData();
          }}
        />
      )}
    </div>
  );
}

function OfferForm({
  offer,
  onClose,
  onSaved,
}: {
  offer: Offer | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(offer?.title ?? '');
  const [description, setDescription] = useState(offer?.description ?? '');
  const [originalPrice, setOriginalPrice] = useState(offer?.original_price ? String(offer.original_price) : '');
  const [offerPrice, setOfferPrice] = useState(offer ? String(offer.offer_price) : '');
  const [discountText, setDiscountText] = useState(offer?.discount_text ?? '');
  const [displayOrder, setDisplayOrder] = useState(offer ? String(offer.display_order ?? 0) : '0');
  const [isActive, setIsActive] = useState(offer?.is_active ?? true);
  const [isTodaySpecial, setIsTodaySpecial] = useState(offer?.is_today_special ?? true);

  // Image handling
  const [previewUrl, setPreviewUrl] = useState<string | null>(offer?.image_url || null);
  const [customImageUrl, setCustomImageUrl] = useState<string>(offer?.image_url || '');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imageRemoved, setImageRemoved] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [saving, setSaving] = useState(false);
  const [savingStatus, setSavingStatus] = useState('Saving...');
  const [error, setError] = useState('');

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImageError(null);

    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (!validTypes.includes(file.type)) {
      setImageError('Only JPEG, PNG, WebP, and GIF images are supported.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setImageError('Image size must be less than 5MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }

    const objUrl = URL.createObjectURL(file);
    setPreviewUrl(objUrl);
    setSelectedFile(file);
    setImageRemoved(false);
  };

  const handleRemoveImage = () => {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setCustomImageUrl('');
    setImageRemoved(true);
    setImageError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavingStatus('Saving...');
    setError('');

    if (!title.trim()) {
      setError('Offer title is required');
      setSaving(false);
      return;
    }

    const parsedOfferPrice = parseFloat(offerPrice);
    if (Number.isNaN(parsedOfferPrice) || !isFinite(parsedOfferPrice) || parsedOfferPrice < 0) {
      setError('Offer price must be a valid non-negative number');
      setSaving(false);
      return;
    }

    const parsedOrigPrice = originalPrice.trim() ? parseFloat(originalPrice) : null;
    if (parsedOrigPrice !== null && (Number.isNaN(parsedOrigPrice) || !isFinite(parsedOrigPrice) || parsedOrigPrice < 0)) {
      setError('Original price must be a valid non-negative number if provided');
      setSaving(false);
      return;
    }

    try {
      let finalImageUrl: string | null = offer?.image_url ?? null;

      if (selectedFile) {
        setSavingStatus('Uploading image...');
        finalImageUrl = await uploadOfferImage(selectedFile);
      } else if (customImageUrl.trim()) {
        finalImageUrl = customImageUrl.trim();
      } else if (imageRemoved) {
        finalImageUrl = null;
      }

      setSavingStatus('Saving offer...');
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        original_price: parsedOrigPrice,
        offer_price: parsedOfferPrice,
        discount_text: discountText.trim() || null,
        image_url: finalImageUrl,
        is_active: isActive,
        is_today_special: isTodaySpecial,
        display_order: parseInt(displayOrder) || 0,
      };

      if (offer) {
        const res = await updateOffer(offer.id, payload);
        if (res.error) throw new Error(res.error);
      } else {
        const res = await createOffer(payload);
        if (res.error) throw new Error(res.error);
      }

      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save offer');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-charcoal-950/80 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg max-h-[90vh] overflow-y-auto bg-charcoal-800 rounded-t-3xl sm:rounded-3xl animate-slide-up scrollbar-hide">
        <div className="sticky top-0 bg-charcoal-800 p-4 border-b border-charcoal-700/30 flex items-center justify-between z-10">
          <h2 className="font-heading font-bold text-lg text-cream-50">
            {offer ? 'Edit Offer' : 'Add New Offer'}
          </h2>
          <button onClick={onClose} className="text-charcoal-400 hover:text-cream-200">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-4 space-y-4">
          {/* Title */}
          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Offer Title *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Special Burger & Shake Combo"
              required
              className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the offer or special deal details..."
              rows={2}
              className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-2.5 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors resize-none"
            />
          </div>

          {/* Prices & Discount Text */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Offer Price (₹) *</label>
              <input
                type="number"
                step="1"
                min="0"
                value={offerPrice}
                onChange={(e) => setOfferPrice(e.target.value)}
                placeholder="e.g. 149"
                required
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Original Price (₹)</label>
              <input
                type="number"
                step="1"
                min="0"
                value={originalPrice}
                onChange={(e) => setOriginalPrice(e.target.value)}
                placeholder="e.g. 199"
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Discount Tag</label>
              <input
                type="text"
                value={discountText}
                onChange={(e) => setDiscountText(e.target.value)}
                placeholder="e.g. 25% OFF"
                className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-sm rounded-xl px-4 py-3 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>
          </div>

          {/* Image Upload & URL */}
          <div>
            <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Offer Image</label>
            <div className="space-y-3">
              {previewUrl ? (
                <div className="relative w-full h-36 bg-charcoal-900 rounded-xl overflow-hidden border border-charcoal-700 flex items-center justify-center group">
                  <img src={previewUrl} alt="Offer preview" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    className="absolute top-2 right-2 bg-charcoal-900/80 hover:bg-rust-600 text-cream-100 p-1.5 rounded-full transition-colors"
                    title="Remove Image"
                  >
                    <X size={16} />
                  </button>
                </div>
              ) : (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full h-28 bg-charcoal-900/50 border-2 border-dashed border-charcoal-700 hover:border-cream-400/50 rounded-xl flex flex-col items-center justify-center cursor-pointer transition-colors p-3 text-center"
                >
                  <Upload size={22} className="text-charcoal-400 mb-1" />
                  <span className="text-cream-200 text-xs font-medium">Click to select photo</span>
                  <span className="text-charcoal-500 text-[10px]">JPG, PNG, WebP up to 5MB</span>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/jpg,image/png,image/webp,image/gif"
                onChange={handleFileChange}
                className="hidden"
              />

              {!previewUrl && (
                <div>
                  <input
                    type="url"
                    value={customImageUrl}
                    onChange={(e) => {
                      setCustomImageUrl(e.target.value);
                      if (e.target.value.trim()) {
                        setPreviewUrl(e.target.value.trim());
                        setImageRemoved(false);
                      }
                    }}
                    placeholder="Or paste an image URL..."
                    className="w-full bg-charcoal-900 text-cream-50 placeholder-charcoal-500 text-xs rounded-xl px-3 py-2 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
                  />
                </div>
              )}

              {imageError && (
                <p className="text-rust-400 text-xs">{imageError}</p>
              )}
            </div>
          </div>

          {/* Display Order & Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center pt-2">
            <div>
              <label className="block text-charcoal-200 text-sm font-medium mb-1.5">Display Order</label>
              <input
                type="number"
                step="1"
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
                className="w-full bg-charcoal-900 text-cream-50 text-sm rounded-xl px-3 py-2.5 border border-charcoal-700/50 focus:border-cream-400/50 focus:outline-none transition-colors"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap items-center gap-4 pt-4 sm:pt-6">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="w-4 h-4 rounded bg-charcoal-900 border-charcoal-700 text-cream-400 focus:ring-0"
                />
                <span className="text-cream-200 text-sm">Active Offer</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isTodaySpecial}
                  onChange={(e) => setIsTodaySpecial(e.target.checked)}
                  className="w-4 h-4 rounded bg-charcoal-900 border-charcoal-700 text-cream-400 focus:ring-0"
                />
                <span className="text-cream-200 text-sm">Show in Today's Special</span>
              </label>
            </div>
          </div>

          {error && (
            <div className="bg-rust-500/10 border border-rust-500/30 rounded-xl p-3 text-rust-300 text-sm">
              {error}
            </div>
          )}

          <div className="flex gap-3 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 bg-charcoal-700 hover:bg-charcoal-600 text-cream-50 font-medium text-sm py-3 rounded-xl transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 bg-cream-400 hover:bg-cream-300 text-charcoal-900 font-heading font-bold text-sm py-3 rounded-xl transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  {savingStatus}
                </>
              ) : (
                'Save Offer'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
