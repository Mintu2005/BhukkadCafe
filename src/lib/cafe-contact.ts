export const CAFE_CONTACT = {
  phone: '+918544723922',
  email: 'bhukkadcafeofficial@gmail.com',
  addressLine1: 'Paraw, area main bazar kandaghat.',
  addressLine2: 'Kandaghat, Himachal Pradesh, India',
  openingHours: 'Monday - Sunday: 10 AM - 11 PM',
} as const;

export function formatCafePhoneNumber(phone: string = CAFE_CONTACT.phone) {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return phone;
}

export function getCafeWhatsAppUrl() {
  return `https://wa.me/${CAFE_CONTACT.phone.replace(/\D/g, '')}`;
}

export function getCafeDirectionsUrl() {
  const address = `${CAFE_CONTACT.addressLine1.replace(/\.$/, '')} ${CAFE_CONTACT.addressLine2}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}
