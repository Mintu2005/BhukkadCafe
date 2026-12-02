import { useState, useEffect, useCallback } from 'react';
import { supabase } from './supabase';

export interface CafeSettings {
  id: string;
  is_open: boolean;
  updated_at: string;
  updated_by?: string | null;
}

// Global cached state for fast synchronous reads
let cachedIsOpen = true;
let isInitialized = false;
const listeners = new Set<(isOpen: boolean) => void>();

function notifyListeners(isOpen: boolean) {
  cachedIsOpen = isOpen;
  listeners.forEach((fn) => fn(isOpen));
}

// Global Realtime Subscription
let realtimeSubscribed = false;
function ensureRealtimeSubscription() {
  if (realtimeSubscribed || typeof window === 'undefined') return;
  realtimeSubscribed = true;

  const channel = supabase.channel('cafe_settings_global_channel');
  channel
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cafe_settings' },
      (payload: { new?: Partial<CafeSettings> }) => {
        if (payload.new && typeof payload.new.is_open === 'boolean') {
          console.log('[CafeStatus] Realtime update received: is_open =', payload.new.is_open);
          notifyListeners(payload.new.is_open);
        }
      }
    )
    .subscribe((status: string) => {
      console.log('[CafeStatus] Subscription status:', status);
    });
}

export async function fetchCafeStatus(): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('cafe_settings')
      .select('is_open')
      .eq('id', 'global')
      .maybeSingle();

    if (error) {
      console.error('[CafeStatus] Error fetching cafe status:', error);
      return cachedIsOpen;
    }

    if (data && typeof data.is_open === 'boolean') {
      cachedIsOpen = data.is_open;
      isInitialized = true;
      notifyListeners(cachedIsOpen);
      return cachedIsOpen;
    }
  } catch (err) {
    console.error('[CafeStatus] Exception fetching cafe status:', err);
  }
  return cachedIsOpen;
}

export async function updateCafeStatus(isOpen: boolean): Promise<{ success: boolean; error?: string }> {
  try {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id || null;

    const { error } = await supabase
      .from('cafe_settings')
      .upsert({
        id: 'global',
        is_open: isOpen,
        updated_at: new Date().toISOString(),
        updated_by: userId,
      });

    if (error) {
      console.error('[CafeStatus] Failed to update cafe status:', error);
      return { success: false, error: error.message };
    }

    // Optimistically notify local listeners
    notifyListeners(isOpen);
    return { success: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update cafe status';
    return { success: false, error: msg };
  }
}

export function useCafeStatus() {
  const [isOpen, setIsOpen] = useState<boolean>(cachedIsOpen);
  const [loading, setLoading] = useState<boolean>(!isInitialized);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ensureRealtimeSubscription();

    const listener = (newStatus: boolean) => {
      setIsOpen(newStatus);
      setLoading(false);
    };
    listeners.add(listener);

    // Initial fetch
    fetchCafeStatus()
      .then((status) => {
        setIsOpen(status);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Error checking cafe status');
        setLoading(false);
      });

    return () => {
      listeners.delete(listener);
    };
  }, []);

  const toggleStatus = useCallback(async () => {
    const targetStatus = !isOpen;
    const res = await updateCafeStatus(targetStatus);
    if (!res.success && res.error) {
      setError(res.error);
      throw new Error(res.error);
    }
  }, [isOpen]);

  return { isOpen, loading, error, toggleStatus };
}
