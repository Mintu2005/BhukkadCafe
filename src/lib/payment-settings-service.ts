import { supabase } from './supabase';
import type { CafePaymentSettings } from './types';

export const DEFAULT_PAYMENT_SETTINGS: CafePaymentSettings = {
  id: 'global',
  upi_id: '8544723922@upi',
  merchant_name: 'Bhukkad Cafe',
  qr_image_url: null,
  delivery_charge: 30,
  free_delivery_above: 300,
  is_active: true,
};

let cachedSettings: CafePaymentSettings = { ...DEFAULT_PAYMENT_SETTINGS };
let isLoaded = false;
const listeners = new Set<(settings: CafePaymentSettings) => void>();

function notify(settings: CafePaymentSettings) {
  cachedSettings = { ...settings };
  listeners.forEach((fn) => fn(cachedSettings));
}

export async function fetchPaymentSettings(): Promise<CafePaymentSettings> {
  try {
    const { data, error } = await supabase
      .from('cafe_payment_settings')
      .select('*')
      .eq('id', 'global')
      .maybeSingle();

    if (!error && data) {
      cachedSettings = {
        id: data.id || 'global',
        upi_id: data.upi_id || DEFAULT_PAYMENT_SETTINGS.upi_id,
        merchant_name: data.merchant_name || DEFAULT_PAYMENT_SETTINGS.merchant_name,
        qr_image_url: data.qr_image_url || null,
        delivery_charge: Number(data.delivery_charge ?? DEFAULT_PAYMENT_SETTINGS.delivery_charge),
        free_delivery_above: data.free_delivery_above !== null ? Number(data.free_delivery_above) : null,
        is_active: data.is_active ?? true,
        updated_at: data.updated_at,
      };
      isLoaded = true;
      notify(cachedSettings);
      return cachedSettings;
    }
  } catch (err) {
    console.warn('[PaymentSettings] Failed to fetch remote settings, using default/cached:', err);
  }

  // Also try checking app_settings fallback if cafe_payment_settings isn't migrated yet
  try {
    const { data } = await supabase.from('app_settings').select('key, value');
    if (data && Array.isArray(data)) {
      const map = Object.fromEntries(data.map((r: { key: string; value: string }) => [r.key, r.value]));
      if (map['cafe_upi_id']) cachedSettings.upi_id = map['cafe_upi_id'];
      if (map['cafe_merchant_name']) cachedSettings.merchant_name = map['cafe_merchant_name'];
      if (map['cafe_qr_image_url']) cachedSettings.qr_image_url = map['cafe_qr_image_url'];
      if (map['delivery_charge']) cachedSettings.delivery_charge = Number(map['delivery_charge']);
      if (map['free_delivery_above']) cachedSettings.free_delivery_above = Number(map['free_delivery_above']);
      notify(cachedSettings);
    }
  } catch {
    // ignore
  }

  return cachedSettings;
}

export async function updatePaymentSettings(
  updates: Partial<Omit<CafePaymentSettings, 'id'>>
): Promise<{ success: boolean; error?: string }> {
  try {
    const merged: CafePaymentSettings = {
      ...cachedSettings,
      ...updates,
      id: 'global',
      updated_at: new Date().toISOString(),
    };

    // 1. Try upserting to cafe_payment_settings
    const { error } = await supabase
      .from('cafe_payment_settings')
      .upsert({
        id: 'global',
        upi_id: merged.upi_id,
        merchant_name: merged.merchant_name,
        qr_image_url: merged.qr_image_url,
        delivery_charge: merged.delivery_charge,
        free_delivery_above: merged.free_delivery_above,
        is_active: merged.is_active,
        updated_at: merged.updated_at,
      });

    if (error) {
      console.warn('[PaymentSettings] Failed to update cafe_payment_settings, falling back to app_settings:', error.message);
      // Fallback save to app_settings
      await supabase.from('app_settings').upsert([
        { key: 'cafe_upi_id', value: merged.upi_id },
        { key: 'cafe_merchant_name', value: merged.merchant_name },
        { key: 'cafe_qr_image_url', value: merged.qr_image_url || '' },
        { key: 'delivery_charge', value: String(merged.delivery_charge) },
        { key: 'free_delivery_above', value: String(merged.free_delivery_above ?? '') },
      ]);
    }

    notify(merged);
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to update payment settings',
    };
  }
}

export async function uploadPaymentQrImage(file: File): Promise<{ url: string | null; error: string | null }> {
  try {
    const ext = file.name.split('.').pop() || 'png';
    const filePath = `qr_codes/qr_${Date.now()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('menu-images')
      .upload(filePath, file, { cacheControl: '3600', upsert: true });

    if (uploadError) throw uploadError;

    const { data } = supabase.storage.from('menu-images').getPublicUrl(filePath);
    return { url: data.publicUrl, error: null };
  } catch (err) {
    return {
      url: null,
      error: err instanceof Error ? err.message : 'Failed to upload QR code image',
    };
  }
}


export function subscribeToPaymentSettings(listener: (settings: CafePaymentSettings) => void) {
  listeners.add(listener);
  listener(cachedSettings);
  if (!isLoaded) {
    fetchPaymentSettings();
  }
  return () => {
    listeners.delete(listener);
  };
}
