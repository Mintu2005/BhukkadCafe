import type { Order } from './types';
import { ORDER_TYPE_LABELS, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from './types';

function sanitizeMobile(mobile?: string) {
  if (!mobile) return '';
  const digits = mobile.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function buildReceiptText(order: Order) {
  const lines: string[] = [];
  lines.push('🍔 *Bhukkad Cafe — Order Receipt* 🍔');
  lines.push('');
  lines.push(`*Order #:* ${order.order_number}`);
  lines.push(
    `*Date:* ${new Date(order.created_at).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })}`
  );

  if (order.customer_name) lines.push(`*Customer:* ${order.customer_name}`);
  if (order.mobile_number) lines.push(`*Mobile:* +91 ${sanitizeMobile(order.mobile_number)}`);
  
  const typeLabel = ORDER_TYPE_LABELS[order.order_type] || order.order_type;
  lines.push(`*Order Type:* ${typeLabel}`);

  if (order.order_type === 'dine_in' && order.table_number) {
    lines.push(`*Table:* ${order.table_number}`);
  } else if (order.order_type === 'delivery') {
    if (order.delivery_address) lines.push(`*Delivery Address:* ${order.delivery_address}`);
    if (order.landmark) lines.push(`*Landmark:* ${order.landmark}`);
  }

  const payMethod = order.payment_method ? PAYMENT_METHOD_LABELS[order.payment_method] : 'Cash on Delivery';
  const payStatus = order.payment_status ? PAYMENT_STATUS_LABELS[order.payment_status] : 'Pending';
  lines.push(`*Payment:* ${payMethod} (${payStatus})`);
  if (order.utr_number) {
    lines.push(`*UTR / Ref #:* ${order.utr_number}`);
  }

  lines.push('');
  lines.push('*Items Ordered:*');
  (order.order_items || []).forEach((oi) => {
    const qty = oi.quantity ?? 1;
    const subtotal = (Number(oi.price) * qty) || 0;
    lines.push(`• ${qty} x ${oi.item_name} — ₹${subtotal.toFixed(2)}`);
  });

  lines.push('');
  lines.push(`*Subtotal:* ₹${Number(order.subtotal).toFixed(2)}`);
  if (order.delivery_charge && order.delivery_charge > 0) {
    lines.push(`*Delivery Charge:* ₹${Number(order.delivery_charge).toFixed(2)}`);
  }
  lines.push(`*Total Amount:* ₹${Number(order.total).toFixed(2)}`);

  if (order.delivery_partner_name) {
    lines.push(`*Delivery Partner:* ${order.delivery_partner_name} (${order.delivery_partner_phone || 'N/A'})`);
  }

  lines.push('');
  lines.push('Thank you for choosing Bhukkad Cafe! ❤️');
  lines.push('Good Food. Good Mood.');
  return lines.join('\n');
}

export function getWhatsAppUrl(order: Order) {
  const text = buildReceiptText(order);
  const encoded = encodeURIComponent(text);
  const mobile = sanitizeMobile(order.mobile_number);
  if (mobile) {
    return `https://wa.me/91${mobile}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}
