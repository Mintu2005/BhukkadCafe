import { Capacitor } from '@capacitor/core';
import { PushNotifications, type Token, type ActionPerformed, type PushNotificationSchema } from '@capacitor/push-notifications';
import { supabase } from './supabase';

export const PUSH_CHANNEL_ID = 'bhukkad_orders_v1';
let isPushInitialized = false;
let currentDeviceToken: string | null = null;

/**
 * Creates the high-importance notification channel with custom order ring sound.
 * Channel ID is versioned ('bhukkad_orders_v1') to bypass Android channel sound immutability.
 */
async function setupNotificationChannel(): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return;

  try {
    await PushNotifications.createChannel({
      id: PUSH_CHANNEL_ID,
      name: 'Bhukkad Cafe Order Alerts',
      description: 'Heads-up alert when a new customer order is placed',
      importance: 5, // High importance (heads-up notification with sound)
      sound: 'order_ring', // Native Android res/raw/order_ring.mp3
      visibility: 1, // Notification.VISIBILITY_PUBLIC
      vibration: true,
      lights: true,
      lightColor: '#e07a5f',
    });
    console.log(`[PushNotifications] Notification channel '${PUSH_CHANNEL_ID}' created/configured.`);
  } catch (err) {
    console.error('[PushNotifications] Failed to create notification channel:', err);
  }
}

/**
 * Saves or refreshes the device FCM token in Supabase `admin_push_tokens`.
 */
async function registerTokenWithSupabase(tokenStr: string): Promise<void> {
  try {
    const { data: authData } = await supabase.auth.getUser();
    if (!authData?.user?.id) {
      console.warn('[PushNotifications] No authenticated admin user found. Skipping token registration.');
      return;
    }

    const userId = authData.user.id;
    const { error } = await supabase
      .from('admin_push_tokens')
      .upsert(
        {
          user_id: userId,
          token: tokenStr,
          platform: Capacitor.getPlatform(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'token' }
      );

    if (error) {
      console.error('[PushNotifications] Supabase token upsert error:', error.message);
    } else {
      currentDeviceToken = tokenStr;
      console.log('[PushNotifications] FCM token successfully registered in admin_push_tokens.');
    }
  } catch (err) {
    console.error('[PushNotifications] Error registering token with Supabase:', err);
  }
}

/**
 * Removes current device token from `admin_push_tokens` on explicit logout.
 */
export async function unregisterAdminPushToken(): Promise<void> {
  if (!currentDeviceToken) return;

  try {
    const tokenToRemove = currentDeviceToken;
    currentDeviceToken = null;
    await supabase.from('admin_push_tokens').delete().eq('token', tokenToRemove);
    console.log('[PushNotifications] Device token unregistered from database.');
  } catch (err) {
    console.error('[PushNotifications] Error unregistering token:', err);
  }
}

/**
 * Initializes Push Notifications for verified administrators on native Android.
 */
export async function initPushNotifications(): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    return;
  }

  if (isPushInitialized) {
    // If already initialized and token is known, re-verify registration in DB
    if (currentDeviceToken) {
      await registerTokenWithSupabase(currentDeviceToken);
    }
    return;
  }

  isPushInitialized = true;

  try {
    // 1. Create channel with custom sound
    await setupNotificationChannel();

    // 2. Add listeners before requesting permissions and registration
    await PushNotifications.removeAllListeners();

    await PushNotifications.addListener('registration', async (token: Token) => {
      console.log('[PushNotifications] Device registered with FCM. Token received.');
      await registerTokenWithSupabase(token.value);
    });

    await PushNotifications.addListener('registrationError', (err: unknown) => {
      console.error('[PushNotifications] FCM registration error:', err);
    });

    await PushNotifications.addListener('pushNotificationReceived', (notification: PushNotificationSchema) => {
      console.log('[PushNotifications] Push received in foreground:', notification.title);
    });

    await PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
      console.log('[PushNotifications] Notification action performed / tapped:', action);
      // Ensure app opens and navigates to Admin view
      localStorage.setItem('bhukkad_last_view', 'admin');
      window.location.hash = 'admin';
    });

    // 3. Request permissions
    let permStatus = await PushNotifications.checkPermissions();

    if (permStatus.receive === 'prompt') {
      permStatus = await PushNotifications.requestPermissions();
    }

    if (permStatus.receive === 'granted') {
      console.log('[PushNotifications] Permission granted. Registering device with FCM...');
      await PushNotifications.register();
    } else {
      console.warn('[PushNotifications] Push permission was not granted:', permStatus.receive);
    }
  } catch (err) {
    console.error('[PushNotifications] Failed to initialize push notifications:', err);
  }
}
