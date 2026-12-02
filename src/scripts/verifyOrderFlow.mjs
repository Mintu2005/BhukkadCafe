import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

const env = fs.readFileSync('.env', 'utf8');
const lines = env.split(/\r?\n/);
let url = '', key = '';
for (const line of lines) {
  if (line.startsWith('VITE_SUPABASE_URL=')) url = line.split('=')[1].trim();
  if (line.startsWith('VITE_SUPABASE_ANON_KEY=')) key = line.split('=')[1].trim();
}

const supabase = createClient(url, key);

async function runEndToEndVerification() {
  console.log('=== TEST 1: QR Payment Order Creation ===');
  const metaObj = {
    delivery_address: 'Flat 402, Pine View Apartments, Kandaghat',
    landmark: 'Opposite PWD Rest House',
    delivery_instructions: 'Please call before arriving',
    payment_method: 'qr',
    payment_status: 'verification_pending',
    utr_number: '430198765432',
    delivery_charge: 30,
  };
  const packedInstructions = `[[BHUKKAD_META:${JSON.stringify(metaObj)}]] Extra spicy please`;

  const qrPayload = {
    customer_name: 'Simran Sharma',
    mobile_number: '9816012345',
    order_type: 'delivery',
    delivery_address: 'Flat 402, Pine View Apartments, Kandaghat',
    landmark: 'Opposite PWD Rest House',
    delivery_instructions: 'Please call before arriving',
    payment_method: 'qr',
    utr_number: '430198765432',
    payment_screenshot_url: null,
    special_instructions: packedInstructions,
    items: [
      { menu_item_id: '58911bca-844f-42ee-af7d-0d2a679c3737', quantity: 2 } // Aaloo Tikki Burger
    ]
  };

  const { data: qrRes, error: qrErr } = await supabase.rpc('create_order_secure', { p_payload: qrPayload });
  if (qrErr) {
    console.error('QR Order Creation Error:', qrErr.message);
    return;
  }
  const qrRow = Array.isArray(qrRes) ? qrRes[0] : qrRes;
  console.log('SUCCESS: QR Order Created:', qrRow);

  console.log('\n=== TEST 2: Retrieve Order By Token ===');
  const { data: trackData, error: trackErr } = await supabase.rpc('get_order_by_token', { p_view_token: qrRow.view_token });
  if (trackErr) {
    console.error('Tracking Error:', trackErr.message);
    return;
  }
  const trackObj = Array.isArray(trackData) ? trackData[0] : trackData;
  console.log('Order Number:', trackObj.order.order_number);
  console.log('Customer:', trackObj.order.customer_name, trackObj.order.mobile_number);
  console.log('Order Type:', trackObj.order.order_type);
  console.log('Subtotal:', trackObj.order.subtotal);
  console.log('Total:', trackObj.order.total);
  console.log('Items Count:', trackObj.items.length);
  console.log('Item Name:', trackObj.items[0]?.item_name, 'x', trackObj.items[0]?.quantity);

  console.log('\n=== TEST 3: COD Order Creation ===');
  const codMeta = {
    payment_method: 'cod',
    payment_status: 'cod_pending',
    delivery_charge: 0,
  };
  const codInstructions = `[[BHUKKAD_META:${JSON.stringify(codMeta)}]] Less sugar`;

  const codPayload = {
    customer_name: 'Rahul Verma',
    mobile_number: '9844723922',
    order_type: 'takeaway',
    payment_method: 'cod',
    special_instructions: codInstructions,
    items: [
      { menu_item_id: '0e57252c-3cd1-438a-8708-418a3daeab9d', quantity: 1 } // Cheese Macroni
    ]
  };

  const { data: codRes, error: codErr } = await supabase.rpc('create_order_secure', { p_payload: codPayload });
  if (codErr) {
    console.error('COD Order Error:', codErr.message);
    return;
  }
  const codRow = Array.isArray(codRes) ? codRes[0] : codRes;
  console.log('SUCCESS: COD Order Created:', codRow);

  console.log('\n=== ALL END-TO-END BACKEND ORDERING TESTS PASSED PERFECTLY ===');
}

runEndToEndVerification();
